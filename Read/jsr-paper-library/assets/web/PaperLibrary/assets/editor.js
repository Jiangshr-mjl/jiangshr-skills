(() => {
// Native rich-text controls keep selection, typing and undo inside the browser.
const path = {
  add: 'M4 12h16M12 4v16',
  export: 'M4 16v4h16v-4M12 3v12m-5-5 5 5 5-5',
  bold: 'M6 4h8a4 4 0 0 1 0 8H6zm0 8h9a4 4 0 0 1 0 8H6z',
  heading: 'M5 4v16M19 4v16M5 12h14',
  list: 'M4 6h1m-1 6h1m-1 6h1M9 6h11M9 12h11M9 18h11',
  image: 'M3 4h18v16H3zM3 17l5-5 3 3 4-5 6 7M8 8h1',
  trash: 'M3 6h18M5 6l1.5 15h11L19 6M9 6V3h6v3m-5 4v7m4-7v7',
  arrow: 'm9 6 6 6-6 6'
}
const icon = key => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path[key]}"/></svg>`
const tool = (key, label) => `<button type="button" data-ne="${key}" aria-label="${label}" title="${label}">${icon(key)}</button>`
const message = err => err.message || '请检查文献目录写入权限。'

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => resolve(img.src)
      img.onerror = () => reject(new Error('图片无法打开，请重新选择。'))
      img.src = reader.result
    }
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择。'))
    reader.readAsDataURL(file)
  })
}

