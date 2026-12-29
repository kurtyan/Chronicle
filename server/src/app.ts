import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serveStatic } from '@hono/node-server/serve-static'
import { AppService } from './services/appService'
import { projectRoutes } from './projectRoutes'
import { workOutlineRoutes } from './workOutlineRoutes'
import { rotateWorkOutlineEpoch } from './services/workOutlineService'
import { taskDailySummaryRoutes } from './taskDailySummaryRoutes'
import { startTaskDailySummaryScheduler, stopTaskDailySummaryScheduler, isTaskDailySummarySchedulerRunning } from './services/taskDailySummaryWorker'
import { initDb, closeDb, getDb, getMetaValue, setMetaValue } from './db'
import { getConfig } from './config'
import { exportDatabase, importDatabase, getSettingsInfo } from './services/settingsService'
import {
  extractMeeting,
  getLlmCallLog,
  getLlmSettings,
  listLlmCallLogs,
  saveLlmSettings,
  testLlmConnection,
} from './services/llmService'
import { createMeeting } from './services/meetingService'
import { generatePlist, installLaunchd, uninstallLaunchd, isInstalled } from './services/launchdService'
import { getLogger } from './logging'
import { getVersion } from './version'
import { createSSEStream, broadcastEvent } from './services/eventBus'
import { testTaskSummaryPrompt } from './services/taskContextService'
import { AfkCutoffConflictError, WorkSessionConflictError } from './services/taskService'
import { buildPlanTodayDraft, generateDailySummary, getDailySummaryCache } from './services/dayScriptLlmService'
import { generateWeeklyReport, getWeeklyReportView, mondayDateKey } from './services/weeklyReportService'
import {
  hideWorkOverviewSignal,
  isWorkOverviewHidableSignalSourceType,
  listWorkOverviewHiddenSignals,
} from './services/workOverviewHiddenSignalService'
import {
  cleanupBackgroundTasks,
  consumeBackgroundTask,
  createOrReuseRunningTask,
  dismissBackgroundTask,
  expireStaleRunningTasks,
  failBackgroundTask,
  finishBackgroundTask,
  getBackgroundTask,
  getRunningBackgroundTaskBySource,
  interruptRunningBackgroundTasks,
  listBackgroundTasks,
  markBackgroundTaskRead,
} from './services/backgroundTaskService'
import fs from 'fs'
import path from 'path'

function findPublicDir(): string {
  // When running from npm global install: cwd is dist/, public is at ../public
  // When running from source: cwd may be server/, public is at ./public
  const candidates = ['./public', '../public', './server/public']
  for (const p of candidates) {
    if (fs.existsSync(path.join(p, 'index.html'))) return p
  }
  return './public'
}
const publicDir = findPublicDir()

const config = getConfig()
export const app = new Hono<{ Variables: { clientId: string } }>()
export const service = new AppService()
let databaseMaintenance = false

type PublicTaskEntryType = 'body' | 'log'
const PUBLIC_TASK_TYPES = new Set(['TODO', 'TOREAD', 'DAILY_IMPROVE'])
const PUBLIC_TASK_PRIORITIES = new Set(['HIGH', 'MEDIUM', 'LOW'])
const PUBLIC_TASK_STATUSES = new Set(['PENDING', 'DOING', 'DONE', 'DROPPED', 'ON_HOLD'])

function validateTaskPayload(body: any, create = false): string | null {
  if (!body || typeof body !== 'object') return 'Task payload must be an object'
  if (create && (typeof body.title !== 'string' || !body.title.trim())) return 'title is required'
  if (body.title !== undefined && typeof body.title !== 'string') return 'title must be a string'
  if (body.type !== undefined && !PUBLIC_TASK_TYPES.has(body.type)) return 'Invalid task type'
  if (body.priority !== undefined && !PUBLIC_TASK_PRIORITIES.has(body.priority)) return 'Invalid task priority'
  if (body.status !== undefined && !PUBLIC_TASK_STATUSES.has(body.status)) return 'Invalid task status'
  if (body.tags !== undefined && !isStringArray(body.tags)) return 'tags must be an array of strings'
  if (body.dueDate !== undefined && body.dueDate !== null && !Number.isFinite(body.dueDate)) return 'dueDate must be a timestamp'
  if (body.body !== undefined && typeof body.body !== 'string') return 'body must be a string'
  if (body.reservedId !== undefined && (typeof body.reservedId !== 'string' || !/^T\d{10}$/.test(body.reservedId))) return 'Invalid task ID reservation'
  if (body.primaryMilestoneId !== undefined && body.primaryMilestoneId !== null && typeof body.primaryMilestoneId !== 'string') return 'primaryMilestoneId must be a string or null'
  if (body.expectedProjectRevision !== undefined && (!Number.isInteger(body.expectedProjectRevision) || body.expectedProjectRevision < 0)) return 'Invalid expectedProjectRevision'
  if (body.assignmentToken !== undefined && typeof body.assignmentToken !== 'string') return 'Invalid assignmentToken'
  return null
}

function parsePublicTaskEntryType(value: unknown): PublicTaskEntryType | null {
  if (value === undefined || value === null) return 'log'
  return value === 'body' || value === 'log' ? value : null
}

function emitBackgroundTask(task: any) {
  if (task) broadcastEvent('background_task_updated', task)
}

