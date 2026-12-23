// Lazy, file://-compatible PDF.js reader. Only new articles reach this module.
// A scan shares a worker. No canvas rendering, external fonts or PDF scripts.
window.PaperPdf = (() => {
  'use strict'
  let loading, maps, worker, port, workerUrl

  function load(name) {
    return new Promise((resolve,reject)=>{
      const script=document.createElement('script')
      script.src='./PaperLibrary/assets/libs/'+name+'.js'
      script.onload=()=>resolve()
      script.onerror=()=>reject(Error('无法加载本地 PDF.js 组件'))
      document.head.append(script)
    })
  }

  class LocalData {
    async fetch({kind,filename}) {
      if (kind==='cMapUrl') {
        await (maps ??= load('cmaps'))
        if (Object.hasOwn(window.paperCMaps,filename))
          return Uint8Array.from(atob(window.paperCMaps[filename]),c=>c.charCodeAt(0))
      }
      throw Error('此 PDF 字体未内置')
    }
  }

  function close() {
    worker?.destroy()
    port?.terminate()
    if (workerUrl) URL.revokeObjectURL(workerUrl)
    worker=port=workerUrl=null
  }

  // Preserve line and font-size clues for the article title, but not the full page.
  function textLines(items) {
    const lines=[]
    let line, total=0
    for (const item of items) {
      if (total>32000 || lines.length>=350) break
      if (!item.str?.trim()) {
        if (item.hasEOL) line=null
        continue
      }
      const [,,,,x,y]=item.transform
      const size=Math.max(1,Math.abs(item.height))
      const s=item.str.slice(0,2000)
      if (!line || Math.abs(line.y-y)>Math.max(size,line.size)*0.45 ||
          x<line.right-size || x>line.right+size*4) {
        line={text:s,size,y,right:x+item.width}
        lines.push(line)
      } else {
        const gap=x-line.right
        line.text+=(gap>size*0.1 ? ' ' : '')+s
        line.size=Math.max(size,line.size)
        line.right=x+item.width
      }
      total+=s.length
      if (item.hasEOL) line=null
    }
    return lines.map(({text,size})=>({text,size}))
  }

  async function read(buffer) {
    await (loading ??= load('pdfjs'))
    const pdf=window.pdfjsLib
    if (!worker) {
      workerUrl=URL.createObjectURL(window.paperWorkerBlob())
      port=new Worker(workerUrl)
      worker=new pdf.PDFWorker({port,verbosity:0})
    }
    const task=pdf.getDocument({
      worker,data:new Uint8Array(buffer),verbosity:0,disableWorkerRendering:true,BinaryDataFactory:LocalData,
      useWorkerFetch:false,useWasm:false,disableFontFace:true,useSystemFonts:false,
      enableXfa:false,disableAutoFetch:true
    })
    async function extract() {
      const doc=await task.promise
      if (!doc.numPages) throw Error('PDF 没有页面')
      const {info,metadata}=await doc.getMetadata()
      const page=await doc.getPage(1)
      const {items}=await page.getTextContent()
      const fields=new Map()
      for (const [k,v] of [...Object.entries(info),...(info.Custom||[]),...(metadata||[])]) {
        const first=Array.isArray(v)?v[0]:v
        if (typeof first==='string' || typeof first==='number') {
          fields.set(k.toLowerCase(),String(first).slice(0,1800))
        }
      }
      return {fields,lines:textLines(items)}
    }

    let timer, failed
    const activePort=port
    const deadline=new Promise((_,reject)=>{
      failed=()=>reject(Error('本地 PDF 解析组件启动失败'))
      activePort.addEventListener('error',failed)
      timer=setTimeout(()=>reject(Error('读取 PDF 超时')),12000)
    })
    try {
      const result=await Promise.race([extract(),deadline])
      await Promise.race([task.destroy(),deadline])
      return result
    } catch(e) {
      // A stuck or damaged document must not block the rest of the batch.
      task.destroy().catch(()=>{})
      close()
      throw e
    } finally {
      clearTimeout(timer)
      activePort.removeEventListener('error',failed)
    }
  }
  return {read,close}
})()
