// Only the scanner can create work. A pending paper, a changed filename or an old
// history entry never triggers extraction on its own. No copy-and-delete fallback.
globalThis.AutoImport = (() => {
  'use strict'
  const D=globalThis.Disk
  const options=data=>({
    extract:data.autoImport?.extract!==false,
    rename:data.autoImport?.rename!==false,
    crossref:data.autoImport?.crossref===true
  })
  const pathKey=s=>s.normalize('NFC').toLowerCase()
  const folder=path=>path.slice(0,path.lastIndexOf('/')+1)
  const basename=path=>path.slice(path.lastIndexOf('/')+1)
  const stamp=(file,record)=>file.size===record.size && file.lastModified===record.mtime
  const digest=async buffer=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),
    b=>b.toString(16).padStart(2,'0')).join('')
  const forbidden='<>:"/\\|?*'
  function clean(value) {
    return String(value||'').normalize('NFC').replace(/[<>:"/\\|?*]/g,c=>'＜＞：＂／＼｜？＊'[forbidden.indexOf(c)])
      .replace(/[\x00-\x1f]/g,' ').replace(/\s+/g,' ').replace(/^[ .]+|[ .]+$/g,'')
  }

  // Same UTF-16 budget, illegal-character substitutions and suffixes as rename_pdf.py.
  async function stem(p,path) {
    const [journal,year,author,title]=[p.journal,p.year,p.author,p.title].map(clean)
    if (!(journal && author && title && /^\d{4}$/.test(year))) throw Error('书目信息尚不完整')
    if (p.kind && (!['SI','PeerReview'].includes(p.kind) || !clean(p.label))) throw Error('请核对附件类型和标识')
    const prefix=journal+' - '+year+' - '+author+' - '
    const suffix=p.kind?' - '+p.kind+' - '+clean(p.label):''
    const here=decodeURIComponent(location.pathname).replace(/^\/(?=[a-z]:\/)/i,'')
    const parentLength=(location.host?'//'+location.host:'').length+folder(here).length+folder(path).length
    const budget=Math.min(220,240-parentLength)-prefix.length-suffix.length-9
    if (budget<24) throw Error('目录或附件标识过长，请核对文件名')
    let short=title
    if (title.length>budget) {
      const hash=await digest(new TextEncoder().encode(p.title))
      short=title.slice(0,budget-11).replace(/[\uD800-\uDBFF]$/,'').trimEnd()+'~'+hash.slice(0,10)
    }
    return prefix+short+suffix
  }

  async function plan(job,occupied) {
    const {entry,paper}=job
    const base=folder(entry.from)+await stem(paper,entry.from)
    for (let i=1;i<=999;i++) {
      const path=base+(i===1?'':' ('+i+')')+'.pdf'
      const key=pathKey(path)
      if (key===pathKey(entry.from)) {
        entry.state='current'
        return
      }
      if (!occupied.has(key)) {
        entry.to=path
        entry.state='planned'
        occupied.set(key,paper.id)
        return
      }
      if (occupied.get(key)===paper.id) {
        entry.state='duplicate'
        entry.message='同名文件内容相同，已保留两个副本'
        return
      }
    }
    throw Error('同名文件过多，已保留原名')
  }

  function review(entry,paper,reason) {
    entry.state='review'
    entry.message=reason
    paper.pending=1
  }

  async function prepare(data,candidates,entries,progress) {
    const config=options(data)
    const jobs=[]
    if (!config.extract || !candidates.length) return jobs
    const lookup=Bibliography.client()
    const occupied=new Map(entries.map(([path])=>[pathKey(path),null]))
    for (const f of data.files) if (!f.missing) occupied.set(pathKey(f.path),f.paper_id)
    data.importHistory??=[]
    try {
      for (const {paper,file,handle} of candidates) {
        progress('提取书目信息 '+(jobs.length+1)+' / '+candidates.length)
        const entry={id:paper.id,at:Date.now(),from:file.path,source:'本地 PDF',state:'metadata'}
        const job={paper,file,entry}
        jobs.push(job)
        data.importHistory.push(entry)
        try {
          const pdf=await handle.getFile()
          if (!stamp(pdf,file)) throw Error('文件已变化，请刷新')
          if (pdf.size<100) throw Error('PDF 不完整或无法解析')
          const buffer=await pdf.arrayBuffer()
          if (await digest(buffer)!==paper.sha256) throw Error('文件内容发生变化')
          const parsed=await PaperPdf.read(buffer)
          let result=Bibliography.local(parsed,pdf.name,paper)
          if (config.crossref && result.found.doi && !result.issues.length) {
            progress('核实 DOI '+jobs.length+' / '+candidates.length)
            result=await lookup(result)
          }
          if (!stamp(await handle.getFile(),file)) throw Error('文件已变化，请刷新')
          entry.source=result.source
          if (result.notice) entry.notice=result.notice
          Object.assign(paper,result.found)
          const missing=['journal','year','author','title'].some(k=>!paper[k])
          if (result.issues.length || missing || !result.verified) {
            review(entry,paper,result.issues.join('、') ||
              (missing?'书目信息不完整':'无法从首页确认题目和第一作者'))
            continue
          }
          paper.pending=0
          if (config.rename) await plan(job,occupied)
        } catch(e) {
          const reason=e.name==='PasswordException'?'PDF 已加密':
            e.name==='InvalidPDFException'?'PDF 损坏或无法解析':String(e.message||'提取失败').slice(0,160)
          review(entry,paper,reason)
        }
      }
    } finally { PaperPdf.close() }
    return jobs
  }

  async function checkSource(paper,file,from,to) {
    if (!file || file.missing || file.paper_id!==paper?.id || file.path!==from ||
        !/\.pdf$/i.test(from) || !/\.pdf$/i.test(to) || /^paperlibrary\//i.test(from) ||
        folder(from)!==folder(to) || pathKey(from)===pathKey(to)) throw Error('原文件已移动或路径不匹配')
    const handle=await D.pdfFile(from)
    if (typeof handle.move!=='function') throw Error('浏览器无法原地改名，已保留文件')
    const current=await handle.getFile()
    if (!stamp(current,file) || await digest(await current.arrayBuffer())!==paper.sha256)
      throw Error('文件内容或修改时间已变化，请刷新')
    return handle
  }
  async function move(job,undo=false) {
    const {paper,file,entry}=job
    const [from,to]=undo?[entry.to,entry.from]:[entry.from,entry.to]
    const handle=await checkSource(paper,file,from,to)
    // Recheck the actual directory immediately before move(). It may have changed
    // since the scan, and some browsers replace an existing destination.
    try {
      await D.pdfFile(to)
      throw Error('目标文件名已被占用，不会覆盖')
    } catch(e) { if (e.name!=='NotFoundError') throw e }
    await handle.move(basename(to))
    file.path=to
    entry.state=undo?'undone':'renamed'
    if (undo) entry.undoneAt=Date.now()
    // Chromium can change lastModified on a successful local move. Use the actual
    // post-move stamp, otherwise the new path looks different on the next refresh.
    try {
      const moved=await (await D.pdfFile(to)).getFile()
      if (moved.size!==file.size || await digest(await moved.arrayBuffer())!==paper.sha256)
        throw Error('PDF 内容发生变化')
      if (moved.lastModified!==file.mtime) {
        entry.originalMtime??=file.mtime
        file.mtime=moved.lastModified
      }
    } catch {
      entry.message='文件已移动，未能核对内容，请刷新检查'
      paper.pending=1
    }
  }

  // Write the original path and proposed move under the shared revision lock first.
  // If the tab closes between writes the next scan reconciles by SHA, never replays.
  async function apply(data,prior,jobs,undo=false) {
    const plans=jobs.filter(j=>j.entry.state==='planned' || undo)
    if (!plans.length) return D.lock(()=>D.commit(D.indexPath,data,prior))
    return D.lock(async()=>{
      await D.commit(D.indexPath,data,prior)
      const staged={revision:data.revision}
      let failure
      for (const job of plans) {
        try {
          await move(job,undo)
        } catch(e) {
          const message=e.name==='NotAllowedError'?'缺少改名权限，请检查目录授权':e.message
          if (undo) {
            job.entry.state='renamed'
            failure=Error('未撤销。'+message)
          } else review(job.entry,job.paper,'未改名。'+message)
        }
      }
      const active=new Set(data.files.filter(f=>!f.missing).map(f=>f.path))
      data.files=data.files.filter(f=>!f.missing || !active.has(f.path))
      try {
        await D.commit(D.indexPath,data,staged)
      } catch(e) {
        throw Error('未能保存最终文件位置。请刷新，文献库将按文件内容重新关联。'+e.message)
      }
      return failure
    })
  }

  function recover(data) {
    let dirty=false
    for (const entry of data.importHistory||[]) {
      if (!['planned','undoing'].includes(entry.state)) continue
      const present=path=>data.files.some(f=>!f.missing && f.paper_id===entry.id && f.path===path)
      const atTarget=present(entry.to), atSource=present(entry.from)
      if (atTarget && !atSource) entry.state='renamed'
      else if (atSource && !atTarget && entry.state==='undoing') entry.state='undone'
      else {
        const paper=data.papers.find(p=>p.id===entry.id)
        if (paper) review(entry,paper,'上次操作中断，请核对文件位置')
      }
      dirty=true
    }
    return dirty
  }

  async function undo(data,prior,id) {
    const entry=data.importHistory?.find(item=>item.id===id && item.state==='renamed')
    if (!entry) throw Error('没有可撤销的改名记录')
    const paper=data.papers.find(p=>p.id===id)
    const file=data.files.find(f=>f.path===entry.to && f.paper_id===id && !f.missing)
    if (!file || !paper) throw Error('文献已移动，请先核对文件位置')
    entry.state='undoing'
    return apply(data,prior,[{entry,paper,file}],true)
  }
  return {options,digest,prepare,apply,recover,undo,pathKey,stem}
})()
