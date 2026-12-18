"""Shared queries and writes for the local web service and the CLI."""
import json
import sqlite3
from pathlib import Path

import notes

TABLES = ("roots", "papers", "files", "labels", "paper_labels", "notes", "attachments", "settings")
FIELDS = ("title", "author", "journal", "year", "doi", "kind", "label")
SCHEMA = """
CREATE TABLE IF NOT EXISTS roots(
    id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, online INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS papers(
    id TEXT PRIMARY KEY, sha256 TEXT UNIQUE NOT NULL,
    title TEXT DEFAULT '', author TEXT DEFAULT '', journal TEXT DEFAULT '',
    year TEXT DEFAULT '', doi TEXT DEFAULT '', kind TEXT DEFAULT '', label TEXT DEFAULT '',
    created INTEGER DEFAULT (unixepoch()),pending INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS files(
    path TEXT PRIMARY KEY, root_id INTEGER REFERENCES roots(id) ON DELETE CASCADE,
    paper_id TEXT REFERENCES papers(id), size INTEGER, mtime_ns INTEGER, missing INTEGER DEFAULT 0, birth_ms INTEGER);
CREATE INDEX IF NOT EXISTS file_owner ON files(paper_id,missing,path);
CREATE INDEX IF NOT EXISTS file_source ON files(root_id);
CREATE TABLE IF NOT EXISTS labels(
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, UNIQUE(kind,name));
CREATE TABLE IF NOT EXISTS paper_labels(
    paper_id TEXT REFERENCES papers(id), label_id INTEGER REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY(paper_id,label_id));
CREATE INDEX IF NOT EXISTS by_label ON paper_labels(label_id);
CREATE TABLE IF NOT EXISTS settings(reader TEXT DEFAULT 'split');
INSERT INTO settings SELECT 'split' WHERE NOT EXISTS(SELECT 1 FROM settings);
CREATE TABLE IF NOT EXISTS changes(revision TEXT);
INSERT INTO changes SELECT hex(randomblob(12)) WHERE NOT EXISTS(SELECT 1 FROM changes);
"""


def portable_root(home):
    marker = home / "portable.json"
    if not marker.is_file():
        return None
    config = json.loads(marker.read_text(encoding="utf-8"))
    if config.get("format") != "jsr-paper-library-v1" or type(config.get("root_id")) is not int:
        raise ValueError("便携文献库配置无效，请检查 portable.json")
    return config["root_id"]


def rebase(db, home, root_id):
    """Rebuild the absolute path cache on first open after a move, including restores."""
    if root_id is None:
        return
    row = db.execute("SELECT path FROM roots WHERE id=?", (root_id,)).fetchone()
    if not row:
        raise ValueError("备份中缺少便携文献库的来源目录")
    old, new = Path(row[0]), home.parent
    if str(old) == str(new):
        return
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
        return rebase(db, home, root_id)
    if new == new.parent or not old.is_absolute():
        raise ValueError("请将整个文献目录放在独立文件夹中")
    for other, in db.execute("SELECT path FROM roots WHERE id<>?", (root_id,)):
        if Path(other).is_relative_to(new) or new.is_relative_to(other):
            raise ValueError("迁移后的文献目录与另一来源重叠")
    updates = []
    for path, in db.execute("SELECT path FROM files WHERE root_id=?", (root_id,)):
        relative = Path(path).relative_to(old)
        if ".." in relative.parts:
            raise ValueError("文献路径超出来源目录")
        updates.append((str(new / relative), path))
    db.executemany("UPDATE files SET path=? WHERE path=?", updates)
    db.execute("UPDATE roots SET path=?,online=1 WHERE id=?", (str(new), root_id))


def connect(home):
    home = Path(home).resolve()
    home.mkdir(parents=True, exist_ok=True)
    path = home / "library.db"
    root_id = portable_root(home)
    if root_id is not None and not path.is_file():
        raise ValueError("便携文献库缺少 library.db，请检查是否已复制整个目录")
    if path.resolve() != path:
        raise ValueError("数据库文件不能指向链接")
    db = sqlite3.connect(path, timeout=60)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.create_function("fold", 1, lambda s: (s or "").casefold(), deterministic=True)
    version = db.execute("PRAGMA user_version").fetchone()[0]
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if version not in (0, 1) or (version or tables) and not set(TABLES + ("changes",)) <= tables:
        db.close()
        raise ValueError("已有 library.db 属于其他应用或不兼容，请选择正确的文献库")
    if not version:
        db.execute("PRAGMA journal_mode=WAL")
        triggers = []
        for table in TABLES:
            for op in ("INSERT", "UPDATE", "DELETE"):
                triggers.append(f"""CREATE TRIGGER IF NOT EXISTS changed_{table}_{op} AFTER {op}
                    ON {table} BEGIN UPDATE changes SET revision=hex(randomblob(12)); END;""")
        db.executescript("BEGIN IMMEDIATE;\n" + SCHEMA + notes.SCHEMA +
                         "\n".join(triggers) + "\nPRAGMA user_version=1; COMMIT;")
    if 'birth_ms' not in {col[1] for col in db.execute("PRAGMA table_info(files)")}:
        db.execute("ALTER TABLE files ADD COLUMN birth_ms INTEGER")
    if root_id is not None:
        try:
            with db:
                rebase(db, home, root_id)
        except Exception:
            db.close()
            raise
    return db