function backgroundPreview(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

function isAllowedOrigin(origin: string | undefined): boolean {
  // The packaged app uses a Tauri origin. In development, Vite runs on a
  // separate, dynamically selected loopback port (for example 18090 while the
  // API is 18080), so comparing against only the API port rejects every write.
  if (!origin || origin === 'tauri://localhost' || origin === 'http://tauri.localhost') return true
  try {
    const url = new URL(origin)
    return url.protocol === 'http:'
      && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  } catch {
    return false
  }
}

app.use('/*', async (c, next) => {
  const origin = c.req.header('Origin')
  if (!isAllowedOrigin(origin)) return c.json({ error: 'Origin is not allowed' }, 403)
  await next()
})

app.use('/*', cors({
  origin: (origin) => isAllowedOrigin(origin) ? origin : undefined,
  allowMethods: ['GET', 'HEAD', 'PUT', 'POST', 'DELETE', 'PATCH', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'X-Client-Id', 'X-Claude-Conversation-Id'],
}))

app.use('/*', async (c, next) => {
  // Import replaces the live SQLite file and reinitializes the singleton
  // connection. Reject concurrent API work instead of letting it race a closed
  // connection or write to the database that is about to be replaced.
  if (databaseMaintenance && c.req.path !== '/api/settings/import') {
    return c.json({ error: 'Database maintenance in progress. Please retry shortly.' }, 503)
  }
  await next()
})

import { backfillAgentConversationsFromTaskLogs, getTaskById as getTaskByIdSync, setTaskExtraInfo } from './services/taskService'

// Extract client ID from header for SSE source tracking
app.use('/*', async (c, next) => {
  c.set('clientId', c.req.header('X-Client-Id') ?? '')
  await next()
})

// Extract claude conversation ID from header for task write operations
function saveConversationId(c: any, taskId: string) {
  const conversationId = c.req.header('X-Claude-Conversation-Id')
  if (conversationId && taskId) {
    setTaskExtraInfo(taskId, 'claude_conversation_id', conversationId)
  }
}

// --- SSE Events ---
function emitTaskChange(c: any, task: any) {
  if (task) broadcastEvent('task_updated', { id: task.id, status: task.status, title: task.title }, c.get('clientId'))
}

interface SummaryRefreshRequest {
  taskId: string
  dirty: boolean
}

const summaryRefreshQueues = new Map<string, SummaryRefreshRequest[]>()
const summaryRefreshRunning = new Map<string, SummaryRefreshRequest>()

function scheduleTaskSummaryRefresh(taskIds: string[]) {
  const uniqueTaskIds = [...new Set(taskIds.filter(Boolean))]
  for (const taskId of uniqueTaskIds) {
    const queue = summaryRefreshQueues.get(taskId) ?? []
    const running = summaryRefreshRunning.get(taskId)
    if (running) running.dirty = true
    for (const request of queue) request.dirty = true

    const task = getTaskByIdSync(taskId)
    const settings = getLlmSettings()
    const bgTask = createOrReuseRunningTask({
      type: 'task_summary',
      sourceKey: `task_summary:${taskId}`,
      title: task ? `Task summary: ${task.title}` : `Task summary: ${taskId}`,
      meta: { taskId, ...(task ? { taskTitle: task.title } : {}) },
      timeoutAt: Date.now() + settings.timeoutMs + 10000,
    })
    emitBackgroundTask(bgTask)

    queue.push({ taskId, dirty: false })
    summaryRefreshQueues.set(taskId, queue)
    broadcastEvent('task_summary_refresh_started', { taskId })
    if (!running) void consumeTaskSummaryRefreshQueue(taskId)
  }
}

async function consumeTaskSummaryRefreshQueue(taskId: string) {
  while (true) {
    const queue = summaryRefreshQueues.get(taskId)
    const request = queue?.shift()
    if (!request) {
      summaryRefreshQueues.delete(taskId)
      summaryRefreshRunning.delete(taskId)
      return
    }

    if (request.dirty) continue
    summaryRefreshRunning.set(taskId, request)

    try {
      const contexts = await service.refreshTaskContexts([taskId])
      if (request.dirty) continue
      const context = contexts.find((item) => item.taskId === taskId)
      const bgTask = getBackgroundTaskBySource('task_summary', `task_summary:${taskId}`)
      if (context) {
        if (bgTask) {
          emitBackgroundTask(finishBackgroundTask(bgTask.id, {
            taskId: context.taskId,
            latestProgress: context.summary.latestProgress,
            nextStep: context.summary.nextStep,
            recommendedNextStep: context.summary.recommendedNextStep,
            llmCallLogId: null,
          }))
        }
        broadcastEvent('task_summary_updated', context)
      } else {
        if (bgTask) emitBackgroundTask(failBackgroundTask(bgTask.id, 'Task not found'))
        broadcastEvent('task_summary_refresh_failed', { taskId, error: 'Task not found' })
      }
    } catch (err: any) {
      if (!request.dirty) {
        const message = err?.message || 'Summary refresh failed'
        const bgTask = getBackgroundTaskBySource('task_summary', `task_summary:${taskId}`)
        if (bgTask) emitBackgroundTask(failBackgroundTask(bgTask.id, message))
        broadcastEvent('task_summary_refresh_failed', { taskId, error: message })
      }
    } finally {
      if (summaryRefreshRunning.get(taskId) === request) {
        summaryRefreshRunning.delete(taskId)
      }
    }
  }
}

function getBackgroundTaskBySource(type: 'daily_summary' | 'task_summary' | 'meeting_extract', sourceKey: string) {
  return getRunningBackgroundTaskBySource(type, sourceKey)
}

// Project routes share the same origin and database-maintenance middleware.
app.route('/api', projectRoutes)
app.route('/api', workOutlineRoutes)
app.route('/api', taskDailySummaryRoutes)

// --- Task API ---
app.get('/api/tasks', async (c) => {
  const type = c.req.query('type')
  const statusParam = c.req.query('status')
  return c.json(await service.fetchTodos(type, statusParam))
})

app.get('/api/tasks/today', async (c) => {
  return c.json(await service.fetchTodayTasks())
})

function createTaskIdReservation(c: any) {
  c.header('Cache-Control', 'no-store')
  return c.json({ id: service.reserveTaskId() })
}

// POST makes the state-changing reservation explicit and avoids a browser or
// intermediary treating an allocated ID as cacheable data.
app.post('/api/tasks/reservations', async (c) => {
  return createTaskIdReservation(c)
})

// Keep the previous local-only endpoint working for an already-open older UI.
app.get('/api/tasks/next-id', async (c) => {
  return createTaskIdReservation(c)
})

app.get('/api/tasks/pinned', async (c) => {
  const ids = await service.getPinnedTaskIds()
  return c.json({ ids: [...ids] })
})

app.post('/api/tasks', async (c) => {
  const body = await c.req.json()
  const error = validateTaskPayload(body, true)
  if (error) return c.json({ error }, 400)
  let task
  try {
    task = await service.createTask(body)
  } catch (err: any) {
    const message = err?.message || 'Failed to create task'
    if ([400, 404, 409, 422].includes(err?.status)) return c.json({ error: message, code: err.code }, err.status)
    if (/reservation/i.test(message)) return c.json({ error: message }, 409)
    throw err
  }
  const conversationId = c.req.header('X-Claude-Conversation-Id')
  if (conversationId) {
    setTaskExtraInfo(task.id, 'claude_conversation_id', conversationId)
  }
  broadcastEvent('task_created', { id: task.id }, c.get('clientId'))
  return c.json(task, 201)
})

app.get('/api/tasks/:id', async (c) => {
  const task = await service.getTaskById(c.req.param('id'))
  if (!task) return c.json({ error: 'Not found' }, 404)
  const claudeConversationId = await service.getTaskExtraInfoValue(c.req.param('id'), 'claude_conversation_id')
  return c.json({ ...task, claude_conversation_id: claudeConversationId ?? null })
})

app.put('/api/tasks/:id', async (c) => {
  const body = await c.req.json()
  const error = validateTaskPayload(body)
  if (error) return c.json({ error }, 400)
  let task
  try {
    task = await service.updateTask(c.req.param('id'), body)
  } catch (err: any) {
    if ([400, 404, 409, 422].includes(err?.status)) return c.json({ error: err.message, code: err.code }, err.status)
    throw err
  }
  if (!task) return c.json({ error: 'Not found' }, 404)
  saveConversationId(c, c.req.param('id'))
  emitTaskChange(c, task)
  return c.json(task)
})

app.delete('/api/tasks/:id', async (c) => {
  try {
    await service.deleteTask(c.req.param('id'))
    broadcastEvent('task_deleted', { id: c.req.param('id') }, c.get('clientId'))
    return c.body(null, 204)
  } catch {
    return c.json({ error: 'Not found' }, 404)
  }
})

// --- Task Entry API ---
app.get('/api/tasks/:id/logs', async (c) => {
  return c.json(await service.fetchTaskEntries(c.req.param('id')))
})

app.get('/api/tasks/:id/pinned', async (c) => {
  const entry = await service.getPinnedEntry(c.req.param('id'))
  return c.json({ entry: entry ?? null })
})

app.post('/api/tasks/:id/pinned/append', async (c) => {
  const body = await c.req.json()
  if (typeof body.content !== 'string' || body.content.trim().length === 0) {
    return c.json({ error: 'content is required' }, 400)
  }
  try {
    const entry = await service.appendToPinnedEntry(c.req.param('id'), body.content.trim())
    saveConversationId(c, c.req.param('id'))
    broadcastEvent('entry_updated', { taskId: c.req.param('id'), entryId: entry.id, type: entry.type }, c.get('clientId'))
    return c.json(entry)
  } catch (err: any) {
    const message = err?.message || 'Failed to append to pinned entry'
    const status = message.includes('Task not found') ? 404 : 400
    return c.json({ error: message }, status)
  }
})

app.post('/api/tasks/:id/pinned/unpin', async (c) => {
  const body = await c.req.json()
  if (typeof body.entryId !== 'string' || !body.entryId) {
    return c.json({ error: 'entryId is required' }, 400)
  }
  const entry = await service.unpinEntry(c.req.param('id'), body.entryId)
  saveConversationId(c, c.req.param('id'))
  if (!entry) {
    // Either the pinned entry was empty and deleted, or it was not found.
    // The store will refresh its local state on the next active-task load.
    return c.json({ success: true })
  }
  broadcastEvent('entry_updated', { taskId: c.req.param('id'), entryId: entry.id, type: entry.type }, c.get('clientId'))
  scheduleTaskSummaryRefresh([c.req.param('id')])
  return c.json(entry)
})

app.post('/api/tasks/:id/logs', async (c) => {
  const body = await c.req.json()
  const type = parsePublicTaskEntryType(body.type)
  if (!type) return c.json({ error: 'type must be "log" or "body"' }, 400)
  const entry = await service.submitTaskEntry(c.req.param('id'), body.content, type)
  await service.extractAgentConversationsFromEntry(entry)
  saveConversationId(c, c.req.param('id'))
  if (!body.silent) {
    broadcastEvent('entry_created', { taskId: c.req.param('id'), entryId: entry.id, type: entry.type }, c.get('clientId'))
    if (entry.type === 'log') scheduleTaskSummaryRefresh([c.req.param('id')])
  }
  return c.json(entry, 201)
})

app.post('/api/tasks/logs/batch', async (c) => {
  const body = await c.req.json()
  const taskIds = Array.isArray(body.taskIds) ? body.taskIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0) : []
  if (taskIds.length === 0 || typeof body.content !== 'string' || body.content.trim().length === 0) {
    return c.json({ error: 'taskIds and content are required' }, 400)
  }
  const type = parsePublicTaskEntryType(body.type)
  if (!type) return c.json({ error: 'type must be "log" or "body"' }, 400)

  try {
    const entries = await service.submitTaskEntries(taskIds, body.content, type)
    for (const entry of entries) {
      await service.extractAgentConversationsFromEntry(entry)
      saveConversationId(c, entry.taskId)
      if (!body.silent) {
        broadcastEvent('entry_created', { taskId: entry.taskId, entryId: entry.id, type: entry.type }, c.get('clientId'))
      }
    }
    if (!body.silent) {
      scheduleTaskSummaryRefresh(entries.filter((entry) => entry.type === 'log').map((entry) => entry.taskId))
    }
    return c.json(entries, 201)
  } catch (err: any) {
    const message = err?.message || 'Failed to create entries'
    const status = message.includes('Task not found') ? 404 : 400
    return c.json({ error: message }, status)
  }
})

