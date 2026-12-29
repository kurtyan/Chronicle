import { createHash, randomUUID } from 'crypto'
import { z } from 'zod'
import { getDb, getMetaValue } from '../db'
import { htmlToPlainText } from './searchText'
import {
  callChatCompletionsWithRaw,
  DEFAULT_WEEKLY_REPORT_PROMPT,
  getLlmSettings,
  insertLlmCallLog,
  WEEKLY_REPORT_DEFAULT_PROMPT_VERSION,
} from './llmService'
import { getAllTasks, getSessionsForRange, type Task } from './taskService'
import {
  DEFAULT_BTS_URL_PATTERN,
  DEFAULT_PR_URL_PATTERN,
  type WeeklyReportGenerateResult,
  type WeeklyReportOverviewRow,
  type WeeklyReportSnapshot,
  type WeeklyReportView,
} from '../../../shared/weeklyReportTypes'

const DIGEST_LIMIT = 1200
const WEEK_START_RE = /^\d{4}-\d{2}-\d{2}$/

const weeklyReportOutputSchema = z.object({
  taskSummaries: z.array(z.object({
    taskId: z.string(),
    summary: z.string(),
  })),
  narrativeMarkdown: z.string(),
})

interface TaskEntryRow {
  id: string
  task_id: string
  content: string
  type: string
  created_at: number
}

interface CollectedTask {
  task: Task
  weekEntries: TaskEntryRow[]
  historyEntries: TaskEntryRow[]
  weekSessions: number
  digest: string
  bts: string[]
  prs: string[]
}

export interface WeeklyReportGenerateOptions {
  weekStart: string
  btsPattern?: string
  prPattern?: string
  refresh?: boolean
  mode?: 'record' | 'test'
}

function queryAll(sql: string, params: unknown[] = []): any[] {
  return getDb().prepare(sql).all(...params)
}

function queryOne(sql: string, params: unknown[] = []): any | null {
  return getDb().prepare(sql).get(...params) ?? null
}

function run(sql: string, params: unknown[] = []) {
  return getDb().prepare(sql).run(...params)
}

export function getStartOfDayOffset(): number {
  const offset = Number(getMetaValue('start_of_day_offset') ?? 5)
  if (!Number.isFinite(offset)) return 5
  return Math.max(0, Math.min(23, Math.trunc(offset)))
}

export function mondayDateKey(date: Date): string {
  const start = new Date(date)
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - (start.getDay() + 6) % 7)
  const year = start.getFullYear()
  const month = String(start.getMonth() + 1).padStart(2, '0')
  const day = String(start.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function parseWeekStart(weekStart: string): Date {
  if (!WEEK_START_RE.test(weekStart)) throw new Error('weekStart must be YYYY-MM-DD')
  const [year, month, day] = weekStart.split('-').map(Number)
  const date = new Date(year, month - 1, day, 0, 0, 0, 0)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error('weekStart is not a valid date')
  }
  if (date.getDay() !== 1) throw new Error('weekStart must be a Monday')
  return date
}

export function getWeekRange(weekStart: string, offsetHours = getStartOfDayOffset()): { start: number; end: number } {
  const start = parseWeekStart(weekStart)
  const end = new Date(start)
  end.setDate(end.getDate() + 7)
  const offset = offsetHours * 3_600_000
  return { start: start.getTime() + offset, end: end.getTime() + offset }
}

function normalizePattern(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const pattern = value.trim()
  if (!pattern) return ''
  try {
    if (new RegExp('^(?:' + pattern + ')$').test('')) throw new Error('URL pattern must not match an empty string')
    return pattern
  } catch (err: any) {
    if (err?.message === 'URL pattern must not match an empty string') throw err
    throw new Error('Invalid URL pattern')
  }
}

function htmlUrlSources(html: string): string[] {
  const hrefs = [...html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1])
  return [htmlToPlainText(html), ...hrefs]
}

