import { validateUrlPattern } from './urlLinks'

export type FileReference = { from: number; to: number; path: string }

export const FILE_KEY = 'chronicle:filePathPattern'
export const FILE_PATTERN_EVENT = 'chronicle:file-pattern'
// Match the normalized local path. Users can tighten this to a folder such as /Users/kuyan/IdeaProjects/.+
export const DEFAULT_FILE_PATTERN = String.raw`(?:~?/(?:[^/\n]+/)*(?:[^/\n]+\.[A-Za-z0-9_+-]{1,20}|README|Makefile|Dockerfile|LICENSE)|[A-Za-z]:[\\/](?:[^\\/\n]+[\\/])*[^\\/\n]+\.[A-Za-z0-9_+-]{1,20})`

export function readFilePattern() {
  try { return localStorage.getItem(FILE_KEY) ?? DEFAULT_FILE_PATTERN }
  catch { return DEFAULT_FILE_PATTERN }
}

export function validateFilePattern(pattern: string) {
  return validateUrlPattern(pattern, 'file.invalid')
}

export function saveFilePattern(pattern: string) {
  localStorage.setItem(FILE_KEY, pattern)
  window.dispatchEvent(new Event(FILE_PATTERN_EVENT))
}

function fileRule(pattern: string) {
  if (!pattern) return null
  try { return new RegExp('^(?:' + pattern + ')$') }
  catch { return null }
}

// Local paths only. Never turn a network URL, task mention or existing attachment into a file read.
export function localPath(value: string): string | null {
  let path = value.replace(/:\d+(?::\d+)?$/, '')
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path)
      if (url.host || url.searchParams.has('chronicle_attachment')) return null
      path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1')
    } catch { return null }
  }
  if (!/^(?:~?\/(?!\/)|[a-z]:[\\/])/i.test(path) || /[\x00-\x1f]/.test(path)) return null
  if (path.split(/[\\/]/).includes('..') || /[\\/]$/.test(path)) return null
  return path
}

// Quotes delimit paths with spaces. Keep surrounding Markdown and sentence punctuation intact.
// A path may follow Chinese text without a space, but must not start inside an ASCII URL or word.
const fileToken = /(?:^|[^A-Za-z0-9._~:/?#\\-])((?:file:\/\/|~?\/(?!\/)|[a-z]:[\\/])(?:\\ |[^\s<>"'`“”‘’，。；：、【】（）])+)/gi
const terminator = /[.,;:!?)\]}>，。！？]+$/
export function fileReferences(text: string, pattern = readFilePattern()): FileReference[] {
  const rule = fileRule(pattern)
  if (!rule) return []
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
    else if (!/\.[a-z0-9_+-]{1,20}(?::\d+(?::\d+)?)?$/i.test(raw) && !raw.startsWith('file:')) {
      // Finder paths often contain unquoted spaces, e.g. ~/Library/Application Support/Plan.md.
      // Do not swallow a second path or URL when looking for the file extension.
      const suffix = text.slice(regex.lastIndex, from + 4096)
        .match(/^ (?![~\/])(?:(?! [~\/])[^\r\n<>:"'`，。；：、,;])+?\.[a-z0-9_+-]{1,20}(?::\d+(?::\d+)?)?(?=$|[\s,;.!?，。；：、)\]])/i)
      if (suffix) {
        raw = match[1] + suffix[0]
        regex.lastIndex += suffix[0].length
      }
    }
    const located = raw.replace(/:\d+(?::\d+)?$/, '')
    if (located.length > 4096 || /[?#]/.test(located) && !/^file:/i.test(located)) continue
    const path = localPath(located.replace(/\\ /g, ' '))
    if (!path || !rule.test(path)) continue
    refs.push({ from, to: from + located.length, path })
  }
  return refs
}

export function withLocalFileLinks(html: string, { stripNavigation = false, pattern = readFilePattern() } = {}) {
  if (!html.includes('/') && !html.includes('\\')) return html
  const rule = fileRule(pattern)
  if (!rule) return html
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
      if (!path || !rule.test(path)) continue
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
    const refs = fileReferences(node.data, pattern)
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