app.get('/api/tasks/:id/agent-conversations', async (c) => {
  return c.json(await service.getTaskAgentConversations(c.req.param('id')))
})

app.get('/api/tasks/:id/log-draft', async (c) => {
  return c.json(await service.getTaskLogDraft(c.req.param('id')))
})

app.put('/api/tasks/:id/log-draft', async (c) => {
  const body = await c.req.json()
  if (typeof body.content !== 'string') return c.json({ error: 'content is required' }, 400)
  try {
    return c.json(await service.saveTaskLogDraft(c.req.param('id'), body.content))
  } catch (err: any) {
    const message = err?.message || 'Failed to save draft'
    const status = message.includes('Task not found') ? 404 : 400
    return c.json({ error: message }, status)
  }
})

app.delete('/api/tasks/:id/log-draft', async (c) => {
  await service.deleteTaskLogDraft(c.req.param('id'))
  return c.json({ success: true })
})

app.put('/api/tasks/:id/logs/:entryId', async (c) => {
  const body = await c.req.json()
  const type = parsePublicTaskEntryType(body.type)
  if (!type) return c.json({ error: 'type must be "log" or "body"' }, 400)
  const entry = await service.updateTaskEntry(c.req.param('id'), c.req.param('entryId'), body.content, body.type === undefined ? undefined : type)
  if (!entry) return c.json({ error: 'Not found' }, 404)
  saveConversationId(c, c.req.param('id'))
  broadcastEvent('entry_updated', { taskId: c.req.param('id'), entryId: entry.id, type: entry.type }, c.get('clientId'))
  if (entry.type === 'log') scheduleTaskSummaryRefresh([c.req.param('id')])
  return c.json(entry)
})

app.delete('/api/tasks/:id/logs/:entryId', async (c) => {
  const ok = await service.deleteTaskEntry(c.req.param('id'), c.req.param('entryId'))
  if (!ok) return c.json({ error: 'Not found' }, 404)
  saveConversationId(c, c.req.param('id'))
  broadcastEvent('entry_deleted', { taskId: c.req.param('id'), entryId: c.req.param('entryId') }, c.get('clientId'))
  scheduleTaskSummaryRefresh([c.req.param('id')])
  return c.json({ success: true })
})

app.put('/api/tasks/:id/done', async (c) => {
  const task = await service.markTaskDone(c.req.param('id'))
  if (!task) return c.json({ error: 'Not found' }, 404)
  saveConversationId(c, c.req.param('id'))
  emitTaskChange(c, task)
  return c.json(task)
})

// --- Work Session API ---
app.post('/api/tasks/:id/takeover', async (c) => {
  const { session, task: changedTask } = await service.takeOverTask(c.req.param('id'))
  saveConversationId(c, c.req.param('id'))
  if (changedTask) emitTaskChange(c, changedTask)
  broadcastEvent('session_started', { taskId: c.req.param('id'), startedAt: session.startedAt }, c.get('clientId'))
  return c.json(session, 201)
})

app.post('/api/tasks/:id/resume-from-afk', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const startedAt = Number(body.startedAt)
  if (!Number.isFinite(startedAt) || startedAt <= 0) {
    return c.json({ error: 'startedAt must be a positive timestamp' }, 400)
  }
  if (startedAt > Date.now()) {
    return c.json({ error: 'startedAt must not be in the future' }, 400)
  }
  try {
    const { session, task: changedTask } = await service.resumeTaskFromAfk(c.req.param('id'), startedAt)
    saveConversationId(c, c.req.param('id'))
    if (changedTask) emitTaskChange(c, changedTask)
    broadcastEvent('session_started', { taskId: c.req.param('id'), startedAt: session.startedAt }, c.get('clientId'))
    return c.json(session, 201)
  } catch (error) {
    if (error instanceof WorkSessionConflictError) {
      return c.json({ error: error.message }, 409)
    }
    throw error
  }
})

