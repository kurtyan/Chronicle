import type { ApiInterface } from './apiTypes'
import type { Task, CreateTaskRequest, UpdateTaskRequest, TaskEntry, TaskLogDraft, AgentConversation, WorkSession, AfkTransitionResult, SearchResult, TaskExtraInfo, AfkEvent, LlmSettings, MeetingExtractionResult, CreateMeetingRequest, DayScriptBlock, DayScriptDocument, SaveDayScriptResult, SubmitDayScriptProgressResult, TaskProgressContext, TaskSummaryTestResult, DayScriptFocusActivity, DayScriptExecutionRecord, DailySummaryResult, DailySummaryCacheResult, PlanTodayDraftResult, BackgroundTask, BackgroundTaskStatus, WorkOverviewHiddenSignal, WorkOverviewHidableSignalSourceType, Note, CreateNoteRequest, UpdateNoteRequest, NoteSearchResult, GlobalSearchResponse, WeeklyReportSnapshot, WeeklyReportView } from '@/types'

// Deployment: server API + Tauri UI.
// Always use HTTP API — the Tauri desktop app connects to the local server at localhost:8080.
// The browser does not carry a second embedded database implementation.

let _api: ApiInterface | null = null

async function getApi(): Promise<ApiInterface> {
  if (!_api) {
    const { httpApi } = await import('./httpApi')
    _api = httpApi
  }
  return _api
}

// Backward-compatible named exports — consumers don't need to change
export async function fetchTodos(type?: string, status?: string): Promise<Task[]> {
  return (await getApi()).fetchTodos(type, status)
}
export async function reserveTaskId(): Promise<string> {
  return (await getApi()).reserveTaskId()
}
export async function getTaskById(id: string): Promise<Task | null> {
  return (await getApi()).getTaskById(id)
}
export async function createTask(req: CreateTaskRequest): Promise<Task> {
  return (await getApi()).createTask(req)
}
export async function updateTask(id: string, req: UpdateTaskRequest): Promise<Task | null> {
  return (await getApi()).updateTask(id, req)
}
export async function deleteTask(id: string): Promise<void> {
  return (await getApi()).deleteTask(id)
}
export async function markTaskDone(id: string): Promise<Task | null> {
  return (await getApi()).markTaskDone(id)
}
export async function fetchTaskEntries(taskId: string): Promise<TaskEntry[]> {
  return (await getApi()).fetchTaskEntries(taskId)
}
export async function submitTaskEntry(taskId: string, content: string, type?: 'body' | 'log', silent?: boolean): Promise<TaskEntry> {
  return (await getApi()).submitTaskEntry(taskId, content, type, silent)
}
export async function submitTaskEntries(taskIds: string[], content: string, type?: 'body' | 'log', silent?: boolean): Promise<TaskEntry[]> {
  return (await getApi()).submitTaskEntries(taskIds, content, type, silent)
}
export async function fetchTaskAgentConversations(taskId: string): Promise<AgentConversation[]> {
  return (await getApi()).fetchTaskAgentConversations(taskId)
}
export async function updateTaskEntry(taskId: string, entryId: string, content: string, type?: 'body' | 'log'): Promise<TaskEntry | null> {
  return (await getApi()).updateTaskEntry(taskId, entryId, content, type)
}
export async function deleteTaskEntry(taskId: string, entryId: string): Promise<void> {
  return (await getApi()).deleteTaskEntry(taskId, entryId)
}
export async function fetchPinnedEntry(taskId: string): Promise<TaskEntry | null> {
  return (await getApi()).fetchPinnedEntry(taskId)
}
export async function appendToPinnedEntry(taskId: string, content: string): Promise<TaskEntry> {
  return (await getApi()).appendToPinnedEntry(taskId, content)
}
export async function unpinEntry(taskId: string, entryId: string): Promise<TaskEntry | null> {
  return (await getApi()).unpinEntry(taskId, entryId)
}
export async function fetchTaskLogDraft(taskId: string): Promise<TaskLogDraft | null> {
  return (await getApi()).fetchTaskLogDraft(taskId)
}
export async function saveTaskLogDraft(taskId: string, content: string): Promise<TaskLogDraft | null> {
  return (await getApi()).saveTaskLogDraft(taskId, content)
}
export async function deleteTaskLogDraft(taskId: string): Promise<void> {
  return (await getApi()).deleteTaskLogDraft(taskId)
}
export async function takeOverTask(taskId: string): Promise<WorkSession> {
  return (await getApi()).takeOverTask(taskId)
}
export async function resumeTaskFromAfk(taskId: string, startedAt: number): Promise<WorkSession> {
  return (await getApi()).resumeTaskFromAfk(taskId, startedAt)
}
export async function doAfk(endedAt?: number | null): Promise<AfkTransitionResult> {
  return (await getApi()).doAfk(endedAt)
}
export async function getCurrentSession(): Promise<WorkSession | null> {
  return (await getApi()).getCurrentSession()
}
export async function fetchSessions(start: number, end: number): Promise<WorkSession[]> {
  return (await getApi()).fetchSessions(start, end)
}
export async function dropTaskApi(taskId: string, reason: string): Promise<Task | null> {
  return (await getApi()).dropTask(taskId, reason)
}
export async function fetchTodayTasks(): Promise<Task[]> {
  return (await getApi()).fetchTodayTasks()
}
export async function fetchTodayReport(): Promise<{
  totalToday: number
  completedToday: number
  inProgress: number
  tasks: Task[]
}> {
  return (await getApi()).fetchTodayReport()
}
export async function fetchSummary(): Promise<{
  byType: Record<string, number>
  byPriority: Record<string, number>
  totalTasks: number
}> {
  return (await getApi()).fetchSummary()
}
export async function fetchRangeStats(start: number, end: number): Promise<{
  total: number
  completed: number
  inProgress: number
}> {
  return (await getApi()).fetchRangeStats(start, end)
}
export async function searchTasks(query: string, limit?: number): Promise<{
  results: SearchResult[]
  tokens: string[]
  total: number
}> {
  return (await getApi()).searchTasks(query, limit)
}

