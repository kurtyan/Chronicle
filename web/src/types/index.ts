export type TaskType = 'TODO' | 'TOREAD' | 'DAILY_IMPROVE'

export type TaskStatus = 'PENDING' | 'DOING' | 'DONE' | 'DROPPED' | 'ON_HOLD'

export type Priority = 'HIGH' | 'MEDIUM' | 'LOW'

export interface Task {
  id: string
  primaryMilestoneId?: string | null
  projectRevision?: number
  title: string
  type: TaskType
  priority: Priority
  tags: string[]
  status: TaskStatus
  createdAt: number
  updatedAt: number
  startedAt: number | null
  completedAt: number | null
  dueDate: number | null
}

export interface CreateTaskRequest {
  primaryMilestoneId?: string | null
  references?: import("../../../shared/projectTypes").ProjectReferenceInput[]
  title: string
  type: TaskType
  priority: Priority
  tags?: string[]
  status?: TaskStatus
  dueDate?: number
  body?: string
  // Returned by POST /api/tasks/reservations. It is a durable server-side reservation
  // used by drafts that need an attachment directory before submission.
  reservedId?: string
}

export interface UpdateTaskRequest {
  title?: string
  type?: TaskType
  priority?: Priority
  tags?: string[]
  status?: TaskStatus
  dueDate?: number
}

export interface TaskEntry {
  id: string
  taskId: string
  content: string
  type: 'body' | 'log' | 'pinned'
  createdAt: number
}

export interface TaskLogDraft {
  taskId: string
  content: string
  updatedAt: number
}

export type WorkOverviewHidableSignalSourceType = 'carry_over' | 'explicit' | 'recommended'

export interface WorkOverviewHiddenSignal {
  id: string
  taskId: string
  sourceType: WorkOverviewHidableSignalSourceType
  signalKey: string
  hiddenAt: number
}

export interface AgentConversation {
  agent: 'devin' | 'claude'
  conversationId: string
  launchable: boolean
  createdAt: number
  sourceEntryId?: string
}

export interface WorkSession {
  id: string
  taskId: string
  startedAt: number
  endedAt: number | null
}

export interface AfkTransitionResult {
  ok: boolean
  endedSession: WorkSession | null
  currentSession: WorkSession | null
}

export interface SearchResult {
  taskId: string
  entryId?: string | null
  taskTitle: string
  taskType: TaskType
  taskStatus: TaskStatus
  taskTags: string[]
  matchType: 'task' | 'entry_body' | 'entry_log' | 'entry_pinned'
  matchedContent: string
  originalTitle: string
  matchedOriginal: string
  tokens: string[]
  exactMatch: boolean
  rank: number
}

export interface Note {
  id: string
  title: string
  contentHtml: string
  tags: string[]
  pinned: boolean
  archived: boolean
  revision: number
  createdAt: number
  updatedAt: number
}

export interface CreateNoteRequest {
  title: string
  contentHtml?: string
  tags?: string[]
  linkedTaskIds?: string[]
}

export interface UpdateNoteRequest {
  title?: string
  contentHtml?: string
  tags?: string[]
  pinned?: boolean
  archived?: boolean
  expectedRevision?: number
}

export interface NoteSearchResult {
  kind: 'note'
  noteId: string
  title: string
  tags: string[]
  snippet: string
  matchedSource: 'note_title' | 'note_content' | 'note_tags'
  updatedAt: number
  pinned: boolean
  tokens: string[]
  exactMatch: boolean
  rank: number
}

export interface ProjectSearchResult {
  kind: 'area' | 'milestone'; id: string; title: string; areaId?: string; areaTitle?: string; snippet: string; updatedAt: number; archived: boolean
}
export interface GlobalSearchResponse {
  results: {
    tasks: Array<SearchResult & { kind: 'task' }>
    taskEntries: Array<SearchResult & { kind: 'task_entry' }>
    notes: NoteSearchResult[]
    areas?: ProjectSearchResult[]
    milestones?: ProjectSearchResult[]
  }
  tokens: string[]
  total: number
  counts?: {
    tasks: number
    taskEntries: number
    notes: number
    areas?: number
    milestones?: number
  }
}

export const priorityColors: Record<Priority, string> = {
  HIGH: 'bg-red-500',
  MEDIUM: 'bg-yellow-500',
  LOW: 'bg-green-500',
}

export const priorityOrder: Record<Priority, number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
}

export interface TaskExtraInfo {
  taskId: string
  key: string
  value: string
}

export interface AfkEvent {
  id: string
  triggeredAt: number
  reason: string
  userNote: string | null
  submittedAt: number | null
}

export interface LlmSettings {
  baseUrl: string
  model: string
  apiKey: string
  timeoutMs: number
  meetingExtractionMaxTokens: number
  taskSummaryMaxTokens: number
  taskDailySummaryMaxTokens: number
  dailySummaryMaxTokens: number
  weeklyReportMaxTokens: number
  areaProgressMaxTokens: number
  projectInsightMaxTokens: number
  meetingExtractionPrompt: string
  defaultMeetingExtractionPrompt: string
  taskSummaryPrompt: string
  defaultTaskSummaryPrompt: string
  taskDailySummaryPrompt: string
  defaultTaskDailySummaryPrompt: string
  dailySummaryPrompt: string
  defaultDailySummaryPrompt: string
  weeklyReportPrompt: string
  defaultWeeklyReportPrompt: string
  areaProgressPrompt: string
  defaultAreaProgressPrompt: string
  projectInsightPrompt: string
  defaultProjectInsightPrompt: string
}