app.post('/api/afk', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const endedAt = body.endedAt == null ? undefined : Number(body.endedAt)
  if (endedAt !== undefined && (!Number.isFinite(endedAt) || endedAt <= 0)) {
    return c.json({ error: 'endedAt must be a positive timestamp' }, 400)
  }
  if (endedAt !== undefined && endedAt > Date.now()) {
    return c.json({ error: 'endedAt must not be in the future' }, 400)
  }
  try {
    const result = await service.doAfk(endedAt)
    if (result.endedSession) {
      broadcastEvent('session_ended', {
        sessionId: result.endedSession.id,
        endedAt: result.endedSession.endedAt,
        currentTaskId: result.currentSession?.taskId ?? null,
      }, c.get('clientId'))
    }
    return c.json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof AfkCutoffConflictError) {
      return c.json({ error: error.message }, 409)
    }
    throw error
  }
})

app.get('/api/sessions/current', async (c) => {
  return c.json(await service.getCurrentSession())
})

app.get('/api/sessions', async (c) => {
  const start = parseInt(c.req.query('start') || '0')
  const end = parseInt(c.req.query('end') || String(Date.now()))
  return c.json(await service.fetchSessions(start, end))
})

app.post('/api/tasks/:id/drop', async (c) => {
  const body = await c.req.json()
  const task = await service.dropTask(c.req.param('id'), body.reason ?? '')
  if (!task) return c.json({ error: 'Not found' }, 404)
  saveConversationId(c, c.req.param('id'))
  emitTaskChange(c, task)
  return c.json(task)
})

// --- Meeting API ---
app.post('/api/meetings/extract', async (c) => {
  try {
    const body = await c.req.json()
    if (!body.rawContent || typeof body.rawContent !== 'string') {
      return c.json({ error: 'rawContent is required' }, 400)
    }
    const mode = body.mode === 'test' ? 'test' : 'record'
    return c.json(await extractMeeting(body.rawContent, mode))
  } catch (err: any) {
    return c.json({ error: err.message || 'Meeting extraction failed' }, 400)
  }
})

app.post('/api/meetings/extract/background', async (c) => {
  try {
    const body = await c.req.json()
    if (!body.rawContent || typeof body.rawContent !== 'string') {
      return c.json({ error: 'rawContent is required' }, 400)
    }
    const mode = body.mode === 'test' ? 'test' : 'record'
    const draftHash = typeof body.draftHash === 'string' && body.draftHash ? body.draftHash : String(Date.now())
    const sourceKey = `meeting_extract:${mode}:${draftHash}`
    const running = getRunningBackgroundTaskBySource('meeting_extract', sourceKey)
    if (running) return c.json(running, 202)
    const settings = getLlmSettings()
    const task = createOrReuseRunningTask({
      type: 'meeting_extract',
      sourceKey,
      title: mode === 'test' ? 'Test meeting extraction' : 'Meeting extraction',
      meta: { mode, draftHash, rawContent: body.rawContent, rawContentPreview: backgroundPreview(body.rawContent) },
      timeoutAt: Date.now() + settings.timeoutMs + 10000,
    })
    emitBackgroundTask(task)
    void extractMeeting(body.rawContent, mode)
      .then((result) => emitBackgroundTask(finishBackgroundTask(task.id, result)))
      .catch((err: any) => emitBackgroundTask(failBackgroundTask(task.id, err?.message || 'Meeting extraction failed')))
    return c.json(task, 202)
  } catch (err: any) {
    return c.json({ error: err.message || 'Meeting extraction failed' }, 400)
  }
})

app.post('/api/meetings', async (c) => {
  try {
    const body = await c.req.json()
    const task = createMeeting(body)
    broadcastEvent('task_created', { id: task.id }, c.get('clientId'))
    return c.json(task, 201)
  } catch (err: any) {
    return c.json({ error: err.message || 'Meeting save failed' }, 400)
  }
})

// --- Task Extra Info API ---
app.get('/api/tasks/:id/extra-info', async (c) => {
  return c.json(await service.getTaskExtraInfo(c.req.param('id')))
})

app.get('/api/tasks/:id/extra-info/:key', async (c) => {
  const value = await service.getTaskExtraInfoValue(c.req.param('id'), c.req.param('key'))
  return c.json({ value })
})

app.put('/api/tasks/:id/extra-info/:key', async (c) => {
  const body = await c.req.json()
  return c.json(await service.setTaskExtraInfo(c.req.param('id'), c.req.param('key'), body.value ?? ''))
})

app.delete('/api/tasks/:id/extra-info/:key', async (c) => {
  const ok = await service.deleteTaskExtraInfo(c.req.param('id'), c.req.param('key'))
  if (!ok) return c.json({ error: 'Not found' }, 404)
  return c.json({ ok: true })
})

app.post('/api/tasks/:id/pin', async (c) => {
  const pinned = await service.togglePinned(c.req.param('id'))
  return c.json({ pinned })
})

// --- AFK Events API ---
app.post('/api/afk-events', async (c) => {
  const body = await c.req.json()
  try {
    const triggeredAt = body.triggeredAt === undefined ? Date.now() : Number(body.triggeredAt)
    if (!Number.isFinite(triggeredAt) || triggeredAt <= 0) {
      return c.json({ error: 'triggeredAt must be a positive timestamp' }, 400)
    }
    const submittedAt = body.submittedAt === undefined ? undefined : Number(body.submittedAt)
    if (submittedAt !== undefined && (!Number.isFinite(submittedAt) || submittedAt <= 0)) {
      return c.json({ error: 'submittedAt must be a positive timestamp' }, 400)
    }
    const event = await service.createAfkEvent(body.reason, triggeredAt, body.userNote, submittedAt)
    return c.json(event, 201)
  } catch (e: any) {
    return c.json({ error: e.message }, 409)
  }
})

app.put('/api/afk-events/:id', async (c) => {
  const body = await c.req.json()
  const event = await service.updateAfkEvent(c.req.param('id'), body.userNote ?? '')
  if (!event) return c.json({ error: 'Not found' }, 404)
  return c.json(event)
})

app.get('/api/afk-events', async (c) => {
  const start = c.req.query('start') ? parseInt(c.req.query('start')!) : undefined
  const end = c.req.query('end') ? parseInt(c.req.query('end')!) : undefined
  return c.json(await service.getAfkEvents(start, end))
})

// --- Report API ---
app.get('/api/reports/today', async (c) => {
  return c.json(await service.fetchTodayReport())
})

app.get('/api/reports/summary', async (c) => {
  return c.json(await service.fetchSummary())
})

app.get('/api/reports/range-stats', async (c) => {
  const start = parseInt(c.req.query('start') || '0')
  const end = parseInt(c.req.query('end') || String(Date.now()))
  return c.json(await service.fetchRangeStats(start, end))
})