def require_paper(db, paper_id):
    row = db.execute("SELECT * FROM papers WHERE id=?", (paper_id,)).fetchone()
    if row is None:
        raise ValueError("文献不存在，请刷新后重试")
    return row


def update(db, id, **fields):
    require_paper(db, id)
    if not fields or not fields.keys() <= set(FIELDS):
        raise ValueError("请指定需要更新的书目信息")
    values = {k: str(v).strip() for k, v in fields.items()}
    year = values.get("year")
    if year and not (len(year) == 4 and year.isascii() and year.isdigit()):
        raise ValueError("年份应为四位数字")
    if values.get("kind", "") not in ("", "SI", "PeerReview"):
        raise ValueError("附件类型无效")
    sets = ", ".join(k + "=?" for k in values)
    db.execute(f"UPDATE papers SET {sets} WHERE id=?", (*values.values(), id))


def classify(db, kind, action, name, ids=(), new_name=""):
    name = name.strip()
    if not name or kind not in ("tag", "group"):
        raise ValueError("请输入标签或课题组名称")
    if action in ("add", "create"):
        db.execute("INSERT OR IGNORE INTO labels(kind,name) VALUES(?,?)", (kind, name))
    found = db.execute("SELECT id FROM labels WHERE kind=? AND name=?", (kind, name)).fetchone()
    if not found:
        raise ValueError("未找到该分类")
    key = found[0]
    if action in ("add", "remove"):
        if not ids or isinstance(ids, str):
            raise ValueError("请先选择文献")
        sql = ("INSERT OR IGNORE INTO paper_labels VALUES (?,?)" if action == "add" else
               "DELETE FROM paper_labels WHERE paper_id=? AND label_id=?")
        db.executemany(sql, ((paper, key) for paper in ids))
    elif action == "rename" and new_name.strip():
        db.execute("UPDATE labels SET name=? WHERE id=?", (new_name.strip(), key))
    elif action == "delete":
        db.execute("DELETE FROM labels WHERE id=?", (key,))
    elif action != "create":
        raise ValueError("请检查分类操作和新名称")


# Keep count and list definitions identical. A disconnected disk is not evidence of deletion.
ACTIVE = """FROM files f JOIN roots r ON r.id=f.root_id
    WHERE f.paper_id=p.id AND NOT f.missing AND r.online"""
VIEWS = {
    "all": "1",
    "recent": f"""round((julianday('now')-2440587.5)*86400000)
                  - (SELECT max(f.mtime_ns)/1000000 {ACTIVE}) BETWEEN 0 AND 604800000""",
    "untagged": """NOT EXISTS(SELECT 1 FROM paper_labels x JOIN labels l ON l.id=x.label_id
                    WHERE x.paper_id=p.id AND l.kind='tag')""",
    "notes": "EXISTS(SELECT 1 FROM notes WHERE paper_id=p.id)",
    "images": "EXISTS(SELECT 1 FROM attachments WHERE paper_id=p.id)",
    "incomplete": "(p.pending=1 OR p.title='' OR p.author='' OR p.journal='' OR p.year='')",
    "missing": f"NOT EXISTS(SELECT 1 {ACTIVE})",
}
SUMMARY = f"""SELECT p.id,p.title,p.author,p.year,p.journal,p.doi,p.kind,p.label,p.created,
    (SELECT count(*) FROM notes WHERE paper_id=p.id) AS note_count,
    (SELECT count(*) FROM attachments WHERE paper_id=p.id) AS image_count,
    (SELECT f.path {ACTIVE} ORDER BY f.path LIMIT 1) AS path
    FROM papers p"""


