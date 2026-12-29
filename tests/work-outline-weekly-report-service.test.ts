import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { initDb, closeDb, getDb, setMetaValue } from '../server/src/db'
import { createTask, createTaskEntry, dropTask } from '../server/src/services/taskService'
import { getLlmSettings, saveLlmSettings } from '../server/src/services/llmService'
import { DEFAULT_WEEKLY_REPORT_PROMPT } from '../shared/llmPrompts'
import {
  generateWeeklyReport,
  getWeekRange,
  getWeeklyReportView,
  mondayDateKey,
} from '../server/src/services/weeklyReportService'

let directory: string
const originalFetch = globalThis.fetch
let previousEnvironment: Record<string, string | undefined>
let calls: any[]

const WEEK_START = '2026-12-21'

test.beforeEach(() => {
  const root = path.resolve('.dev-data')
  fs.mkdirSync(root, { recursive: true })
  directory = fs.mkdtempSync(path.join(root, 'weekly-report-'))
  previousEnvironment = {}
  const env = {
    CHRONICLE_DB_PATH: path.join(directory, 'tasks.db'),
    CHRONICLE_CONFIG_DIR: directory,
    CHRONICLE_CONFIG_PATH: path.join(directory, 'config.json'),
    CHRONICLE_LOG_DIR: directory,
    CHRONICLE_LOG_PATH: path.join(directory, 'test.log'),
    CHRONICLE_LLM_BASE_URL: 'https://example.invalid/v1',
    CHRONICLE_LLM_MODEL: 'weekly-test-model',
    CHRONICLE_LLM_API_KEY: '',
    CHRONICLE_LLM_TIMEOUT_MS: '1000',
  }
  for (const [key, value] of Object.entries(env)) {
    previousEnvironment[key] = process.env[key]
    process.env[key] = value
  }
  initDb()
  setMetaValue('start_of_day_offset', '5')
  calls = []
  globalThis.fetch = (async (_url, init) => reply(String(init?.body))) as typeof fetch
})

