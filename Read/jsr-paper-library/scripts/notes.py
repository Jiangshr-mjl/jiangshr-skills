"""Local rich-text notes, image storage and portable Markdown export."""

import base64
import io
import os
import re
import shutil
from datetime import datetime, timezone
from html import escape
from html.parser import HTMLParser
from pathlib import Path
from uuid import uuid4



SCHEMA = """
CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id),
    title TEXT NOT NULL,
    page TEXT NOT NULL,
    figure TEXT NOT NULL,
    html TEXT NOT NULL,
    plain TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_paper ON notes(paper_id, updated);
CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id),
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    path TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_paper ON attachments(paper_id);
CREATE INDEX IF NOT EXISTS attachments_note ON attachments(note_id);
"""
IMAGE_TYPES = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}
MAX_IMAGE = 16 * 1024 * 1024
CONFLICT = "笔记已被其他窗口或 Agent 修改或删除。请重新加载，或将改动另存为新笔记。"


def image_uri(path):
    """For the local CLI only. The web API accepts image data, never a path."""
    from PIL import Image
    with Path(path).open("rb") as source:
        data = source.read(MAX_IMAGE + 1)
    if len(data) > MAX_IMAGE:
        raise ValueError("单张图片不能超过 16 MB")
    with Image.open(io.BytesIO(data), formats=list(IMAGE_TYPES)) as image:
        return f"data:{Image.MIME[image.format]};base64," + base64.b64encode(data).decode()


def _decode(uri):
    from PIL import Image
    header, _, encoded = uri.partition(",")
    if not re.fullmatch(r"data:image/(png|jpeg|webp);base64", header):
        raise ValueError("请选择 PNG、JPEG 或 WebP 图片")
    try:
        data = base64.b64decode(encoded, validate=True)
        if len(data) > MAX_IMAGE:
            raise ValueError("单张图片不能超过 16 MB")
        with Image.open(io.BytesIO(data), formats=list(IMAGE_TYPES)) as image:
            if image.width * image.height > 24_000_000 or getattr(image, "is_animated", False):
                raise ValueError("请使用不超过 2400 万像素的静态图片")
            extension = IMAGE_TYPES[image.format]
            image.verify()
        with Image.open(io.BytesIO(data), formats=list(IMAGE_TYPES)) as image:
            image.load()
        return data, extension
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("图片损坏或尺寸过大，请重新选择") from exc


def native_path(path):
    """Use Windows extended-length names for controlled absolute paths during I/O."""
    raw = str(path)
    if os.name != "nt" or len(raw) < 240 or raw.startswith("\\\\?\\"):
        return path
    if raw.startswith("\\\\"):
        return Path("\\\\?\\UNC\\" + raw[2:])
    return Path("\\\\?\\" + raw)


def _local_file(home, relative, paper_id, image_id):
    if not re.fullmatch(r"[a-f0-9]{32}", image_id):
        raise ValueError("无效的图片编号")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", paper_id):
        raise ValueError("无效的文献编号")
    expected = f"attachments/{paper_id}/{image_id}"
    if relative not in {expected + "." + ext for ext in IMAGE_TYPES.values()}:
        raise ValueError("无效的图片路径")
    target = native_path(Path(home).resolve() / relative)
    if target.resolve() != target:
        raise ValueError("请勿通过链接访问图片")
    return target


def image_path(db, home, id):
    row = db.execute("SELECT path,paper_id FROM attachments WHERE id=?", (id,)).fetchone()
    if row is None:
        raise ValueError("未找到这张图片")
    path = _local_file(home, row["path"], row["paper_id"], id)
    if not path.is_file():
        raise ValueError("图片文件缺失，可从备份恢复")
    return path


def _md(text):
    # Anything outside the formatting vocabulary is literal text, including HTML.
    return re.sub(r"([\\`*_{}\[\]()<>#+!|~>-])", r"\\\1", text)


