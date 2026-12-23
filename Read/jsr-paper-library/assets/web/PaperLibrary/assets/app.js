'use strict'
const api = Library.api

const $ = id => document.getElementById(id)
const dialog = $('dialog')
const views = {
  all: '全部文献', recent: '最近 7 天', untagged: '未分类', notes: '有笔记',
  incomplete: '待整理', missing: '文件缺失'
}
const kinds = {tag: '主题标签', group: '课题组'}
const selected = new Set()
const collapsed = new Set()
const freshQuery = () => ({
  q: '', tags: [], groups: [], mode: 'any', year: '', journal: '', root: '', section: '',
  view: 'all', sort: 'recent', offset: 0, limit: 50
})
let params = freshQuery()
let catalog, paper, editor, feedbackTimer, searchTimer
let items = []
let systemMode = false, scanning = false, searching = 0
let modalAction, modalRevision = 0

const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const icon = id => `<svg class="ico" aria-hidden="true"><use href="#${id}"/></svg>`
const button = (action, text, glyph, value = '', cls = 'btn') =>
  `<button type="button" class="${cls}" data-act="${action}" data-value="${esc(value)}"
    title="${esc(text)}" aria-label="${esc(text)}">${glyph ? icon(glyph) : ''}${cls.includes('icon-btn') ? '' : `<span>${esc(text)}</span>`}</button>`
const basename = path => path.split(/[\\/]/).filter(Boolean).pop() || path
const options = (values, value, first) => [`<option value="">${first}</option>`,
  ...values.map(v => `<option ${String(v) === value ? 'selected' : ''}>${esc(v)}</option>`)].join('')
const titleOf = p => p.title || basename(p.path || '') || '未命名文献'
const meta = p => [p.author, p.journal, p.year, p.kind, p.label].filter(Boolean).map(esc).join(' · ')
const emptyState = (glyph, title, description, action = '') => `
  <div class="empty">${icon(glyph)}<h2>${esc(title)}</h2>
  <p>${esc(description)}</p>${action}</div>`

function notify(message, error = false) {
  clearTimeout(feedbackTimer)
  const out = $('feedback')
  out.hidden = false
  out.classList.toggle('error', error)
  out.textContent = message
  feedbackTimer = setTimeout(() => { out.hidden = true }, error ? 7200 : 3200)
}
function fail(error) {
  if (!dialog.open) return notify(error.message, true)
  $('warning').hidden = false
  $('warning').textContent = error.message
}

function modal(title, html, ok, submit, danger = false) {
  $('feedback').hidden = true
  modalRevision++
  modalAction = submit
  dialog.innerHTML = `<form id="modal-form">
    <header><h2 id="dialog-title">${esc(title)}</h2>${button('close','关闭','close','','icon-btn')}</header>
    <div class="dialog-body">${html}</div>
    <p id="warning" role="alert" hidden></p>
    ${ok ? `<footer>${button('close', '取消')}<button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(ok)}</button></footer>` : ''}
  </form>`
  if (!dialog.open) dialog.showModal()
  const focus = dialog.querySelector(danger ? 'footer [data-act=close]' : '[autofocus],button[type="submit"]') || dialog.querySelector('button')
  focus.focus({preventScroll: true})
}