app.get('/api/reports/tasks', async (c) => {
  const start = parseInt(c.req.query('start') || '0')
  const end = parseInt(c.req.query('end') || String(Date.now()))
  const filter = (c.req.query('filter') as 'NEW' | 'COMPLETED' | 'IN_PROGRESS' | 'ALL') || 'NEW'
  const page = parseInt(c.req.query('page') || '1')
  const pageSize = parseInt(c.req.query('pageSize') || '50')
  return c.json(await service.fetchReportTasks(start, end, filter, page, pageSize))
})

// --- Notes API ---
async function parseJsonBody(c: any): Promise<{ ok: true; body: any } | { ok: false; response: Response }> {
  try {
    return { ok: true, body: await c.req.json() }
  } catch {
    return { ok: false, response: c.json({ error: 'Malformed JSON body' }, 400) }
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function noteErrorStatus(message: string): 400 | 404 {
  if (/note not found|task not found|task entry not found/i.test(message)) return 404
  return 400
}

app.get('/api/notes', async (c) => {
  const includeArchived = c.req.query('includeArchived') === 'true'
  const query = c.req.query('q') || c.req.query('query') || undefined
  const limit = parseInt(c.req.query('limit') || '200')
  try {
    const rawFilters = c.req.query('projectFilters')
    const projectFilters = rawFilters === undefined ? undefined : JSON.parse(rawFilters)
    return c.json(await service.getNotes({ includeArchived, query, limit, projectFilters }))
  } catch (error: any) { return c.json({ error: error?.message || 'Invalid Note filters' }, 400) }
})

app.post('/api/notes', async (c) => {
  const parsed = await parseJsonBody(c)
  if (!parsed.ok) return parsed.response
  const body = parsed.body
  if (typeof body.title !== 'string') return c.json({ error: 'title is required' }, 400)
  if (body.contentHtml !== undefined && typeof body.contentHtml !== 'string') return c.json({ error: 'contentHtml must be a string' }, 400)
  if (body.tags !== undefined && !isStringArray(body.tags)) return c.json({ error: 'tags must be an array of strings' }, 400)
  if (body.linkedTaskIds !== undefined && !isStringArray(body.linkedTaskIds)) return c.json({ error: 'linkedTaskIds must be an array of strings' }, 400)
  try {
    return c.json(await service.createNote({
      title: body.title,
      contentHtml: body.contentHtml,
      tags: body.tags ?? [],
      linkedTaskIds: body.linkedTaskIds ?? [],
    }), 201)
  } catch (err: any) {
    const message = err?.message || 'Failed to create note'
    return c.json({ error: message }, noteErrorStatus(message))
  }
})

app.get('/api/notes/:id', async (c) => {
  const note = await service.getNoteById(c.req.param('id'))
  if (!note) return c.json({ error: 'Note not found' }, 404)
  return c.json(note)
})

app.put('/api/notes/:id', async (c) => {
  const parsed = await parseJsonBody(c)
  if (!parsed.ok) return parsed.response
  const body = parsed.body
  if (body.title !== undefined && typeof body.title !== 'string') return c.json({ error: 'title must be a string' }, 400)
  if (body.contentHtml !== undefined && typeof body.contentHtml !== 'string') return c.json({ error: 'contentHtml must be a string' }, 400)
  if (body.tags !== undefined && !isStringArray(body.tags)) return c.json({ error: 'tags must be an array of strings' }, 400)
  if (body.pinned !== undefined && typeof body.pinned !== 'boolean') return c.json({ error: 'pinned must be a boolean' }, 400)
  if (body.archived !== undefined && typeof body.archived !== 'boolean') return c.json({ error: 'archived must be a boolean' }, 400)
  if (!Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) return c.json({ error: 'expectedRevision is required' }, 400)
  try {
    const note = await service.updateNote(c.req.param('id'), {
      title: body.title,
      contentHtml: body.contentHtml,
      tags: body.tags,
      pinned: body.pinned,
      archived: body.archived,
      expectedRevision: body.expectedRevision,
    })
    if (!note) return c.json({ error: 'Note not found' }, 404)
    return c.json(note)
  } catch (err: any) {
    if (err?.message === 'NOTE_REVISION_CONFLICT') return c.json({ error: 'Note was changed elsewhere', code: 'NOTE_REVISION_CONFLICT' }, 409)
    throw err
  }
})

app.post('/api/notes/:id/archive', async (c) => {
  const note = await service.archiveNote(c.req.param('id'), true)
  if (!note) return c.json({ error: 'Note not found' }, 404)
  return c.json(note)
})

app.post('/api/notes/:id/unarchive', async (c) => {
  const note = await service.archiveNote(c.req.param('id'), false)
  if (!note) return c.json({ error: 'Note not found' }, 404)
  return c.json(note)
})

app.delete('/api/notes/:id', async (c) => {
  try {
    await service.deleteNote(c.req.param('id'))
    return c.json({ ok: true })
  } catch (err: any) {
    return c.json({ error: err?.message || 'Note not found' }, 404)
  }
})

app.post('/api/notes/:id/append', async (c) => {
  const parsed = await parseJsonBody(c)
  if (!parsed.ok) return parsed.response
  const body = parsed.body
  if (typeof body.contentHtml !== 'string') return c.json({ error: 'contentHtml is required' }, 400)
  if (body.source !== undefined && (typeof body.source !== 'object' || body.source === null)) return c.json({ error: 'source must be an object' }, 400)
  try {
    return c.json(await service.appendToNote(c.req.param('id'), body.contentHtml, body.source))
  } catch (err: any) {
    const message = err?.message || 'Failed to append to note'
    return c.json({ error: message }, noteErrorStatus(message))
  }
})

app.get('/api/notes/:id/tasks', async (c) => {
  const note = await service.getNoteById(c.req.param('id'))
  if (!note) return c.json({ error: 'Note not found' }, 404)
  return c.json(await service.getLinkedTasksForNote(c.req.param('id')))
})

app.get('/api/tasks/:taskId/notes', async (c) => {
  const task = await service.getTaskById(c.req.param('taskId'))
  if (!task) return c.json({ error: 'Task not found' }, 404)
  return c.json(await service.getNotesForTask(c.req.param('taskId')))
})

app.post('/api/tasks/:taskId/create-note', async (c) => {
  try {
    return c.json(await service.createNoteFromTask(c.req.param('taskId')), 201)
  } catch (err: any) {
    const message = err?.message || 'Failed to create note from task'
    return c.json({ error: message }, noteErrorStatus(message))
  }
})

app.post('/api/tasks/:taskId/entries/:entryId/add-to-note', async (c) => {
  const parsed = await parseJsonBody(c)
  if (!parsed.ok) return parsed.response
  const body = parsed.body
  if (body.noteId !== undefined && typeof body.noteId !== 'string') return c.json({ error: 'noteId must be a string' }, 400)
  try {
    return c.json(await service.addTaskEntryToNote(c.req.param('taskId'), c.req.param('entryId'), body.noteId))
  } catch (err: any) {
    const message = err?.message || 'Failed to add task entry to note'
    return c.json({ error: message }, noteErrorStatus(message))
  }
})

// --- Search API ---
import { searchTasks, searchAll, searchNotes } from './services/searchService'
import { rebuildSearchIndex } from './services/searchIndexService'

function parseSearchLimit(rawLimit: string | undefined): number {
  if (rawLimit === undefined) return 50
  const limit = Number(rawLimit)
  if (!Number.isFinite(limit)) return 50
  return Math.min(Math.max(Math.floor(limit), 1), 200)
}

app.get('/api/search', async (c) => {
  const q = c.req.query('q')
  if (!q) return c.json({ error: 'q parameter required' }, 400)
  const limit = parseSearchLimit(c.req.query('limit'))
  const scope = c.req.query('scope') || 'tasks'
  const includeArchived = c.req.query('includeArchived') === 'true'
  if (scope === 'notes') {
    const { results, tokens } = searchNotes(q, limit, includeArchived)
    return c.json({ results, tokens, total: results.length })
  }
  if (scope === 'all') {
    const { results, tokens, counts, total } = searchAll(q, limit, includeArchived)
    return c.json({ results, tokens, counts, total })
  }
  const { results, tokens } = searchTasks(q, limit)
  return c.json({ results, tokens, total: results.length })
})

app.post('/api/search/rebuild', async (c) => {
  rebuildSearchIndex()
  return c.json({ ok: true })
})

// --- Day Script API ---
app.get('/api/day-scripts/:date', async (c) => {
  return c.json(await service.getDayScript(c.req.param('date')))
})

app.get('/api/day-scripts/:date/carry-over-blocks', async (c) => {
  return c.json(await service.getCarryOverDayScriptBlocks(c.req.param('date')))
})

app.get('/api/day-scripts/:date/execution-records', async (c) => {
  const taskId = c.req.query('taskId') || undefined
  const startParam = c.req.query('start')
  const endParam = c.req.query('end')
  const start = startParam !== undefined ? Number(startParam) : undefined
  const end = endParam !== undefined ? Number(endParam) : undefined
  return c.json(await service.getDayScriptExecutionRecords(c.req.param('date'), {
    taskId,
    start: Number.isFinite(start) ? start : undefined,
    end: Number.isFinite(end) ? end : undefined,
  }))
})

app.put('/api/day-scripts/:date', async (c) => {
  try {
    const body = await c.req.json()
    const expectedRevision = Number(body.expectedRevision ?? 0)
    const focusActivities = Array.isArray(body.focusActivity) ? body.focusActivity : undefined
    const result = await service.saveDayScript(c.req.param('date'), body.document, expectedRevision, focusActivities)
    for (const task of result.createdTasks) {
      broadcastEvent('task_created', { id: task.id }, c.get('clientId'))
    }
    for (const log of result.createdLogs) {
      broadcastEvent('entry_created', { taskId: log.taskId, entryId: log.entryId, type: 'log' }, c.get('clientId'))
      const changedTask = await service.getTaskById(log.taskId)
      emitTaskChange(c, changedTask)
    }
    scheduleTaskSummaryRefresh(result.createdLogs.map((log) => log.taskId))
    return c.json(result)
  } catch (err: any) {
    if (err?.message === 'REVISION_CONFLICT') {
      return c.json({ error: 'Revision conflict' }, 409)
    }
    return c.json({ error: err?.message || 'Save failed' }, 400)
  }
})

app.post('/api/day-scripts/:date/confirm-progress-sync', async (c) => {
  const body = await c.req.json()
  const items = Array.isArray(body.items) ? body.items : []
  const resolution = body.resolution === 'accept_current' || body.resolution === 'replace_log'
    ? body.resolution
    : 'create_logs'
  const result = await service.confirmDayScriptProgressSync(c.req.param('date'), items, resolution)
  for (const log of result.createdLogs) {
    broadcastEvent('entry_created', { taskId: log.taskId, entryId: log.entryId, type: 'log' }, c.get('clientId'))
    const changedTask = await service.getTaskById(log.taskId)
    emitTaskChange(c, changedTask)
  }
  for (const log of result.updatedLogs) {
    broadcastEvent('entry_updated', { taskId: log.taskId, entryId: log.entryId, type: 'log' }, c.get('clientId'))
    const changedTask = await service.getTaskById(log.taskId)
    emitTaskChange(c, changedTask)
  }
  scheduleTaskSummaryRefresh([...result.createdLogs, ...result.updatedLogs].map((log) => log.taskId))
  return c.json(result)
})

app.post('/api/day-scripts/:date/submit-progress', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const focusActivities = Array.isArray(body.focusActivity) ? body.focusActivity : undefined
    const result = await service.submitDayScriptProgress(c.req.param('date'), focusActivities)
    for (const task of result.createdTasks) {
      broadcastEvent('task_created', { id: task.id }, c.get('clientId'))
    }
    for (const log of result.createdLogs) {
      broadcastEvent('entry_created', { taskId: log.taskId, entryId: log.entryId, type: 'log' }, c.get('clientId'))
      const changedTask = await service.getTaskById(log.taskId)
      emitTaskChange(c, changedTask)
    }
    scheduleTaskSummaryRefresh(result.createdLogs.map((log) => log.taskId))
    return c.json(result)
  } catch (err: any) {
    return c.json({ error: err?.message || 'Submit progress failed' }, 400)
  }
})