class _Body(HTMLParser):
    """Rebuild HTML from an allowlist. Never store raw pasted markup or URLs."""

    tags = {"p", "div", "h2", "strong", "em", "ul", "ol", "li"}
    aliases = {"b": "strong", "i": "em", "h1": "h2", "h3": "h2"}
    markup = {"h2": "### ", "li": "- "}

    def __init__(self, html, process_image):
        super().__init__()
        self.process_image = process_image
        self.stack, self.html, self.plain, self.md, self.images = [], [], [], [], []
        self.feed(html)
        self.close()
        while self.stack:
            self.handle_endtag(self.stack[-1])

    def handle_starttag(self, tag, attrs):
        tag = self.aliases.get(tag, tag)
        if tag == "br":
            self.html.append("<br>")
            self.md.append("  \n")
            self.plain.append("\n")
        elif tag == "img":
            attrs = dict(attrs)
            src = self.process_image(attrs.get("src") or "")
            caption = " ".join((attrs.get("alt") or "").split())
            img = f'<img src="{escape(src)}" alt="{escape(caption)}">'
            self.html.append(img)
            self.images.append(img)
            self.plain.append("\n" + caption + "\n")
            if not src:
                self.md.append(f"\n\n**图片缺失** {_md(caption)}\n\n")
            else:
                self.md.append(f"\n\n![{_md(caption)}]({src})\n\n")
            if src and caption:
                self.md.append(_md(caption) + "\n\n")
        elif tag in self.tags:
            if len(self.stack) >= 64:
                raise ValueError("文字嵌套过深，请先粘贴为纯文本")
            self.stack.append(tag)
            self.html.append(f"<{tag}>")
            self.md.append(self.markup.get(tag, ""))

    def handle_endtag(self, tag):
        tag = self.aliases.get(tag, tag)
        if tag not in self.stack:
            return
        while self.stack:
            name = self.stack.pop()
            self.html.append(f"</{name}>")
            if name not in ("strong", "em"):
                self.md.append("\n" if name == "li" else "\n\n")
                self.plain.append("\n")
            if name == tag:
                break

    def handle_data(self, data):
        self.html.append(escape(data, quote=False))
        # Browser selections can continue across a pasted image. Markdown emphasis
        # must end before that block and start again on its far side.
        marker = ("**" if "strong" in self.stack else "") + ("*" if "em" in self.stack else "")
        if marker and data.strip():
            before, after = data[:len(data) - len(data.lstrip())], data[len(data.rstrip()):]
            self.md.append(before + marker + _md(data.strip()) + marker + after)
        else:
            self.md.append(_md(data))
        self.plain.append(data)


def list_notes(db, paper_id):
    return [dict(row) for row in db.execute(
        "SELECT * FROM notes WHERE paper_id=? ORDER BY updated DESC,id", (paper_id,)
    )]