async function runModal(fn) {
  const version = modalRevision
  if (dialog.hasAttribute('aria-busy')) return
  const controls = Array.from(dialog.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled'))
  dialog.setAttribute('aria-busy','true')
  $('warning').hidden = true
  try {
    const task = fn()
    controls.forEach(el => { el.disabled = true })
    await task
  } catch (e) { fail(e) }
  finally {
    dialog.removeAttribute('aria-busy')
    if (version === modalRevision) controls.forEach(el => { el.disabled = false })
  }
}
dialog.addEventListener('submit', event => {
  event.preventDefault()
  if (modalAction) runModal(() => modalAction(new FormData(event.target)))
})
dialog.addEventListener('cancel', event => {
  if (dialog.hasAttribute('aria-busy')) event.preventDefault()
})

const palette = ['#ff615a','#f39824','#35b56c','#418bfa','#a46be3','#16a4ba','#ed608d']
const categoryTitles={tag:'标签',group:'课题组',root:'来源目录'}
function categoryItem(kind,key) {
  return catalog[kind+'s'].find(item=>(kind==='root'?item.id:item.name)===key)
}
function categoryColor(name,kind='tag') {
  const custom = categoryItem(kind,name)?.color
  if (kind!=='tag') return custom || '#0672e4'
  if (custom) return custom
  let hash = 0
  for (const char of name) hash = (Math.imul(hash, 31) + char.codePointAt(0)) >>> 0
  return palette[hash % palette.length]
}
function tagMark(name,kind='tag') {
  return `<i class="tag-dot" style="--dot:${esc(categoryColor(name,kind))}" aria-hidden="true"></i>`
}
function categoryIcon(kind,key,glyph) {
  const color=categoryItem(kind,key)?.color
  return color ? `<svg class="ico" style="color:${esc(color)}" aria-hidden="true"><use href="#${glyph}"/></svg>` : icon(glyph)
}
function colorPicker(name,kind='tag') {
  const value=categoryItem(kind,name)?.color?.toLowerCase() || ''
  const choice=(color,label)=>`<label title="${label}">
    <input type="radio" name="color" aria-label="${label}" value="${color}" ${value===color?'checked':''}>
    ${color?`<i style="--dot:${color}"></i>`:'自动'}</label>`
  return `<fieldset class="colors"><legend>${categoryTitles[kind]}颜色</legend><div>
    ${choice('','自动配色')}
    ${palette.map((c,i)=>choice(c,['红色','橙色','绿色','蓝色','紫色','青色','粉色'][i])).join('')}
    <label class="custom-color"><input type="radio" name="color" value="custom"
      ${value && !palette.includes(value)?'checked':''}>自定义</label>
    <input aria-label="自定义颜色" type="color" name="custom" value="${esc(categoryColor(name,kind))}">
  </div></fieldset>`
}
dialog.addEventListener('input',e=>{
  if (e.target.name==='custom') dialog.querySelector('[value="custom"][name=color]').checked=true
})

function navRow(action, value, name, glyph, count, active, hint = name) {
  const sortable=action==='group' || action==='root'
  const attrs=sortable?`draggable="true" data-list="${action}" data-node="${esc(action==='root'?value:categoryItem(action,value).id)}"`:''
  return `<button class="nav-item" ${attrs} data-act="${action}" data-value="${esc(value)}"
    aria-pressed="${active}" title="${esc(hint)}">${sortable ? categoryIcon(action,value,glyph) : glyph ? icon(glyph) : ''}<span>${esc(name)}</span><small>${count ?? ''}</small></button>`
}
function subtree(closed, html) {
  return `<div class="subtree" ${closed ? 'inert' : ''}><div>${html}</div></div>`
}

function navSection(kind, label, content) {
  const hidden = collapsed.has(kind)
  return `<section class="nav-section"><div class="section-title" ${kind==='tag'?'data-top':''}>
    <button data-act="collapse" data-value="${kind}" aria-expanded="${!hidden}">${icon('down')}${label}</button>
    ${kind === 'tag' ? button('section-new','新建分区','folder-add','','icon-btn') : ''}
    ${button('manage', '管理'+label, 'more', kind, 'icon-btn')}
    ${button(kind === 'root' ? 'folders' : 'create', kind==='root'?'目录转标签':'添加'+label, 'plus', kind, 'icon-btn')}
  </div>${subtree(hidden,content || `<p class="nav-empty">暂无${label}</p>`)}</section>`
}
function sectionSelect(selected='', exclude='') {
  const options = catalog.sections.filter(s=>!s.ancestors.includes(exclude)).map(s=>
    `<option value="${esc(s.id)}" ${selected===s.id?'selected':''}>${esc(s.path)}</option>`).join('')
  return `<select class="control" name="section"><option value="">顶层</option>${options}</select>`
}

function tagTree(parent='',level=0) {
  return Library.children(catalog.sections,catalog.tags,parent).map(s=>{
    const attrs=`draggable="true" data-node="${esc(s.id)}" style="--depth:${Math.min(level,5)}"`
    if (s.kind==='tag') {
      const edit='编辑标签和颜色 · '+s.name
      return `<div class="tag-line ${level?'nested':''}" ${attrs}>
        <button data-act="tag-edit" data-value="${esc(s.name)}" title="${esc(edit)}" aria-label="${esc(edit)}">${tagMark(s.name)}</button>
        ${navRow('tag',s.name,s.name,null,s.count,params.tags.includes(s.name))}
      </div>`
    }
    const closed = collapsed.has(s.id)
    return `<div class="branch" ${attrs}>
      <button class="twist" data-act="collapse" data-value="${s.id}" aria-expanded="${!closed}"
        aria-label="${closed?'展开':'收起'}${esc(s.name)}">${icon('down')}</button>
      ${navRow('section',s.id,s.name,'folder',s.count,params.section===s.id,s.path)}
      ${button('section-menu','管理分区 '+s.name,'more',s.id,'icon-btn')}
    </div>` + subtree(closed,tagTree(s.id,level+1))
  }).join('')
}

// Only use IDs captured on this page. The browser drag payload contains no library data.
const rail=$('sidebar')
const topDrop=rail.querySelector('.sync-state')
let moving, highlight, expandTimer, savingMove=false

function nodeKey(row) {
  return row.classList.contains('branch') || row.dataset.list==='root' ? row.dataset.node : Number(row.dataset.node)
}
const paperDragType='application/x-paper-library-papers'
function paperDestination(el) {
  const row=el.closest('.tag-line,[data-list=group]')
  if (row) {
    const button=row.querySelector('[data-act=tag]') || row
    return {row,zone:'classify',category:button.dataset.act,name:button.dataset.value}
  }
  const header=el.closest('.branch,.section-title')
  const toggle=header?.querySelector('[data-act=collapse][aria-expanded=false]')
  return toggle && toggle.dataset.value!=='root' ? {row:header,zone:'expand'} : null
}
function destination(event) {
  if (moving?.ids) return event.dataTransfer.types.includes(paperDragType) ? paperDestination(event.target) : null
  const row=event.target.closest('[data-node],[data-top],.sync-state')
  if (!row || !moving || row.dataset.list!==moving.kind) return null
  if (!row.hasAttribute('data-node')) return {row,parent:'',zone:'inside'}
  const anchor=nodeKey(row)
  if (anchor===moving.key) return null
  const folder=catalog.sections.find(s=>s.id===anchor)
  const rect=row.getBoundingClientRect()
  const y=(event.clientY-rect.top)/rect.height
  if (moving.kind) return {row,anchor,after:y>=.5,zone:y>=.5?'after':'before'}
  const inside=folder && y>=.25 && y<=.75
  const parent=inside ? anchor : (folder?.parent ?? catalog.tags.find(l=>l.id===anchor).section)
  if (catalog.sections.find(s=>s.id===parent)?.ancestors.includes(moving.key)) return null
  if (inside) return {row,parent,zone:'inside'}
  const after=y>=.5
  return {row,parent,anchor,after,zone:after?'after':'before'}
}
function showDestination(target) {
  if (highlight?.row===target?.row && highlight?.zone===target?.zone) return
  clearTimeout(expandTimer)
  if (highlight) delete highlight.row.dataset.drop
  highlight=target
  if (!target) return
  target.row.dataset.drop=target.zone
  if (target.zone==='expand' || (target.zone==='inside' && target.row!==topDrop)) {
    const toggle=target.row.querySelector('[aria-expanded=false]')
    if (toggle) expandTimer=setTimeout(()=>toggle.click(),600)
  }
}
function finishDrag() {
  showDestination(null)
  moving?.row.classList.remove('moving')
  if (moving?.ids) {
    moving.preview.remove()
    delete rail.dataset.papers
    if (moving.drawer) sidebar(false)
  }
  moving=null
  rail.classList.remove('dragging')
}
$('workspace').addEventListener('dragstart',event=>{
  const row=event.target.closest('.paper-row,.drag-selection')
  if (!row) return
  if (scanning || savingMove || moving || !catalog) return event.preventDefault()
  const id=row.querySelector('[data-paper]')?.dataset.paper
  const ids=id && !selected.has(id) ? [id] : [...selected]
  if (!ids.length) return event.preventDefault()
  const preview=document.createElement('div')
  preview.className='paper-preview'
  preview.innerHTML=icon('all')+`<span>${ids.length} 篇文献</span>`
  document.body.append(preview)
  const drawer=matchMedia('(max-width:880px)').matches && !rail.classList.contains('shown')
  moving={row,ids,preview,drawer}
  event.dataTransfer.effectAllowed='copy'
  event.dataTransfer.setData(paperDragType,'assign')
  event.dataTransfer.setDragImage(preview,8,18)
  requestAnimationFrame(()=>{
    if (moving?.row!==row) return
    rail.dataset.papers=String(ids.length)
    if (drawer) sidebar(true)
  })
})

async function filePapers(ids,{category,name}) {
  const added=await api('assignPapers',{kind:category,name,ids})
  if (!added) return notify(`所拖文献已全部归入「${name}」`)
  await refresh()
  const skipped=ids.length-added
  notify(`${added} 篇已加入${categoryTitles[category]}「${name}」`+(skipped?`，${skipped} 篇已在其中`:''))
}

rail.addEventListener('dragstart',event=>{
  const row=event.target.closest('[data-node]')
  if (!row || scanning || savingMove) return event.preventDefault()
  moving={key:nodeKey(row),kind:row.dataset.list,row}
  event.dataTransfer.effectAllowed='move'
  event.dataTransfer.setData('application/x-paper-library-item','move')
  rail.classList.toggle('dragging',!moving.kind)
  requestAnimationFrame(()=>{ if (moving?.row===row) row.classList.add('moving') })
})
function trackDrag(event) {
  if (!moving) return
  event.preventDefault()
  const target=destination(event)
  event.dataTransfer.dropEffect=moving.ids ? (target?.category?'copy':'none') : (target?'move':'none')
  showDestination(target)
}
rail.addEventListener('dragenter',trackDrag)
rail.addEventListener('dragover',trackDrag)
rail.addEventListener('dragleave',event=>{
  if (!rail.contains(event.relatedTarget)) showDestination(null)
})
document.addEventListener('dragend',finishDrag)
rail.addEventListener('drop',async event=>{
  if (!moving) return
  event.preventDefault()
  const dest=destination(event)
  const {key,kind,ids}=moving
  finishDrag()
  if (!dest || scanning) return
  const {parent,anchor,after}=dest
  savingMove=true
  try {
    if (ids) {
      if (dest.category) await filePapers(ids,dest)
      return
    }
    if (kind) {
      await api('reorder',{kind,key,anchor,after})
      await refresh()
      notify('已保存顺序')
    } else await saveSection({op:'place',key,parent,anchor,after},'已保存位置')
    const row=Array.from(rail.querySelectorAll('[data-node]')).find(el=>el.dataset.list===kind && nodeKey(el)===key)
    row?.scrollIntoView({block:'nearest'})
    row?.classList.add('placed')
  } catch(e) { fail(e) }
  finally { savingMove=false }
})

function groupedTags(render) {
  if (!catalog.sections.length) return catalog.tags.map(render).join('')
  return [...catalog.sections,{id:'',path:'顶层标签'}].map(s=>{
    const entries=catalog.tags.filter(l=>l.section===s.id)
    return entries.length?`<div class="tag-heading">${esc(s.path)}</div>`+entries.map(render).join(''):''
  }).join('')
}

function sectionActions(id) {
  return `
      ${button('section-new','新建子分区','folder',id)}
      ${button('section-tag','新建标签','tag',id)}
      ${button('section-assign','移入已有标签','plus',id)}
      ${button('section-edit','改名或移动','incomplete',id)}
      ${button('section-delete','删除分区',null,id,'text-btn red')}
`
}

function sectionMenu(id) {
  const item=catalog.sections.find(s=>s.id===id)
  modal('管理分区',`<p class="path">${esc(item.path)}</p>
    <div class="partition-actions">${sectionActions(id)}</div>`)
}

function categoryActions(kind,name) {
  const move=kind==='tag'?button('tag-move','移动分区','folder',name):''
  return `${button(kind+'-rename','修改名称','incomplete',name)}
    <button type="button" class="btn" data-act="${kind}-color" data-value="${esc(name)}">${tagMark(name,kind)}修改颜色</button>
    ${move}
    ${button(kind+'-delete','删除'+categoryTitles[kind],null,name,'text-btn red')}`
}

const libraryPopup=document.createElement('div')
libraryPopup.id='library-popup'
libraryPopup.popover='auto'
libraryPopup.setAttribute('role','group')
document.body.append(libraryPopup)
function hideLibraryPopup() {
  if (libraryPopup.matches(':popover-open')) libraryPopup.hidePopover()
}
document.addEventListener('contextmenu',event=>{
  const row=event.target.closest('#nav .branch, #nav .tag-line, #nav [data-list], #results .label, #paper-info .label')
  if (!row || scanning || savingMove || moving || dialog.open) return
  event.preventDefault()
  hideLibraryPopup()
  const trigger=row.querySelector('.nav-item') || row
  const kind=trigger.dataset.act || (trigger.classList.contains('group')?'group':'tag')
  const section=kind==='section'
  const name=trigger.dataset.value
  trigger.focus({preventScroll:true})
  libraryPopup.setAttribute('aria-label',section?'管理分区 '+trigger.title:'管理'+categoryTitles[kind]+' '+categoryItem(kind,name).name)
  libraryPopup.innerHTML=section?sectionActions(name):categoryActions(kind,name)
  libraryPopup.showPopover()
  const pos=trigger.getBoundingClientRect()
  const x=event.clientX || pos.left, y=event.clientY || pos.bottom
  libraryPopup.style.left=Math.max(6,Math.min(x,innerWidth-libraryPopup.offsetWidth-6))+'px'
  libraryPopup.style.top=Math.max(6,Math.min(y,innerHeight-libraryPopup.offsetHeight-6))+'px'
  libraryPopup.querySelector('button').focus({preventScroll:true})
})
libraryPopup.addEventListener('click',event=>{
  if (event.target.closest('button')) hideLibraryPopup()
})
libraryPopup.addEventListener('keydown',event=>{
  if (!['ArrowDown','ArrowUp'].includes(event.key)) return
  event.preventDefault()
  const buttons=[...libraryPopup.querySelectorAll('button')]
  const step=event.key==='ArrowDown'?1:-1
  buttons[(buttons.indexOf(document.activeElement)+step+buttons.length)%buttons.length].focus()
})
for (const panel of ['nav','results','inspector']) $(panel).addEventListener('scroll',hideLibraryPopup)
window.addEventListener('resize',hideLibraryPopup)
window.addEventListener('blur',hideLibraryPopup)

async function saveSection(change,message) {
  await api('section',change)
  dialog.close()
  await refresh()
  const target=catalog.sections.find(s=>s.id===change.parent)
  for (const id of target?.ancestors||[]) collapsed.delete(id)
  collapsed.delete('tag')
  drawNav()
  notify(message)
}

function sectionForm(parent='',item=null) {
  modal(item?'编辑分区':parent?'新建子分区':'新建分区',`
    <label>分区名称<input class="control" name="name" value="${esc(item?.name)}" placeholder="例如 研究方法" required autofocus></label>
    <label>上级分区${sectionSelect(parent,item?.id)}</label>`,'保存',data=>
    saveSection({op:item?'edit':'create',id:item?.id,name:data.get('name'),parent:data.get('section')},'已保存分区'))
}

function deleteSection(id) {
  const item=catalog.sections.find(s=>s.id===id)
  modal('删除分区',`<p>删除“${esc(item.path)}”后，直接包含的标签和子分区会移至上一级。文献和标签关联保持不变。</p>`,
    '删除分区',()=>saveSection({op:'delete',id,parent:item.parent},'已删除分区'),true)
}

function moveTags(id) {
  const choices=groupedTags(l=>`<label class="list-row"><input type="checkbox" name="choice" value="${esc(l.name)}">
    <span>${esc(l.name)}</span><small>${l.count} 篇</small></label>`)
  modal('移动标签',`<label>目标分区${sectionSelect(id)}</label>
    <div class="list partition-list">${choices}</div>`,'移动所选标签',data=>
    saveSection({op:'assign',parent:data.get('section'),names:data.getAll('choice')},'标签已移动'))
}

function markView() {
  const position = Object.keys(views).indexOf(params.view)
  $('nav').style.setProperty('--active-view', position)
}

function drawNav() {
  hideLibraryPopup()
  markView()
  $('nav').innerHTML = '<div class="view-highlight" aria-hidden="true"></div>' + Object.entries(views).filter(([key]) => key !== 'missing' || catalog.counts.missing || key === params.view)
    .map(([key,name]) => navRow('view', key, name, key, catalog.counts[key], params.view === key,
      key==='recent' ? '过去 168 小时内修改的 PDF，重复文献取现存副本中最新的修改时间' : name)).join('') +
    Object.entries(kinds).map(([kind,label]) => navSection(kind, label,
      kind==='tag' ? tagTree() :
      catalog[kind+'s'].map(({name,count}) => navRow(kind, name, name, kind, count, params[kind+'s'].includes(name))).join(''))).join('') +
    navSection('root', '来源目录', catalog.roots.filter(r=>!r.hidden).map(r => navRow('root', r.id, r.name, r.online ? 'folder' : 'missing',
      r.online ? '' : '离线', params.root === r.id, r.path)).join(''))
}

// Keep disclosure animations, focus and scroll position intact when filtering.
function selectNav() {
  markView()
  for (const el of $('nav').querySelectorAll('.nav-item')) {
    const {act, value} = el.dataset
    const active = act === 'tag' || act === 'group'
      ? params[act+'s'].includes(value) : params[act] === value
    el.setAttribute('aria-pressed', String(active))
  }
}

function drawConditions() {
  $('view-title').textContent = views[params.view]
  const active = $('conditions')
  const root = catalog.roots.find(r => r.id === params.root)
  const chip = (kind,name,value=name) => `<button data-act="${kind}" data-value="${esc(value)}" class="condition"
    title="移除筛选 · ${esc(name)}">${icon(['root','section'].includes(kind) ? 'folder' : kind)}<span>${esc(name)}</span>${icon('close')}</button>`
  const labels = [...params.tags.map(name => chip('tag', name)), ...params.groups.map(name => chip('group', name))]
  const branch = catalog.sections.find(s=>s.id===params.section)
  if (branch) labels.unshift(chip('section',branch.path,branch.id))
  if (root) labels.push(chip('root', root.name, root.id))
  active.hidden = !(labels.length || params.year || params.journal || params.q)
  active.innerHTML = (params.tags.length > 1 ? `<select id="mode" class="control" aria-label="主题标签匹配方式">
    <option value="any">任一标签</option><option value="all" ${params.mode === 'all' ? 'selected' : ''}>全部标签</option></select>` : '') +
    labels.join('') + button('clear','清除筛选',null,'','text-btn')
}

function batchState() {
  $('batch').hidden = !selected.size
  $('batch').innerHTML = `<strong class="drag-selection" draggable="true" title="拖到左侧标签或课题组，批量添加分类">已选 ${selected.size} 篇</strong>${button('assign', '主题标签', 'tag', 'tag')}
    ${button('assign', '课题组', 'group', 'group')}${button('rename', '重命名', 'incomplete')}
    ${button('deselect', '取消选择', 'close', '', 'icon-btn')}`
  const all = $('select-page')
  if (!all) return
  const count = items.filter(p => selected.has(p.id)).length
  all.checked = items.length > 0 && count === items.length
  all.indeterminate = count > 0 && count < items.length
  $('results').querySelectorAll('input[data-paper]').forEach(el => { el.checked = selected.has(el.dataset.paper) })
}

function labelsOf(p, asFilters = false) {
  const tag = (kind,name) => {
    const element = asFilters ? 'button' : 'span'
    const attrs = asFilters ? `data-act="${kind}" data-value="${esc(name)}" title="筛选 · ${esc(name)}"` : `data-value="${esc(name)}"`
    return `<${element} class="label ${kind}" ${attrs}>${kind === 'group' ? categoryIcon(kind,name,kind) : tagMark(name)}${esc(name)}</${element}>`
  }
  return [...p.tags.map(name => tag('tag', name)), ...p.groups.map(name => tag('group', name))].join('')
}

function row(p) {
  const title = titleOf(p)
  return `<article class="paper-row" draggable="true">
    <label class="tick"><input type="checkbox" data-paper="${esc(p.id)}" aria-label="选择 ${esc(title)}"></label>
    <svg class="doc-icon" aria-hidden="true"><use href="#document"/></svg>
    <div class="summary">
      <button class="paper-link" data-act="read" data-value="${esc(p.id)}" title="${esc(p.path)}">${esc(title)}</button>
      <div class="meta">${meta(p) || '文献信息待补充'}${p.missing ? '<span class="missing">文件缺失</span>' : ''}</div>
      <div class="labels">${labelsOf(p, true)}</div>
    </div>
    <button class="note-counts${p.note_count?'':' no-notes'}" data-act="notes" data-value="${esc(p.id)}" title="${p.note_count?'查看笔记':'写笔记'}"
      aria-label="${p.note_count ? p.note_count+' 条笔记' : '写笔记'}">
      ${p.note_count ? `<span>${icon('notes')}${p.note_count}</span>` : `<span>${icon('incomplete')}写笔记</span>`}
    </button>
    ${button('details','文献操作','more',p.id,'icon-btn')}
  </article>`
}

function drawResults(total) {
  if (moving?.ids) finishDrag()
  $('total').textContent = `${total} 篇`
  const results = $('results')
  if (total) {
    results.innerHTML = `<div class="list-head"><label class="tick"><input id="select-page" type="checkbox" aria-label="选择本页文献" title="选择本页"></label>
      <span>文献</span><span>笔记</span><span></span></div>` + items.map(row).join('')
  } else if (!catalog.counts.all) {
    results.innerHTML = emptyState('all','尚未找到 PDF','添加 PDF 后请刷新页面，或点击下方按钮。',button('scan','刷新','sync'))
  } else {
    results.innerHTML = emptyState('search','没有符合条件的文献','试试其他关键词，或清除当前筛选。',button('clear-all','查看全部文献'))
  }
  $('pages').hidden = total <= params.limit
  $('pages').innerHTML = `${params.offset+1}–${Math.min(total, params.offset+params.limit)} / ${total} 篇
    ${button('prev','上一页','left','','icon-btn')}${button('next','下一页','right','','icon-btn')}`
  $('pages').querySelector('[data-act=prev]').disabled = params.offset === 0
  $('pages').querySelector('[data-act=next]').disabled = params.offset+params.limit >= total
  batchState()
}

async function search(reset = false) {
  if (reset) {
    params.offset = 0
    selected.clear()
  }
  if (!catalog || paper) return
  const token = ++searching
  drawConditions()
  const data = await api('search', params)
  if (token !== searching || paper) return
  if (params.offset && data.total <= params.offset) {
    params.offset = Math.max(0, (Math.ceil(data.total / params.limit) - 1) * params.limit)
    return search()
  }
  items = data.items
  drawResults(data.total)
  if (reset) $('results').scrollTop = 0
  if (reset && document.activeElement !== $('query') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    $('results').getAnimations().forEach(animation=>animation.cancel())
    $('results').animate([{opacity:.65, transform:'translateY(4px)'}, {opacity:1, transform:'none'}],
      {duration:210, easing:'cubic-bezier(.2,.8,.2,1)'})
  }
}

async function refresh() {
  catalog = await api('catalog')
  if (paper) {
    const next = await api('show', {id:paper.id})
    if (next.id === paper?.id) {
      editor.sync(next.notes)
      renderPaper(next)
    }
    return
  }
  for (const kind of ['groups','tags']) {
    const available = new Set(catalog[kind].map(entry => entry.name))
    params[kind] = params[kind].filter(name => available.has(name))
  }
  if (!catalog.sections.some(s=>s.id===params.section)) params.section=''
  if (!catalog.roots.some(root => !root.hidden && root.id === params.root)) params.root = ''
  if (!catalog.years.map(String).includes(params.year)) params.year = ''
  if (!catalog.journals.includes(params.journal)) params.journal = ''
  $('year').innerHTML = options(catalog.years, params.year, '全部年份')
  $('journal').innerHTML = options(catalog.journals, params.journal, '全部期刊')
  drawNav()
  await search()
}

function progress(message, state='pending') {
  $('sync-dot').className = state
  $('sync-status').textContent = message
  const title=$('results').querySelector('.scan-progress')
  if (title) title.textContent=message
}
function authorize(message='选择当前 HTML 文件所在的文件夹并允许读写。\n文献、笔记和图片都保存在本地。') {
  $('library').classList.add('waiting')
  const retry = Disk.cached ? button('grant','重新授权','sync','','btn primary') : ''
  $('results').innerHTML = emptyState('folder','打开本地文献库',message,
    '<div class="action-list">'+retry+button('add-root','选择文献目录','folder','',retry?'btn':'btn primary')+'</div>')
  progress('等待目录授权','warning')
}
async function connect(mode) {
  if (scanning) return
  scanning=true
  $('rescan').disabled=true
  $('rescan').classList.add('loading')
  try {
    if (mode!=='refresh' && !await Disk.choose(mode)) return authorize()
    if (mode==='pick') { selected.clear(); clearQuery(true) }
    if (dialog.open) dialog.close()
    progress('正在检查文献')
    if (!catalog) {
      $('results').innerHTML=emptyState('sync','正在检查文献目录','只处理新发现的文献。请保持页面打开，直到检查完成。')
      $('results').querySelector('h2').classList.add('scan-progress')
    }
    const result=await Library.reload(progress)
    await refresh()
    $('library').classList.remove('waiting')
    progress('本地文件 · 已检查','ok')
    $('sync-status').title=catalog.home+' · 本次计算 '+result.hashed+' 份文件摘要'
    if (result.errors.length || mode==='refresh') showScan(result)
    else if (Library.first) folders()
    else if (result.processed) showScan(result)
  } catch(e) {
    if (e.name==='AbortError' && catalog) return
    catalog=null
    $('nav').replaceChildren()
    $('pages').hidden=true
    authorize(e.name==='AbortError'?undefined:(e.name==='NotFoundError'?'请选择当前 HTML 文件所在的文件夹。':e.message))
  } finally {
    scanning=false
    $('rescan').disabled=false
    $('rescan').classList.remove('loading')
  }
}

function showScan(result) {
  const counts = [`新增 ${result.added} 篇`]
  if (result.changed) counts.push(`更新 ${result.changed} 篇`)
  if (result.missing) counts.push(`新增缺失 ${result.missing} 篇`)
  if (result.processed && !result.added) counts[0]=`整理 ${result.processed} 篇`
  if (result.renamed) counts.push(`已改名 ${result.renamed} 篇`)
  if (result.review) counts.push(`待核对 ${result.review} 篇`)
  const summary=counts.join('，')+(result.renamed?'。可在设置的「整理记录」中撤销。':'')
  if (result.errors?.length) {
    modal('扫描结果', `<p>${summary}</p><p>以下文件或目录未能读取</p>
      <ul class="list">${result.errors.map(text => `<li>${esc(text)}</li>`).join('')}</ul>`, '完成', () => dialog.close())
  } else notify(summary)
}

function folders() {
  const paths=catalog.roots.filter(r=>r.id!=='.')
  if (!paths.length) return notify('当前文献都在根目录，暂无可转换的子目录。')
  modal('目录转为标签', `<p>勾选要作为主题标签的子目录。标签会应用到该目录及下级目录的文献，原文件会保留在原处。</p>
    <label><input id="check-folders" type="checkbox"> 全选目录名</label>
    <div class="list">${paths.map(r=>`<label class="list-row">
      <input type="checkbox" name="tag-path" value="${esc(r.id)}"><span>${esc(r.path)}</span></label>`).join('')}</div>`,
    '完成',async choices=>{
      await api('folders',{paths:choices.getAll('tag-path')})
      dialog.close()
      await refresh()
    })
}

function sourceManager() {
  const list=catalog.roots.map(r=>`<div class="list-row">
    ${categoryIcon('root',r.id,'folder')}
    <span>${esc(r.name)}${r.name!==r.path?`<small>${esc(r.path)}</small>`:''}</span>
    ${r.hidden?button('root-restore','恢复显示',null,r.id,'text-btn'):
      button('root-rename','改名',null,r.id,'text-btn')+button('root-color','颜色',null,r.id,'text-btn')+
      button('root-delete','删除',null,r.id,'text-btn red')}
  </div>`).join('')
  modal('管理来源目录',`<p>名称、颜色和排序只用于文献库。删除后可在这里恢复显示，磁盘文件和扫描范围保持不变。</p>
    <div class="list partition-list">${list||'暂无来源目录'}</div>`)
}

async function saveSource(id,op,value) {
  await api('source',{id,op,value})
  dialog.close()
  if (op==='restore') collapsed.delete('root')
  await refresh()
  notify(op==='hide'?'已从侧栏删除，可在「管理来源目录」中恢复':op==='restore'?'已恢复显示':'已保存目录设置')
}

function editSource(id,op) {
  const item=categoryItem('root',id)
  const path=`<p class="path">${esc(item.path)}</p>`
  if (op==='hide') return modal('删除来源目录',
    `<p>从侧栏移除“${esc(item.name)}”？目录中的 PDF 仍会被扫描，文献和笔记会保留。可在「管理来源目录」中恢复显示。</p>`+path,
    '从侧栏删除',()=>saveSource(id,op),true)
  if (op==='color') {
    modal('修改目录颜色',path+colorPicker(id,'root'),'保存',data=>saveSource(id,op,chosenColor(data)))
    dialog.querySelector('[name=color]:checked').focus()
    return
  }
  modal('修改目录名称',path+`<label>显示名称<input class="control" name="name" value="${esc(item.name)}" autofocus></label>
    <p>留空恢复原名。磁盘上的目录名称保持不变。</p>`,'保存',data=>saveSource(id,op,data.get('name')))
  dialog.querySelector('[name=name]').select()
}

function chosenColor(data) {
  return data.get('color')==='custom'?data.get('custom'):data.get('color')
}

function manage(kind) {
  if (kind==='root') return sourceManager()
  if (kind==='tag') {
    const rows=groupedTags(({name,count})=>`<div class="list-row">
      ${tagMark(name)}<span>${esc(name)}</span><small>${count} 篇</small>
      ${button('label-edit','编辑',null,name,'text-btn')}
      ${button('label-delete','删除',null,name,'text-btn red')}</div>`)
    modal('管理主题标签',`<div class="partition-actions">
      ${button('section-new','新建分区','folder')}
      ${button('create','新建标签','plus','tag')}
      ${catalog.tags.length && catalog.sections.length ? button('section-assign','批量移动','tag',params.section):''}
      </div><p class="tag-tip">点击侧栏色点可改色。拖到行间排序，拖到分区中央移入。</p><div class="list partition-list" data-kind="tag">${rows}</div>`)
    return
  }
  const entries = catalog[kind+'s']
  modal('管理'+kinds[kind], `<div class="between">共 ${entries.length} 个
    ${button('create','添加'+kinds[kind],'plus',kind)}</div>
    <div class="list" data-kind="${kind}">${entries.map(({name,count}) => `
      <div class="list-row">${categoryIcon(kind,name,kind)}<span>${esc(name)}</span><small>${count} 篇</small>
      ${button('label-edit','编辑',null,name,'text-btn')}
      ${button('label-delete','删除',null,name,'text-btn red')}</div>`).join('')}</div>`)
}

function moveTag(name) {
  const current=catalog.tags.find(l=>l.name===name).section
  const heading=`<p class="path">${esc(name)}</p>`
  if (!catalog.sections.length) {
    return modal('移动分区',heading+'<p>当前标签已在顶层。请先新建分区。</p>'+
      button('section-new','新建分区','folder'))
  }
  modal('移动分区',heading+`<label>目标分区${sectionSelect(current)}</label>`,'移动',data=>
    saveSection({op:'assign',parent:data.get('section'),names:[name]},'标签已移动'))
}

function editLabel(kind, op, name = '', target=params.section, field='all') {
  const tag=kind==='tag' ? categoryItem(kind,name) : null
  const current=tag?.section ?? target
  const title=field==='name'?'修改'+categoryTitles[kind]+'名称':field==='color'?'修改'+categoryTitles[kind]+'颜色':
    ({create:'添加',rename:kind==='tag'?'编辑':'重命名',delete:'删除'})[op]+kinds[kind]
  const remove=op==='delete'
  let html
  if (remove) {
    html=`<p>将从文献库和关联的 ${categoryItem(kind,name).count} 篇文献中删除${categoryTitles[kind]}“${esc(name)}”。文献和笔记会保留。</p>`
  } else if (field==='color') {
    html=`<p class="path">${esc(name)}</p>`+colorPicker(name,kind)
  } else {
    html=`<label>${kinds[kind]}名称<input class="control" name="name" value="${esc(name)}" required autofocus></label>`
    if (field==='all') {
      if (kind==='tag' && catalog.sections.length) html+=`<label>所属分区${sectionSelect(current)}</label>`
      html+=colorPicker(name,kind)
    }
  }
  modal(title, html, remove ? '确认删除' : '保存', async data => {
    const next = field==='color' ? name : data.get('name')?.trim()
    const color=chosenColor(data)
    await api('classify', {kind,op,name:name || next,new_name:next,color:color??undefined,section:data.get('section')??undefined})
    if (op === 'rename') params[kind+'s'] = params[kind+'s'].map(n => n === name ? next : n)
    dialog.close()
    await refresh()
    notify(remove ? '已删除分类' : '已保存分类')
  }, remove)
  if (field==='name') dialog.querySelector('[name=name]').select()
  if (field==='color') dialog.querySelector('[name=color]:checked').focus()

}

function assign(kind, ids, single) {
  const key = kind+'s'
  const current = single?.[key] || []
  const choice=({name})=>`<label class="list-row"><input type="checkbox" name="choice"
    value="${esc(name)}" ${current.includes(name) ? 'checked' : ''}><span>${esc(name)}</span></label>`
  const list=kind==='tag'?groupedTags(choice):catalog[key].map(choice).join('')
  modal((single ? '编辑' : '批量管理') + kinds[kind], `
    <p>${single ? esc(titleOf(single)) : `已选择 ${ids.length} 篇文献`}</p>
    ${single ? '' : `<div class="radios"><label><input type="radio" name="op" value="add" checked> 批量添加</label>
      <label><input type="radio" name="op" value="remove"> 批量移除</label></div>`}
    ${list ? `<div class="list">${list}</div>` : ''}
    <label id="create-name">新建并添加<input class="control" name="new" placeholder="输入新的${kinds[kind]}名称"></label>
    ${kind==='tag' && catalog.sections.length ? `<label id="new-section-select">新标签所属分区${sectionSelect(params.section)}</label>` : ''}`,
    '保存', async data => {
      const op = data.get('op') || 'add'
      const chosen = new Set(data.getAll('choice'))
      if (op === 'add' && data.get('new').trim()) chosen.add(data.get('new').trim())
      const changes = [...chosen].filter(n => !current.includes(n)).map(name => ({name,op}))
      for (const name of current) if (!chosen.has(name)) changes.push({name,op:'remove'})
      if (!single && !changes.length) throw Error('请选择要操作的分类。')
      await api('classify', {kind,ids,changes,section:data.get('section')||''})
      dialog.close()
      await refresh()
      notify('已更新'+kinds[kind])
    })
}

function editPaper(p) {
  const input = (key, label, spec='') => `<label>${label}<input class="control" name="${key}" value="${esc(p[key])}" ${spec}></label>`
  modal('编辑文献信息', `<p>核对原文后补充信息。保存不会改动 PDF 文件名。</p>
    <label>原文题目<textarea class="control" name="title" rows="3" autofocus>${esc(p.title)}</textarea></label>
    <div class="fields">${input('author', '第一作者姓氏')}${input('year', '年份', 'inputmode="numeric" pattern="[0-9]{4}" placeholder="四位年份"')}</div>
    ${input('journal', '期刊缩写')}${input('doi','DOI')}
    <div class="fields">
      <label>文件类型<select name="kind" class="control">
        <option value="">论文正文</option><option value="SI" ${p.kind === 'SI' ? 'selected' : ''}>补充材料</option>
        <option value="PeerReview" ${p.kind === 'PeerReview' ? 'selected' : ''}>审稿材料</option>
      </select></label>${input('label','附件标识','placeholder="如 MOESM1"')}</div>`, '保存信息', async data => {
    const fields = Object.fromEntries(data)
    if (!fields.kind) fields.label = ''
    // Keep independent changes made from the CLI while this form was open.
    const edits = Object.fromEntries(Object.entries(fields).filter(([key,value]) => value !== p[key]))
    await api('update', {id:p.id,...edits})
    dialog.close()
    await refresh()
    notify('已更新文献信息')
  })
}

function renamePapers(ids) {
  modal('交给 Agent 重命名', '<p>复制以下指令交给 Agent，核对预览后再执行。完成后刷新页面。</p><textarea class="control" readonly rows="5">'+
    esc('使用 $jsr-paper-library 预览本目录内以下文献的规范文件名，确认后再执行。文献 ID '+ids.join(' '))+'</textarea>')
  dialog.querySelector('textarea').select()
}

function importEntry(item) {
  const states={renamed:'已改名',undone:'已撤销',review:'保留原名',metadata:'已提取',
    current:'文件名已规范',duplicate:'重复文件',planned:'待核对',undoing:'待核对'}
  const renamed=['renamed','undone'].includes(item.state)
  return `<div class="rename-entry">
    <div class="import-status"><strong>${esc(states[item.state]||'待核对')}</strong>
      <span>${esc(item.source)} · ${esc(new Date(item.at).toLocaleDateString())}</span>
      ${item.state==='renamed'?button('undo-import','撤销改名',null,item.id,'text-btn'):''}
    </div>
    <small>${esc(item.state==='undone' ? item.to : item.from)}</small>
    ${renamed?`<div class="import-target">→ ${esc(basename(item.state==='undone' ? item.from : item.to))}</div>`:''}
    ${item.message?`<small>${esc(item.message)}</small>`:''}
    ${item.notice?`<small>${esc(item.notice)}</small>`:''}
  </div>`
}

function importHistory() {
  const list=catalog.importHistory.slice().reverse()
  modal('整理记录', `<div class="between"><p>仅记录新增文献的自动整理。撤销只还原文件名。</p>
    ${button('settings','返回设置',null,'','text-btn')}</div>
    ${list.length ? list.map(importEntry).join('') : '<p>还没有自动整理的文献。</p>'}`)
}

function undoImport(id) {
  const item=catalog.importHistory.find(h=>h.id===id && h.state==='renamed')
  if (!item) throw Error('没有可撤销的改名记录')
  modal('撤销自动改名',`<p>将以下 PDF 的文件名还原，书目、标签和笔记都会保留。</p>
    <p class="path">${esc(item.to)}</p><p>还原为</p><p class="path">${esc(item.from)}</p>`,
    '确认撤销',async()=>{
      await api('undoImport',{id})
      await refresh()
      dialog.close()
      notify('已还原文件名')
    })
}

function details(p) {
  const imported=catalog.importHistory.find(item=>item.id===p.id)
  modal('文献操作', `<div data-id="${esc(p.id)}"><strong>${esc(titleOf(p))}</strong>
    <p>${meta(p)}</p><div class="labels">${labelsOf(p)}</div>
    <div class="action-list">${button('edit','编辑信息','incomplete',p.id)}
      ${button('edit-tags','主题标签','tag',p.id)}${button('edit-groups','课题组','group',p.id)}
      ${button('rename','重命名','all',p.id)}</div>
    ${imported?importEntry(imported):''}
    <h3>文件位置</h3>${(p.paths?.length ? p.paths : [p.path]).map(path => `<p class="path">${esc(path || '未关联文件')}</p>`).join('')}
    ${p.missing ? '<p class="red">没有可用的 PDF，请检查来源目录。</p>' :
      `<div class="action-list">${button('open','新标签页打开','open',p.id)}${button('reveal','复制相对路径','folder',p.id)}</div>`}
  </div>`)
}

function settings() {
  const {extract,rename,crossref}=catalog.autoImport
  const toggle=(name,checked,label)=>`<label>
    <span>${label}</span><input type="checkbox" role="switch" name="${name}" ${checked?'checked':''}>
  </label>`
  modal('设置与备份', `
    <h3>打开文献时</h3>
    <div class="radios"><label><input type="radio" name="reader" value="split" ${catalog.reader === 'split' ? 'checked' : ''}> 网页分栏阅读</label>
      <label><input type="radio" name="reader" value="system" ${catalog.reader === 'system' ? 'checked' : ''}> 新标签页打开 PDF，网页记笔记</label></div>
    <div class="between"><h3>新增文献</h3>${button('import-history','整理记录',null,'','text-btn')}</div>
    <div class="import-options">
      ${toggle('extract',extract,'自动提取书目信息')}
      ${toggle('rename',rename,'信息可靠时自动重命名')}
      ${toggle('crossref',crossref,'通过 Crossref 联网核实 DOI')}
    </div>
    <p class="import-help">仅处理新文献，信息存疑时保留原名。联网核实仅发送 DOI，不上传 PDF、文件名或笔记。</p>
    <div class="between"><h3>文献目录</h3>${button('folders','目录转标签','tag','','text-btn')}</div>
    <p>打开页面或刷新时检查新增 PDF。移动后可重新选择本目录。</p>
    <div class="between"><h3>本地文献库</h3>${button('backup','立即备份','save','','text-btn')}</div>
    <p class="path">${esc(catalog.home)}</p>
    <p>备份包含书目、分类、笔记和图片。PDF 原件需单独备份。</p>
    ${catalog.backups.length ? `<div class="join"><select id="archives" class="control" aria-label="备份文件">
      ${catalog.backups.map(name => `<option>${esc(name)}</option>`).join('')}</select>
      ${button('restore','恢复备份')}</div>` : '<p>暂无备份</p>'}
    <div class="exit">${button('add-root','重新选择目录','folder','','text-btn')}</div>`,
    '保存设置', async data => {
      await api('settings', {reader:data.get('reader'),autoImport:{
        extract:data.has('extract'),rename:data.has('rename'),crossref:data.has('crossref')
      }})
      dialog.close()
      await refresh()
      notify('设置已保存')
    })
  const extraction=dialog.querySelector('[name=extract]')
  const dependencies=()=>{
    for (const box of dialog.querySelectorAll('[name=rename],[name=crossref]')) box.disabled=!extraction.checked
  }
  extraction.onchange=dependencies
  dependencies()
}

function confirmChange(title, description, action, payload, confirmLabel) {
  modal(title, `<p>${esc(description)}</p>`, confirmLabel, async () => {
    await api(action, payload)
    dialog.close()
    selected.clear()
    if (action === 'restore') clearQuery(true)
    await refresh()
    notify('操作已完成')
  }, true)
}


const divider = $('divider')
function divideAt(x) {
  const width = Math.min(55, Math.max(100 * 340 / innerWidth, (1 - x / innerWidth) * 100))
  $('reader').style.setProperty('--notes-width', width + 'vw')
}
divider.onpointerdown = e => {
  if (e.button !== 0) return
  divider.setPointerCapture(e.pointerId)
  divider.classList.add('dragging')
}
divider.onpointermove = e => {
  if (divider.hasPointerCapture(e.pointerId)) divideAt(e.clientX)
}
divider.onlostpointercapture = () => divider.classList.remove('dragging')
divider.ondblclick = () => $('reader').style.removeProperty('--notes-width')
divider.onkeydown = e => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    divideAt(divider.offsetLeft + 8 + (e.key === 'ArrowRight' ? 30 : -30))
  } else if (e.key === 'Enter') divider.ondblclick()
}
new ResizeObserver(() => {
  if (divider.offsetWidth) divider.setAttribute('aria-valuenow', Math.round(divider.offsetLeft * 100 / innerWidth))
}).observe($('pdf'))