export interface MeetingExtractionResult {
  llmCallLogId: string
  title: string | null
  startedAt: number | null
  endedAt: number | null
  content: string
  participants: string[]
  tags: string[]
  rawContent: string
  warnings: string[]
}

export interface CreateMeetingRequest {
  title: string
  startedAt: number
  endedAt: number
  content: string
  participants: string[]
  tags: string[]
  rawContent: string
  llmCallLogId?: string
}

export interface DayScriptBlock {
  id: string
  sortOrder: number
  startTime: string
  endTime: string
  headerText: string
  progressText: string
  completed: boolean
  taskIds: string[]
  source: DayScriptBlockSource
  originScriptDate: string | null
  originBlockId: string | null
  originSource: DayScriptBlockSource | null
}

export type DayScriptBlockSource = 'manual' | 'task_next_step' | 'task_recommended_next_step' | 'carry_over'

export interface DayScriptDocument {
  scriptDate: string
  revision: number
  document: Record<string, any>
  blocks: DayScriptBlock[]
  updatedAt: number
}

export interface DayScriptValidationError {
  lineIndex: number
  message: string
}

export interface ProgressSyncConflict {
  blockId: string
  taskId: string
  taskTitle: string
  startTime: string
  endTime: string
  existingProgress: string
  currentProgress: string
}

export interface DayScriptFocusActivity {
  blockKey: string
  taskId: string
  firstEditedAt: number
}

export interface DayScriptExecutionRecord {
  id: string
  scriptDate: string
  blockId: string
  taskId: string
  progressEntryId: string
  workSessionId: string | null
  plannedStartAt: number
  plannedEndAt: number
  actualStartedAt: number
  actualCompletedAt: number
  plannedMinutes: number
  actualMinutes: number
  startDelayMinutes: number
  overrunMinutes: number
  createdAt: number
}

export interface SaveDayScriptResult {
  script: DayScriptDocument
  createdTasks: Task[]
  createdLogs: Array<{ taskId: string; entryId: string; blockId: string }>
  executionRecords: DayScriptExecutionRecord[]
  validationErrors: DayScriptValidationError[]
  conflicts: ProgressSyncConflict[]
}

export interface SubmitDayScriptProgressResult {
  script: DayScriptDocument
  createdTasks: Task[]
  createdLogs: Array<{ taskId: string; entryId: string; blockId: string }>
  executionRecords: DayScriptExecutionRecord[]
  validationErrors: DayScriptValidationError[]
  conflicts: ProgressSyncConflict[]
}

export interface DailySummaryResult {
  date: string
  summaryMarkdown: string
  cached: boolean
  llmCallLogId: string | null
}

export interface DailySummaryCacheResult extends DailySummaryResult {
  updatedAt: number
  fingerprintStatus: 'fresh' | 'stale'
}

export interface WeeklyReportOverviewRow {
  taskId: string
  title: string
  bts: string[]
  prs: string[]
  summary: string
}

export interface WeeklyReportSnapshot {
  weekStart: string
  rangeStart: number
  rangeEnd: number
  reportMarkdown: string
  overview: WeeklyReportOverviewRow[]
  narrativeMarkdown: string
  llmCallLogId: string | null
  updatedAt: number
  fingerprintStatus: 'fresh' | 'stale'
  cached: boolean
}

export interface WeeklyReportView {
  weekStart: string
  rangeStart: number
  rangeEnd: number
  offsetHours: number
  snapshot: WeeklyReportSnapshot | null
}

export type BackgroundTaskType = 'daily_summary' | 'task_summary' | 'meeting_extract' | 'project_insight' | 'weekly_report'
export type BackgroundTaskStatus = 'running' | 'success' | 'error'

export interface BackgroundTask {
  id: string
  type: BackgroundTaskType
  sourceKey: string
  title: string
  status: BackgroundTaskStatus
  result: DailySummaryResult | WeeklyReportSnapshot | TaskSummaryTestResult | Omit<MeetingExtractionResult, 'rawContent'> | MeetingExtractionResult | { draftId: string; targetType: 'area' | 'milestone'; targetId: string } | null
  error: string | null
  meta: Record<string, any>
  readAt: number | null
  dismissedAt: number | null
  createdAt: number
  startedAt: number
  updatedAt: number
  completedAt: number | null
  timeoutAt: number | null
}

export interface PlanTodayDraftResult {
  date: string
  document: Record<string, any>
  sources: {
    taskCount: number
    recommendedTaskCount: number
    carriedBlockCount: number
  }
}

export interface TaskProgressSummary {
  taskId: string
  latestProgress: string
  nextStep: string
  recommendedNextStep: string
  summaryUpdatedAt: number | null
  stale: boolean
  errorMessage: string | null
}

export interface TaskProgressContext {
  taskId: string
  taskTitle: string
  status: TaskStatus
  totalWorkMs: number
  lastActivityAt: number | null
  summary: TaskProgressSummary
}

export interface TaskSummaryTestResult {
  taskId: string
  latestProgress: string
  nextStep: string
  recommendedNextStep: string
  llmCallLogId: string | null
}