export async function searchAll(query: string, limit?: number): Promise<GlobalSearchResponse> {
  return (await getApi()).searchAll(query, limit)
}

export async function searchNotes(query: string, limit?: number): Promise<{
  results: NoteSearchResult[]
  tokens: string[]
  total: number
}> {
  return (await getApi()).searchNotes(query, limit)
}

export async function fetchNotes(options?: { includeArchived?: boolean; query?: string; limit?: number }): Promise<Note[]> {
  return (await getApi()).fetchNotes(options)
}

export async function getNoteById(id: string): Promise<Note | null> {
  return (await getApi()).getNoteById(id)
}

export async function createNote(req: CreateNoteRequest): Promise<Note> {
  return (await getApi()).createNote(req)
}

export async function updateNote(id: string, req: UpdateNoteRequest): Promise<Note | null> {
  return (await getApi()).updateNote(id, req)
}

export async function archiveNote(id: string): Promise<Note | null> {
  return (await getApi()).archiveNote(id)
}

export async function unarchiveNote(id: string): Promise<Note | null> {
  return (await getApi()).unarchiveNote(id)
}

export async function deleteNote(id: string): Promise<void> {
  return (await getApi()).deleteNote(id)
}

export async function appendToNote(id: string, contentHtml: string, source?: { taskId?: string; entryId?: string; label?: string }): Promise<Note> {
  return (await getApi()).appendToNote(id, contentHtml, source)
}

export async function createNoteFromTask(taskId: string): Promise<Note> {
  return (await getApi()).createNoteFromTask(taskId)
}

export async function addTaskEntryToNote(taskId: string, entryId: string, noteId?: string): Promise<Note> {
  return (await getApi()).addTaskEntryToNote(taskId, entryId, noteId)
}

export async function fetchTaskNotes(taskId: string): Promise<Note[]> {
  return (await getApi()).fetchTaskNotes(taskId)
}

export async function fetchNoteTasks(noteId: string): Promise<Task[]> {
  return (await getApi()).fetchNoteTasks(noteId)
}