app.post('/api/day-scripts/:date/reschedule-focus', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const expectedRevision = Number(body.expectedRevision)
    const sortOrders = Array.isArray(body.sortOrders) ? body.sortOrders : []
    if (!Number.isInteger(expectedRevision)) return c.json({ error: 'expectedRevision is required' }, 400)
    return c.json(await service.rescheduleDayScriptFocus(c.req.param('date'), expectedRevision, sortOrders))
  } catch (err: any) {
    if (err?.message === 'REVISION_CONFLICT') return c.json({ error: 'Revision conflict' }, 409)
    return c.json({ error: err?.message || 'Reschedule failed' }, 400)
  }
})

app.post('/api/day-scripts/:date/daily-summary', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    return c.json(await generateDailySummary(c.req.param('date'), {
      refresh: Boolean(body.refresh),
      mode: body.mode === 'test' ? 'test' : 'record',
    }))
  } catch (err: any) {
    return c.json({ error: err?.message || 'Daily summary failed' }, 400)
  }
})

app.get('/api/day-scripts/:date/daily-summary-cache', async (c) => {
  try {
    const cached = getDailySummaryCache(c.req.param('date'))
    if (!cached) return c.json(null)
    return c.json(cached)
  } catch (err: any) {
    return c.json({ error: err?.message || 'Daily summary cache failed' }, 400)
  }
})

app.post('/api/day-scripts/:date/daily-summary/background', async (c) => {
  const date = c.req.param('date')
  try {
    const sourceKey = `daily_summary:${date}`
    const running = getRunningBackgroundTaskBySource('daily_summary', sourceKey)
    if (running) return c.json(running, 202)
    const settings = getLlmSettings()
    const task = createOrReuseRunningTask({
      type: 'daily_summary',
      sourceKey,
      title: `Daily summary: ${date}`,
      meta: { date },
      timeoutAt: Date.now() + settings.timeoutMs + 10000,
    })
    emitBackgroundTask(task)
    void generateDailySummary(date, { refresh: true, mode: 'record' })
      .then((result) => emitBackgroundTask(finishBackgroundTask(task.id, result)))
      .catch((err: any) => emitBackgroundTask(failBackgroundTask(task.id, err?.message || 'Daily summary failed')))
    return c.json(task, 202)
  } catch (err: any) {
    return c.json({ error: err?.message || 'Daily summary failed' }, 400)
  }
})

