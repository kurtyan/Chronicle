import { test, expect } from '@playwright/test'
import { extractTickets, validateBts, DEFAULT_BTS_PATTERN } from '../web/src/lib/bts'
import { fileReferences, localPath } from '../web/src/lib/localFiles'

test('only complete ticket URLs are collected, deduplicated and preserved including the project key', () => {
  const url = 'https://bts.company.net/AADE-6613'
  const other = 'https://bts.company.net/AB-123'
  expect(extractTickets(DEFAULT_BTS_PATTERN, [`参考：${url}，${other}。`, url])).toEqual([url, other])
  const withParams = url + '?view=a,b&tab=details#note-2'
  expect(extractTickets(DEFAULT_BTS_PATTERN, [withParams + ',' + other])).toEqual([withParams, other])
  expect(extractTickets(DEFAULT_BTS_PATTERN, ['AADE-6613', 'https://other.net/AADE-6613', url + 'abc', url + '/more', 'https://bts.company.net/AADE-', '6613'])).toEqual([])
  expect(extractTickets('https://bts\\.company\\.net/AADE-(\\d+)', [url])).toEqual([url])
  expect(extractTickets('', [url])).toEqual([])
})
test('ticket matches require HTTP(S) addresses even for broad rules', () => {
  expect(extractTickets('.+', ['javascript:alert(1) file:///tmp/a.md https://user:pass@example.com/ticket'])).toEqual([])
  for (const pattern of ['[', '.*']) expect(validateBts(pattern)).toBeTruthy()
})
test('local path matching preserves punctuation and handles quotes, encoded URLs and Windows paths', () => {
  const text = '参考：/Users/me/工作.md，(~/demo.ts) "/tmp/file name.txt" file:///tmp/a%20b.md C:\\work\\main.rs.'
  expect(fileReferences('Open ~/Library/Application Support/a file.md and /tmp/next.txt').map(r => r.path))
    .toEqual(['~/Library/Application Support/a file.md', '/tmp/next.txt'])
  const results = fileReferences(text)
  expect(results.map(r => r.path)).toEqual(['/Users/me/工作.md', '~/demo.ts', '/tmp/file name.txt', '/tmp/a b.md', 'C:\\work\\main.rs'])
  expect(results.map(r => text.slice(r.from, r.to))).toContain('file:///tmp/a%20b.md')
})
test('paths do not match web addresses, task mentions, attachments or remote file hosts', () => {
  expect(fileReferences('https://example.com/path/file.md //example.org/foo.pdf /today?task=T1 file:///a.md?chronicle_attachment=1')).toEqual([])
  for (const path of ['file://server/share/file.txt', 'file:///tmp/a%00.md', '/tmp/../secret', 'file:///bad%xx', 'https://host/doc.md']) expect(localPath(path)).toBeNull()
})
