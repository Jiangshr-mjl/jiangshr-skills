"""Agent utilities for an offline HTML library. No server or installed runtime required."""
import argparse
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import database
from database import FIELDS, VIEWS
import notes
import portable
import scanner
import rename_pdf
import snapshots
import sections
from json_store import ENTRY, INDEX, commit, local, lock, note_doc, populate, to_index

def parser():
    p = argparse.ArgumentParser(description="Paper Library · 本地文献库")
    p.add_argument("--library", help=f"包含 {ENTRY} 的文献根目录")
    sub = p.add_subparsers(dest="command", required=True)
    init = sub.add_parser("init", help="在文献目录中部署纯 HTML 文献库并扫描")
    init.add_argument("folder", type=Path)
    init.add_argument("--tag-path", dest="tag_paths", action="append", default=[],
                      help="仅首次建库时，将所选目录名转为主题标签，可重复")
    migrate = sub.add_parser("migrate", help="完整备份并迁移旧库")
    migrate.add_argument("folder",type=Path)
    migrate.add_argument("--existing-backup",type=Path, help="重新完整校验上次迁移留下的备份")
    sub.add_parser("verify", help="逐项检查本地文件与关联")
    sub.add_parser("metadata", help="只读提取 PDF 元数据").add_argument("id")
    figure = sub.add_parser("extract", help="将 PDF 指定区域存为图文笔记")
    figure.add_argument("id")
    figure.add_argument("--page",type=int,required=True)
    figure.add_argument("--rect",nargs=4,type=float,required=True)
    figure.add_argument("--figure",default="")
    figure.add_argument("--text",default="")
    sub.add_parser("catalog", help="查看目录、分类、统计与备份")
    sub.add_parser("scan", help="增量扫描所有来源")
    search = sub.add_parser("search", help="组合搜索")
    search.add_argument("q", nargs="?", default="")
    for field in ("tag", "group"):
        search.add_argument("--" + field, dest=field + "s", action="append", default=[])
    for field in ("year", "journal", "since", "until"):
        search.add_argument("--" + field)
    search.add_argument("--has-notes", action="store_true")
    search.add_argument("--has-images", action="store_true")
    search.add_argument("--root", type=int)
    search.add_argument("--section", help="分区 ID，包含全部子分区")
    search.add_argument("--mode", choices=("all", "any"), default="any")
    search.add_argument("--view", choices=VIEWS, default="all")
    search.add_argument("--sort", choices=("recent", "year", "title"), default="recent")
    search.add_argument("--limit", type=int, default=100)
    search.add_argument("--offset", type=int, default=0)
    sub.add_parser("show").add_argument("id")
    update = sub.add_parser("update", help="更新元数据，保留原文件名")
    update.add_argument("id")
    for field in FIELDS:
        update.add_argument("--" + field, default=argparse.SUPPRESS)
    section = sub.add_parser("section", help="管理多级标签分区").add_subparsers(dest="op", required=True)
    section.add_parser("list")
    for verb in ("create","rename","move","delete"):
        cmd=section.add_parser(verb)
        if verb!="create":
            cmd.add_argument("id")
        if verb in ("create","rename"):
            cmd.add_argument("name")
        if verb in ("create","move"):
            cmd.add_argument("--parent",default="root",required=verb=="move")
    for category in ("tag", "group"):
        label = sub.add_parser(category).add_subparsers(dest="op", required=True)
        label.add_parser("list")
        if category=="tag":
            paint=label.add_parser("color")
            paint.add_argument("name")
            paint.add_argument("color", help="#RRGGBB 或 auto")
            move=label.add_parser("move")
            move.add_argument("names",nargs="+")
            move.add_argument("--section",dest="parent",required=True,help="分区 ID 或 root")
        for verb in ("create", "add", "remove", "rename", "delete"):
            cmd = label.add_parser(verb)
            cmd.add_argument("name")
            if verb in ("add", "remove"):
                cmd.add_argument("ids", nargs="+")
            if verb == "rename":
                cmd.add_argument("new_name")
    note = sub.add_parser("note").add_subparsers(dest="op", required=True)
    for verb in ("add", "list", "update", "delete"):
        cmd = note.add_parser(verb)
        cmd.add_argument("paper_id")
        if verb in ("update", "delete"):
            cmd.add_argument("id")
            cmd.add_argument("--version", type=int, required=True)
        if verb in ("add", "update"):
            for field in ("title", "text", "page", "figure"):
                cmd.add_argument("--" + field)
            cmd.add_argument("--image", dest="images", action="append", default=[])
            cmd.add_argument("--caption", dest="captions", action="append", default=[])
    rename = sub.add_parser("rename", help="默认预览，确认后加 --apply")
    rename.add_argument("ids", nargs="+")
    rename.add_argument("--apply", action="store_true")
    export = sub.add_parser("export", help="导出 Markdown 和相对路径图片")
    export.add_argument("ids", nargs="+")
    export.add_argument("--out", type=Path, required=True)
    sub.add_parser('backup')
    restore=sub.add_parser('restore')
    restore.add_argument('name')
    restore.add_argument('--apply',action='store_true',required=True)
    return p


def current_file(db, paper_id):
    paper = database.require_paper(db,paper_id)
    row = db.execute('SELECT path FROM files WHERE paper_id=? AND missing=0 ORDER BY path LIMIT 1',
                     (paper_id,)).fetchone()
    if not row or scanner.digest(Path(row[0]),check_pdf=True)!=paper['sha256']:
        raise ValueError('请先扫描并核实文献')
    return Path(row[0])


