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

// linkify treats many filename suffixes as URL hosts, including .md and .py.
// Keep website TLDs such as .com/.io/.dev autolinked when the user omitted https://.
const FILE_AUTOLINK_EXT = /\.(?:md|markdown|mdx|py|pyi|rs|java|class|jar|kt|kts|swift|go|rb|php|c|h|cc|cpp|hpp|cs|m|mm|sh|bash|zsh|fish|ps1|bat|cmd|json|ya?ml|toml|xml|html?|css|scss|less|sql|txt|csv|tsv|log|lock|env|ini|cfg|conf|properties|gradle|plist|proto|graphql|wasm|map|zip|gz|tgz|tar|bz2|7z|rar|pdf|png|jpe?g|gif|webp|svg|ico|mov|mp4|mp3|wav|dmg|pkg|apk|ipa|app|exe|dll|dylib|so|a|o|bin|iso|docx?|xlsx?|pptx?|pages|numbers|key|rtf|odt|sqlite|db|patch|diff|vue|svelte|canvas)$/i

export function isProtocolLessFilename(value: string) {
  if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value)) return false
  if (/^(?:~?\/(?!\/)|[a-z]:[\\/]|file:)/i.test(value)) return FILE_AUTOLINK_EXT.test(value.split(/[\\/]/).pop() || '')
  const host = value.split(/[/?#]/)[0]
  return !!host && host.includes('.') && FILE_AUTOLINK_EXT.test(host)
}

export function shouldAutoLinkEditorUrl(url: string) {
  if (isProtocolLessFilename(url)) return false
  const hasProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(url)
  const hasMaybeProtocol = /^[a-z][a-z0-9+.-]*:/i.test(url)
  if (hasProtocol || hasMaybeProtocol && !url.includes('@')) return true
  const urlWithoutUserinfo = url.includes('@') ? url.split('@').pop()! : url
  const hostname = urlWithoutUserinfo.split(/[/?#:]/)[0]
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || !/\./.test(hostname)) return false
  return true
}

export function isFilenameAutolink(href: string | null | undefined, text: string) {
  if (!href) return false
  const label = text.trim()
  if (!label || /\s/.test(label) || !isProtocolLessFilename(label)) return false
  let decoded = href
  try { decoded = decodeURI(href) } catch { /* keep the raw href */ }
  const normalized = decoded.replace(/\/$/, '')
  if (!/^https?:\/\//i.test(normalized)) return false
  return normalized.replace(/^https?:\/\//i, '').toLowerCase() === label.toLowerCase()
}

export function unwrapFilenameAutolinks(root: ParentNode) {
  for (const anchor of Array.from(root.querySelectorAll('a[href]'))) {
    if (!isFilenameAutolink(anchor.getAttribute('href'), anchor.textContent || '')) continue
    anchor.replaceWith(...Array.from(anchor.childNodes))
  }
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
  const maybeAutolink = /<a\b/i.test(html)
  if (!maybeAutolink && !html.includes('/') && !html.includes('\\')) return html
  const rule = fileRule(pattern)
  const template = document.createElement('template')
  template.innerHTML = html
  unwrapFilenameAutolinks(template.content)
  template.content.normalize()
  if (!rule) return template.innerHTML
  if (!template.innerHTML.includes('/') && !template.innerHTML.includes('\\')) return template.innerHTML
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
