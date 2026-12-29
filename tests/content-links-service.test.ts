import { test, expect } from '@playwright/test'
import { extractTickets, validateBts, DEFAULT_BTS_PATTERN } from '../web/src/lib/bts'
import { dayScriptUrlSources } from '../web/src/lib/dayScript'
import { extractPrs, validatePr, DEFAULT_PR_PATTERN, prLabel } from '../web/src/lib/prs'
import { DEFAULT_FILE_PATTERN, fileReferences, isFilenameAutolink, localPath, shouldAutoLinkEditorUrl, validateFilePattern } from '../web/src/lib/localFiles'

test('Focus document sources keep plain URLs and link hrefs without task mentions', () => {
  const sources = dayScriptUrlSources({
    type: 'doc',
    content: [{
      type: 'paragraph',
      content: [
        { type: 'text', text: 'https://bts.company.net/AADE-6613 ' },
        { type: 'text', text: 'repo#42', marks: [{ type: 'link', attrs: { href: 'https://github.com/acme/app/pull/42' } }] },
        { type: 'text', text: ' @task', marks: [{ type: 'link', attrs: { href: '/today?task=T0000000001', taskId: 'T0000000001' } }] },
      ],
    }],
  })
  expect(extractTickets(DEFAULT_BTS_PATTERN, sources)).toEqual(['https://bts.company.net/AADE-6613'])
  expect(extractPrs(DEFAULT_PR_PATTERN, sources)).toEqual(['https://github.com/acme/app/pull/42'])
})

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
test('only complete pull request URLs are collected, including files tabs and query strings', () => {
  const url = 'https://github.com/example/repo/pull/42'
  const other = 'https://www.github.com/example/repo/pull/43/files'
  expect(extractPrs(DEFAULT_PR_PATTERN, [`参考：${url}，${other}。`, url])).toEqual([url, other])
  const withParams = url + '?diff=split#discussion'
  expect(extractPrs(DEFAULT_PR_PATTERN, [withParams + ',' + other])).toEqual([withParams, other])
  expect(extractPrs(DEFAULT_PR_PATTERN, ['#42', 'https://github.com/example/repo/issues/42', url + 'abc', 'https://gitlab.com/example/repo/-/merge_requests/42'])).toEqual([])
  expect(extractPrs('https://github\\.com/example/repo/pull/(\\d+)', [url])).toEqual([url])
  expect(extractPrs('', [url])).toEqual([])
  expect(prLabel(url)).toBe('repo#42')
  expect(prLabel(other)).toBe('repo#43')
})
test('pull request matches require HTTP(S) addresses even for broad rules', () => {
  expect(extractPrs('.+', ['javascript:alert(1) file:///tmp/a.md https://user:pass@example.com/pull/1'])).toEqual([])
  for (const pattern of ['[', '.*']) expect(validatePr(pattern)).toBeTruthy()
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
test('IdeaProjects paths match after Chinese text and editor line numbers', () => {
  expect(fileReferences('查看/Users/kuyan/IdeaProjects/foo.ts').map(r => r.path)).toEqual(['/Users/kuyan/IdeaProjects/foo.ts'])
  expect(fileReferences('打开file:///Users/kuyan/IdeaProjects/bar.md').map(r => r.path)).toEqual(['/Users/kuyan/IdeaProjects/bar.md'])
  expect(fileReferences('/Users/kuyan/IdeaProjects/foo.ts:12').map(r => r.path)).toEqual(['/Users/kuyan/IdeaProjects/foo.ts'])
  expect(fileReferences('/Users/kuyan/IdeaProjects/foo.ts:12:3').map(r => r.path)).toEqual(['/Users/kuyan/IdeaProjects/foo.ts'])
  expect(fileReferences('/Users/kuyan/IdeaProjects/foo.ts:12').map(r => '/Users/kuyan/IdeaProjects/foo.ts:12'.slice(r.from, r.to))).toEqual(['/Users/kuyan/IdeaProjects/foo.ts'])
  expect(fileReferences('/Users/kuyan/IdeaProjects/Chronicle')).toEqual([])
  expect(fileReferences('查看/Users/kuyan/IdeaProjects/foo.ts', '/Users/kuyan/IdeaProjects/.+')).toEqual([
    expect.objectContaining({ path: '/Users/kuyan/IdeaProjects/foo.ts' }),
  ])
  expect(fileReferences('/Users/other/foo.ts', '/Users/kuyan/IdeaProjects/.+')).toEqual([])
  expect(fileReferences('/Users/kuyan/IdeaProjects/foo.ts', '')).toEqual([])
  expect(validateFilePattern('[')).toBeTruthy()
  expect(validateFilePattern('.*')).toBeTruthy()
  expect(fileReferences('/Users/kuyan/IdeaProjects/foo.ts', DEFAULT_FILE_PATTERN).map(r => r.path)).toEqual(['/Users/kuyan/IdeaProjects/foo.ts'])
})
test('filename autolinks stay out of editor URL detection while real hosts still link', () => {
  expect(shouldAutoLinkEditorUrl('AGENTS.md')).toBe(false)
  expect(shouldAutoLinkEditorUrl('button-agent-trigger-round-2-implementation-plan.md')).toBe(false)
  expect(shouldAutoLinkEditorUrl('script.py')).toBe(false)
  expect(shouldAutoLinkEditorUrl('/Users/kuyan/IdeaProjects/Chronicle/AGENTS.md')).toBe(false)
  expect(shouldAutoLinkEditorUrl('https://coupang.ghe.com/coupang/open_auto_mapping/pull/479')).toBe(true)
  expect(shouldAutoLinkEditorUrl('example.com')).toBe(true)
  expect(isFilenameAutolink('http://AGENTS.md', 'AGENTS.md')).toBe(true)
  expect(isFilenameAutolink('https://example.com', 'example.com')).toBe(false)
  expect(isFilenameAutolink('https://coupang.ghe.com/coupang/open_auto_mapping/pull/479', 'https://coupang.ghe.com/coupang/open_auto_mapping/pull/479')).toBe(false)
})

test('file preview content width stays within the readable margin range', async ({ request }) => {
  expect((await (await request.get('/api/settings/file-preview-content-width')).json()).width).toBeGreaterThanOrEqual(36)
  expect((await (await request.put('/api/settings/file-preview-content-width', { data: { width: 64 } })).json()).width).toBe(64)
  expect((await (await request.get('/api/settings/file-preview-content-width')).json()).width).toBe(64)
  expect((await (await request.put('/api/settings/file-preview-content-width', { data: { width: 8 } })).json()).width).toBe(36)
  expect((await (await request.put('/api/settings/file-preview-content-width', { data: { width: 140 } })).json()).width).toBe(100)
})
