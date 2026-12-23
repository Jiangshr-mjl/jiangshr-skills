"""Interoperable JSON snapshots. Caller holds the shared filesystem lock."""
from contextlib import closing
from copy import deepcopy
from datetime import datetime, timezone
import re
import sqlite3

from json_store import INDEX, atomic, commit, local, populate


def backup(home, data, docs, fallback=None):
    name = datetime.now(timezone.utc).strftime('copy-%Y-%m-%dT%H-%M-%S-%f')
    folder = local(home,'backups/'+name)
    (folder/'data/notes').mkdir(parents=True)
    for pid,doc in docs.items():
        for img in doc['attachments']:
            path = local(home,img['path'])
            if not path.is_file() and fallback:
                path = local(fallback,img['path'])
            atomic(local(folder,img['path']),path.read_bytes())
        path = 'data/notes/'+pid+'.json'
        atomic(local(folder,path),local(home,path).read_bytes())
    atomic(folder/INDEX,(home/INDEX).read_bytes())
    return {'name':name}


def restore(home, data, docs, name):
    if not re.fullmatch(r'copy-[0-9T_-]+',name):
        raise ValueError('无效的备份名称')
    folder = local(home,'backups/'+name)
    with closing(sqlite3.connect(':memory:')) as db:
        index,loaded = populate(db,home.parent,folder)
    if data['id'] != index['id']:
        raise ValueError('请使用该文献库的备份')
    index.pop('importQueue', None)
    index['autoImport'] = data.get('autoImport', {})
    for doc in loaded.values():
        for item in doc['attachments']:
            if not local(folder,item['path']).is_file():
                raise ValueError('备份缺少附件')
    previous=backup(home,data,docs,folder)
    for doc in loaded.values():
        for item in doc['attachments']:
            atomic(local(home,item['path']),local(folder,item['path']).read_bytes())
    changes=[]
    try:
        for pid in docs.keys() | loaded.keys():
            before=docs.get(pid)
            empty=dict(paper_id=pid,notes=[],attachments=[])
            after=loaded.get(pid,deepcopy(empty))
            versions={n['id']:n['version'] for n in (before or empty)['notes']}
            for note in after['notes']:
                note['version']=1+max(note['version'],versions.get(note['id'],0))
            path=local(home,'data/notes/'+pid+'.json')
            commit(path,after,before)
            changes.append((path,before or empty,after))
        commit(home/INDEX,index,data)
    except BaseException:
        for change in reversed(changes):
            commit(*change)
        raise
    return {'ok':True,'previous':previous['name']}