app.get('/api/reports/weekly', async (c) => {
  try {
    const weekStart = c.req.query('weekStart') || mondayDateKey(new Date())
    return c.json(getWeeklyReportView(weekStart, {
      btsPattern: c.req.query('btsPattern'),
      prPattern: c.req.query('prPattern'),
    }))
  } catch (err: any) {
    return c.json({ error: err?.message || 'Weekly report lookup failed' }, 400)
  }
})

app.post('/api/reports/weekly', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const weekStart = typeof body.weekStart === 'string' && body.weekStart ? body.weekStart : mondayDateKey(new Date())
    return c.json(await generateWeeklyReport({
      weekStart,
      btsPattern: typeof body.btsPattern === 'string' ? body.btsPattern : undefined,
      prPattern: typeof body.prPattern === 'string' ? body.prPattern : undefined,
      refresh: Boolean(body.refresh),
      mode: body.mode === 'test' ? 'test' : 'record',
    }))
  } catch (err: any) {
    return c.json({ error: err?.message || 'Weekly report failed' }, 400)
  }
})

app.post('/api/reports/weekly/background', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const weekStart = typeof body.weekStart === 'string' && body.weekStart ? body.weekStart : mondayDateKey(new Date())
    const sourceKey = `weekly_report:${weekStart}`
    const running = getRunningBackgroundTaskBySource('weekly_report', sourceKey)
    if (running) return c.json(running, 202)
    const settings = getLlmSettings()
    const task = createOrReuseRunningTask({
      type: 'weekly_report',
      sourceKey,
      title: `Weekly report: ${weekStart}`,
      meta: { weekStart },
      timeoutAt: Date.now() + settings.timeoutMs + 10000,
    })
    emitBackgroundTask(task)
    void generateWeeklyReport({
      weekStart,
      btsPattern: typeof body.btsPattern === 'string' ? body.btsPattern : undefined,
      prPattern: typeof body.prPattern === 'string' ? body.prPattern : undefined,
      refresh: Boolean(body.refresh),
      mode: 'record',
    })
      .then((result) => emitBackgroundTask(finishBackgroundTask(task.id, result)))
      .catch((err: any) => emitBackgroundTask(failBackgroundTask(task.id, err?.message || 'Weekly report failed')))
    return c.json(task, 202)
  } catch (err: any) {
    return c.json({ error: err?.message || 'Weekly report failed' }, 400)
  }
})

app.post('/api/day-scripts/:date/plan-today-draft', async (c) => {
  try {
    return c.json(buildPlanTodayDraft(c.req.param('date')))
  } catch (err: any) {
    return c.json({ error: err?.message || 'Plan today draft failed' }, 400)
  }
})

app.get('/api/work-overview/hidden-signals', async (c) => {
  return c.json(listWorkOverviewHiddenSignals())
})

app.post('/api/work-overview/hidden-signals', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    if (typeof body.taskId !== 'string' || !body.taskId.trim()) {
      return c.json({ error: 'taskId is required' }, 400)
    }
    if (!isWorkOverviewHidableSignalSourceType(body.sourceType)) {
      return c.json({ error: 'Invalid sourceType' }, 400)
    }
    if (typeof body.signalKey !== 'string' || !body.signalKey.trim()) {
      return c.json({ error: 'signalKey is required' }, 400)
    }
    return c.json(hideWorkOverviewSignal({
      taskId: body.taskId,
      sourceType: body.sourceType,
      signalKey: body.signalKey,
    }))
  } catch (err: any) {
    return c.json({ error: err?.message || 'Hide work overview signal failed' }, 400)
  }
})

// --- Task Context API ---
app.get('/api/task-context', async (c) => {
  const statuses = (c.req.query('status') || 'PENDING,DOING').split(',').map((value) => value.trim()).filter(Boolean)
  return c.json(await service.getTaskContexts(statuses))
})

app.post('/api/task-context/summarize', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const taskIds = Array.isArray(body.taskIds) ? body.taskIds.filter((id: unknown) => typeof id === 'string') : undefined
  return c.json(await service.refreshTaskContexts(taskIds))
})

app.post('/api/task-context/test-summary', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    if (!body.taskId || typeof body.taskId !== 'string') {
      return c.json({ error: 'taskId is required' }, 400)
    }
    return c.json(await testTaskSummaryPrompt(body.taskId))
  } catch (err: any) {
    return c.json({ error: err?.message || 'Task summary test failed' }, 400)
  }
})

// --- Background Tasks API ---
app.get('/api/background-tasks', async (c) => {
  for (const task of expireStaleRunningTasks()) emitBackgroundTask(task)
  cleanupBackgroundTasks()
  const status = c.req.query('status')
  if (status && !['all', 'running', 'success', 'error'].includes(status)) {
    return c.json({ error: 'Invalid background task status' }, 400)
  }
  const includeDismissed = c.req.query('includeDismissed') === 'true'
  const limit = parseInt(c.req.query('limit') || '100', 10)
  return c.json(listBackgroundTasks({ status: status as any, includeDismissed, limit }))
})

app.get('/api/background-tasks/:id', async (c) => {
  const task = getBackgroundTask(c.req.param('id'), { includeSensitive: true })
  if (!task) return c.json({ error: 'Not found' }, 404)
  return c.json(task)
})

app.post('/api/background-tasks/:id/read', async (c) => {
  const task = markBackgroundTaskRead(c.req.param('id'))
  if (!task) return c.json({ error: 'Not found' }, 404)
  emitBackgroundTask(task)
  return c.json(task)
})

app.post('/api/background-tasks/:id/dismiss', async (c) => {
  const task = dismissBackgroundTask(c.req.param('id'))
  if (!task) return c.json({ error: 'Not found' }, 404)
  emitBackgroundTask(task)
  return c.json(task)
})

app.post('/api/background-tasks/:id/consume', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const task = consumeBackgroundTask(c.req.param('id'), typeof body === 'object' && body ? body : {})
  if (!task) return c.json({ error: 'Not found' }, 404)
  emitBackgroundTask(task)
  return c.json(task)
})

app.post('/api/background-tasks/cleanup', async (c) => {
  return c.json({ deleted: cleanupBackgroundTasks() })
})

// --- Settings API ---
app.get('/api/settings/export', async (c) => {
  const { data, fileName } = await exportDatabase()
  c.header('Content-Disposition', `attachment; filename="${fileName}"`)
  c.header('Content-Type', 'application/zip')
  return c.body(new Uint8Array(data))
})

