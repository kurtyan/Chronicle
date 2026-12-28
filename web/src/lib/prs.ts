import { extractUrls, htmlUrlSources, validateUrlPattern } from './urlLinks'

export const DEFAULT_PR_PATTERN = String.raw`https://(?:www\.)?github\.com/[^/\s]+/[^/\s]+/pull/\d+(?:/[^\s?#]*)?/?(?:[?#]\S*)?`
export const PR_KEY = 'chronicle:prUrlPattern'

export function readPrPattern() {
  try { return localStorage.getItem(PR_KEY) ?? DEFAULT_PR_PATTERN }
  catch { return DEFAULT_PR_PATTERN }
}

export function validatePr(pattern: string) {
  return validateUrlPattern(pattern, 'pr.invalid')
}

export const extractPrs = extractUrls
export const prSources = htmlUrlSources

export function prLabel(url: string) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    const pull = parts.findIndex(part => part === 'pull' || part === 'merge_requests')
    const repo = parts[pull - 1] === '-' ? parts[pull - 2] : parts[pull - 1]
    if (repo && parts[pull + 1]) return `${repo}#${parts[pull + 1]}`
    return parts.pop() || url
  } catch { return url }
}
