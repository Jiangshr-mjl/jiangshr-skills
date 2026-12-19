"""Portable v2 format. SQLite is a transient query engine, never the live data store."""
import json
import os
import re
import sqlite3
import tempfile
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import database
import notes
import sections

FORMAT = 'jsr-paper-library-v2'
INDEX = 'data/library.json'
ENTRY = 'paper-library.html'


def uid():
    return uuid4().hex


def local(base, relative):
    if any(not part or part in ('.', '..') or ':' in part or '\\' in part for part in relative.split('/')):
        raise ValueError('无效的相对路径')
    path = base / relative
    if path.resolve() != path:
        raise ValueError(f'路径包含链接 {relative}')
    return path


def atomic(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            f.close()
            temp.unlink(missing_ok=True)
            raise
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def read(path):
    obj = json.loads(path.read_text(encoding='utf-8'))
    if not obj.get('revision'):
        raise ValueError(f'缺少版本 {path.name}')
    return obj


def commit(path, value, previous=None):
    current = read(path)['revision'] if path.exists() else None
    if current != (previous or {}).get('revision'):
        raise ValueError('文件已被其他页面或 Agent 修改，请重新读取')
    value['revision'] = uid()
    atomic(path, json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode())


@contextmanager
def lock(home):
    folder = local(home, 'data/locks')
    folder.mkdir(parents=True, exist_ok=True)
    ticket = folder / (uid()+'.json')
    ticket.touch(exist_ok=False)
    try:
        if any(p != ticket and re.fullmatch('[a-f0-9]{32}.json',p.name) for p in folder.iterdir()):
            raise ValueError('文献库正在写入，请稍后重试。若曾异常退出，请检查 data/locks')
        yield
    finally:
        ticket.unlink(missing_ok=True)


def rows(db, table, where='', args=()):
    return [dict(r) for r in db.execute('SELECT * FROM '+table+' '+where, args)]


def to_index(db, root, base):
    data = {**base, 'reader':db.execute('SELECT reader FROM settings').fetchone()[0]}
    for table in ('papers','labels','paper_labels','files'):
        data[table] = rows(db,table)
    assignments={l['id']:{k:l[k] for k in ('section','color','order') if k in l}
                 for l in base.get('labels',())}
    for label in data['labels']:
        if label['id'] in assignments:
            label.update(assignments[label['id']])
    sections.tree(data)
    for f in data['files']:
        f['path'] = Path(f['path']).relative_to(root).as_posix()
        if not f['path'].lower().endswith('.pdf') or f['path'].split('/')[0].casefold()=='paperlibrary':
            raise ValueError('原库存在外部来源或无效 PDF 路径')
        local(root, f['path'])
        f['mtime'] = f.pop('mtime_ns')//1_000_000
        if f.get('birth_ms') is None:
            f.pop('birth_ms', None)
        del f['root_id']
    return data


def note_doc(db, pid):
    doc = dict(paper_id=pid, notes=notes.list_notes(db,pid),
               attachments=rows(db,'attachments','WHERE paper_id=?',(pid,)))
    by_id = {a['id']:a for a in doc['attachments']}
    seen = set()
    for n in doc['notes']:
        def replace(m):
            image = by_id[m[1]]
            if image['note_id'] != n['id']:
                raise ValueError('笔记图片关联不一致')
            seen.add(m[1])
            return 'src="PaperLibrary/'+image['path']+'"'
        n['html'] = re.sub(r'src="/image/([0-9a-f]{32})"',replace,n['html'])
    if seen != set(by_id):
        raise ValueError('存在未匹配的图片')
    return doc


def insert(db,table,items):
    cols = [row[1] for row in db.execute('PRAGMA table_info('+table+')')]
    marks = ','.join(':'+name for name in cols)
    db.executemany('INSERT INTO '+table+' VALUES ('+marks+')',items)


def populate(db, root, home):
    data = read(local(home,INDEX))
    if data['format'] != FORMAT:
        raise ValueError('无法识别的文献库')
    sections.tree(data)
    db.row_factory = sqlite3.Row
    db.create_function('fold',1,lambda s:(s or '').casefold())
    db.executescript('PRAGMA foreign_keys=ON;\n'+database.SCHEMA+notes.SCHEMA)
    db.execute('INSERT INTO roots(id,path) VALUES(1,?)',(str(root),))
    db.execute('UPDATE settings SET reader=?',(data['reader'],))
    for t in ('papers','labels','paper_labels'):
        insert(db,t,data[t])
    if any(not re.fullmatch('[a-zA-Z0-9_-]+',r['id']) for r in data['papers']):
        raise ValueError('文献 ID 无效')
    for f in data['files']:
        if not f['path'].lower().endswith('.pdf') or f['path'].split('/')[0].casefold()=='paperlibrary':
            raise ValueError('文献路径无效')
        path = local(root,f['path'])
        insert(db,'files',[dict(f,path=str(path),root_id=1,mtime_ns=f['mtime']*1_000_000,
                               birth_ms=f.get('birth_ms'))])
    docs = {}
    for path in local(home,'data/notes').glob('*.json'):
        doc = read(local(home,'data/notes/'+path.name))
        if doc['paper_id'] != path.stem:
            raise ValueError('笔记不属于当前文献')
        docs[path.stem] = doc
        images = {i['path']:i for i in doc['attachments']}
        for i in images.values():
            notes._local_file(home,i['path'],path.stem,i['id'])
            if i['paper_id'] != path.stem:
                raise ValueError('图片文献 ID 不匹配')
        for n in doc['notes']:
            if n['paper_id'] != path.stem:
                raise ValueError('笔记文献 ID 不匹配')
            html = re.sub(r'src="PaperLibrary/(attachments/[^"]+)"',
                          lambda m:'src="/image/'+images[m[1]]['id']+'"', n['html'])
            insert(db,'notes',[dict(n,html=html)])
        insert(db,'attachments',doc['attachments'])
        if note_doc(db,path.stem)['attachments'] != doc['attachments']:
            raise ValueError('图片不一致')
    db.commit()
    return data,docs
