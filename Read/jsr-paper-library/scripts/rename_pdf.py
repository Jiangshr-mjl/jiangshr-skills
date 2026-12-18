"""Library-aware, previewable adaptation of jsr-paper-rename."""

import hashlib
import os
import re
import sqlite3
import unicodedata
from pathlib import Path

from scanner import digest, file_stamp


def clean(value):
    value = unicodedata.normalize("NFC", str(value or ""))
    value = value.translate(str.maketrans('<>:"/\\|?*', '＜＞：＂／＼｜？＊'))
    return re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f]", " ", value)).strip(" .")


def _length(text):
    # Windows path limits count UTF-16 units, not Python code points.
    return len(text.encode("utf-16-le")) // 2


def _stem(source, paper):
    journal, year, author, title = (clean(paper[key]) for key in ("journal", "year", "author", "title"))
    if not all((journal, author, title)) or not re.fullmatch(r"[0-9]{4}", year):
        raise ValueError("请先核实并填写期刊缩写、四位年份、第一作者姓氏和题目")
    kind, label = paper["kind"], clean(paper["label"])
    if kind not in ("", "SI", "PeerReview"):
        raise ValueError("附件类型无效")
    prefix = f"{journal} - {year} - {author} - "
    suffix = (" - " + kind + (" - " + label if label else "")) if kind else ""
    budget = min(220, 240 - _length(str(source.parent)) - 1) - _length(prefix + suffix) - 9
    if budget < 24:
        raise ValueError("目录路径过长，请使用较短的目录")
    # Other platforms may also limit each filename to 255 UTF-8 bytes.
    byte_budget = 255 - len((prefix + suffix).encode()) - 9 if os.name != "nt" else None
    if _length(title) > budget or (byte_budget is not None and len(title.encode()) > byte_budget):
        short = title.encode("utf-16-le")[:(budget - 11) * 2].decode("utf-16-le", "ignore")
        if byte_budget is not None:
            short = short.encode()[:max(0, byte_budget - 11)].decode("utf-8", "ignore")
        if not short.strip():
            raise ValueError("文件名前缀或附件标识过长")
        title = short.rstrip() + "~" + hashlib.sha256(paper["title"].encode()).hexdigest()[:10]
    return prefix + title + suffix


def _primary(db, paper_id):
    row = db.execute("""SELECT p.*, f.path, r.path AS root FROM papers p
                        JOIN files f ON f.paper_id=p.id JOIN roots r ON f.root_id=r.id
                        WHERE p.id=? AND NOT f.missing AND r.online
                        ORDER BY f.path LIMIT 1""", (paper_id,)).fetchone()
    if row is None:
        raise ValueError("找不到可用的文献文件，请重新扫描")
    return row


def _choose(source, root, stem, sha, size, reserved):
    counter = 1
    while True:
        number = "" if counter == 1 else f" ({counter})"
        target = source.with_name(stem + number + ".pdf")
        if target == source:
            return source, "already_named"
        if target not in reserved:
            if not os.path.lexists(target):
                return target, "preview"
            try:
                if file_stamp(target, root)[0] == size and digest(target) == sha:
                    # Both originals stay in place, including the scanned source.
                    return target, "identical_exists"
            except (ValueError, OSError):
                pass  # A link, directory or inaccessible file also occupies the name.
        counter += 1


def _move(source, target):
    if os.name == "nt":
        source.rename(target)  # Windows refuses a destination that already exists.
    else:
        # POSIX rename would overwrite a destination created after the preview.
        os.link(source, target, follow_symlinks=False)
        try:
            source.unlink()
        except OSError:
            if target.samefile(source):
                target.unlink()
            raise


def _apply(db, paper, source, target, stamp):
    moved = False
    try:
        with db:
            if not db.in_transaction:
                db.execute("BEGIN IMMEDIATE")
            if (_primary(db, paper["id"]) != paper
                    or file_stamp(source, Path(paper["root"])) != stamp):
                raise ValueError("文献已变动，请重新扫描并预览")
            # A prior external move may have left a missing record at the target.
            db.execute("DELETE FROM files WHERE path=? AND missing=1", (str(target),))
            db.execute("UPDATE files SET path=?,size=?,mtime_ns=? WHERE path=?",
                       (str(target), *stamp, str(source)))
            _move(source, target)
            moved = True
    except Exception:
        if moved:  # Database commit failed after the filesystem move.
            _move(target, source)
        raise


def rename_batch(db, ids, apply=False, expected=None):
    """Preview by default. Commit each successful rename independently."""
    if not ids or isinstance(ids, str):
        raise ValueError("请先选择文献")
    results, plans, reserved = [], [], set()
    for paper_id in dict.fromkeys(ids):
        result = dict(id=paper_id, source="", target="", status="error", error="")
        results.append(result)
        try:
            paper = _primary(db, paper_id)
            result["source"] = paper["path"]
            source, root = Path(paper["path"]), Path(paper["root"])
            stem = _stem(source, paper)
            stamp = file_stamp(source, root)
            if digest(source, check_pdf=True) != paper["sha256"]:
                raise ValueError("文件内容已改变，请重新扫描")
            target, status = _choose(source, root, stem, paper["sha256"], stamp[0], reserved)
            result.update(target=str(target), status=status)
            if status == "preview":
                reserved.add(target)
                plans.append((result, paper, source, target, stamp))
        except (OSError, ValueError, sqlite3.Error) as error:
            result["error"] = str(error)
    if expected and results != expected:
        raise ValueError("文献信息或目标路径与预览不一致，本批次未改名，请重新预览")
    if apply:
        for result, paper, source, target, stamp in plans:
            try:
                _apply(db, paper, source, target, stamp)
                result["status"] = "renamed"
            except (OSError, ValueError, sqlite3.Error) as error:
                result.update(status="error", error=str(error))
    return results
