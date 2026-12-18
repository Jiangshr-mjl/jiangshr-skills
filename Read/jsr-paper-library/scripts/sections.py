"""Tag folders use immutable IDs. Empty parent means top level."""
import re
from uuid import uuid4


def tree(data):
    items = data.get('sections', [])
    prefs=data.get('sourcePrefs',[])
    if not isinstance(prefs,list) or any(
            not isinstance(s,dict) or not isinstance(s.get('id'),str) or not s['id'] or
            not isinstance(s.get('name',''),str) or type(s.get('hidden',False)) is not bool
            for s in prefs) or len({s['id'] for s in prefs})!=len(prefs):
        raise ValueError('来源目录设置无效')
    for entry in [*items,*data['labels'],*prefs]:
        if 'order' in entry and (type(entry['order']) is not int or not 0<=entry['order']<2**53):
            raise ValueError('分类顺序无效')
        if 'color' in entry and not re.fullmatch('#[0-9a-fA-F]{6}',entry['color']):
            raise ValueError('标签颜色无效')
    by_id = {s['id']:s for s in items}
    if len(items)!=len(by_id) or any(not re.fullmatch('[a-f0-9]{32}',key) for key in by_id):
        raise ValueError('分区编号无效')
    if len({(s['parent'],s['name']) for s in items})!=len(items):
        raise ValueError('同一级已有同名分区')
    result = {}
    for item in items:
        path, ancestors, key = [], [], item['id']
        while key!='':
            if key in ancestors:
                raise ValueError('不能移入自身或自己的子分区')
            if key not in by_id or not by_id[key]['name'].strip():
                raise ValueError('上级分区不存在或分区名称为空')
            ancestors.insert(0,key)
            path.insert(0,by_id[key]['name'])
            key=by_id[key]['parent']
        result[item['id']]=dict(item,ancestors=ancestors,path=' / '.join(path))
    for label in data['labels']:
        if label.get('section') and (label['kind']!='tag' or label['section'] not in result):
            raise ValueError('标签分区无效')
    return result


def listing(data):
    nodes=tree(data)
    papers={key:set() for key in nodes}
    ancestors={l['id']:nodes[l['section']]['ancestors'] for l in data['labels'] if l.get('section')}
    for e in data['paper_labels']:
        for key in ancestors.get(e['label_id'],()):
            papers[key].add(e['paper_id'])
    return sorted((dict(s,count=len(papers[key])) for key,s in nodes.items()),key=lambda s:s['path'])


def tag_ids(data,section):
    nodes=tree(data)
    if section not in nodes:
        raise ValueError('分区不存在，请运行 section list 查看编号')
    return [l['id'] for l in data['labels'] if l.get('section') and section in nodes[l['section']]['ancestors']]


def relocate(entry,field,parent):
    if entry.get(field,'')!=parent:
        entry.pop('order',None)
    entry[field]=parent


def change(data,op,id=None,name='',parent='root',names=(),color=None):
    parent='' if parent=='root' else parent
    items=data.setdefault('sections',[])
    if op=='color':
        tag=next((l for l in data['labels'] if l['kind']=='tag' and l['name']==name),None)
        if not tag:
            raise ValueError('标签不存在')
        if color=='auto':
            tag.pop('color',None)
        else:
            tag['color']=color.lower()
        tree(data)
        return tag
    if op=='assign':
        selected=set(names)
        for label in data['labels']:
            if label['kind']=='tag' and label['name'] in selected:
                relocate(label,'section',parent)
                selected.remove(label['name'])
        if selected:
            raise ValueError('找不到标签 '+', '.join(sorted(selected)))
    elif op=='create':
        id=uuid4().hex
        items.append(dict(id=id,name=name.strip(),parent=parent))
    else:
        item=next((s for s in items if s['id']==id),None)
        if item is None:
            raise ValueError('分区不存在')
        if op=='rename':
            item['name']=name.strip()
        elif op=='move':
            relocate(item,'parent',parent)
        elif op=='delete':
            for child in items:
                if child['parent']==id:
                    relocate(child,'parent',item['parent'])
            for label in data['labels']:
                if label.get('section')==id:
                    relocate(label,'section',item['parent'])
            items.remove(item)
        else:
            raise ValueError('无效的分区操作')
    return tree(data).get(id,{'ok':True})