def catalog(db):
    data = {"roots": [dict(r) for r in db.execute("SELECT * FROM roots ORDER BY id")],
            "reader": db.execute("SELECT reader FROM settings").fetchone()[0]}
    for kind in ("tag", "group"):
        data[kind + "s"] = [dict(row) for row in db.execute("""
            SELECT name,count(x.paper_id) AS count FROM labels l
            LEFT JOIN paper_labels x ON x.label_id=l.id
            WHERE kind=? GROUP BY l.id ORDER BY name COLLATE NOCASE""", (kind,))]
    for field, order in (("year", "DESC"), ("journal", "COLLATE NOCASE")):
        data[field + "s"] = [r[0] for r in db.execute(
            f"SELECT DISTINCT {field} FROM papers WHERE {field}!='' ORDER BY {field} {order}")]
    counts = ", ".join(f"count(*) FILTER(WHERE {expr})" for expr in VIEWS.values())
    data["counts"] = dict(zip(VIEWS, db.execute(f"SELECT {counts} FROM papers p").fetchone()))
    return data


def hydrate(db, rows):
    items = {}
    for row in rows:
        paper = dict(row, missing=not row["path"], tags=[], groups=[])
        if not paper["path"]:
            prior = db.execute("SELECT path FROM files WHERE paper_id=? LIMIT 1", (row["id"],)).fetchone()
            paper["path"] = prior[0] if prior else ""
        items[row["id"]] = paper
    if items:
        marks = ",".join("?" for _ in items)
        for paper, kind, name in db.execute(f"""
                SELECT x.paper_id,l.kind,l.name FROM paper_labels x JOIN labels l ON l.id=x.label_id
                WHERE x.paper_id IN ({marks}) ORDER BY name COLLATE NOCASE""", tuple(items)):
            items[paper][kind + "s"].append(name)
    return list(items.values())


def show(db, id):
    require_paper(db, id)
    item = hydrate(db, db.execute(SUMMARY + " WHERE p.id=?", (id,)))[0]
    item["paths"] = [r[0] for r in db.execute(
        "SELECT path FROM files WHERE paper_id=? AND NOT missing ORDER BY path", (id,))]
    item["notes"] = notes.list_notes(db, id)
    return item


def search(db, q="", tags=(), groups=(), mode="any", year="", journal="", root=None,
           view="all", sort="recent", offset=0, limit=100, since=None, until=None,
           has_notes=False, has_images=False, section_tags=None):
    clauses = [VIEWS[view]]
    args = []
    if section_tags is not None:
        if not section_tags:
            return {"total":0,"items":[]}
        marks=",".join("?" for _ in section_tags)
        clauses.append(f"EXISTS(SELECT 1 FROM paper_labels x WHERE x.paper_id=p.id AND x.label_id IN ({marks}))")
        args.extend(section_tags)
    if has_notes:
        clauses.append(VIEWS["notes"])
    if has_images:
        clauses.append(VIEWS["images"])
    for value, expr in ((year, "p.year=?"), (journal, "p.journal=?"), (since, "p.year>=?"),
                        (until, "p.year!='' AND p.year<=?"),
                        (root, "EXISTS(SELECT 1 FROM files f WHERE f.paper_id=p.id AND f.root_id=? AND NOT missing)")):
        if value:
            clauses.append(expr)
            args.append(value)
    for kind, names in (("tag", tags), ("group", groups)):
        if names:
            names = list(dict.fromkeys(names))
            marks = ",".join("?" for _ in names)
            clauses.append(f"""(SELECT count(*) FROM paper_labels x JOIN labels l ON l.id=x.label_id
                WHERE x.paper_id=p.id AND l.kind=? AND l.name IN ({marks}))>=?""")
            args.extend([kind, *names, len(names) if kind == "tag" and mode == "all" else 1])
    if q.strip():
        clauses.append("""(instr(fold(p.title||' '||p.author||' '||p.journal||' '||p.year||' '||p.doi),?)
            OR EXISTS(SELECT 1 FROM files f WHERE f.paper_id=p.id AND instr(fold(f.path),?))
            OR EXISTS(SELECT 1 FROM notes n WHERE n.paper_id=p.id AND instr(fold(n.title||' '||n.plain),?))
            OR EXISTS(SELECT 1 FROM paper_labels x JOIN labels l ON l.id=x.label_id
                WHERE x.paper_id=p.id AND instr(fold(l.name),?)))""")
        args.extend([q.strip().casefold()] * 4)
    where = " WHERE " + " AND ".join(clauses)
    order = {"year": "p.year DESC,p.created DESC", "title": "p.title COLLATE NOCASE",
             "recent": "p.created DESC"}[sort]
    total = db.execute("SELECT count(*) FROM papers p" + where, args).fetchone()[0]
    rows = db.execute(SUMMARY + where + " ORDER BY " + order + ",p.rowid DESC LIMIT ? OFFSET ?",
                      (*args, min(1000, max(1, int(limit))), max(0, int(offset))))
    return {"total": total, "items": hydrate(db, rows)}
