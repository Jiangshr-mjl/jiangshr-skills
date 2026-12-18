"""Local PDF discovery. Content identifies a paper; paths identify its copies."""

import hashlib
import os
import re
import stat
import uuid
from collections import defaultdict
from pathlib import Path


from database import classify
from notes import native_path


def _link(path):
    path = native_path(path)
    if path.is_symlink():
        return True
    if os.name != "nt":
        return False
    if hasattr(path, "is_junction"):
        return path.is_junction()
    # Python 3.10 and 3.11 on Windows lack Path.is_junction().
    try:
        return path.lstat().st_reparse_tag == stat.IO_REPARSE_TAG_MOUNT_POINT
    except OSError:
        return True


def _walk(root, onerror):
    """Never follow directory links or descend into another library."""
    if _link(root) or not root.is_dir() or root.resolve() != root:
        onerror(OSError(2, "目录不可用或指向链接", str(root)))
        return
    for directory, dirs, files in os.walk(root, onerror=onerror):
        folder = Path(directory)
        if any(name.casefold() == "library.db" for name in files):
            dirs.clear()
            continue
        dirs[:] = sorted(name for name in dirs if name.casefold() != "paperlibrary" and not _link(folder / name))
        yield folder, [folder / name for name in sorted(files)
                       if name.lower().endswith(".pdf") and not _link(folder / name)]


def preview(path):
    """Count PDFs for each possible folder tag, including descendant folders."""
    root = Path(path).expanduser().absolute()
    counts = {}

    def report(error):
        if not counts:
            raise ValueError(f"无法读取文献目录：{error}")

    for folder, files in _walk(root, report):
        counts[folder] = len(files)
    for folder in reversed(counts):
        if folder != root:
            counts[folder.parent] += counts[folder]
    return [dict(path=str(folder), name=folder.name or str(folder), count=count)
            for folder, count in counts.items()]


def file_info(path, root):
    """Link and regular-file checks apply to both discovery and later renames."""
    native = native_path(path)
    if not path.is_relative_to(root) or ".." in path.parts or native.resolve(strict=True) != native or _link(native):
        raise ValueError("文件不在文献目录内或指向链接")
    info = native.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("不是普通文件")
    return info


def file_stamp(path, root):
    info = file_info(path, root)
    return info.st_size, info.st_mtime_ns


def birth_ms(info):
    """Filesystem creation time. POSIX ctime records metadata changes instead."""
    ns = getattr(info, "st_birthtime_ns", None)
    if ns is None and os.name == "nt":  # Windows Python before 3.12
        ns = info.st_ctime_ns
    return ns // 1_000_000 if ns is not None else None


def digest(path, *, check_pdf=False):
    result = hashlib.sha256()
    with native_path(path).open("rb") as stream:
        if check_pdf:
            if stream.read(5) != b"%PDF-":
                raise ValueError("缺少 PDF 文件头")
            stream.seek(max(0, stream.seek(0, os.SEEK_END) - 4096))
            if b"%%EOF" not in stream.read():
                raise ValueError("PDF 尚未下载完成或缺少文件尾")
            stream.seek(0)
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def _filename_fields(path):
    fields = dict.fromkeys(("title", "journal", "year", "author", "kind", "label", "doi"), "")
    stem = path.stem
    base = re.sub(r" \(\d+\)$", "", stem)
    if base != stem and path.with_name(base + ".pdf").is_file():
        stem = base
    parts = stem.split(" - ", 3)
    if len(parts) == 4 and re.fullmatch(r"[0-9]{4}", parts[1]):
        fields["journal"], fields["year"], fields["author"], title = map(str.strip, parts)
        attachment = re.search(r" - (SI|PeerReview)(?: - (.+))?$", title)
        if attachment:
            fields["kind"], fields["label"] = attachment.groups("")
            title = title[:attachment.start()]
        fields["title"] = title
    return fields


def _metadata(path):
    import pymupdf
    fields = _filename_fields(path)
    with pymupdf.open(str(native_path(path))) as document:
        if not document.is_pdf or document.needs_pass or not document.page_count:
            raise ValueError("PDF 已加密、损坏或没有页面")
        page = document[0]
        meta = document.metadata or {}
        title = (meta.get("title") or "").strip()
        if not fields["title"] and title.lower() not in ("untitled", "unknown", "none"):
            fields["title"] = title
        author = (meta.get("author") or "").strip()
        if not fields["author"] and re.fullmatch(r"[^\W\d_]+(?:[-'’][^\W\d_]+)*", author):
            fields["author"] = author
        # Only explicitly identified DOIs. PDF creation dates are not publication years.
        text = "\n".join([meta.get("subject") or "", meta.get("keywords") or "", page.get_text()])
        match = re.search(r"(?:\bdoi\s*:\s*|doi\.org/)(10\.\d{4,9}/[^\s<>\"’”]+)", text, re.I)
        if match:
            fields["doi"] = match[1].rstrip(".,;。")
    return fields


def _files(db, root_id):
    return {row["path"]: row for row in db.execute("SELECT * FROM files WHERE root_id=?", (root_id,))}