function renderPaper(p) {
  const changedFile = p.id !== paper?.id || p.path !== paper?.path || p.missing !== paper?.missing
  paper = p
  $('paper-title').textContent = titleOf(p)
  $('paper-title').title = titleOf(p)
  $('paper-actions').innerHTML = (p.missing ? '' :
    button('split',systemMode ? '显示 PDF' : '仅笔记','split') +
    button('open','新标签页打开','open',p.id) + button('reveal','复制相对路径','folder',p.id)) +
    button('details','文献操作','more',p.id,'icon-btn')
  $('reader').classList.toggle('system', systemMode)
  if (changedFile || !systemMode && !$('pdf').hasChildNodes()) {
    $('pdf').innerHTML = p.missing ? emptyState('missing','PDF 暂不可用','检查来源目录，或将文件放回已添加的目录中。笔记仍可编辑。') :
      ''
    if (!systemMode && !p.missing) Library.pdf(p).then(url=>{
      if (paper?.id!==p.id || systemMode) return
      const frame=document.createElement('iframe')
      frame.title='文献 PDF'
      frame.src=url+'#view=FitH&navpanes=0'
      $('pdf').replaceChildren(frame)
    }).catch(e=>{ $('pdf').innerHTML=emptyState('missing','无法读取原文',e.message) })
  }
  $('paper-info').innerHTML = `<h2>${esc(titleOf(p))}</h2>
    <div class="meta">${meta(p) || '文献信息待补充'}${p.missing ? '<span class="missing">文件缺失</span>' : ''}</div>
    ${p.doi ? `<p class="doi">DOI ${esc(p.doi)}</p>` : ''}
    <div class="labels">${labelsOf(p)}</div>
    <div class="action-list">${button('edit','编辑信息','incomplete',p.id,'text-btn')}
      ${button('edit-tags','主题标签','tag',p.id,'text-btn')}${button('edit-groups','课题组','group',p.id,'text-btn')}</div>`
}