function createEditor(container, { paper, api }) {
  const $ = sel => container.querySelector(sel)
  let notes = paper.notes.slice(), current, dirty = false, saving, scheduled, composing = false
  let serial = 0, pendingImages, previewTarget
  container.innerHTML = `
    <div class="ne">
      <div class="ne-actions">
        <button type="button" class="ne-add">${icon('add')}新建笔记</button>
        <button type="button" class="ne-export" title="导出本篇全部笔记和图片">${icon('export')}导出 Markdown</button>
      </div>
      <section aria-label="当前笔记" class="ne-sheet">
        <input class="ne-title" aria-label="笔记标题" placeholder="笔记标题" autocomplete="off">
        <div class="ne-source">
          <label>页码<input class="ne-page" aria-label="页码" placeholder="可选" autocomplete="off"></label>
          <label>图号<input class="ne-figure" aria-label="图号" placeholder="如 Figure 3" autocomplete="off"></label>
        </div>
        <div class="ne-tools" role="group" aria-label="笔记格式">
          ${tool('heading','小标题')}${tool('bold','加粗')}${tool('list','项目列表')}${tool('image','插入图片')}
          <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden aria-label="选择图片">
          <span role="status" class="ne-state"></span>${tool('trash','删除笔记')}
        </div>
        <div class="ne-text" contenteditable="true" role="textbox" aria-label="笔记正文" aria-multiline="true" spellcheck="false" data-placeholder="写下想法，粘贴截图或拖入图片…"></div>
        <div class="ne-alert" hidden>
          <p role="alert"></p>
          <button class="ne-retry">重试保存</button>
          <button class="ne-copy">另存为新笔记</button>
          <button class="ne-reload">放弃改动</button>
        </div>
      </section>
      <div class="ne-other"></div>
      <dialog class="ne-zoom" aria-label="查看图片和编辑图片说明">
        <img alt=""><input aria-label="图片说明" placeholder="添加图片说明">
        <div>
          <button class="ne-remove">移除图片</button>
          <button class="ne-cancel">取消</button>
          <button class="ne-done">完成</button>
        </div>
      </dialog>
    </div>`
  const title = $('.ne-title'), page = $('.ne-page'), figure = $('.ne-figure'), body = $('.ne-text')
  const state = $('.ne-state'), sheet = $('.ne-sheet'), warning = $('.ne-alert')
  const picker = $('input[type=file]'), zoom = $('.ne-zoom'), caption = $('.ne-zoom input')

  function warn(text, saveFailed = false) {
    warning.hidden = !text
    warning.querySelector('p').textContent = text
    for (const button of warning.querySelectorAll('button')) button.hidden = !saveFailed
  }
  function renderOthers() {
    const list = $('.ne-other')
    list.replaceChildren()
    $('.ne-export').disabled = !notes.length && !dirty
    for (const note of notes) {
      if (note.id === current.id) continue
      if (!list.childElementCount) {
        const heading = document.createElement('h3')
        heading.textContent = '其他笔记'
        list.append(heading)
      }
      const btn = document.createElement('button')
      btn.innerHTML = `<span><b></b><small></small></span>${icon('arrow')}`
      btn.querySelector('b').textContent = note.title || note.figure || '未命名笔记'
      btn.querySelector('small').textContent = note.plain.slice(note.title.length).trim().replace(/\s+/g,' · ') || '查看笔记'
      btn.onclick = async () => {
        if (await flush()) {
          const selected = notes.find(item => item.id === note.id)
          if (selected) load(selected, true)
        }
      }
      list.append(btn)
    }
  }
  // Decorative controls and captions live only in the editor. The note stores img + alt.
  function wrap(img) {
    const frame = document.createElement('span')
    frame.className = 'ne-shot'
    frame.contentEditable = 'false'
    frame.tabIndex = 0
    frame.setAttribute('role','button')
    frame.setAttribute('aria-label','放大图片并编辑图片说明')
    const label = document.createElement('span')
    label.textContent = img.alt || '点击放大或添加图片说明'
    img.draggable = false
    frame.append(img, label)
    return frame
  }
  function load(note, focus = false) {
    current = note || {}
    title.value = current.title || ''
    page.value = current.page || ''
    figure.value = current.figure || ''
    body.innerHTML = current.html || ''
    for (const img of body.querySelectorAll('img')) img.replaceWith(wrap(img.cloneNode()))
    state.textContent = current.id ? '已保存' : '自动保存'
    dirty = false
    warn('')
    renderOthers()
    if (focus) {
      title.focus()
      sheet.scrollIntoView({block:'nearest'})
    }
  }
  function values() {
    const clean = body.cloneNode(true)
    for (const shot of clean.querySelectorAll('.ne-shot')) {
      const img = shot.querySelector('img')
      if (img) shot.replaceWith(img)
      else shot.remove()
    }
    return { title:title.value, page:page.value, figure:figure.value, html:clean.innerHTML }
  }
  function changed() {
    serial++
    dirty = !!(current.id || title.value.trim() || page.value.trim() || figure.value.trim()
      || body.textContent.trim() || body.querySelector('img'))
    state.textContent = dirty ? '待保存' : '自动保存'
    $('.ne-export').disabled = !notes.length && !dirty
    clearTimeout(scheduled)
    if (dirty && !composing) scheduled = setTimeout(flush, 650)
  }
  async function save() {
    while (dirty) {
      const revision = serial
      const images = [...body.querySelectorAll('img')]
      state.textContent = '正在保存'
      try {
        const note = await api('note.save', {paper_id: paper.id, id:current.id,
          version:current.version, ...values()})
        // Rebind only the local data URLs. Replacing the editor HTML here would move the caret.
        const template = document.createElement('template')
        template.innerHTML = note.html
        template.content.querySelectorAll('img').forEach((img, i) => {
          if (images[i]?.src.startsWith('data:')) images[i].src = img.getAttribute('src')
        })
        current = note
        notes = [note, ...notes.filter(n => n.id !== note.id)]
        dirty = serial !== revision
        state.textContent = dirty ? '待保存' : '已自动保存'
        warn('')
        renderOthers()
      } catch (error) {
        dirty = true
        state.textContent = '未保存'
        warn(message(error), true)
        return false
      }
    }
    return true
  }
  async function flush() {
    clearTimeout(scheduled)
    if (pendingImages) await pendingImages
    if (!saving && dirty) saving = save().finally(() => { saving = null })
    return saving || true
  }
  function sync(incoming) {
    if (saving) return
    notes = incoming
    const latest = notes.find(n => n.id === current.id)
    if (!dirty && !pendingImages && !zoom.open && !composing && (
      (current.id && (!latest || latest.version > current.version)) ||
      (!current.id && notes.length && !sheet.contains(document.activeElement))
    )) load(latest || notes[0])
    else renderOthers()
  }
  for (const input of [title, page, figure, body]) {
    input.addEventListener('input', changed)
    input.addEventListener('compositionstart', () => { composing = true; clearTimeout(scheduled) })
    input.addEventListener('compositionend', () => { composing = false; changed() })
  }
  sheet.onkeydown = event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      flush()
    }
  }
  $('.ne-add').onclick = async () => {
    if (await flush()) load(null, true)
  }
  $('.ne-export').onclick = async () => {
    if (!await flush() || !notes.length) return
    try {
      state.textContent = '正在导出'
      const result = await api('export', {id:paper.id})
      state.textContent = '已导出'
      alert('已保存到 ' + result)
    } catch (err) { warn(message(err)) }
  }
  $('.ne-retry').onclick = flush
  $('.ne-copy').onclick = async () => {
    try {
      // A conflict also means the list may still have the old version of the original.
      notes = (await api('show', {id:paper.id,reload:true})).notes
      current = {}
      changed()
      await flush()
    } catch (error) { warn(message(error), true) }
  }
  $('.ne-reload').onclick = async () => {
    if (!confirm('放弃当前未保存的改动，重新读取笔记？')) return
    try {
      notes = (await api('show', {id:paper.id,reload:true})).notes
      load(notes.find(n => n.id === current.id) || notes[0])
    } catch (error) { warn(message(error), true) }
  }
  $('[data-ne=trash]').onclick = async () => {
    if (!confirm('删除当前笔记及其图片关联？原始 PDF 会保留。')) return
    if (pendingImages) await pendingImages
    clearTimeout(scheduled)
    if (saving) await saving
    try {
      if (current.id) {
        await api('note.delete', {paper_id:paper.id,id:current.id,version:current.version})
        notes = notes.filter(n => n.id !== current.id)
      }
      load(notes[0])
    } catch (error) { warn(message(error), true) }
  }
  // Image insertion remembers the selection while the OS picker or FileReader is active.
  function cursor() {
    const sel = getSelection()
    if (sel.rangeCount && body.contains(sel.anchorNode) && body.contains(sel.focusNode))
      return sel.getRangeAt(0).cloneRange()
    const end = document.createRange()
    end.selectNodeContents(body)
    end.collapse(false)
    return end
  }
  let storedRange
  function insertImages(files, range) {
    if (pendingImages) return
    const items = Array.from(files)
    if (!items.length) return
    if (items.some(f => !/^image\/(png|jpeg|webp)$/.test(f.type) || f.size > 16 * 1024 ** 2))
      return warn('请选择不超过 16 MB 的 PNG、JPEG 或 WebP 图片。')
    if (items.reduce((sum,file) => sum + file.size, 0) > 45 * 1024 ** 2)
      return warn('这批图片超过 45 MB，请分次插入。')
    pendingImages = Promise.all(items.map(readImage)).then(sources => {
      body.focus()
      if (!range || !body.contains(range.commonAncestorContainer)) range = cursor()
      range.deleteContents()
      for (const source of sources) {
        const image = document.createElement('img')
        image.src = source
        const shot = wrap(image)
        range.insertNode(shot)
        range.setStartAfter(shot)
        range.collapse(true)
      }
      if (!range.startContainer.childNodes[range.startOffset]) range.insertNode(document.createElement('br'))
      range.collapse(true)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      changed()
    }).catch(err => warn(message(err))).finally(() => { pendingImages = null })
  }
  picker.onchange = () => {
    insertImages(picker.files, storedRange)
    picker.value = ''
  }
  body.onpaste = e => {
    e.preventDefault()
    if (e.clipboardData.files.length) insertImages(e.clipboardData.files, cursor())
    else document.execCommand('insertText', false, e.clipboardData.getData('text/plain'))
  }
  sheet.ondragover = e => { e.preventDefault(); sheet.classList.add('ne-over') }
  sheet.ondragleave = e => { if (!sheet.contains(e.relatedTarget)) sheet.classList.remove('ne-over') }
  sheet.ondrop = e => {
    e.preventDefault()
    sheet.classList.remove('ne-over')
    insertImages(e.dataTransfer.files, document.caretRangeFromPoint?.(e.clientX, e.clientY))
  }
  $('.ne-tools').onmousedown = e => e.preventDefault()
  $('.ne-tools').onclick = e => {
    const action = e.target.closest('button')?.dataset.ne
    if (!action || action === 'trash') return
    body.focus()
    if (action === 'image') {
      storedRange = cursor()
      picker.click()
    } else if (action === 'heading') {
      const heading = document.queryCommandValue('formatBlock').toLowerCase() === 'h2'
      document.execCommand('formatBlock', false, heading ? 'p' : 'h2')
    } else document.execCommand(action === 'list' ? 'insertUnorderedList' : 'bold')
  }

  function preview(event) {
    const frame = event.target.closest('.ne-shot')
    if (!frame) return
    event.preventDefault()
    previewTarget = frame.querySelector('img')
    $('.ne-zoom img').src = previewTarget.src
    caption.value = previewTarget.alt
    zoom.showModal()
  }
  body.onclick = preview
  body.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') preview(e) }
  body.addEventListener('error', e => {
    if (e.target.matches('img')) {
      e.target.classList.add('ne-broken')
      const label = e.target.closest('.ne-shot')?.querySelector('span')
      if (label) label.textContent = '图片缺失，可从备份恢复'
    }
  }, true)
  $('.ne-cancel').onclick = () => zoom.close()
  $('.ne-remove').onclick = () => {
    previewTarget.closest('.ne-shot').remove()
    zoom.close()
    changed()
  }
  $('.ne-done').onclick = () => {
    previewTarget.alt = caption.value.trim()
    previewTarget.nextElementSibling.textContent = previewTarget.alt || '点击放大或添加图片说明'
    zoom.close()
    changed()
  }
  caption.onkeydown = e => { if (e.key === 'Enter') $('.ne-done').click() }
  zoom.onclose = () => { $('.ne-zoom img').removeAttribute('src') }

  const isDirty = () => !!(dirty || saving || pendingImages)
  const guard = e => { if (isDirty()) { e.preventDefault(); e.returnValue = true } }
  const background = () => { if (document.hidden) flush() }
  window.addEventListener('beforeunload', guard)
  document.addEventListener('visibilitychange', background)
  function destroy() {
    clearTimeout(scheduled)
    window.removeEventListener('beforeunload', guard)
    document.removeEventListener('visibilitychange', background)
    container.replaceChildren()
  }
  load(notes[0])
  return {flush, destroy, sync, isDirty}
}

window.createEditor = createEditor
})()
