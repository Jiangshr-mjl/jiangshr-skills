// Local replacement for the former request/response API. Never fetch a PDF for a list row.
window.Library = (() => {
  const D = window.Disk
  let index, notes, rows, sources, backups, pdfUrl, pdfId
  const unique = list => [...new Set(list)]
  const byTitle = (a,b) => a.localeCompare(b,'zh-CN',{numeric:true})
  const filters = {
    all:()=>true, recent:p=>{
      const age = Date.now() - p.fileModified
      return age>=0 && age<=604800000
    }, untagged:p=>!p.tags.length,
    notes:p=>p.note_count>0, images:p=>p.image_count>0, missing:p=>p.missing,
    incomplete:p=>p.pending || !p.year || !p.title || !p.author || !p.journal
  }
  let sections
  function rebuild() {
    sections = D.sections(index)
    rows = new Map(index.papers.map(p=>{
      const doc = notes.get(p.id)
      return [p.id,{...p,tags:[],groups:[],sections:[],paths:[],missing:true,path:'',
        notes:doc?.notes || [],note_count:doc?.notes.length||0,image_count:doc?.attachments.length||0}]
    }))
    const labels = new Map(index.labels.map(l=>[l.id,l]))
    for (const edge of index.paper_labels) {
      const l = labels.get(edge.label_id)
      const row = rows.get(edge.paper_id)
      row[l.kind+'s'].push(l.name)
      if (l.section) row.sections.push(...sections.get(l.section).ancestors)
    }
    const folders = new Set()
    for (const f of index.files) {
      const row = rows.get(f.paper_id)
      if (!row.path || (row.missing && !f.missing)) row.path = f.path
      if (f.missing) continue
      row.missing = false
      row.paths.push(f.path)
      // Use the most recent modification among the paper's available copies.
      if (Number.isSafeInteger(f.mtime)) row.fileModified = Math.max(row.fileModified ?? -Infinity,f.mtime)
      const names = f.path.split('/')
      names.pop()
      if (!names.length) folders.add('.')
      while (names.length) { folders.add(names.join('/')); names.pop() }
    }
    sources = [...folders].sort(byTitle)
    for (const p of rows.values()) {
      p.sections = unique(p.sections)
      for (const id of p.sections) sections.get(id).count++
      p.text = [...p.sections.map(id=>sections.get(id).path),p.title,p.author,p.doi,p.journal,p.path,...p.paths,...p.tags,...p.groups,...p.notes.map(n=>n.plain)].join('\n').toLowerCase()
    }
  }
  // Tags and folders share one sibling order. Unsorted libraries retain their original layout.
  function compareItems(a,b) {
    return (a.order ?? Infinity) - (b.order ?? Infinity) ||
      Number(a.kind==='tag') - Number(b.kind==='tag') || byTitle(a.name,b.name)
  }
  function children(folders,tags,parent) {
    return [...folders.filter(s=>s.parent===parent),
      ...tags.filter(l=>l.kind==='tag' && (l.section||'')===parent)].sort(compareItems)
  }
  function relocate(item,parent) {
    const field=item.kind==='tag'?'section':'parent'
    if ((item[field]||'')!==parent) delete item.order
    item[field]=parent
  }
  function place(data,{key,parent,anchor,after}) {
    const nodes=[...data.sections,...data.labels.filter(l=>l.kind==='tag')]
    const item=nodes.find(l=>l.id===key)
    if (!item) throw Error('项目不存在，请刷新。')
    const siblings=children(data.sections,data.labels,parent).filter(l=>l!==item)
    const at=anchor==null?siblings.length:siblings.findIndex(l=>l.id===anchor)
    if (at<0) throw Error('目标位置已变化，请刷新。')
    relocate(item,parent)
    siblings.splice(at+(after?1:0),0,item)
    siblings.forEach((l,i)=>{l.order=i})
  }
  function rootItems(data) {
    const prefs=new Map((data.sourcePrefs||[]).map(item=>[item.id,item]))
    return sources.map(id=>{
      const path=id==='.'?'根目录':id
      const {name,color,hidden,order}=prefs.get(id)||{}
      return {id,path,name:name||path,color,hidden,order,online:true}
    }).sort((a,b)=>(a.order??Infinity)-(b.order??Infinity)||byTitle(a.path,b.path))
  }
  function sourcePref(data,id) {
    data.sourcePrefs ??= []
    let item=data.sourcePrefs.find(s=>s.id===id)
    if (!item) {
      if (!sources.includes(id)) throw Error('目录已变化，请刷新。')
      item={id}
      data.sourcePrefs.push(item)
    }
    return item
  }
  function changeSource(data,{id,op,value}) {
    const item=sourcePref(data,id)
    if (op==='hide' || op==='restore') item.hidden=op==='hide'
    else if (op==='rename') {
      const name=value.trim()
      if (name) item.name=name
      else delete item.name
    } else if (op==='color') {
      if (value) item.color=value
      else delete item.color
    } else throw Error('未知来源目录操作。')
  }
  function reorder(data,{kind,key,anchor,after}) {
    let items
    if (kind==='group') items=data.labels.filter(l=>l.kind==='group').sort(compareItems)
    else if (kind==='root') items=rootItems(data)
    else throw Error('不能跨类别移动。')
    const from=items.findIndex(item=>item.id===key)
    if (from<0 || key===anchor) throw Error('请刷新后重新排序。')
    const [moved]=items.splice(from,1)
    const to=items.findIndex(item=>item.id===anchor)
    if (to<0) throw Error('目标位置已变化，请刷新。')
    items.splice(to+Number(after),0,moved)
    if (kind==='root') {
      const prefs=new Map((data.sourcePrefs||[]).map(s=>[s.id,s]))
      items.forEach(({id},order)=>prefs.set(id,{...prefs.get(id),id,order}))
      data.sourcePrefs=[...prefs.values()]
    } else items.forEach((item,order)=>{item.order=order})
  }
  function catalog() {
    const all = [...rows.values()]
    const labels = kind => index.labels.filter(l=>l.kind===kind).map(l=>({...l,section:l.section||'',
      count:all.filter(p=>p[kind+'s'].includes(l.name)).length})).sort(compareItems)
    return {home:D.root.name+'/PaperLibrary',reader:index.reader,backups,
      autoImport:AutoImport.options(index),importHistory:index.importHistory||[],
      roots:rootItems(index),
      sections:[...sections.values()].sort((a,b)=>byTitle(a.path,b.path)),
      tags:labels('tag'),groups:labels('group'),
      counts:Object.fromEntries(Object.entries(filters).map(([k,f])=>[k,all.filter(f).length])),
      years:unique(all.map(p=>p.year).filter(Boolean)).sort().reverse(),
      journals:unique(all.map(p=>p.journal).filter(Boolean)).sort(byTitle)}
  }
  function search({q,tags,groups,mode,year,journal,root,section,view,sort,offset,limit}) {
    const term = q.trim().toLowerCase()
    const result = [...rows.values()].filter(p=>filters[view](p) && (!term || p.text.includes(term)) &&
      (!section || p.sections.includes(section)) && (!year || year===p.year) && (!journal || journal===p.journal) &&
      (!tags.length || tags[mode==='all'?'every':'some'](name=>p.tags.includes(name))) &&
      (!groups.length || groups.some(name=>p.groups.includes(name))) &&
      (!root || p.paths.some(path=>root==='.'?!path.includes('/'):path.startsWith(root+'/'))))
    result.reverse().sort((a,b)=>(sort==='title'?byTitle(a.title,b.title):sort==='year'?b.year.localeCompare(a.year):0)||b.created-a.created)
    return {total:result.length,items:result.slice(offset,offset+limit)}
  }
  function changeSection(data,change) {
    const {op,id,parent='',name='',names}=change
    data.sections ??= []
    if (op==='place') return place(data,change)
    if (op==='assign') {
      const selected = new Set(names)
      if (!selected.size) throw Error('请至少选择一个标签。')
      for (const label of data.labels) {
        if (label.kind==='tag' && selected.delete(label.name)) relocate(label,parent)
      }
      if (selected.size) throw Error('标签已变化，请刷新。')
      return
    }
    if (op==='create') {
      data.sections.push({id:D.uid(),parent,name:name.trim()})
      return
    }
    const item=data.sections.find(s=>s.id===id)
    if (!item) throw Error('分区不存在，请刷新。')
    if (op==='edit') { item.name=name.trim(); relocate(item,parent) }
    else if (op==='delete') {
      for (const sub of data.sections) if (sub.parent===id) relocate(sub,item.parent)
      for (const tag of data.labels) if (tag.section===id) relocate(tag,item.parent)
      data.sections=data.sections.filter(s=>s.id!==id)
    } else throw Error('无效的分区操作。')
  }
  function classify(data,{kind,op,name,ids,new_name,section,color}) {
    if (!name || !name.trim()) throw Error('请输入名称。')
    const find = n=>data.labels.find(l=>l.kind===kind && l.name===n)
    let label = find(name)
    if (label && op==='create') throw Error('已有同名分类，请编辑现有分类。')
    if (!label && ['add','create'].includes(op)) {
      label = {id:1+data.labels.reduce((m,l)=>Math.max(m,l.id),0),kind,name}
      if (kind==='tag' && section) label.section=section
      data.labels.push(label)
    }
    if (!label) throw Error('分类不存在。')
    if (color!==undefined) {
      if (color==='') delete label.color
      else label.color=color
    }
    const related = e=>e.label_id===label.id
    if (op==='rename') {
      if (!new_name || (new_name!==name && find(new_name))) throw Error('名称为空或已有同名分类。')
      label.name=new_name
      if (kind==='tag' && section!==undefined) relocate(label,section)
    } else if (op==='delete') {
      data.labels=data.labels.filter(l=>l!==label)
      data.paper_labels=data.paper_labels.filter(e=>!related(e))
    } else if (ids) {
      const selected=new Set(ids)
      data.paper_labels=data.paper_labels.filter(e=>!(related(e) && selected.has(e.paper_id)))
      if (op==='add') for (const paper_id of selected) data.paper_labels.push({paper_id,label_id:label.id})
    }
  }
  function parse(name) {
    const stem=name.slice(0,-4)
    const m=stem.match(/^(.+?) - (\d{4}) - (.+?) - (.+?)(?: - (SI|PeerReview)(?: - (.+))?)?$/)
    const [,journal='',year='',author='',title='',kind='',label='']=m||[]
    return {journal,year,author,title,kind,label,doi:'',pending:1}
  }
  async function scan(progress,automate) {
    const data = structuredClone(index)
    const files = new Map(data.files.map(f=>[f.path,f]))
    const hashes = new Map(data.papers.map(p=>[p.sha256,p.id]))
    const priorPaths = new Set(data.files.filter(f=>!f.missing).map(f=>AutoImport.pathKey(f.path)))
    const incoming = new Map()
    const remaining = new Set(files.keys())
    const entries = [], errors = [], changed = new Set()
    let added=0, hashed=0, dirty=false
    async function walk(dir,path='') {
      for await (const [name,h] of dir.entries()) {
        if (h.kind==='directory') {
          if (name.toLowerCase()!=='paperlibrary') await walk(h,path+name+'/')
        } else if (/\.pdf$/i.test(name)) {
          entries.push([path+name,h])
          if (!(entries.length%50)) progress('发现 '+entries.length+' 份 PDF')
        }
      }
    }
    await walk(D.root)
    for (let i=0;i<entries.length;i++) {
      const [path,handle]=entries[i]
      if (i%10===0) { progress('检查 '+(i+1)+' / '+entries.length); await new Promise(resolve=>setTimeout(resolve,0)) }
      remaining.delete(path)
      try {
        const f=await handle.getFile(), old=files.get(path)
        if (old && !old.missing && old.size===f.size && old.mtime===f.lastModified) continue
        if (!(await f.slice(0,1024).text()).includes('%PDF-') || !(await f.slice(-8192).text()).includes('%%EOF'))
          throw Error('文件未写完或格式有误')
        hashed++
        const sha=await AutoImport.digest(await f.arrayBuffer())
        const check=await handle.getFile()
        if (check.size!==f.size || check.lastModified!==f.lastModified) throw Error('仍在写入')
        let id=hashes.get(sha)
        if (!id) {
          id=D.uid()
          const paper={id,sha256:sha,created:Math.floor(Date.now()/1000),...parse(f.name)}
          data.papers.push(paper)
          // Replacing the bytes of a known file is not a new download.
          if (!priorPaths.has(AutoImport.pathKey(path))) incoming.set(id,path)
          hashes.set(sha,id)
          added++
        } else if (rows.has(id)) changed.add(id)
        files.set(path,{paper_id:id,path,size:f.size,mtime:f.lastModified,missing:0})
        dirty=true
      } catch(e) { errors.push(path+' · '+e.message) }
    }
    for (const path of remaining) {
      const f=files.get(path)
      if (!f.missing) { f.missing=1; dirty=true }
    }
    const before = rows
    // CLI init/scan may have indexed a new paper before its first browser launch.
    // Consume only explicit, unedited additions. Never infer work from pending=1.
    if (data.importQueue) {
      for (const item of data.importQueue) {
        const file=files.get(item.path)
        if (file && !file.missing && file.paper_id===item.id &&
            file.size===item.size && file.mtime===item.mtime) incoming.set(item.id,item.path)
      }
      delete data.importQueue
      dirty=true
    }
    let jobs=[]
    data.files=[...files.values()]
    if (AutoImport.recover(data)) dirty=true
    if (dirty) {
      if (automate && incoming.size) {
        const handled=new Set(data.importHistory?.map(item=>item.id))
        const handles=new Map(entries)
        const candidates=[]
        for (const paper of data.papers) {
          const path=incoming.get(paper.id)
          if (path && paper.pending && !handled.has(paper.id) && handles.has(path))
            candidates.push({paper,file:files.get(path),handle:handles.get(path)})
        }
        jobs=await AutoImport.prepare(data,candidates,entries,progress)
      }
      if (jobs.some(job=>job.entry.state==='planned')) progress('正在核对文件并重命名')
      await AutoImport.apply(data,index,jobs)
      index=data
      rebuild()
    }
    const missing=[...before.values()].filter(p=>!p.missing && rows.get(p.id).missing).length
    return {added,changed:changed.size,missing,errors,hashed,processed:jobs.length,
      renamed:jobs.filter(j=>j.entry.state==='renamed').length,review:jobs.filter(j=>j.entry.state==='review').length}
  }
  async function reload(progress,automate=true) {
    progress('正在读取本地数据')
    const state=await D.load()
    index=state.index
    notes=state.notes
    backups=await D.backups()
    rebuild()
    return scan(progress,automate)
  }
  async function saveIndex(data) {
    D.sections(data)
    const prior=index
    await D.lock(()=>D.commit(D.indexPath,data,prior))
    index=data
    rebuild()
  }
  // All HTML, including migrated content, passes through the same allowlist before insertion.
  function clean(html,id,allowNew=false) {
    const t=document.createElement('template')
    t.innerHTML=html
    const safe=document.createElement('template')
    const tags=['P','DIV','H2','B','STRONG','I','EM','UL','OL','LI','BR']
    function copy(from,to,depth) {
      if (depth>64) throw Error('笔记嵌套过深')
      for (const node of from.childNodes) {
        if (node.nodeType===3) { to.append(node.textContent); continue }
        if (node.nodeType!==1) continue
        if (node.tagName==='IMG') {
          const src=node.getAttribute('src')||''
          if (!(allowNew && /^data:image\/(png|jpeg|webp);base64,/.test(src)) &&
              !new RegExp('^PaperLibrary/attachments/'+id+'/[a-f0-9]{32}\\.(png|jpg|webp)$').test(src))
            throw Error('笔记图片路径无效')
          const img=safe.ownerDocument.createElement('img')
          img.setAttribute('src',src)
          img.alt=node.getAttribute('alt')||''
          to.append(img)
        } else if (tags.includes(node.tagName)) {
          const el=document.createElement(node.tagName.toLowerCase())
          to.append(el)
          copy(node,el,depth+1)
        } else copy(node,to,depth+1)
      }
    }
    copy(t.content,safe.content,0)
    return safe
  }
  async function noteChange(p,remove) {
    const pid=p.paper_id
    return D.lock(async()=>{
      const path=D.notePath(pid), prior=await D.json(path,true)
      const latest=await D.json(D.indexPath)
      if (latest.id!==index.id || !latest.papers.some(row=>row.id===pid)) throw Error(D.conflict)
      const doc=structuredClone(prior || {paper_id:pid,notes:[],attachments:[]})
      const old=doc.notes.find(n=>n.id===p.id)
      if (p.id && (!old || old.version!==p.version ||
          old.updated!==notes.get(pid)?.notes.find(n=>n.id===p.id)?.updated)) throw Error(D.conflict)
      const id=p.id || D.uid()
      doc.notes=doc.notes.filter(n=>n.id!==id)
      doc.attachments=doc.attachments.filter(a=>a.note_id!==id)
      let note
      if (!remove) {
        const template=clean(p.html,pid,true), captions=[]
        for (const img of template.content.querySelectorAll('img')) {
          let src=img.getAttribute('src')
          let item=prior?.attachments.find(a=>'PaperLibrary/'+a.path===src)
          if (!item || item.note_id!==id) {
            let blob,ext
            if (src.startsWith('data:')) {
              const [header,body]=src.split(',')
              ext=header.split(/[\/;]/)[1].replace('jpeg','jpg')
              const raw=atob(body)
              if (raw.length>16*1024**2) throw Error('图片超过 16 MB')
              blob=new Blob([Uint8Array.from(raw,x=>x.charCodeAt(0))])
            } else {
              blob=await D.read(src.slice('PaperLibrary/'.length))
              ext=src.split('.').pop()
            }
            const key=D.uid()
            item={id:key,note_id:id,paper_id:pid,path:'attachments/'+pid+'/'+key+'.'+ext}
            await D.write(item.path,blob)
            img.setAttribute('src','PaperLibrary/'+item.path)
          }
          if (!doc.attachments.some(a=>a.id===item.id)) doc.attachments.push(item)
          captions.push(img.alt)
        }
        const plain=[p.title,p.page,p.figure,template.content.textContent,...captions].join('\n').trim()
        if (!plain && !captions.length) throw Error('请写入内容或删除空笔记。')
        note={...p,id,version:(old?.version||0)+1,html:template.innerHTML,plain,updated:new Date().toISOString()}
        doc.notes.unshift(note)
      }
      await D.commit(path,doc,prior)
      notes.set(pid,doc)
      rebuild()
      return note
    })
  }
  async function exportNotes(p) {
    const folder='exports/'+p.id+'-'+Date.now()
    const escape=text=>text.replace(/[\\*_<>[\]\x60#]/g,'\\$&')
    function md(node) {
      if (node.nodeType===3) return escape(node.textContent)
      if (node.tagName==='IMG') return '\n\n!['+escape(node.alt)+'](images/'+node.getAttribute('src').split('/').pop()+')\n\n'
      const children=[...node.childNodes].map(md).join('')
      switch(node.tagName) {
        case 'B':case 'STRONG':return '**'+children+'**'
        case 'EM':case 'I':return '*'+children+'*'
        case 'H2':return '\n### '+children+'\n'
        case 'LI':return '- '+children+'\n'
        case 'BR':return '  \n'
        default:return children+'\n\n'
      }
    }
    const blocks=['# '+escape(p.title||p.path)]
    for (const n of p.notes) {
      blocks.push('## '+escape(n.title||'未命名笔记'),escape([n.page?'第 '+n.page+' 页':'',n.figure].filter(Boolean).join(' · ')),
        md(clean(n.html,p.id).content))
    }
    for (const img of notes.get(p.id).attachments)
      await D.write(folder+'/images/'+img.path.split('/').pop(),await D.read(img.path))
    await D.write(folder+'/notes.md',blocks.join('\n\n'))
    return 'PaperLibrary/'+folder
  }
  function release() {
    if (pdfUrl) URL.revokeObjectURL(pdfUrl)
    pdfUrl=pdfId=null
  }
  async function pdf(p,external=false) {
    if (!external && pdfId===p.id) return pdfUrl
    const file=await D.read(p.path,D.root)
    const meta=index.files.find(f=>f.path===p.path)
    if (file.size!==meta.size || file.lastModified!==meta.mtime) throw Error('PDF 已变化，请刷新后重新打开。')
    const url=URL.createObjectURL(file.slice(0,file.size,'application/pdf'))
    if (external) {
      const link=document.createElement('a')
      link.href=url
      link.target='_blank'
      link.rel='noopener'
      link.click()
      setTimeout(()=>URL.revokeObjectURL(url),120000)
    } else {
      release()
      pdfId=p.id
      pdfUrl=url
      return url
    }
  }
  async function api(action,p={}) {
    if (action==='catalog') return catalog()
    if (action==='search') return search(p)
    if (action==='assignPapers') {
      const {kind,name,ids}=p
      if (!['tag','group'].includes(kind) || !index.labels.some(l=>l.kind===kind && l.name===name))
        throw Error('分类已变化，请刷新。')
      const pending=unique(ids).filter(id=>{
        const paper=rows.get(id)
        if (!paper) throw Error('所选文献已变化，请刷新。')
        return !paper[kind+'s'].includes(name)
      })
      if (pending.length) await api('classify',{op:'add',kind,name,ids:pending})
      return pending.length
    }
    if (action==='show') {
      if (p.reload) {
        const fresh=await D.json(D.notePath(p.id),true)
        if (fresh) notes.set(p.id,fresh)
        else notes.delete(p.id)
        rebuild()
      }
      const row=rows.get(p.id)
      return {...row,notes:row.notes.map(n=>({...n,html:clean(n.html,row.id).innerHTML}))}
    }
    if (action==='note.save' || action==='note.delete') return noteChange(p,action==='note.delete')
    if (action==='open') return pdf(rows.get(p.id),true)
    if (action==='export') return exportNotes(rows.get(p.id))
    if (action==='backup' || action==='restore') {
      const result=await D.lock(async()=>{
        const now=await D.load()
        if (action==='backup') return {name:await D.saveCopy(now)}
        if (index.revision!==now.index.revision || notes.size!==now.notes.size ||
            [...notes].some(([id,doc])=>doc.revision!==now.notes.get(id)?.revision)) throw Error(D.conflict)
        await D.restore(now,p.name)
      })
      if (action==='restore') await reload(()=>{},false)
      else backups=await D.backups()
      return result
    }
    const data=structuredClone(index)
    switch(action) {
      case 'undoImport': {
        const failure=await AutoImport.undo(data,index,p.id)
        index=data
        rebuild()
        if (failure) throw failure
        return
      }
      case 'section': changeSection(data,p); break
      case 'source': changeSource(data,p); break
      case 'reorder': reorder(data,p); break
      case 'settings':
        data.reader=p.reader
        if (p.autoImport) data.autoImport=AutoImport.options(p)
        break
      case 'update': Object.assign(data.papers.find(row=>row.id===p.id),p,{pending:0}); break
      case 'classify': for (const op of p.changes||[p]) classify(data,{...p,...op}); break
      case 'folders':
        for (const path of p.paths) {
          const ids=data.files.filter(f=>!f.missing && f.path.startsWith(path+'/')).map(f=>f.paper_id)
          classify(data,{kind:'tag',op:'add',name:path.split('/').pop(),ids})
        }
        data.firstImport=false
        break
      default: throw Error('未知操作')
    }
    await saveIndex(data)
  }
  return {api,pdf,release,reload,children,get first(){return index.firstImport && sources.some(s=>s!=='.')}}
})()