app.post('/api/settings/import', async (c) => {
  if (databaseMaintenance) return c.json({ error: 'Database maintenance already in progress' }, 503)
  let ownsDatabaseMaintenance = false
  let resumeDailyScheduler = false
  try {
    const formData = await c.req.formData()
    const file = formData.get('file')
    if (!file || typeof file === 'string') {
      return c.json({ error: 'No file uploaded' }, 400)
    }

    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)

    // Another import may have acquired the lock while this upload was parsed.
    // Check and acquire without an await between them.
    if (databaseMaintenance) return c.json({ error: 'Database maintenance already in progress' }, 503)
    databaseMaintenance = true
    ownsDatabaseMaintenance = true
    resumeDailyScheduler = isTaskDailySummarySchedulerRunning()
    if (resumeDailyScheduler) await stopTaskDailySummaryScheduler()
    const result = await importDatabase(buffer)
    const outlineEpoch = rotateWorkOutlineEpoch()
    broadcastEvent('db_imported', { outlineEpoch }, c.get('clientId'))
    return c.json(result)
  } catch (err: any) {
    return c.json({ error: err.message || 'Import failed' }, 400)
  } finally {
    if (ownsDatabaseMaintenance) {
      databaseMaintenance = false
      if (resumeDailyScheduler) startTaskDailySummaryScheduler()
    }
  }
})

app.get('/api/settings/info', async (c) => {
  return c.json(getSettingsInfo())
})

app.get('/api/settings/llm', async (c) => {
  return c.json(getLlmSettings())
})

app.put('/api/settings/llm', async (c) => {
  const body = await c.req.json()
  return c.json(saveLlmSettings(body))
})

app.post('/api/settings/llm/test-connection', async (c) => {
  try {
    return c.json(await testLlmConnection())
  } catch (err: any) {
    return c.json({ ok: false, error: err.message || 'LLM connection failed' }, 400)
  }
})

app.get('/api/llm-call-logs', async (c) => {
  const feature = c.req.query('feature')
  const limit = parseInt(c.req.query('limit') || '50', 10)
  return c.json(listLlmCallLogs(feature, limit))
})

app.get('/api/llm-call-logs/:id', async (c) => {
  const log = getLlmCallLog(c.req.param('id'))
  if (!log) return c.json({ error: 'Not found' }, 404)
  return c.json(log)
})

// Start of day offset (global shift in hours, e.g. 5 = day starts at 5am)
app.get('/api/settings/start-of-day-offset', async (c) => {
  const v = getMetaValue('start_of_day_offset')
  return c.json({ offset: v ? parseInt(v, 10) : 5 })
})

app.put('/api/settings/start-of-day-offset', async (c) => {
  const { offset } = await c.req.json()
  const val = Math.max(0, Math.min(23, Number(offset) || 0))
  setMetaValue('start_of_day_offset', String(val))
  return c.json({ offset: val })
})

const FILE_PREVIEW_CONTENT_WIDTH_KEY = 'file_preview_content_width'
const FILE_PREVIEW_CONTENT_WIDTH_DEFAULT = 72
const FILE_PREVIEW_CONTENT_WIDTH_MIN = 36
const FILE_PREVIEW_CONTENT_WIDTH_MAX = 100

function clampFilePreviewContentWidth(value: unknown): number {
  const width = Math.round(Number(value))
  if (!Number.isFinite(width)) return FILE_PREVIEW_CONTENT_WIDTH_DEFAULT
  return Math.max(FILE_PREVIEW_CONTENT_WIDTH_MIN, Math.min(FILE_PREVIEW_CONTENT_WIDTH_MAX, width))
}

app.get('/api/settings/file-preview-content-width', async (c) => {
  const stored = getMetaValue(FILE_PREVIEW_CONTENT_WIDTH_KEY)
  return c.json({ width: stored == null ? FILE_PREVIEW_CONTENT_WIDTH_DEFAULT : clampFilePreviewContentWidth(stored) })
})

app.put('/api/settings/file-preview-content-width', async (c) => {
  const { width } = await c.req.json()
  const val = clampFilePreviewContentWidth(width)
  setMetaValue(FILE_PREVIEW_CONTENT_WIDTH_KEY, String(val))
  return c.json({ width: val })
})

app.get('/api/version', async (c) => {
  return c.json({ version: getVersion() })
})

// --- Launchd Management ---
app.get('/api/settings/launchd/status', async (c) => {
  return c.json({ installed: isInstalled() })
})

app.post('/api/settings/launchd/install', async (c) => {
  const ok = installLaunchd()
  return c.json({ ok })
})

app.post('/api/settings/launchd/uninstall', async (c) => {
  const ok = uninstallLaunchd()
  return c.json({ ok })
})

app.get('/api/settings/launchd/plist', async (c) => {
  return c.json({ plist: generatePlist() })
})

// --- SSE Endpoint ---
app.get('/api/events', async (c) => {
  // Streaming responses need their own CORS response header.
  const origin = c.req.header('Origin')
  if (origin && isAllowedOrigin(origin)) c.header('Access-Control-Allow-Origin', origin)
  c.header('Content-Type', 'text/event-stream')
  c.header('Cache-Control', 'no-cache')
  c.header('Connection', 'keep-alive')
  c.header('X-Accel-Buffering', 'no')

  const stream = createSSEStream(c.req.query('clientId') ?? '')
  return c.newResponse(stream as any)
})

// --- Static files with SPA fallback ---
app.use('/assets/*', async (c, next) => {
  c.header('Cache-Control', 'no-cache, no-store, must-revalidate')
  await next()
}, serveStatic({ root: publicDir }))
app.use('/favicon.ico', serveStatic({ path: path.join(publicDir, 'favicon.ico') }))
app.get('*', (c) => {
  const indexHtml = path.join(publicDir, 'index.html')
  if (!fs.existsSync(indexHtml)) {
    return c.json({ message: 'Chronicle server is running. Build the web frontend with `npm run publish:prepare` or `npm run build` to access the UI.' })
  }
  c.header('Cache-Control', 'no-cache, no-store, must-revalidate')
  return c.html(fs.readFileSync(indexHtml, 'utf-8'))
})

// Initialization is separate from binding sockets so the same HTTP routes can
// be verified in-process against an isolated SQLite database.
export function initializeDatabaseState(): void {
  initDb()
  for (const task of interruptRunningBackgroundTasks()) emitBackgroundTask(task)
  backfillAgentConversationsFromTaskLogs()

  const SEARCH_INDEX_VERSION_KEY = 'search_index_version'
  const CURRENT_SEARCH_INDEX_VERSION = '1'
  const storedSearchVersion = getMetaValue(SEARCH_INDEX_VERSION_KEY)
  if (storedSearchVersion !== CURRENT_SEARCH_INDEX_VERSION) {
    const log = getLogger()
    log.info(`Search index version mismatch (stored: ${storedSearchVersion}, current: ${CURRENT_SEARCH_INDEX_VERSION}). Rebuilding...`)
    rebuildSearchIndex()
    setMetaValue(SEARCH_INDEX_VERSION_KEY, CURRENT_SEARCH_INDEX_VERSION)
    getDb().exec('DROP TABLE IF EXISTS tasks_fts')
    getDb().exec('DROP TABLE IF EXISTS notes_fts')
    log.info('Search index rebuilt successfully')
  }
}