def _inspect(root, before, known, metadata, errors, simple=False):
    # Hash and parse outside the write transaction. A missing or inaccessible subtree
    # must not turn into a mass deletion, even if a drive drops out mid-scan.
    blocked, found, updates, births = [], set(), [], []

    def report(error):
        blocked.append(Path(error.filename) if error.filename else root)
        errors.append(str(error))

    for _, paths in _walk(root, report):
        for path in paths:
            key = str(path)
            old = before.get(key)
            try:
                info = file_info(path, root)
                stamp = info.st_size, info.st_mtime_ns
                created = birth_ms(info)
                if old and not old["missing"] and stamp[0] == old["size"] and (
                        stamp[1] == old["mtime_ns"] or simple and stamp[1]//1000000 == old["mtime_ns"]//1000000):
                    if created is not None and created != old["birth_ms"]:
                        births.append((created, key))
                    found.add(key)
                    continue
                sha = digest(path, check_pdf=True)
                fields = None
                if sha not in known:
                    if sha not in metadata:
                        fields = _filename_fields(path) if simple else _metadata(path)
                    elif not metadata[sha]["year"]:
                        # An unnamed copy may sort before a correctly named copy.
                        fields = _filename_fields(path)
                if file_stamp(path, root) != stamp:
                    raise ValueError("文件还在写入，下次扫描重试")
                if fields is not None:
                    if sha in metadata:
                        metadata[sha].update({k: v for k, v in fields.items() if v})
                    else:
                        metadata[sha] = fields
                updates.append((key, stamp, sha, created))
                found.add(key)
            except Exception as error:
                # Parsers may raise several exception types for malformed documents.
                errors.append(f"{path}：{error}")
    if root in blocked or not root.is_dir() or (root / "library.db").exists():
        return None
    missing = [key for key in before.keys() - found if not before[key]["missing"]
               and not any(Path(key).is_relative_to(folder) for folder in blocked)]
    return updates, missing, found, births


def _available(db):
    paths = defaultdict(set)
    for row in db.execute("SELECT paper_id, path FROM files WHERE missing=0"):
        paths[row["paper_id"]].add(row["path"])
    return paths


def scan(db, tag_paths=(), simple=False):
    """Refresh all roots. Folder tags are applied only when explicitly selected."""
    selected = {Path(path) for path in tag_paths}
    errors, snapshots, metadata = [], [], {}
    known = {row["sha256"] for row in db.execute("SELECT sha256 FROM papers")}
    for row in db.execute("SELECT * FROM roots ORDER BY path").fetchall():
        before = _files(db, row["id"])
        inspection = _inspect(Path(row["path"]), before, known, metadata, errors, simple)
        snapshots.append((row, before, inspection))

    with db:
        if not db.in_transaction:
            db.execute("BEGIN IMMEDIATE")
        previous = _available(db)
        ids = {row["sha256"]: row["id"] for row in db.execute("SELECT id,sha256 FROM papers")}
        added, tags = set(), defaultdict(set)
        for row, before, inspection in snapshots:
            root_id = row["id"]
            current = db.execute("SELECT * FROM roots WHERE id=?", (root_id,)).fetchone()
            if current != row or _files(db, root_id) != before:
                errors.append(f"{row['path']}：扫描期间目录记录已更改，请重新扫描")
                continue
            online = inspection is not None
            if online != row["online"]:
                db.execute("UPDATE roots SET online=? WHERE id=?", (online, root_id))
            if not online:
                continue
            updates, missing, found, births = inspection
            db.executemany("UPDATE files SET birth_ms=? WHERE path=?", births)
            db.executemany("UPDATE files SET missing=1 WHERE path=?", [(key,) for key in missing])
            for key, stamp, sha, created in updates:
                if sha not in ids:
                    paper_id = ids[sha] = uuid.uuid4().hex
                    db.execute("""INSERT INTO papers(id,sha256,title,author,journal,year,doi,kind,label)
                                  VALUES(:id,:sha,:title,:author,:journal,:year,:doi,:kind,:label)""",
                               dict(metadata[sha], id=paper_id, sha=sha))
                    added.add(paper_id)
                db.execute("""INSERT INTO files(path,root_id,paper_id,size,mtime_ns,missing,birth_ms)
                              VALUES(?,?,?,?,?,0,?) ON CONFLICT(path) DO UPDATE SET
                              root_id=excluded.root_id,paper_id=excluded.paper_id,size=excluded.size,
                              mtime_ns=excluded.mtime_ns,missing=0,birth_ms=excluded.birth_ms""",
                           (key, root_id, ids[sha], *stamp, created))
            eligible = {path for path in selected if path.is_relative_to(row["path"])}
            if eligible:
                for key, file in _files(db, root_id).items():
                    if key in found:
                        for parent in eligible.intersection(Path(key).parents):
                            tags[parent.name or str(parent)].add(file["paper_id"])
        for name, paper_ids in tags.items():
            classify(db, kind="tag", action="add", name=name, ids=sorted(paper_ids))
        current = _available(db)
        changed = sum(paths != previous.get(pid) for pid, paths in current.items() if pid not in added)
        return dict(added=len(added), changed=changed, missing=len(previous.keys() - current.keys()),
                    errors=errors)