function extractUrls(pattern: string, sources: string[]): string[] {
  if (!pattern) return []
  const rule = new RegExp('^(?:' + pattern + ')$')
  const links = new Set<string>()
  for (const source of sources) {
    const candidates = /(?:^|[\s(【（[<"'`“‘:：，、。；,;])(https?:\/\/[^\s<>"'`“”‘’【】（），。；、]+)/gi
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

function formatLinkCell(weekUrls: string[], historyUrls: string[]): string[] {
  const week = new Set(weekUrls)
  const historyOnly = historyUrls.filter((url) => !week.has(url)).map((url) => `${url}（历史）`)
  return [...weekUrls, ...historyOnly]
}

function formatRangeLabel(start: number, end: number): string {
  const format = (ts: number) => {
    const date = new Date(ts)
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    const hh = String(date.getHours()).padStart(2, '0')
    const mm = String(date.getMinutes()).padStart(2, '0')
    return `${y}-${m}-${d} ${hh}:${mm}`
  }
  return `${format(start)} ~ ${format(end)}`
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n+/g, ' ')
}

function assembleMarkdown(weekStart: string, rangeStart: number, rangeEnd: number, overview: WeeklyReportOverviewRow[], narrativeMarkdown: string): string {
  const rows = overview.map((row) => {
    const bts = row.bts.length > 0 ? row.bts.join('<br>') : '—'
    const prs = row.prs.length > 0 ? row.prs.join('<br>') : '—'
    return `| ${escapeCell(`${row.taskId} ${row.title}`)} | ${escapeCell(bts)} | ${escapeCell(prs)} | ${escapeCell(row.summary)} |`
  })
  return [
    `# 周报（${weekStart}）`,
    '',
    `工作日范围：${formatRangeLabel(rangeStart, rangeEnd)}`,
    '',
    '## 概览',
    '',
    '| 任务 | BTS | PR | 一周进展摘要 |',
    '| --- | --- | --- | --- |',
    ...(rows.length > 0 ? rows : ['| — | — | — | 本周没有可汇总的任务记录 |']),
    '',
    '## 本周总结',
    '',
    narrativeMarkdown.trim() || '本周没有可汇总的任务记录。',
    '',
  ].join('\n')
}

function collectWeekEvidence(rangeStart: number, rangeEnd: number, btsPattern: string, prPattern: string): CollectedTask[] {
  const tasks = getAllTasks()
  const sessions = getSessionsForRange(rangeStart, rangeEnd)
  const sessionCount = new Map<string, number>()
  for (const session of sessions) {
    const startedAt = Math.max(session.startedAt, rangeStart)
    const endedAt = Math.min(session.endedAt ?? rangeEnd, rangeEnd)
    if (startedAt < endedAt) sessionCount.set(session.taskId, (sessionCount.get(session.taskId) ?? 0) + 1)
  }

  const collected: CollectedTask[] = []
  for (const task of tasks) {
    const entries = queryAll(
      'SELECT id, task_id, content, type, created_at FROM task_entries WHERE task_id = ? ORDER BY created_at ASC',
      [task.id],
    ) as TaskEntryRow[]
    const weekEntries = entries.filter((entry) => entry.created_at >= rangeStart && entry.created_at < rangeEnd)
    const historyEntries = entries.filter((entry) => entry.created_at < rangeStart)
    const weekSessions = sessionCount.get(task.id) ?? 0
    if (weekEntries.length === 0 && weekSessions === 0) continue
    if (task.status === 'DROPPED' && weekEntries.length === 0) continue

    const weekSources = weekEntries.flatMap((entry) => htmlUrlSources(entry.content))
    const historySources = historyEntries.flatMap((entry) => htmlUrlSources(entry.content))
    const digestParts = weekEntries.map((entry) => {
      const text = htmlToPlainText(entry.content)
      return text ? `[${entry.type}] ${text}` : ''
    }).filter(Boolean)
    if (digestParts.length === 0 && weekSessions > 0) digestParts.push('本周有工作记录，但没有任务日志。')
    const digest = digestParts.join('\n').slice(0, DIGEST_LIMIT)

    collected.push({
      task,
      weekEntries,
      historyEntries,
      weekSessions,
      digest,
      bts: formatLinkCell(extractUrls(btsPattern, weekSources), extractUrls(btsPattern, historySources)),
      prs: formatLinkCell(extractUrls(prPattern, weekSources), extractUrls(prPattern, historySources)),
    })
  }

  collected.sort((a, b) => a.task.id.localeCompare(b.task.id))
  return collected
}

function fingerprintFor(input: {
  prompt: string
  weekStart: string
  rangeStart: number
  rangeEnd: number
  offsetHours: number
  btsPattern: string
  prPattern: string
  tasks: CollectedTask[]
}): string {
  return createHash('sha1').update(JSON.stringify({
    prompt: input.prompt,
    weekStart: input.weekStart,
    rangeStart: input.rangeStart,
    rangeEnd: input.rangeEnd,
    offsetHours: input.offsetHours,
    btsPattern: input.btsPattern,
    prPattern: input.prPattern,
    tasks: input.tasks.map((item) => ({
      taskId: item.task.id,
      title: item.task.title,
      status: item.task.status,
      digest: item.digest,
      bts: item.bts,
      prs: item.prs,
      entryIds: item.weekEntries.map((entry) => entry.id),
    })),
  })).digest('hex')
}

function parseStoredOverview(value: string): WeeklyReportOverviewRow[] {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function rowToSnapshot(row: any, fingerprintStatus: 'fresh' | 'stale'): WeeklyReportSnapshot {
  return {
    weekStart: row.week_start,
    rangeStart: row.range_start,
    rangeEnd: row.range_end,
    reportMarkdown: row.report_markdown,
    overview: parseStoredOverview(row.overview_json),
    narrativeMarkdown: row.narrative_markdown,
    llmCallLogId: row.llm_call_log_id,
    updatedAt: row.updated_at,
    fingerprintStatus,
    cached: true,
  }
}

function resolvePatterns(options: { btsPattern?: string; prPattern?: string }, stored?: { bts_pattern: string; pr_pattern: string } | null) {
  return {
    btsPattern: normalizePattern(options.btsPattern ?? stored?.bts_pattern, DEFAULT_BTS_URL_PATTERN),
    prPattern: normalizePattern(options.prPattern ?? stored?.pr_pattern, DEFAULT_PR_URL_PATTERN),
  }
}

function currentFingerprint(weekStart: string, btsPattern: string, prPattern: string) {
  const settings = getLlmSettings()
  const prompt = settings.weeklyReportPrompt.trim() || DEFAULT_WEEKLY_REPORT_PROMPT
  const offsetHours = getStartOfDayOffset()
  const range = getWeekRange(weekStart, offsetHours)
  const tasks = collectWeekEvidence(range.start, range.end, btsPattern, prPattern)
  return {
    prompt,
    offsetHours,
    range,
    tasks,
    fingerprint: fingerprintFor({
      prompt,
      weekStart,
      rangeStart: range.start,
      rangeEnd: range.end,
      offsetHours,
      btsPattern,
      prPattern,
      tasks,
    }),
  }
}

export function getWeeklyReportView(weekStart: string, options: { btsPattern?: string; prPattern?: string } = {}): WeeklyReportView {
  parseWeekStart(weekStart)
  const stored = queryOne('SELECT * FROM weekly_reports WHERE week_start = ?', [weekStart]) as any
  const { btsPattern, prPattern } = resolvePatterns(options, stored)
  const current = currentFingerprint(weekStart, btsPattern, prPattern)
  return {
    weekStart,
    rangeStart: current.range.start,
    rangeEnd: current.range.end,
    offsetHours: current.offsetHours,
    snapshot: stored ? rowToSnapshot(stored, stored.fingerprint === current.fingerprint ? 'fresh' : 'stale') : null,
  }
}

function persistSnapshot(input: {
  weekStart: string
  rangeStart: number
  rangeEnd: number
  fingerprint: string
  reportMarkdown: string
  overview: WeeklyReportOverviewRow[]
  narrativeMarkdown: string
  btsPattern: string
  prPattern: string
  llmCallLogId: string | null
}): WeeklyReportGenerateResult {
  const updatedAt = Date.now()
  run(
    `INSERT INTO weekly_reports (
      week_start, range_start, range_end, fingerprint, report_markdown, overview_json,
      narrative_markdown, bts_pattern, pr_pattern, llm_call_log_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(week_start) DO UPDATE SET
      range_start = excluded.range_start,
      range_end = excluded.range_end,
      fingerprint = excluded.fingerprint,
      report_markdown = excluded.report_markdown,
      overview_json = excluded.overview_json,
      narrative_markdown = excluded.narrative_markdown,
      bts_pattern = excluded.bts_pattern,
      pr_pattern = excluded.pr_pattern,
      llm_call_log_id = excluded.llm_call_log_id,
      updated_at = excluded.updated_at`,
    [
      input.weekStart,
      input.rangeStart,
      input.rangeEnd,
      input.fingerprint,
      input.reportMarkdown,
      JSON.stringify(input.overview),
      input.narrativeMarkdown,
      input.btsPattern,
      input.prPattern,
      input.llmCallLogId,
      updatedAt,
    ],
  )
  return {
    weekStart: input.weekStart,
    rangeStart: input.rangeStart,
    rangeEnd: input.rangeEnd,
    reportMarkdown: input.reportMarkdown,
    overview: input.overview,
    narrativeMarkdown: input.narrativeMarkdown,
    llmCallLogId: input.llmCallLogId,
    updatedAt,
    fingerprintStatus: 'fresh',
    cached: false,
  }
}

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
    throw new Error('Weekly report LLM response was not valid JSON')
  }
}

export async function generateWeeklyReport(options: WeeklyReportGenerateOptions): Promise<WeeklyReportGenerateResult> {
  const weekStart = options.weekStart
  parseWeekStart(weekStart)
  const mode = options.mode ?? 'record'
  const stored = queryOne('SELECT * FROM weekly_reports WHERE week_start = ?', [weekStart]) as any
  const { btsPattern, prPattern } = resolvePatterns(options, stored)
  const current = currentFingerprint(weekStart, btsPattern, prPattern)

  if (mode === 'record' && stored && !options.refresh) {
    return rowToSnapshot(stored, stored.fingerprint === current.fingerprint ? 'fresh' : 'stale')
  }

  if (current.tasks.length === 0) {
    const narrativeMarkdown = '本周没有可汇总的任务记录。'
    const overview: WeeklyReportOverviewRow[] = []
    const reportMarkdown = assembleMarkdown(weekStart, current.range.start, current.range.end, overview, narrativeMarkdown)
    if (mode === 'test') {
      return {
        weekStart,
        rangeStart: current.range.start,
        rangeEnd: current.range.end,
        reportMarkdown,
        overview,
        narrativeMarkdown,
        llmCallLogId: null,
        updatedAt: Date.now(),
        fingerprintStatus: 'fresh',
        cached: false,
      }
    }
    return persistSnapshot({
      weekStart,
      rangeStart: current.range.start,
      rangeEnd: current.range.end,
      fingerprint: current.fingerprint,
      reportMarkdown,
      overview,
      narrativeMarkdown,
      btsPattern,
      prPattern,
      llmCallLogId: null,
    })
  }

  const settings = getLlmSettings()
  if (!settings.baseUrl || !settings.model) throw new Error('LLM is not configured')
  const promptVersion = settings.weeklyReportPrompt.trim() ? 'weekly_report_custom' : WEEKLY_REPORT_DEFAULT_PROMPT_VERSION
  const userPayload = {
    weekStart,
    rangeStart: current.range.start,
    rangeEnd: current.range.end,
    rangeLabel: formatRangeLabel(current.range.start, current.range.end),
    tasks: current.tasks.map((item) => ({
      taskId: item.task.id,
      title: item.task.title,
      status: item.task.status,
      weekDigest: item.digest,
      bts: item.bts,
      prs: item.prs,
      historyDigest: item.historyEntries.map((entry) => htmlToPlainText(entry.content)).filter(Boolean).join('\n').slice(0, 400),
    })),
  }
  const messages = [
    { role: 'system', content: current.prompt },
    { role: 'user', content: JSON.stringify(userPayload) },
  ]
  const logId = randomUUID()
  const started = Date.now()
  let rawProviderResponse: string | null = null
  let rawResponse: string | null = null
  let finishReason: string | null = null
  let status = 'success'
  let errorMessage: string | null = null
  let parsedOutput: unknown = null
  let logged = false

  try {
    const response = await callChatCompletionsWithRaw(settings, messages, settings.weeklyReportMaxTokens)
    rawProviderResponse = response.providerResponse
    rawResponse = response.content
    finishReason = response.finishReason
    const parsed = weeklyReportOutputSchema.parse(parseJsonObject(response.content))
    parsedOutput = parsed
    const summaries = new Map(parsed.taskSummaries.map((item) => [item.taskId, item.summary.trim()]))
    const overview: WeeklyReportOverviewRow[] = current.tasks.map((item) => ({
      taskId: item.task.id,
      title: item.task.title,
      bts: item.bts,
      prs: item.prs,
      summary: summaries.get(item.task.id) || item.digest.slice(0, 180) || '本周有记录，但摘要为空。',
    }))
    const narrativeMarkdown = parsed.narrativeMarkdown.trim()
    if (!narrativeMarkdown) throw new Error('Weekly report narrative is empty')
    const reportMarkdown = assembleMarkdown(weekStart, current.range.start, current.range.end, overview, narrativeMarkdown)
    insertLlmCallLog({
      id: logId,
      feature: 'weekly_report',
      promptVersion,
      model: settings.model,
      baseUrl: settings.baseUrl,
      requestInput: { weekStart, mode, refresh: Boolean(options.refresh), taskCount: current.tasks.length },
      requestMessages: messages,
      rawProviderResponse,
      rawResponse,
      finishReason,
      parsedOutput,
      status,
      errorMessage,
      latencyMs: Date.now() - started,
    })
    logged = true
    if (mode === 'test') {
      return {
        weekStart,
        rangeStart: current.range.start,
        rangeEnd: current.range.end,
        reportMarkdown,
        overview,
        narrativeMarkdown,
        llmCallLogId: logId,
        updatedAt: Date.now(),
        fingerprintStatus: 'fresh',
        cached: false,
      }
    }
    return persistSnapshot({
      weekStart,
      rangeStart: current.range.start,
      rangeEnd: current.range.end,
      fingerprint: current.fingerprint,
      reportMarkdown,
      overview,
      narrativeMarkdown,
      btsPattern,
      prPattern,
      llmCallLogId: logId,
    })
  } catch (err: any) {
    if (err?.providerResponse && !rawProviderResponse) rawProviderResponse = err.providerResponse
    if (err?.content && !rawResponse) rawResponse = err.content
    if (err?.finishReason && !finishReason) finishReason = err.finishReason
    status = err?.finishReason === 'length' ? 'truncated' : (rawResponse || rawProviderResponse ? 'parse_error' : 'error')
    errorMessage = err?.message ?? 'Weekly report failed'
    parsedOutput = null
    if (!logged) {
      insertLlmCallLog({
        id: logId,
        feature: 'weekly_report',
        promptVersion,
        model: settings.model,
        baseUrl: settings.baseUrl,
        requestInput: { weekStart, mode, refresh: Boolean(options.refresh), taskCount: current.tasks.length },
        requestMessages: messages,
        rawProviderResponse,
        rawResponse,
        finishReason,
        parsedOutput,
        status,
        errorMessage,
        latencyMs: Date.now() - started,
      })
    }
    throw err
  }
}
