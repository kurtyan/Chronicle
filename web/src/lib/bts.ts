import { extractUrls, htmlUrlSources, validateUrlPattern } from './urlLinks'

export const DEFAULT_BTS_PATTERN = String.raw`https://bts\.company\.net/[A-Z][A-Z0-9_]*-\d+/?(?:[?#]\S*)?`
export const BTS_KEY = 'chronicle:btsUrlPattern'

export function readBtsPattern() {
  try { return localStorage.getItem(BTS_KEY) ?? DEFAULT_BTS_PATTERN }
  catch { return DEFAULT_BTS_PATTERN }
}

export function validateBts(pattern: string) {
  return validateUrlPattern(pattern, 'bts.invalid')
}

export const extractTickets = extractUrls
export const ticketSources = htmlUrlSources
