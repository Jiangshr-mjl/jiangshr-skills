// Bibliographic evidence only. No filesystem access. The DOI client is opt-in.
globalThis.Bibliography = (() => {
  'use strict'
  const text = value => String(value??'').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,' ')
    .replace(/\s+/g,' ').trim()
  const key = value => text(value).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
  const unique = list => [...new Set(list.filter(Boolean))]
  const yearOf = s => {
    const values=unique(text(s).split(/(?:\bdoi\b|https?:|10\.\d{4,9}\/)/i)[0].match(/\b(?:18|19|20)\d{2}\b/g)||[])
    return values.length===1 && +values[0]<=new Date().getFullYear()+1 ? values[0] : ''
  }

  // Full titles and common publisher variants. Never invent a journal abbreviation.
  const journals = [
    ['J Atmos Sci','Journal of the Atmospheric Sciences','Journal of Atmospheric Sciences'],
    ['J Clim','Journal of Climate','J Climate'],
    ['Mon Wea Rev','Monthly Weather Review','Mon Weather Rev'],
    ['J Hydrometeorol','Journal of Hydrometeorology'],
    ['J Appl Meteorol Climatol','Journal of Applied Meteorology and Climatology','J Appl Meteor Climatol'],
    ['J Appl Meteorol','Journal of Applied Meteorology'],
    ['J Atmos Ocean Technol','Journal of Atmospheric and Oceanic Technology','J Atmos Oceanic Technol'],
    ['Bull Am Meteorol Soc','Bulletin of the American Meteorological Society','Bull Amer Meteor Soc'],
    ['Weather Forecast','Weather and Forecasting'],
    ['J Geophys Res Atmos','Journal of Geophysical Research: Atmospheres','JGR Atmospheres'],
    ['J Geophys Res Oceans','Journal of Geophysical Research: Oceans'],
    ['J Adv Model Earth Syst','Journal of Advances in Modeling Earth Systems','J Adv Model Earth Sys'],
    ['Geophys Res Lett','Geophysical Research Letters'],
    ['Rev Geophys','Reviews of Geophysics'],
    ['Earth Space Sci','Earth and Space Science'],
    ['Water Resour Res','Water Resources Research'],
    ['Atmos Chem Phys','Atmospheric Chemistry and Physics'],
    ['Atmos Meas Tech','Atmospheric Measurement Techniques'],
    ['Geosci Model Dev','Geoscientific Model Development'],
    ['Hydrol Earth Syst Sci','Hydrology and Earth System Sciences'],
    ['Earth Syst Sci Data','Earth System Science Data'],
    ['Atmos Res','Atmospheric Research'],
    ['Atmos Environ','Atmospheric Environment'],
    ['Atmos Sci Lett','Atmospheric Science Letters'],
    ['Adv Atmos Sci','Advances in Atmospheric Sciences'],
    ['Clim Dyn','Climate Dynamics'],
    ['Clim Past','Climate of the Past'],
    ['J Meteorol Soc Jpn','Journal of the Meteorological Society of Japan'],
    ['Q J R Meteorol Soc','Quarterly Journal of the Royal Meteorological Society','Quart J Royal Meteoro Soc'],
    ['Int J Climatol','International Journal of Climatology'],
    ['Boundary-Layer Meteorol','Boundary-Layer Meteorology'],
    ['J Fluid Mech','Journal of Fluid Mechanics'],
    ['Phys Fluids','Physics of Fluids'],
    ['Phys Rev Lett','Physical Review Letters'],
    ['Phys Rev Fluids','Physical Review Fluids'],
    ['IEEE Trans Geosci Remote Sens','IEEE Transactions on Geoscience and Remote Sensing'],
    ['Remote Sens Environ','Remote Sensing of Environment'],
    ['Environ Res Lett','Environmental Research Letters'],
    ['Environ Sci Technol','Environmental Science & Technology','Environmental Science and Technology'],
    ['Sci Total Environ','Science of the Total Environment'],
    ['Proc Natl Acad Sci USA','Proceedings of the National Academy of Sciences',
      'Proceedings of the National Academy of Sciences of the United States of America','PNAS','Proc Natl Acad Sci U S A'],
    ['Nat Commun','Nature Communications'],['Nat Geosci','Nature Geoscience'],
    ['Nat Clim Chang','Nature Climate Change'],['Nat Rev Earth Environ','Nature Reviews Earth & Environment'],
    ['Commun Earth Environ','Communications Earth & Environment','Communications Earth and Environment'],
    ['Sci Adv','Science Advances'],['Sci Rep','Scientific Reports'],
    ['J Open Source Softw','Journal of Open Source Software'],
    ['Nature'],['Science'],['Cell'],['PLOS ONE'],['气象学报'],['大气科学'],['气象科学'],['高原气象'],
    ['气象'],['应用气象学报'],['大气科学学报'],['热带气象学报'],['气候与环境研究'],['气象与环境学报']
  ]
  const journalMap = new Map(journals.flatMap(([abbr,...aliases])=>[abbr,...aliases].map(s=>[key(s),abbr])))
  function journalOf(value) {
    const title=text(value).replace(/^(?:the\s+|journal\s*[:：]\s*)/i,'')
    // Match a whole title, or a title followed by a bibliographic locator.
    const first=title.split(/\s*(?:[|,;·，]|\s+(?:vol(?:ume)?\.?|issue|no\.?)\s+\d|\s+(?=\(?\d{1,4}\b))/i)[0]
    return journalMap.get(key(title)) || journalMap.get(key(first)) || ''
  }

  const doiPattern=/\b10\.\d{4,9}\/[-._;()/:a-z0-9+]+/ig
  function dois(value) {
    return (text(value).match(doiPattern)||[]).map(s=>{
      s=s.toLowerCase().replace(/[.,;:]+$/,'')
      while (s.endsWith(')') && s.split(')').length>s.split('(').length) s=s.slice(0,-1)
      return s
    }).filter(s=>s.length<=220 && !s.includes('..') && /[a-z0-9)]$/i.test(s))
  }

  function validTitle(s) {
    return key(s).length>=6 && s.length<=520 && /\p{L}/u.test(s) &&
      !/^(?:untitled|unknown|microsoft (?:word|powerpoint)|research article|original article|article|preprint|manuscript|supporting information|abstract|doi\b|https?:)|\.(?:pdf|docx?)$/i.test(s) &&
      !s.includes('�')
  }
  function family(value) {
    const s=text(value)
    if (!s || s.length>90 || !/^[\p{L}\p{M}][\p{L}\p{M}'’ \-]*$/u.test(s) ||
        /\b(?:author|authors|anonymous|unknown|editor|editors|institute|university|society|team|consortium|group|research|test|user|admin|office|press|publishing|department|association|center|centre|laboratory|inc|elsevier|wiley|springer|et al)\b/i.test(s)) return ''
    return key(s).length>1 || /^\p{Script=Han}$/u.test(s) ? s : ''
  }
  function surname(value) {
    const name=text(value).replace(/^by\s+/i,'').split(/\s*(?:;|，|、|&|\band\b|\bet al\b)\s*/i)[0]
      .replace(/[\d*†‡§⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu,'').replace(/,?\s+(?:Jr|Sr|III|IV)\.?$/,'').trim()
    if (/[\p{Script=Han}]/u.test(name)) {
      const first=name.split(/[,；\s]/)[0]
      if (first.length===1) return family(first)
      if (!/^\p{Script=Han}{2,4}$/u.test(first)) return ''
      const compound=first.match(/^(欧阳|司马|上官|诸葛|夏侯|皇甫|令狐|慕容|东方|尉迟|司徒|公孙|宇文|长孙|南宫)/)
      if (compound) return compound[1]
      // Avoid guessing for unfamiliar names, organisations and transliterations.
      return first.length<=3 && /^[王李张刘陈杨黄赵吴周徐孙马朱胡郭何林高罗郑梁谢宋唐许韩冯邓曹彭曾萧肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱侯江尹薛闫段雷龙史陶黎贺顾毛郝龚邵万钱洪邢严乔戴邸]/.test(first)?first[0]:''
    }
    if (/[=@:()\/]/.test(name) || /\b(?:university|department|school|faculty|institute|center|lab|research|laboratory|society|press)\b/i.test(name)) return ''
    const parts=name.split(',')[0].trim().split(/\s+/)
    if (parts.length>6 || /\.$/.test(parts.at(-1))) return ''
    const particle=/^(?:de|del|das|di|le|la|da|do|dos|du|el|van|von|der|den|ten|ter|al|st\.?)$/i
    let i=parts.length-1
    while (i>0 && particle.test(parts[i-1])) i--
    if (parts.slice(0,i).some(p=>!/^[\p{L}\p{M}.'’\-]+$/u.test(p))) return ''
    return family(parts.slice(i).join(' '))
  }

  function bylineMatches(line,author) {
    if (!line || !author) return false
    const first=text(line).split(/[,;，、&]|\band\b|\bet al\b/i)[0]
    if (/[\p{Script=Han}]/u.test(author)) return first.startsWith(author)
    const words=s=>s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().match(/\p{L}+/gu)||[]
    const clean=s=>' '+words(s).join(' ')+' '
    return clean(first).includes(clean(author))
  }

  // Some publishers put the journal only in the first-page self-citation after the
  // full title. Do not classify a journal by mentions elsewhere in the article.
  function citationJournal(page,title) {
    const needle=key(title)
    if (needle.length<12) return ''
    const full=key(page.map(l=>l.text).join(' '))
    const pos=full.lastIndexOf(needle)
    if (pos===full.indexOf(needle)) return ''
    const tail=full.slice(pos+needle.length)
    for (const [name,abbr] of journalMap) {
      if (tail.startsWith(name) && /^\d/.test(tail.slice(name.length))) return abbr
    }
    return ''
  }

  function heading(lines) {
    const top=lines.slice(0,20)
    const eligible=top.filter(l=>validTitle(l.text) && !journalOf(l.text) &&
      !/^(?:journal|volume|vol\.|received|published|copyright|©|authors?|keywords?|期刊|作者)\b/i.test(l.text))
    const size=Math.max(0,...eligible.map(l=>l.size))
    const i=top.indexOf(eligible.find(l=>l.size===size))
    if (i<0) return {}
    const title=[top[i].text]
    let end=i+1
    while (end<top.length && end-i<4 && Math.abs(top[end].size-size)<0.45 &&
            !/^(?:authors?|by|abstract|doi|received|published)\b/i.test(top[end].text) &&
            !journalOf(top[end].text)) title.push(top[end++].text)
    const next=top[end]
    // Untagged body text or a tie in font sizes is insufficient evidence.
    if (!next || size<next.size*1.13 || !validTitle(title.join(' '))) return {}
    return {title:title.join(' '),byline:next.text}
  }

  function attachment(name,lines,title) {
    const stem=name.slice(0,-4)
    const hints=[stem,...lines.slice(0,5),title].join('\n')
    const kind=/(?:peer[ _-]?review(?:\s+(?:file|material|report))?\b|reviewer\s+(?:comments|reports?)|referee report|审稿意见)/i.test(hints)
      ? 'PeerReview' : /(?:supp(?:l(?:ement(?:ary|al)?)?)?[ _-]*(?:material|information|data|file|fig|table|appendix)|supporting (?:information|material)|(?:^|[._ -])(?:si|supp|suppl|supplement(?:ary|al)?|moesm|sapp|sm)\d*(?:[._ -]|$)|补充材料)/im.test(hints) ? 'SI' : ''
    return {kind,label:kind?stem:''}
  }

  function local({fields,lines},name,seed={}) {
    const field=(...names)=>names.map(n=>text(fields.get(n))).find(Boolean)||''
    const page=lines.map(l=>({size:l.size,text:text(l.text)})).filter(l=>l.text)
    const header=[]
    for (const line of page) {
      if (/^(?:references\b|bibliography\b|参考文献)/i.test(line.text)) break
      header.push(line.text)
      if (header.length>=55) break
    }
    const front=header.join('\n')
    const label=pattern=>text(front.match(pattern)?.[1])
    const issues=[]
    const problem=reason=>{if (!issues.includes(reason)) issues.push(reason)}
    const pdfDoi=unique(['prism:doi','crossmark:doi','doi','pdfx:doi','dc:identifier']
      .flatMap(n=>dois(field(n))))
    const explicit=header.filter(s=>/\bdoi\s*(?:[:：]|10\.)|\bdoi\.org\/|^10\.\d{4,9}\//i.test(s))
    const identifiers=unique([...pdfDoi,...explicit.flatMap(dois),...dois(field('subject'))])
    if (identifiers.length>1) problem('首页有多个 DOI')
    const doi=identifiers.length===1?identifiers[0]:''

    const inferred=heading(page)
    const declared=label(/^(?:title|article title|标题|题目)\s*[:：]\s*(.+)$/im)
    const titles=[declared,field('dc:title'),field('title')].filter(validTitle)
    const printed=s=>key(front).includes(key(s))
    const title=titles.find(printed)||inferred.title||titles[0]||''
    if (titles.some(t=>key(title)!==key(t))) problem('题目来源不一致')
    const titleOnPage=!!title && printed(title)
    const authorLine=label(/^(?:authors?|first author|作者|第一作者)\s*[:：]\s*(.+)$/im)
    const fromLine=surname(authorLine)
    const structured=family(field('familyname','firstauthorlastname','firstauthorsurname','surname'))
    const authors=unique([structured,fromLine,surname(field('dc:creator')),surname(field('author'))])
    const byline=authorLine || (key(inferred.title)===key(title)?inferred.byline:'')
    const author=authors[0]||surname(byline)
    if (authors.some(a=>key(a)!==key(author))) problem('第一作者来源不一致')
    const authorOnPage=byline?bylineMatches(byline,author):header.slice(0,16).some(s=>
      !journalOf(s) && !key(title).includes(key(s)) && bylineMatches(s,author))
    if (author && byline && !authorOnPage) problem('第一作者与首页署名不一致')

    const subject=field('subject')
    const printJournal=label(/^(?:journal(?: name)?|期刊|刊名)\s*[:：]\s*(.+)$/im)
    const pub=field('prism:publicationname','journal','journalname','pdfx:journal','publicationname')
    const locators=[printJournal,pub,subject,...header.slice(0,16)].filter(s=>journalOf(s))
    const abbr=unique([...locators.map(journalOf),citationJournal(page,title)])
    if (abbr.length>1) problem('期刊来源不一致')
    const journal=abbr[0]||''
    const printedYear=label(/^(?:publication year|published in print|year|发表年份|年份|出版年)\s*[:：]\s*(.+)$/im)
    const dates=[printedYear,field('prism:coverdate','publicationyear','pdfx:year','year','coverdate'),
      ...locators,...header.filter(s=>/^(?:(?:\d{1,2}\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\b|vol(?:ume)?[. ]+\d)/i.test(s))]
    const printYears=unique(dates.map(yearOf))
    const years=printYears.length?printYears:unique([field('prism:publicationdate'),
      ...header.filter(s=>/^published(?: online)?\b/i.test(s))].map(yearOf))
    if (years.length>1) problem('发表年份来源不一致')
    const year=years[0]||''
    const extra=attachment(name,header,title)
    const kind=seed.kind||extra.kind
    const labelText=seed.label||extra.label
    if (kind && (!labelText || !validTitle(title) || /^(?:supplement|supporting|peer[ -]?review)/i.test(title)))
      problem('附件需核对正文题目和标识')
    const found={title,author,journal,year,doi,kind,label:labelText}
    for (const k of ['title','author','journal','year']) {
      const previous=seed[k]
      if (!previous) continue
      const norm=s=>key(k==='journal'?journalOf(s)||s:s)
      if (found[k] && norm(found[k])!==norm(previous)) problem('文件名与书目信息不一致')
      if (!found[k]) found[k]=previous
    }
    const singleByline=doi && /^\p{Lu}[\p{L}.'’\-]+(?:\s+(?:de|del|van|von|der|da|dos|\p{Lu}[\p{L}.'’\-]+)){1,4}$/u.test(byline||'')
    const verified=!!(titleOnPage && authorOnPage && journal && year && (authors.length || singleByline ||
      (inferred.byline && /(?:\band\b|,|;|&)/i.test(inferred.byline))))
    return {found,verified,issues,header:front,source:'本地 PDF',onlineYear:!printYears.length && !!year}
  }

  // Strip Crossref's inline JATS formatting without parsing HTML or loading external resources.
  function plain(value) {
    return text(String(value||'').replace(/<[^>]*>/g,'')
      .replace(/&(amp|lt|gt|quot|apos|nbsp);/g,(_,k)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[k]))
  }

  function corroborate(local,m) {
    if (typeof m?.DOI!=='string' || m.DOI.toLowerCase()!==local.found.doi || m.type!=='journal-article')
      return {...local,issues:[...local.issues,'Crossref 未返回匹配的期刊论文']}
    const full=plain(m['container-title']?.[0])
    const short=plain(m['short-container-title']?.[0]).replaceAll('.','')
    const journal=journalOf(full)||journalOf(short)||
      (/^[\p{L}][\p{L} &\-]{1,52}$/u.test(short) && short!==full ? short:'')
    const date=k=>yearOf(m[k]?.['date-parts']?.[0]?.[0])
    const year=date('published-print')||date('published-online')||date('published')||date('issued')
    const title=plain(m.title?.[0])
    const author=family(m.author?.[0]?.family)
    const remote={title:validTitle(title)?title:'',author,journal,year}
    const issues=[...local.issues]
    const found={...local.found}
    for (const [k,value] of Object.entries(remote)) {
      if (!value) continue
      if (k==='year' && local.onlineYear && date('published-print')) found.year=value
      else if (found[k] && key(k==='journal'?journalOf(found[k])||found[k]:found[k])!==key(value))
        issues.push('Crossref 与本地信息不一致')
      else found[k]=value
    }
    if (issues.length) return {...local,issues:unique(issues),verified:false}
    const matches=remote.title && (key(local.header).includes(key(title)) || key(local.found.title)===key(title))
    if (!matches) return {...local,issues:['无法核对 Crossref 题目'],verified:false}
    return {...local,found,verified:!!(author && journal && year),source:'Crossref'}
  }

  // One scan, one sequential public Crossref client. Only the DOI leaves this computer.
  function client() {
    let last=0, paused=false
    return async result=>{
      const doi=result.found.doi
      if (!doi || result.issues.length || dois(doi)[0]!==doi) return result
      const fallback=()=>({...result,notice:'联网核实不可用，已按本地信息处理'})
      if (paused || navigator.onLine===false) return fallback()
      const wait=last+500-Date.now()
      if (wait>0) await new Promise(resolve=>setTimeout(resolve,wait))
      last=Date.now()
      try {
        const response=await fetch('https://api.crossref.org/works/'+encodeURIComponent(doi),{
          credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
          cache:'no-store',signal:AbortSignal.timeout(6500)
        })
        if (!response.ok) {
          if (response.status!==404) paused=true
          return fallback()
        }
        return corroborate(result,(await response.json()).message)
      } catch {
        paused=true
        return fallback()
      }
    }
  }

  return {local,client,corroborate}
})()