async function read(id, notesOnly) {
  const p = await api('show',{id})
  if (paper) return
  $('feedback').hidden = true
  systemMode = notesOnly || catalog.reader === 'system'
  renderPaper(p)
  editor = createEditor($('editor'), {paper:p, api})
  $('library').hidden = true
  $('reader').hidden = false
  $('inspector').scrollTop = 0
  $('reader').querySelector('[data-act=back]').focus({preventScroll:true})
  document.title = titleOf(p) + ' · Paper Library'
  if (!notesOnly && systemMode && !p.missing) await api('open',{id})
}
async function back() {
  const active = editor
  if (!active || !await active.flush() || editor !== active) return
  const id = paper.id
  editor.destroy()
  Library.release()
  editor = paper = null
  $('pdf').replaceChildren()
  $('reader').hidden = true
  $('library').hidden = false
  document.title = 'Paper Library · 文献库'
  await refresh()
  $('results').querySelector(`[data-act=read][data-value="${CSS.escape(id)}"]`)?.focus({preventScroll:true})
}

function sidebar(open) {
  $('sidebar').classList.toggle('shown', open)
  $('shade').hidden = !open
  document.querySelector('[aria-controls=sidebar]').setAttribute('aria-expanded', String(open))
}
function clearQuery(resetView) {
  params = {...freshQuery(),sort:params.sort,view:resetView ? 'all' : params.view}
  $('query').value = $('year').value = $('journal').value = ''
}

