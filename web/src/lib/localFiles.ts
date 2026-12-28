export type FileReference = { from: number; to: number; path: string }

// Local paths only. Never turn a network URL, task mention or existing attachment into a file read.
export function localPath(value: string): string | null {
  let path = value
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (url.host || url.searchParams.has('chronicle_attachment')) return null
      path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1')
    } catch { return null }
  }
  if (!/^(?:~?\/(?!\/)|[a-z]:[\\/])/i.test(path) || /[\x00-\x1f]/.test(path)) return null
  if (path.split(/[\\/]/).includes('..') || /[\\/]$/.test(path)) return null
  return path
}

// Quotes delimit paths with spaces. Keep surrounding Markdown and sentence punctuation intact.
const fileToken = /(?:^|[\s(\[<（【，。；：、=:"'`“‘])((?:file:\/\/|~?\/(?!\/)|[a-z]:[\\/])(?:\\ |[^\s<>"'`“”‘’，。；：、【】（）])+)/gi
const terminator = /[.,;:!?)\]}>，。！？]+$/
export function fileReferences(text: string): FileReference[] {
  const refs: FileReference[] = []
  const regex = new RegExp(fileToken)
  let match: RegExpExecArray | null
  while ((match = regex.exec(text))) {
    const from = regex.lastIndex - match[1].length
    const quote = text[from - 1]
    const endQuote = quote === '“' ? '”' : quote === '‘' ? '’' : quote
    const end = endQuote && /["'`”’]/.test(endQuote) ? text.indexOf(endQuote, from) : -1
    const quoted = end > from && !/[\r\n]/.test(text.slice(from, end))
    let raw = quoted ? text.slice(from, end) : match[1].replace(terminator, '')
    if (quoted) regex.lastIndex = end
    else if (!/\.[a-z0-9_+-]{1,20}$/i.test(raw) && !raw.startsWith('file:')) {
      // Finder paths often contain unquoted spaces, e.g. ~/Library/Application Support/Plan.md.
      // Do not swallow a second path or URL when looking for the file extension.
      const suffix = text.slice(regex.lastIndex, from + 4096)
        .match(/^ (?![~\/])(?:(?! [~\/])[^\r\n<>:"'`，。；：、,;])+?\.[a-z0-9_+-]{1,20}(?=$|[\s,;.!?，。；：、)\]])/i)
      if (suffix) {
        raw = match[1] + suffix[0]
        regex.lastIndex += suffix[0].length
      }
    }
    if (raw.length > 4096 || /[?#]/.test(raw) && !/^file:/i.test(raw)) continue
    const path = localPath(raw.replace(/\\ /g, ' '))
    if (!path) continue
    const name = path.split(/[\\/]/).pop()!
    if (!quoted && !/^file:/i.test(raw) && !/(?:\.[a-z0-9_+-]{1,20}|^README|^Makefile|^Dockerfile|^LICENSE)$/i.test(name)) continue
    refs.push({ from, to: from + raw.length, path })
  }
  return refs
}

export function withLocalFileLinks(html: string, { stripNavigation = false } = {}) {
  if (!html.includes('/') && !html.includes('\\')) return html
  const template = document.createElement('template')
  template.innerHTML = html
  // Ignore data attributes copied from other documents. Only detected paths are interactive.
  template.content.querySelectorAll('[data-local-file]').forEach(el => el.removeAttribute('data-local-file'))
  // Preserve local link labels even in activity excerpts where href is stripped.
  if (stripNavigation) {
    for (const anchor of template.content.querySelectorAll('a[href]')) {
      const href = anchor.getAttribute('href')!
      if (!/^file:\/\//i.test(href) || anchor.hasAttribute('data-file-path')) continue
      const path = localPath(href)
      if (!path) continue
      const link = document.createElement('span')
      link.dataset.localFile = path
      link.setAttribute('role', 'link')
      link.tabIndex = 0
      link.append(...Array.from(anchor.childNodes))
      if (!link.textContent) link.textContent = path
      anchor.replaceWith(link)
    }
  }
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  for (const node of nodes) {
    if (node.parentElement?.closest('a,button,script,style,[data-local-file]')) continue
    const refs = fileReferences(node.data)
    if (!refs.length) continue
    const fragment = document.createDocumentFragment()
    let start = 0
    for (const ref of refs) {
      const link = document.createElement('span')
      link.dataset.localFile = ref.path
      link.setAttribute('role', 'link')
      link.tabIndex = 0
      link.textContent = node.data.slice(ref.from, ref.to)
      fragment.append(node.data.slice(start, ref.from), link)
      start = ref.to
    }
    fragment.append(node.data.slice(start))
    node.replaceWith(fragment)
  }
  return template.innerHTML
}