// Task Extra Info
export async function getTaskExtraInfo(taskId: string): Promise<TaskExtraInfo[]> {
  return (await getApi()).getTaskExtraInfo(taskId)
}
export async function getTaskExtraInfoValue(taskId: string, key: string): Promise<string | null> {
  return (await getApi()).getTaskExtraInfoValue(taskId, key)
}
export async function setTaskExtraInfo(taskId: string, key: string, value: string): Promise<TaskExtraInfo> {
  return (await getApi()).setTaskExtraInfo(taskId, key, value)
}
export async function deleteTaskExtraInfo(taskId: string, key: string): Promise<boolean> {
  return (await getApi()).deleteTaskExtraInfo(taskId, key)
}
export async function togglePinned(taskId: string): Promise<boolean> {
  return (await getApi()).togglePinned(taskId)
}
export async function getPinnedTaskIds(): Promise<string[]> {
  return (await getApi()).getPinnedTaskIds()
}

// AFK Events
export async function createAfkEvent(reason: string, triggeredAt: number, userNote?: string, submittedAt?: number): Promise<AfkEvent> {
  return (await getApi()).createAfkEvent(reason, triggeredAt, userNote, submittedAt)
}
export async function updateAfkEventApi(id: string, userNote: string): Promise<AfkEvent | null> {
  return (await getApi()).updateAfkEvent(id, userNote)
}
export async function getAfkEvents(start?: number, end?: number): Promise<AfkEvent[]> {
  return (await getApi()).getAfkEvents(start, end)
}

export async function fetchReportTasks(params: { start: number; end: number; filter: string; page?: number; pageSize?: number }) {
  return (await getApi()).fetchReportTasks(params)
}

export async function getDayScript(date: string): Promise<DayScriptDocument> {
  return (await getApi()).getDayScript(date)
}
export async function getCarryOverDayScriptBlocks(date: string): Promise<DayScriptBlock[]> {
  return (await getApi()).getCarryOverDayScriptBlocks(date)
}
export async function saveDayScript(date: string, body: { expectedRevision: number; document: Record<string, any>; focusActivity?: DayScriptFocusActivity[] }): Promise<SaveDayScriptResult> {
  return (await getApi()).saveDayScript(date, body)
}
export async function submitDayScriptProgress(date: string, body?: { focusActivity?: DayScriptFocusActivity[] }): Promise<SubmitDayScriptProgressResult> {
  return (await getApi()).submitDayScriptProgress(date, body)
}
export async function rescheduleDayScriptFocus(date: string, body: { expectedRevision: number; sortOrders: number[] }): Promise<{ script: DayScriptDocument; changed: boolean }> {
  return (await getApi()).rescheduleDayScriptFocus(date, body)
}
export async function confirmDayScriptProgressSync(date: string, items: Array<{ blockId: string; taskId: string }>, resolution: 'create_logs' | 'replace_log' | 'accept_current' = 'create_logs'): Promise<{ createdLogs: Array<{ taskId: string; entryId: string; blockId: string }>; updatedLogs: Array<{ taskId: string; entryId: string; blockId: string }> }> {
  return (await getApi()).confirmDayScriptProgressSync(date, items, resolution)
}
export async function getDayScriptExecutionRecords(date: string, filters?: { taskId?: string; start?: number; end?: number }): Promise<DayScriptExecutionRecord[]> {
  return (await getApi()).getDayScriptExecutionRecords(date, filters)
}
export async function generateDailySummary(date: string, body?: { refresh?: boolean; mode?: 'record' | 'test' }): Promise<DailySummaryResult> {
  return (await getApi()).generateDailySummary(date, body)
}
export async function fetchDailySummaryCache(date: string): Promise<DailySummaryCacheResult | null> {
  return (await getApi()).fetchDailySummaryCache(date)
}
export async function generateDailySummaryInBackground(date: string): Promise<BackgroundTask> {
  return (await getApi()).generateDailySummaryInBackground(date)
}
export async function fetchWeeklyReport(weekStart: string, patterns?: { btsPattern?: string; prPattern?: string }): Promise<WeeklyReportView> {
  return (await getApi()).fetchWeeklyReport(weekStart, patterns)
}
export async function generateWeeklyReport(body: { weekStart: string; btsPattern?: string; prPattern?: string; refresh?: boolean; mode?: 'record' | 'test' }): Promise<WeeklyReportSnapshot> {
  return (await getApi()).generateWeeklyReport(body)
}
export async function generateWeeklyReportInBackground(body: { weekStart: string; btsPattern?: string; prPattern?: string; refresh?: boolean }): Promise<BackgroundTask> {
  return (await getApi()).generateWeeklyReportInBackground(body)
}
export async function buildPlanTodayDraft(date: string): Promise<PlanTodayDraftResult> {
  return (await getApi()).buildPlanTodayDraft(date)
}
export async function fetchWorkOverviewHiddenSignals(): Promise<WorkOverviewHiddenSignal[]> {
  return (await getApi()).fetchWorkOverviewHiddenSignals()
}
export async function hideWorkOverviewSignal(input: { taskId: string; sourceType: WorkOverviewHidableSignalSourceType; signalKey: string }): Promise<WorkOverviewHiddenSignal> {
  return (await getApi()).hideWorkOverviewSignal(input)
}
export async function fetchTaskContexts(status = 'PENDING,DOING'): Promise<TaskProgressContext[]> {
  return (await getApi()).getTaskContexts(status)
}
export async function refreshTaskContexts(taskIds?: string[]): Promise<TaskProgressContext[]> {
  return (await getApi()).refreshTaskContexts(taskIds)
}
export async function testTaskSummaryPrompt(taskId: string): Promise<TaskSummaryTestResult> {
  return (await getApi()).testTaskSummaryPrompt(taskId)
}