async function act(el) {
  const {act:action,value} = el.dataset
  if ((scanning || savingMove) && action!=='close') return
  if (!catalog && !['grant','scan','add-root','close','sidebar'].includes(action)) {
    return notify('请先选择文献目录。', true)
  }
  switch(action) {
    case 'grant': return connect('grant')
    case 'sidebar': return sidebar($('shade').hidden)
    case 'collapse': {
      const closing = !collapsed.has(value)
      if (closing) collapsed.add(value)
      else collapsed.delete(value)
      el.setAttribute('aria-expanded', String(!closing))
      const head = el.parentElement
      head.nextElementSibling.inert = closing
      if (head.classList.contains('branch')) {
        el.setAttribute('aria-label',(closing?'展开':'收起')+head.querySelector('.nav-item span').textContent)
      }
      return
    }
    case 'view': params.view = value; break
    case 'section': params.section=params.section===value?'':value; break
    case 'section-menu': return sectionMenu(value)
    case 'section-new': return sectionForm(value)
    case 'section-tag': return editLabel('tag','create','',value)
    case 'section-edit': {
      const item=catalog.sections.find(s=>s.id===value)
      return sectionForm(item.parent,item)
    }
    case 'section-delete': return deleteSection(value)
    case 'section-assign': return moveTags(value)
    case 'tag':
    case 'group': {
      const key = action+'s'
      params[key] = params[key].includes(value) ? params[key].filter(n => n !== value) : [...params[key],value]
      break
    }
    case 'root': params.root = params.root === value ? '' : value; break
    case 'clear':
    case 'clear-all': clearQuery(action === 'clear-all'); break
    case 'prev':
    case 'next':
      params.offset += action === 'next' ? params.limit : -params.limit
      $('results').scrollTop = 0
      return search()
    case 'deselect':
      selected.clear()
      return batchState()
    case 'scan': return connect(catalog?'refresh':Disk.cached?'grant':'pick')
    case 'add-root': return connect('pick')
    case 'folders': return folders()
    case 'close': return dialog.close()
    case 'manage': return manage(value)
    case 'create': return editLabel(value, 'create')
    case 'root-rename': return editSource(value,'rename')
    case 'root-color': return editSource(value,'color')
    case 'root-delete': return editSource(value,'hide')
    case 'root-restore': return saveSource(value,'restore')
    case 'group-rename': return editLabel('group','rename',value,undefined,'name')
    case 'group-color': return editLabel('group','rename',value,undefined,'color')
    case 'group-delete': return editLabel('group','delete',value)
    case 'tag-rename': return editLabel('tag','rename',value,undefined,'name')
    case 'tag-color': return editLabel('tag','rename',value,undefined,'color')
    case 'tag-move': return moveTag(value)
    case 'tag-delete': return editLabel('tag','delete',value)
    case 'tag-edit': return editLabel('tag','rename',value)
    case 'label-edit': return editLabel(el.closest('[data-kind]').dataset.kind,'rename',value)
    case 'label-delete': return editLabel(el.closest('[data-kind]').dataset.kind,'delete',value)
    case 'assign': return assign(value,[...selected])
    case 'edit-tags':
    case 'edit-groups': return assign(action === 'edit-tags' ? 'tag' : 'group', [value], await api('show',{id:value}))
    case 'edit': return editPaper(await api('show',{id:value}))
    case 'details': return details(paper || await api('show',{id:value}))
    case 'rename': return renamePapers(value ? [value] : [...selected])
    case 'read':
    case 'notes': return read(value,action === 'notes')
    case 'open': return api('open',{id:value})
    case 'reveal': {
      const p=await api('show',{id:value})
      try { await navigator.clipboard.writeText(p.path); if(dialog.open) dialog.close(); notify('已复制 '+p.path) }
      catch { prompt('请复制相对路径',p.path) }
      return
    }
    case 'split':
      systemMode = !systemMode
      renderPaper(paper)
      return
    case 'back': return back()
    case 'settings': return settings()
    case 'import-history': return importHistory()
    case 'undo-import': return undoImport(value)
    case 'backup': {
      const result = await api('backup')
      await refresh()
      settings()
      const message = document.createElement('p')
      message.textContent = '已创建备份 ' + result.name
      dialog.querySelector('.exit').before(message)
      message.scrollIntoView({block:'nearest'})
      return
    }
    case 'restore': return confirmChange('从备份恢复',`将用 ${$('archives').value} 中的内容替换当前文献库。请先保存其他页面正在编辑的笔记。原始 PDF 不受影响。`,
      'restore',{name:$('archives').value},'确认恢复')
    default: return
  }
  sidebar(false)
  selectNav()
  return search(true)
}

