export const DEFAULT_BTS_PATTERN = String.raw`https://bts\.company\.net/[A-Z][A-Z0-9_]*-\d+/?(?:[?#]\S*)?`
export const BTS_KEY = 'chronicle:btsUrlPattern'

export function readBtsPattern() {
  try { return localStorage.getItem(BTS_KEY) ?? DEFAULT_BTS_PATTERN }
  catch { return DEFAULT_BTS_PATTERN }
}

export function validateBts(pattern: string) {
  if (pattern) {
    try {
      if (new RegExp('^(?:' + pattern + ')$').test('')) return 'bts.invalid'
    } catch { return 'bts.invalid' }
  }
  return ''
}

// Apply the configured rule to the entire URL. A capturing group must never
// replace the original link, even when the group only matches its numeric ID.
export function extractTickets(pattern: string, sources: string[]) {
  if (!pattern) return []
  const rule = new RegExp('^(?:' + pattern + ')$')
  const links = new Set<string>()
  for (const source of sources) {
    const candidates = /(?:^|[\s(【（[<"'`“‘:：，、。；,;])(https?:\/\/[^\s<>"'`“”‘’【】（），。；、]+)/gi
    // Separate adjacent URLs without splitting a comma inside a query parameter.
    for (const match of source.replace(/[,;](?=https?:\/\/)/gi, ' ').matchAll(candidates)) {
      const raw = match[1].replace(/[.,;:!?)\]}]+$/, '')
      if (raw.length > 4096 || raw.includes('\\') || !rule.test(raw)) continue
      try {
        const url = new URL(raw)
        if (!url.username && !url.password && ['http:', 'https:'].includes(url.protocol)) links.add(raw)
      } catch { /* ignore malformed URLs */ }
    }
  }
  return [...links]
}

export function ticketSources(html: string) {
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.content
  root.querySelectorAll('script,style').forEach(el => el.remove())
  root.querySelectorAll('br,p,div,li,pre,blockquote,h1,h2,h3,h4,td').forEach(el => el.after('\n'))
  return [root.textContent ?? '', ...Array.from(root.querySelectorAll('a[href]'), el => el.getAttribute('href')!)]
}