test.afterEach(() => {
  globalThis.fetch = originalFetch
  closeDb()
  for (const [key, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fs.rmSync(directory, { recursive: true, force: true })
})

function reply(body: string, summary = '本周完成了日志中记录的验证。') {
  const request = JSON.parse(body)
  calls.push(request)
  const input = JSON.parse(request.messages[1].content)
  return new Response(JSON.stringify({
    choices: [{
      finish_reason: 'stop',
      message: {
        content: JSON.stringify({
          taskSummaries: (input.tasks ?? []).map((task: any) => ({ taskId: task.taskId, summary })),
          narrativeMarkdown: '## 本周完成\n已根据记录整理本周进展。',
        }),
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function at(isoLocal: string): number {
  return new Date(isoLocal).getTime()
}

function stamp(entryId: string, createdAt: number) {
  getDb().prepare('UPDATE task_entries SET created_at = ? WHERE id = ?').run(createdAt, entryId)
}

test('old config gains weekly report defaults without rewriting the file', () => {
  const old = { llm: { dailySummaryPrompt: 'whole day', dailySummaryMaxTokens: 4000 } }
  fs.writeFileSync(process.env.CHRONICLE_CONFIG_PATH!, JSON.stringify(old))
  const settings = getLlmSettings()
  expect(settings.weeklyReportMaxTokens).toBe(6000)
  expect(settings.weeklyReportPrompt).toBe('')
  expect(settings.defaultWeeklyReportPrompt).toBe(DEFAULT_WEEKLY_REPORT_PROMPT)
  expect(JSON.parse(fs.readFileSync(process.env.CHRONICLE_CONFIG_PATH!, 'utf8'))).toEqual(old)
  expect(saveLlmSettings({ weeklyReportMaxTokens: 7000 }).weeklyReportMaxTokens).toBe(7000)
  expect(getLlmSettings().dailySummaryMaxTokens).toBe(4000)
})

test('week bounds follow Monday plus the workday offset', () => {
  expect(mondayDateKey(new Date(2026, 11, 23))).toBe(WEEK_START)
  const range = getWeekRange(WEEK_START, 5)
  expect(new Date(range.start).getHours()).toBe(5)
  expect(range.end - range.start).toBe(7 * 24 * 60 * 60 * 1000)
  expect(() => getWeekRange('2026-12-22')).toThrow(/Monday/)
})

test('generation persists one snapshot per week and does not rewrite it unless regenerated', async () => {
  const task = createTask({ title: 'Weekly persist', type: 'TODO', priority: 'MEDIUM' })
  const log = createTaskEntry(task.id, '<p>完成接口联调 https://bts.company.net/AADE-1001 https://github.com/acme/app/pull/12</p>', 'log')
  stamp(log.id, at('2026-12-22T10:00:00'))

  const first = await generateWeeklyReport({ weekStart: WEEK_START })
  expect(first.cached).toBe(false)
  expect(first.overview).toHaveLength(1)
  expect(first.overview[0].bts).toEqual(['https://bts.company.net/AADE-1001'])
  expect(first.overview[0].prs).toEqual(['https://github.com/acme/app/pull/12'])
  expect(first.reportMarkdown).toContain('一周进展摘要')
  expect(calls).toHaveLength(1)

  const stored = getDb().prepare('SELECT week_start, report_markdown FROM weekly_reports').all() as Array<{ week_start: string; report_markdown: string }>
  expect(stored).toEqual([{ week_start: WEEK_START, report_markdown: first.reportMarkdown }])

  const secondLog = createTaskEntry(task.id, '<p>补充了一条后续记录</p>', 'log')
  stamp(secondLog.id, at('2026-12-23T11:00:00'))
  const reused = await generateWeeklyReport({ weekStart: WEEK_START })
  expect(reused.cached).toBe(true)
  expect(reused.reportMarkdown).toBe(first.reportMarkdown)
  expect(reused.fingerprintStatus).toBe('stale')
  expect(calls).toHaveLength(1)

  const view = getWeeklyReportView(WEEK_START)
  expect(view.snapshot?.reportMarkdown).toBe(first.reportMarkdown)
  expect(view.snapshot?.fingerprintStatus).toBe('stale')

  const regenerated = await generateWeeklyReport({ weekStart: WEEK_START, refresh: true })
  expect(regenerated.cached).toBe(false)
  expect(regenerated.fingerprintStatus).toBe('fresh')
  expect(calls).toHaveLength(2)
  expect(getDb().prepare('SELECT COUNT(*) AS count FROM weekly_reports').get()).toEqual({ count: 1 })
})

test('history-only mentions stay out of the overview and historical tickets are marked', async () => {
  const active = createTask({ title: 'Active week task', type: 'TODO', priority: 'MEDIUM' })
  const history = createTaskEntry(active.id, '<p>旧票 https://bts.company.net/AADE-9</p>', 'log')
  stamp(history.id, at('2026-12-10T10:00:00'))
  const week = createTaskEntry(active.id, '<p>本周继续处理，没有新票</p>', 'log')
  stamp(week.id, at('2026-12-22T10:00:00'))

  const idle = createTask({ title: 'History only', type: 'TODO', priority: 'MEDIUM' })
  const idleLog = createTaskEntry(idle.id, '<p>上周已经结束 https://bts.company.net/AADE-8</p>', 'log')
  stamp(idleLog.id, at('2026-12-10T10:00:00'))

  const dropped = createTask({ title: 'Abandoned', type: 'TODO', priority: 'MEDIUM' })
  dropTask(dropped.id, '先不做了')

  const report = await generateWeeklyReport({ weekStart: WEEK_START })
  expect(report.overview.map((row) => row.taskId)).toEqual([active.id])
  expect(report.overview[0].bts).toEqual(['https://bts.company.net/AADE-9（历史）'])
  expect(calls[0].messages[1].content).not.toContain(idle.id)
})

test('empty weeks persist without calling the LLM, and missing LLM config fails clearly', async () => {
  const empty = await generateWeeklyReport({ weekStart: WEEK_START })
  expect(empty.overview).toEqual([])
  expect(empty.llmCallLogId).toBeNull()
  expect(calls).toHaveLength(0)
  expect(getWeeklyReportView(WEEK_START).snapshot?.reportMarkdown).toContain('本周没有可汇总的任务记录')

  const task = createTask({ title: 'Needs model', type: 'TODO', priority: 'MEDIUM' })
  const log = createTaskEntry(task.id, '<p>有本周记录</p>', 'log')
  stamp(log.id, at('2026-12-24T09:00:00'))
  process.env.CHRONICLE_LLM_MODEL = ''
  await expect(generateWeeklyReport({ weekStart: WEEK_START, refresh: true })).rejects.toThrow('LLM is not configured')
})

test('test mode does not replace a saved weekly snapshot', async () => {
  const task = createTask({ title: 'Keep snapshot', type: 'TODO', priority: 'MEDIUM' })
  const log = createTaskEntry(task.id, '<p>先保存一版</p>', 'log')
  stamp(log.id, at('2026-12-22T10:00:00'))
  const saved = await generateWeeklyReport({ weekStart: WEEK_START })
  const tested = await generateWeeklyReport({ weekStart: WEEK_START, refresh: true, mode: 'test' })
  expect(tested.reportMarkdown).toContain('Keep snapshot')
  expect(getWeeklyReportView(WEEK_START).snapshot?.updatedAt).toBe(saved.updatedAt)
})