def extract(db,home,id,page,rect,figure,text):
    import pymupdf
    import base64
    with pymupdf.open(current_file(db,id)) as pdf:
        if not 1<=page<=len(pdf):
            raise ValueError('页码超出范围')
        clip = pymupdf.Rect(rect) & pdf[page-1].rect
        if clip.is_empty or clip.get_area()>6000000:
            raise ValueError('截图范围无效')
        image = pdf[page-1].get_pixmap(clip=clip,dpi=144).tobytes('png')
    uri='data:image/png;base64,'+base64.b64encode(image).decode()
    return notes.save_note(db,home,id,page=str(page),figure=figure,text=text,images=[uri])


def queue_additions(before, after):
    """Hand only fresh discoveries to the browser. Do not revisit old pending rows."""
    if not after.get('autoImport', {}).get('extract', True):
        return
    known = {paper['id'] for paper in before['papers']}
    paths = {f['path'].casefold() for f in before['files'] if not f['missing']}
    for file in after['files']:
        pid = file['paper_id']
        if pid in known or file['missing'] or file['path'].casefold() in paths:
            continue
        after.setdefault('importQueue', []).append(dict(
            id=pid, path=file['path'], size=file['size'], mtime=file['mtime']))
        known.add(pid)


def run(args):
    command = args.pop('command')
    path = args.pop('library')
    if command in ('init','migrate'):
        if path:
            raise ValueError('请直接提供文献根目录')
        path=args.pop('folder')
        if command=='migrate':
            return portable.migrate(path,args.get('existing_backup'))
        result=portable.initialize(path)
        if not result['created']:
            args['tag_paths']=[]
        scanned=run(dict(args,library=str(path),command='scan'))
        return dict(result,**scanned)
    if not path:
        raise ValueError('请用 --library 指定文献根目录')
    root = Path(path).expanduser().resolve(strict=True)
    if root.name=='PaperLibrary' and (root/INDEX).exists():
        root=root.parent
    root,home=portable.location(root)
    if not local(home,INDEX).is_file():
        raise ValueError('找不到 JSON 索引，请先运行 init 或 migrate')
    with lock(home), closing(sqlite3.connect(':memory:')) as db:
        data,docs=populate(db,root,home)
        if command=='backup':
            return snapshots.backup(home,data,docs)
        if command=='restore':
            return snapshots.restore(home,data,docs,args['name'])
        if command=='section' or (command=='tag' and args['op'] in ('move','color')):
            if args['op']=='list':
                return sections.listing(data)
            if command=='tag' and args['op']=='move':
                args['op']='assign'
            result=sections.change(data,**args)
            commit(home/INDEX,data,data)
            return result
        if command=='catalog' or (command in ('tag','group') and args['op']=='list'):
            result=database.catalog(db)
            mapping={(l['kind'],l['name']):l for l in data['labels']}
            for kind in ('tag','group'):
                for label in result[kind+'s']:
                    item=mapping[kind,label['name']]
                    if kind=='tag':
                        label['section']=item.get('section','')
                    label.update({k:item[k] for k in ('color','order') if k in item})
            if command!='catalog':
                return result[command+'s']
            return dict(result,sourcePrefs=data.get('sourcePrefs',[]),sections=sections.listing(data),home=str(home),revision=data['revision'])
        if command=='verify':
            for f in data['files']:
                if not f['missing'] and scanner.digest(root/f['path'])!=database.require_paper(db,f['paper_id'])['sha256']:
                    raise ValueError('文献内容发生变化 '+f['path'])
            for doc in docs.values():
                for a in doc['attachments']:
                    notes.image_path(db,home,a['id'])
            return dict(verified=True,**portable.counts(data,docs))
        if command=='metadata':
            return scanner._metadata(current_file(db,args['id']))
        if command=='search':
            section=args.pop('section',None)
            return database.search(db,section_tags=sections.tag_ids(data,section) if section else None,**args)
        if command=='show':
            item=database.show(db,**args)
            item['notes']=note_doc(db,args['id'])['notes']
            return item
        if command=='export':
            return notes.export_notes(db,home,**args)
        if command in ('note','extract'):
            pid=args['id'] if command=='extract' else args['paper_id']
            database.require_paper(db,pid)
            if command=='extract':
                result=extract(db,home,**args)
            else:
                op=args.pop('op')
                if op=='list':
                    return note_doc(db,pid)['notes']
                if op=='delete':
                    result=notes.delete_note(db,home,**args)
                else:
                    args['images']=[notes.image_uri(p) for p in args['images']]
                    result=notes.save_note(db,home,**args)
            doc=note_doc(db,pid)
            commit(local(home,'data/notes/'+pid+'.json'),doc,docs.get(pid))
            return next((n for n in doc['notes'] if n['id']==result.get('id')),result)
        result={'ok':True}
        if command=='scan':
            selected=[Path(p).resolve(strict=True) for p in args.get('tag_paths',())]
            if any(not p.is_dir() or not p.is_relative_to(root) or p.is_relative_to(home) for p in selected):
                raise ValueError('请选择文献目录内的子目录')
            result=scanner.scan(db,selected,simple=True)
            result['total']=db.execute('SELECT count(*) FROM papers').fetchone()[0]
        elif command in ('tag','group'):
            op=args.pop('op')
            database.classify(db,command,op,**args)
        elif command=='update':
            database.update(db,**args)
            db.execute('UPDATE papers SET pending=0 WHERE id=?',(args['id'],))
        elif command=='rename':
            result=rename_pdf.rename_batch(db,**args)
            if not args['apply']:
                return result
        else:
            raise ValueError('未知操作')
        changed=to_index(db,root,data)
        if command=='scan':
            queue_additions(data,changed)
            if selected:
                changed['firstImport']=False
        if changed!=data:
            commit(home/INDEX,changed,data)
        return result


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        result = run(vars(parser().parse_args()))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        raise SystemExit(1)
    if result is not None:
        print(json.dumps(result, ensure_ascii=False))