document.addEventListener('click', event => {
  const el = event.target.closest('button[data-act]')
  if (!el || el.closest('#editor')) return
  if (dialog.contains(el)) runModal(() => act(el))
  else act(el).catch(fail)
})
document.addEventListener('change', event => {
  const el = event.target
  if (el.id === 'select-page' || el.dataset.paper) {
    const ids = el.dataset.paper ? [el.dataset.paper] : items.map(p => p.id)
    for (const id of ids) if (el.checked) selected.add(id); else selected.delete(id)
    batchState()
  } else if (['year','journal','mode','order'].includes(el.id)) {
    params[el.id === 'order' ? 'sort' : el.id] = el.value
    search(true).catch(fail)
  } else if (el.id === 'check-folders') {
    dialog.querySelectorAll('[name=tag-path]').forEach(box => { box.checked = el.checked })
  } else if (el.name === 'op') {
    $('create-name').hidden = el.value === 'remove'
    if ($('new-section-select')) $('new-section-select').hidden = el.value === 'remove'
  }
})
$('query').addEventListener('input', () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    params.q = $('query').value.trim()
    search(true).catch(fail)
  }, 180)
})
document.addEventListener('keydown', event => {
  if (paper || dialog.open || scanning || !catalog) return
  if (event.key === 'Escape' && !libraryPopup.matches(':popover-open')) sidebar(false)
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    $('query').focus()
    $('query').select()
  }
})
$('startup').hidden=true
$('library').hidden=false
authorize()
connect('auto')
