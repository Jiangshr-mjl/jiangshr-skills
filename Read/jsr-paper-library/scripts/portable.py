"""Deploy static assets. Old portable installations are preserved in place."""
import os
import shutil
import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path

from json_store import (ENTRY, FORMAT, INDEX, atomic, commit, local, lock, note_doc,
                        populate, read, rows, to_index, uid)
from scanner import birth_ms, digest, file_info, _link

WEB = Path(__file__).resolve().parents[1]/'assets/web'


def counts(data, docs):
    return dict(papers=len(data['papers']), files=len(data['files']),
                tags=sum(l['kind']=='tag' for l in data['labels']),
                groups=sum(l['kind']=='group' for l in data['labels']),
                relations=len(data['paper_labels']), notes=sum(len(d['notes']) for d in docs.values()),
                images=sum(len(d['attachments']) for d in docs.values()))


def install(root, home, data):
    entry = local(root,ENTRY)
    template = (WEB/ENTRY).read_text(encoding='utf-8').replace('__LIBRARY_ID__',data['id'])
    if entry.exists():
        old = entry.read_text(encoding='utf-8')
        if not any(f'name="library-id" content="{v}"' in old for v in (data['id'],'__LIBRARY_ID__')):
            raise ValueError('入口文件属于其他应用或文献库，未覆盖')
    source = WEB/'PaperLibrary/assets'
    total = len(template.encode())
    for file in source.rglob('*'):
        if file.is_file():
            payload = file.read_bytes()
            total += len(payload)
            atomic(local(home,'assets/'+file.relative_to(source).as_posix()),payload)
    local(home,'assets/libs').mkdir(exist_ok=True)
    atomic(entry,template.encode())
    return dict(home=str(home),launcher=str(entry),program_bytes=total)


def location(folder):
    root = Path(folder).expanduser().resolve(strict=True)
    if root == root.parent or not root.is_dir() or root.is_relative_to(WEB.parents[1]):
        raise ValueError('请选择程序外部的文献目录')
    home = local(root,'PaperLibrary')
    if (root/'library.db').exists() or (root/'data/library.json').exists():
        raise ValueError('请选择包含 PDF 的文献根目录')
    return root, home


def prepare(home):
    for name in ('data/notes','attachments','backups'):
        local(home,name).mkdir(parents=True,exist_ok=True)


def initialize(folder):
    root,home = location(folder)
    path = local(home,INDEX)
    created = not path.is_file()
    if created and (home/'library.db').exists():
        raise ValueError('检测到旧版 SQLite，请先退出旧程序并使用 migrate 完整备份迁移')
    if created and ((home.exists() and any(home.iterdir())) or (root/ENTRY).exists()):
        raise ValueError('发现同名文件或不完整的文献库，未覆盖')
    if created:
        prepare(home)
    with lock(home):
        if created:
            data = dict(format=FORMAT,id=uid(),firstImport=True,reader='split',
                        files=[],papers=[],labels=[],paper_labels=[])
            commit(path,data)
        else:
            with closing(sqlite3.connect(':memory:')) as db:
                data,_ = populate(db,root,home)
        return dict(created=created,total=len(data['papers']),**install(root,home,data))


def extended(p):
    raw = str(p)
    if os.name != 'nt' or raw.startswith('\\\\?\\'):
        return p
    return Path('\\\\?\\UNC\\'+raw[2:] if raw.startswith('\\\\') else '\\\\?\\'+raw)


def full_backup(root, existing=None):
    # Copy the ENTIRE collection, outside the scanned tree. Never follow links.
    backup = root.with_name(root.name+'-before-html-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    if existing:
        backup=Path(existing).resolve(strict=True)
        if backup.parent!=root.parent or not backup.name.startswith(root.name+'-before-html-'):
            raise ValueError('仅可核验上次迁移产生的同级完整备份')
    for path in extended(root).rglob('*'):
        if _link(path):
            raise ValueError('备份前请检查链接 '+str(path))
    if not existing:
        shutil.copytree(extended(root),extended(backup),symlinks=True)
    destination = backup
    root,backup=extended(root),extended(backup)
    if any(_link(p) for p in backup.rglob('*')):
        raise ValueError('备份中存在链接')
    source = {f.relative_to(root) for f in root.rglob('*') if f.is_file()}
    if source != {f.relative_to(backup) for f in backup.rglob('*') if f.is_file()}:
        raise ValueError('备份文件清单不一致')
    for name in source:
        if digest(root/name) != digest(backup/name):
            raise ValueError('备份校验失败 '+str(name))
    return destination


def convert(db,root,home):
    if db.execute('PRAGMA integrity_check').fetchone()[0]!='ok' or db.execute('PRAGMA foreign_key_check').fetchall():
        raise ValueError('旧数据库完整性检查未通过')
    roots = rows(db,'roots')
    if len(roots)!=1:
        raise ValueError('旧库含多个外部来源，请先分别整理到一个根目录')
    old = Path(roots[0]['path'])
    reader = db.execute('SELECT reader FROM settings').fetchone()[0]
    data = to_index(db,old,dict(format=FORMAT,id=uid(),firstImport=False))
    data['reader'] = reader
    for p in data['papers']:
        p['pending'] = 0
    for f in data['files']:
        if f['missing']:
            continue
        path = local(root,f['path'])
        created = birth_ms(file_info(path,root))
        if created is not None:
            f['birth_ms'] = created
        if digest(path) != next(
                p['sha256'] for p in data['papers'] if p['id']==f['paper_id']):
            raise ValueError('原文件与索引不符，请先检查 '+f['path'])
    docs = {}
    for pid, in db.execute('SELECT DISTINCT paper_id FROM notes'):
        doc = docs[pid] = note_doc(db,pid)
        for item in doc['attachments']:
            if not local(home,item['path']).is_file():
                raise ValueError('旧库缺少笔记图片，请先恢复附件')
    return data,docs


def migrate(folder, existing_backup=None):
    root,home = location(folder)
    source = local(home,'library.db')
    if not source.is_file() or any(p.exists() for p in (home/'data',home/'assets',root/ENTRY)):
        raise ValueError('需要未迁移的旧文献库，现有文件不会被覆盖')
    if any(Path(str(source)+suffix).exists() for suffix in ('-wal','-shm','-journal')):
        raise ValueError('请先退出旧版文献库并确认数据库已正常关闭')
    backup = full_backup(root,existing_backup)
    with closing(sqlite3.connect((backup/'PaperLibrary/library.db').as_uri()+'?immutable=1',uri=True)) as old:
        old.row_factory = sqlite3.Row
        data,docs = convert(old,root,home)
        if digest(source)!=digest(backup/'PaperLibrary/library.db') or Path(str(source)+'-wal').exists():
            raise ValueError('旧库发生变化，已停止迁移')
        prepare(home)
        with lock(home), closing(sqlite3.connect(':memory:')) as db:
            for pid,doc in docs.items():
                commit(local(home,'data/notes/'+pid+'.json'),doc)
            commit(local(home,INDEX),data)
            check,loaded = populate(db,root,home)
            if check!=data or loaded!=docs or to_index(db,root,check)!=data:
                raise ValueError('迁移后逐条回读核对失败')
            for table in ('labels','paper_labels','notes','attachments'):
                def normalized(conn):
                    return sorted(tuple(row) for row in conn.execute('SELECT * FROM '+table))
                if normalized(old)!=normalized(db):
                    raise ValueError('迁移后关联核对失败 '+table)
            return dict(backup=str(backup),verified=True,**counts(data,docs),**install(root,home,data))