def save_note(db, home, paper_id, *, id=None, version=None, title=None, text=None, page=None,
              figure=None, images=None, captions=None, html=None):
    """Save through optimistic locking. Caller owns the transaction."""
    if not db.execute("SELECT 1 FROM papers WHERE id=?", (paper_id,)).fetchone():
        raise ValueError("找不到这篇文献")
    previous = {}
    if id is not None:
        row = db.execute("SELECT * FROM notes WHERE id=? AND paper_id=?", (id, paper_id)).fetchone()
        if row is None or row["version"] != version:
            raise ValueError(CONFLICT)
        previous = dict(row)
    note_id = id or uuid4().hex
    active, new = set(), {}

    def register(src):
        if src.startswith("data:"):
            data, ext = _decode(src)
        else:
            match = re.fullmatch(r"/image/([a-f0-9]{32})", src)
            row = match and db.execute(
                "SELECT * FROM attachments WHERE id=? AND paper_id=?", (match[1], paper_id)
            ).fetchone()
            if not row:
                raise ValueError("图片不属于当前文献，请重新插入图片")
            if row["note_id"] == note_id:
                active.add(row["id"])
                return src
            # An explicit copy of a conflicting note keeps its own independent files.
            source = image_path(db, home, row["id"])
            data, ext = source.read_bytes(), source.suffix[1:]
        key = uuid4().hex
        relative = f"attachments/{paper_id}/{key}.{ext}"
        new[key] = (relative, data)
        return "/image/" + key

    title, page, figure = [
        str(previous.get(field, "") if value is None else value).strip()
        for field, value in (("title", title), ("page", page), ("figure", figure))
    ]
    if html is not None and text is not None:
        raise ValueError("请仅传入 html 或 text 其中之一")
    body = previous.get("html", "") if html is None else html
    if text is not None:
        old_images = _Body(body, lambda src: src).images
        body = "<p>" + "<br>".join(escape(text).splitlines()) + "</p>" + "".join(old_images)
    if len(captions or []) > len(images or []):
        raise ValueError("图片说明数量超过图片数量")
    if images:
        parts = [body]
        for i, src in enumerate(images):
            caption = captions[i] if captions and i < len(captions) else ""
            parts.append(f'<img src="{escape(src)}" alt="{escape(caption)}">')
        body = "".join(parts)
    clean = _Body(body, register)
    plain = "\n".join([title, page, figure, "".join(clean.plain)]).strip()
    if not plain and not clean.images:
        raise ValueError("请填写笔记内容或插入图片")
    fields = (title, page, figure, "".join(clean.html), plain, datetime.now(timezone.utc).isoformat())
    if id is None:
        db.execute(
            "INSERT INTO notes(title,page,figure,html,plain,updated,id,paper_id,version) "
            "VALUES(?,?,?,?,?,?,?,?,1)", (*fields, note_id, paper_id))
    else:
        changed = db.execute(
            "UPDATE notes SET title=?,page=?,figure=?,html=?,plain=?,updated=?,version=version+1 "
            "WHERE id=? AND paper_id=? AND version=?", (*fields, id, paper_id, version))
        if not changed.rowcount:
            raise ValueError(CONFLICT)
        old_ids = [r[0] for r in db.execute("SELECT id FROM attachments WHERE note_id=?", (id,))]
        # Detach rather than unlink files inside a transaction which may roll back.
        db.executemany("DELETE FROM attachments WHERE id=?", [(i,) for i in old_ids if i not in active])
    for key, (relative, data) in new.items():
        target = _local_file(home, relative, paper_id, key)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as file:
            file.write(data)
        db.execute("INSERT INTO attachments(id,paper_id,note_id,path) VALUES(?,?,?,?)",
                   (key, paper_id, note_id, relative))
    return dict(db.execute("SELECT * FROM notes WHERE id=?", (note_id,)).fetchone())


def delete_note(db, home, paper_id, id, version):
    changed = db.execute("DELETE FROM notes WHERE id=? AND paper_id=? AND version=?",
                         (id, paper_id, version))
    if not changed.rowcount:
        raise ValueError(CONFLICT)
    return {"deleted": id}


def export_notes(db, home, ids, out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        raise ValueError("请选择空目录导出，避免覆盖已有文件")
    result = {"papers": 0, "notes": 0, "warnings": []}

    def copy_image(src):
        try:
            path = image_path(db, home, src.removeprefix("/image/"))
            target = out / "images" / path.name
            target.parent.mkdir(exist_ok=True)
            shutil.copyfile(path, target)
            return "images/" + target.name
        except (ValueError, FileNotFoundError):
            result["warnings"].append(f"图片缺失 {src}")
            return ""

    for number, paper_id in enumerate(dict.fromkeys(ids), start=1):
        paper = db.execute("SELECT title FROM papers WHERE id=?", (paper_id,)).fetchone()
        if paper is None:
            raise ValueError("文献不存在")
        title = " ".join((paper[0] or "未命名文献").split())
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", title)[:40].rstrip(". ")
        blocks = ["# " + _md(title)]
        for note in list_notes(db, paper_id):
            blocks.append("## " + _md(note["title"] or "未命名笔记"))
            meta = [f'第 {note["page"]} 页' if note["page"] else "", note["figure"]]
            if any(meta):
                blocks.append(_md(" · ".join(filter(None, meta))))
            body = _Body(note["html"], copy_image)
            blocks.append(re.sub(r"\n{3,}", "\n\n", "".join(body.md)).strip())
            result["notes"] += 1
        doc = "\n\n".join(blocks)
        (out / f"{number:03} - {name}.md").write_text(doc + "\n", encoding="utf-8")
        result["papers"] += 1
    return result
