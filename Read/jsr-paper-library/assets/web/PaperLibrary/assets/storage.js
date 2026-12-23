// Classic scripts work directly under file://. Only handles are cached by the browser.
window.Disk = (() => {
  const uid = () => crypto.randomUUID().replaceAll('-', '')
  const format = 'jsr-paper-library-v2'
  const indexPath = 'data/library.json'
  const notePath = id => 'data/notes/' + id + '.json'
  const conflict = '文件已被其他页面或 Agent 修改。请先保留草稿，再刷新页面或另存为新笔记。'
  const permissions = {mode:'readwrite'}
  const key = location.pathname
  const expected = document.querySelector('meta[name=library-id]').content
  let root, home, cached
  const request = req => new Promise((resolve,reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  async function cache(handle) {
    try {
      const req = indexedDB.open('paper-library-v2',1)
      req.onupgradeneeded = () => req.result.createObjectStore('directories')
      const db = await request(req)
      try {
        const store = db.transaction('directories',handle ? 'readwrite' : 'readonly').objectStore('directories')
        return await request(handle ? store.put(handle,key) : store.get(key))
      } finally { db.close() }
    } catch { /* Site data can be disabled or cleared. */ }
  }
  function parts(path) {
    const list = path.split('/')
    if (list.some(n => !n || n === '.' || n === '..' || /[\\:\0]/.test(n))) throw Error('相对路径无效')
    return list
  }
  async function directory(path, create=false, base=home) {
    for (const n of parts(path)) base = await base.getDirectoryHandle(n,{create})
    return base
  }
  async function file(path, create=false, base=home) {
    const list = parts(path), name = list.pop()
    return (list.length ? await directory(list.join('/'),create,base) : base).getFileHandle(name,{create})
  }
  async function read(path,base=home) { return (await file(path,false,base)).getFile() }
  function pdfFile(path) {
    if (!/\.pdf$/i.test(path) || parts(path)[0].toLowerCase()==='paperlibrary')
      throw Error('文献路径无效')
    return file(path,false,root)
  }
  async function json(path,optional=false,base=home) {
    try {
      const f = await read(path,base)
      if (!f.size && optional && path.startsWith('data/notes/')) return null
      const obj = JSON.parse(await f.text())
      if (!obj?.revision) throw Error('文件缺少版本号 ' + path)
      return obj
    } catch (e) {
      if (optional && e.name === 'NotFoundError') return null
      if (e instanceof SyntaxError) throw Error(path + ' 格式损坏，已停止写入，请检查备份。')
      throw e
    }
  }
  async function write(path,data) {
    const handle = await file(path,true)
    const stream = await handle.createWritable()
    try {
      await stream.write(data)
      await stream.close()
    } catch(e) {
      await stream.abort().catch(()=>{})
      throw Error('未能写入 ' + path + '，请检查权限和剩余空间。' + e.message)
    }
  }
  // Both writers create a unique ticket before inspecting competitors. No stale lock stealing.
  async function lock(task) {
    const dir = await directory('data/locks',true)
    const ticket = uid()+'.json'
    await dir.getFileHandle(ticket,{create:true})
    try {
      for await (const name of dir.keys()) {
        if (name !== ticket && /^[a-f0-9]{32}\.json$/.test(name))
          throw Error('文献库正在写入，请稍后重试。若曾异常退出，请检查 data/locks。')
      }
      return await task()
    } finally { await dir.removeEntry(ticket) }
  }
  async function commit(path,value,prior) {
    const before = await json(path,!prior)
    if ((before?.revision || null) !== (prior?.revision || null)) throw Error(conflict)
    value.revision = uid()
    await write(path,JSON.stringify(value))
  }
  async function choose(mode) {
    if (!window.showDirectoryPicker || !crypto.subtle)
      throw Error('请使用支持目录读写的桌面版 Edge 或 Chrome 打开本机 HTML。')
    if (mode === 'auto') cached = await cache()
    let handle = cached
    if (mode === 'pick') handle = await showDirectoryPicker({...permissions,id:'papers'})
    if (!handle) return false
    if (await handle.queryPermission(permissions) !== 'granted') {
      if (mode === 'auto') return false
      if (await handle.requestPermission(permissions) !== 'granted') throw Error('请授予此文件夹读写权限。')
    }
    const name = decodeURIComponent(key.split('/').at(-1))
    if (decodeURIComponent(key.split('/').at(-2)).toLowerCase() !== handle.name.toLowerCase())
      throw Error('请选择当前 HTML 所在的目录。移动文献后请从新位置打开页面。')
    const html = await (await read(name,handle)).text()
    if (!html.includes('name="library-id" content="'+expected+'"')) throw Error('请选择包含当前 HTML 的文献根目录。')
    const folder = await handle.getDirectoryHandle('PaperLibrary')
    let data = await json(indexPath,true,folder)
    if (data && (data.format !== format || (expected !== '__LIBRARY_ID__' && data.id !== expected)))
      throw Error('目录与当前文献库不匹配，请打开对应目录中的 HTML。')
    if (!data) {
      if (expected !== '__LIBRARY_ID__') throw Error('索引缺失，请从备份恢复，未创建空库。')
      try {
        await folder.getFileHandle('library.db')
        throw Error('发现旧版数据库，请先由 Agent 完成备份和迁移。')
      } catch(e) { if (e.name !== 'NotFoundError') throw e }
    }
    root = cached = handle
    home = folder
    await cache(root)
    for (const path of ['data/notes','attachments','backups']) await directory(path,true)
    if (!data) {
      data = {format,id:uid(),reader:'split',firstImport:true,papers:[],files:[],labels:[],paper_labels:[]}
      await lock(()=>commit(indexPath,data,null))
    }
    return true
  }
  // Parent IDs stay stable across renames. Reject malformed trees before a write or restore.
  function sections(data) {
    const map = new Map()
    const siblings = new Map()
    for (const {id,name,parent,order} of data.sections || []) {
      if (!/^[a-f0-9]{32}$/.test(id) || map.has(id) || typeof name!=='string' || !name.trim())
        throw Error('分区编号或名称无效。')
      if (!siblings.has(parent)) siblings.set(parent,new Set())
      if (siblings.get(parent).has(name)) throw Error('同一级已有此名称的分区。')
      siblings.get(parent).add(name)
      if (order!==undefined && (!Number.isSafeInteger(order) || order<0)) throw Error('分区顺序无效。')
      map.set(id,{id,name,parent,order,ancestors:[],count:0})
    }
    for (const item of map.values()) {
      const names = []
      for (let id=item.id;id!=='';id=map.get(id).parent) {
        if (!map.has(id)) throw Error('找不到上级分区。')
        if (item.ancestors.includes(id)) throw Error('不能移入自身或自己的子分区。')
        item.ancestors.unshift(id)
        names.unshift(map.get(id).name)
      }
      item.path = names.join(' / ')
    }
    const prefs=data.sourcePrefs ?? []
    if (!Array.isArray(prefs)) throw Error('来源目录设置无效。')
    const ids=new Set()
    for (const pref of prefs) {
      if (typeof pref.id!=='string' || !pref.id || ids.has(pref.id) ||
          (pref.name!==undefined && typeof pref.name!=='string') ||
          (pref.hidden!==undefined && typeof pref.hidden!=='boolean')) throw Error('来源目录设置无效。')
      ids.add(pref.id)
    }
    for (const item of [...data.labels,...prefs]) {
      if (item.color!==undefined && (typeof item.color!=='string' || !/^#[0-9a-f]{6}$/i.test(item.color))) throw Error('分类颜色无效。')
      if (item.order!==undefined && (!Number.isSafeInteger(item.order) || item.order<0)) throw Error('分类顺序无效。')
    }
    for (const l of data.labels) {
      if (l.section && (l.kind!=='tag' || !map.has(l.section))) throw Error('标签指向不存在的分区。')
    }
    return map
  }
  async function load(prefix='') {
    const index = await json(prefix+indexPath)
    if (index.format !== format || (expected !== '__LIBRARY_ID__' && index.id !== expected)) throw Error('文献库格式或编号不匹配')
    sections(index)
    const ids = new Set(index.papers.map(p=>p.id))
    if (ids.size !== index.papers.length || [...ids].some(id=>!/^[a-zA-Z0-9_-]+$/.test(id))) throw Error('文献 ID 无效')
    for (const f of index.files) {
      if (!ids.has(f.paper_id) || !/\.pdf$/i.test(f.path) || parts(f.path)[0].toLowerCase()==='paperlibrary') throw Error('文献路径无效')
    }
    const notes = new Map()
    for await (const entry of (await directory(prefix+'data/notes')).values()) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
      const id = entry.name.slice(0,-5)
      const doc = await json(prefix+notePath(id))
      if (doc.paper_id !== id || (!ids.has(id) && doc.notes.length)) throw Error('笔记与文献不匹配 ' + id)
      for (const img of doc.attachments) {
        if (img.paper_id !== id || !doc.notes.some(n=>n.id === img.note_id) ||
            !/^[a-f0-9]{32}$/.test(img.id) || !['png','jpg','webp'].some(ext=>img.path==='attachments/'+id+'/'+img.id+'.'+ext))
          throw Error('笔记图片关联错误')
      }
      notes.set(id,doc)
    }
    return {index,notes}
  }
  async function backups() {
    const names = []
    for await (const item of (await directory('backups')).values()) {
      if (item.kind === 'directory' && /^copy-[\dT_-]+$/.test(item.name) &&
          await json('backups/'+item.name+'/'+indexPath,true)) names.push(item.name)
    }
    return names.sort().reverse()
  }
  async function saveCopy({index,notes},fallback='') {
    const name = 'copy-'+new Date().toISOString().replace(/[.:Z]/g,'-')+crypto.getRandomValues(new Uint32Array(1))[0]
    const prefix = 'backups/'+name+'/'
    await directory(prefix+'data/notes',true)
    for (const [id,doc] of notes) {
      for (const img of doc.attachments) {
        let blob
        try { blob=await read(img.path) }
        catch (e) {
          if (!fallback || e.name!=='NotFoundError') throw Error('无法备份缺失的图片 '+img.path)
          blob=await read(fallback+img.path)
        }
        await write(prefix+img.path,blob)
      }
      await write(prefix+notePath(id),JSON.stringify(doc))
    }
    await write(prefix+indexPath,JSON.stringify(index))
    return name
  }
  async function restore(previous,name) {
    if (!(await backups()).includes(name)) throw Error('备份不存在')
    const prefix = 'backups/'+name+'/'
    const next = await load(prefix)
    if (next.index.id !== previous.index.id) throw Error('备份来自其他文献库')
    // A restore is not an import or permission to start online lookups.
    next.index.autoImport=AutoImport.options(previous.index)
    delete next.index.importQueue
    for (const doc of next.notes.values()) for (const img of doc.attachments) await read(prefix+img.path)
    await saveCopy(previous,prefix)
    for (const doc of next.notes.values()) for (const img of doc.attachments) await write(img.path,await read(prefix+img.path))
    const changed = []
    try {
      for (const id of new Set([...previous.notes.keys(),...next.notes.keys()])) {
        const before = previous.notes.get(id)
        const after = next.notes.get(id) || {paper_id:id,notes:[],attachments:[]}
        for (const n of after.notes) n.version = Math.max(n.version,before?.notes.find(v=>v.id===n.id)?.version||0)+1
        await commit(notePath(id),after,before)
        changed.push([id,before,after])
      }
      await commit(indexPath,next.index,previous.index)
    } catch (e) {
      for (const [id,before,after] of changed.reverse())
        await commit(notePath(id),before || {paper_id:id,notes:[],attachments:[]},after)
      throw e
    }
  }
  return {uid,choose,sections,load,commit,json,read,write,lock,notePath,indexPath,conflict,backups,saveCopy,restore,pdfFile,
    get root(){return root},get cached(){return cached}}
})()