// Start of day offset
export async function fetchStartOfDayOffset(): Promise<number> {
  return (await getApi()).fetchStartOfDayOffset()
}
export async function setStartOfDayOffset(offset: number): Promise<number> {
  return (await getApi()).setStartOfDayOffset(offset)
}
export async function fetchFilePreviewContentWidth(): Promise<number> {
  return (await getApi()).fetchFilePreviewContentWidth()
}
export async function setFilePreviewContentWidth(width: number): Promise<number> {
  return (await getApi()).setFilePreviewContentWidth(width)
}
export async function fetchLlmSettings(): Promise<LlmSettings> {
  return (await getApi()).fetchLlmSettings()
}
export async function saveLlmSettings(settings: Partial<LlmSettings>): Promise<LlmSettings> {
  return (await getApi()).saveLlmSettings(settings)
}
export async function testLlmConnection(): Promise<{ ok: boolean; latencyMs?: number; model?: string; error?: string }> {
  return (await getApi()).testLlmConnection()
}
export async function extractMeeting(rawContent: string, mode?: 'record' | 'test'): Promise<MeetingExtractionResult> {
  return (await getApi()).extractMeeting(rawContent, mode)
}
export async function extractMeetingInBackground(rawContent: string, mode: 'record' | 'test', draftHash: string): Promise<BackgroundTask> {
  return (await getApi()).extractMeetingInBackground(rawContent, mode, draftHash)
}
export async function createMeeting(req: CreateMeetingRequest): Promise<Task> {
  return (await getApi()).createMeeting(req)
}
export async function fetchBackgroundTasks(options?: { status?: BackgroundTaskStatus | 'all'; includeDismissed?: boolean; limit?: number }): Promise<BackgroundTask[]> {
  return (await getApi()).fetchBackgroundTasks(options)
}
export async function fetchBackgroundTask(id: string): Promise<BackgroundTask> {
  return (await getApi()).fetchBackgroundTask(id)
}
export async function markBackgroundTaskRead(id: string): Promise<BackgroundTask> {
  return (await getApi()).markBackgroundTaskRead(id)
}
export async function dismissBackgroundTask(id: string): Promise<BackgroundTask> {
  return (await getApi()).dismissBackgroundTask(id)
}
export async function consumeBackgroundTask(id: string, meta: Record<string, unknown>): Promise<BackgroundTask> {
  return (await getApi()).consumeBackgroundTask(id, meta)
}
