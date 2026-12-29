import { LocalFilePreview } from '@/components/LocalFilePreview'
import { FilePatternProvider } from '@/components/FilePattern'
import { entityPath } from '@/services/projectApi'
import { ProjectFeatureBoundary } from '@/components/Projects/ProjectFeatureBoundary'
import { FolderKanban } from 'lucide-react'
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from 'react-router-dom'
import { BoardPage } from './pages/BoardPage'
import { ReportPage } from './pages/ReportPage'
import { SettingsPage } from './pages/SettingsPage'
import { TodayPage } from './pages/TodayPage'
import { NotesPage } from './pages/NotesPage'
import { WorkOutlinePage } from './pages/WorkOutlinePage'
import { AlertCircle, BarChart3, Calendar, CheckCircle2, ClipboardList, FileText, ListTodo, Loader2, Search, Settings, X } from 'lucide-react'
import { useI18n } from './i18n/context'
import { lazy, Suspense, useEffect, useState, useRef, useCallback, useMemo } from 'react'
import type React from 'react'
import { createPortal } from 'react-dom'
import { useSSE } from './hooks/useSSE'
import { isTauriEnv, apiBase } from './services/httpApi'
import { dispatchShortcut, registerShortcut } from '@/shortcuts/registry'
import '@/styles/prose-display.css'
import DOMPurify from 'dompurify'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BACKGROUND_TASK_TOAST_TTL_MS, useBackgroundTaskStore, type BackgroundTask } from '@/stores/backgroundTaskStore'
import { APP_ERROR_TOAST_TTL_MS, useAppErrorStore } from '@/stores/appErrorStore'
import { MarkdownView } from '@/components/MarkdownView'
import { MeetingExtractionDialog } from '@/components/MeetingExtractionDialog'
import type { MeetingExtractionResult } from '@/types'
import { fetchBackgroundTask } from '@/services/api'
import * as api from '@/services/api'
import type { GlobalSearchResponse, NoteSearchResult, SearchResult, ProjectSearchResult } from '@/types'
import { setSearchJumpIntent } from '@/lib/searchJump'
import { highlightText } from '@/lib/highlight'
import { withCodeFirstListMarkers } from '@/lib/proseHtml'
import { useSearchPersistStore, isSearchPersistValid } from '@/stores/searchPersistStore'
import { navigateWithGuard } from '@/lib/navigationGuard'

const ProjectsPage = lazy(() => import('@/pages/ProjectsPage').then(module => ({ default: module.ProjectsPage })))
const AreaDetailPage = lazy(() => import('@/pages/ProjectDetailPage').then(module => ({ default: module.AreaDetailPage })))
const MilestoneDetailPage = lazy(() => import('@/pages/ProjectDetailPage').then(module => ({ default: module.MilestoneDetailPage })))

// Numbered shortcuts follow the visible navigation order. Settings stays last.
const sidebarNavigation = [
  { id: 'board', path: '/', icon: ListTodo, labelKey: 'sidebar.board', shortcut: 1 },
  { id: 'today', path: '/today', icon: Calendar, labelKey: 'sidebar.today', shortcut: 2 },
  { id: 'notes', path: '/notes', icon: FileText, labelKey: 'sidebar.notes', shortcut: 3 },
  { id: 'work-outline', path: '/work-outline', icon: ClipboardList, labelKey: 'sidebar.workOutline', shortcut: 4 },
  { id: 'report', path: '/report', icon: BarChart3, labelKey: 'sidebar.report', shortcut: 5 },
  { id: 'projects', path: '/projects', icon: FolderKanban, labelKey: 'sidebar.projects', shortcut: 6 },
  { id: 'settings', path: '/settings', icon: Settings, labelKey: 'sidebar.settings', shortcut: 7 },
] as const

function ProjectRoute({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const { t } = useI18n()
  return <ProjectFeatureBoundary resetKey={location.pathname} label={t('sidebar.projects')}><Suspense fallback={<div className="p-6 text-sm text-muted-foreground">{t('projectShell.loading')}</div>}>{children}</Suspense></ProjectFeatureBoundary>
}

function safeProjectSearchResults(value: unknown, kind: 'area' | 'milestone'): ProjectSearchResult[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is ProjectSearchResult => item !== null && typeof item === 'object'
    && item.kind === kind && typeof item.id === 'string' && typeof item.title === 'string'
    && typeof item.snippet === 'string' && typeof item.archived === 'boolean'
    && (item.areaTitle === undefined || typeof item.areaTitle === 'string'))
}

// Open links in system browser when running in Tauri
function useSystemBrowserLinks() {
  useEffect(() => {
    if (!(window as any).__TAURI__) return
    const handler = (e: MouseEvent) => {
      const link = (e.target as HTMLElement).closest('a')
      console.log('[useSystemBrowserLinks] click on:', link, link?.href)
      if (link?.href) {
        // Skip attachment links — let TaskEntryBlock handle them
        if (link.href.startsWith('file://') && link.href.includes('chronicle_attachment')) {
          console.log('[useSystemBrowserLinks] Skipping attachment link')
          return
        }
        console.log('[useSystemBrowserLinks] Opening link in system browser:', link.href)
        e.preventDefault()
        e.stopPropagation()
        import('@tauri-apps/plugin-shell').then(m => m.open(link.href))
      }
    }
    document.addEventListener('click', handler, true)
    return () => document.removeEventListener('click', handler, true)
  }, [])
}

// Cmd+Plus/Minus/0 zoom in Tauri
function useTauriZoom() {
  useEffect(() => {
    if (!(window as any).__TAURI__) return

    const savedZoom = localStorage.getItem('chronicle_zoom_level')
    const zoomLevelRef = { current: savedZoom ? parseInt(savedZoom, 10) : 100 }

    ;(async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        if (zoomLevelRef.current !== 100) {
          await invoke('set_zoom', { scale: zoomLevelRef.current / 100 })
        }
      } catch { /* ignore */ }
    })()

    const handler = async (e: KeyboardEvent) => {
      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod || e.defaultPrevented) return
      const { invoke } = await import('@tauri-apps/api/core')
      let newZoom = zoomLevelRef.current
      if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        newZoom = Math.min(300, zoomLevelRef.current + 10)
        await invoke('set_zoom', { scale: newZoom / 100 })
      } else if (e.key === '-') {
        e.preventDefault()
        newZoom = Math.max(50, zoomLevelRef.current - 10)
        await invoke('set_zoom', { scale: newZoom / 100 })
      } else if (e.key === '0') {
        e.preventDefault()
        newZoom = 100
        await invoke('set_zoom', { scale: 1.0 })
      }
      zoomLevelRef.current = newZoom
      localStorage.setItem('chronicle_zoom_level', String(newZoom))
    }
    // Let window-level shortcuts claim the key before page zoom handles it.
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [])
}

function SseStatusDot() {
  const { state: connState, url: sseUrl, error: sseError } = useSSE()
  const [showBubble, setShowBubble] = useState(false)
  const dotRef = useRef<HTMLDivElement>(null)
  const [bubblePos, setBubblePos] = useState({ bottom: 0, left: 0 })

  useEffect(() => {
    if (!showBubble || !dotRef.current) return
    const rect = dotRef.current.getBoundingClientRect()
    setBubblePos({ bottom: window.innerHeight - rect.top + 8, left: rect.left })
  }, [showBubble])

  useEffect(() => {
    if (!showBubble) return
    const handler = (e: MouseEvent) => {
      // Don't dismiss if clicking inside the bubble (e.g., text selection)
      const bubble = document.querySelector('.sse-bubble')
      if (bubble?.contains(e.target as Node)) return
      if (!dotRef.current?.contains(e.target as Node)) {
        setShowBubble(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showBubble])

  const dotClass = connState === 'connected'
    ? 'bg-green-500'
    : (connState === 'connecting' || connState === 'reconnecting')
      ? 'bg-yellow-500 animate-pulse'
      : 'bg-red-500'

  const displayUrl = sseUrl
    ? (isTauriEnv && apiBase
        ? `${apiBase}/api/events?clientId=${sseUrl.split('clientId=')[1] ?? ''}`
        : sseUrl.startsWith('http')
          ? sseUrl
          : `${window.location.origin}${sseUrl}`)
    : 'unknown'

  return (
    <>
      <div className="relative flex h-8 w-8 items-center justify-center">
        <div
          ref={dotRef}
          className={`w-2 h-2 rounded-full cursor-pointer hover:opacity-80 transition-opacity ${dotClass}`}
          onClick={() => setShowBubble(v => !v)}
          title={connState}
        />
      </div>
      {showBubble && createPortal(
        <div
          className="sse-bubble fixed p-2 w-72 rounded border bg-white text-gray-900 shadow-lg text-[10px] font-mono leading-snug"
          style={{ bottom: bubblePos.bottom, left: bubblePos.left, zIndex: 99999 }}
        >
          <div className="font-bold text-[11px] mb-1">{connState}</div>
          <div className="mb-1">
            <span className="text-gray-500">URL:</span> {displayUrl}
          </div>
          {sseError && (
            <div className="text-red-600">
              <span className="text-gray-500">Err:</span> {sseError}
            </div>
          )}
        </div>,
        document.body
      )}
    </>
  )
}

function Sidebar() {
  const navigate = useNavigate()
  const location = useLocation()
  const { t } = useI18n()
  const tasks = useBackgroundTaskStore((s) => s.tasks)
  const panelOpen = useBackgroundTaskStore((s) => s.panelOpen)
  const setPanelOpen = useBackgroundTaskStore((s) => s.setPanelOpen)
  const appErrors = useAppErrorStore((s) => s.errors)
  const errorsPanelOpen = useAppErrorStore((s) => s.panelOpen)
  const setErrorsPanelOpen = useAppErrorStore((s) => s.setPanelOpen)
  const runningCount = tasks.filter((task) => task.status === 'running').length
  const hasErrors = tasks.some((task) => task.status === 'error')

  const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.platform)

  return (
    <aside className="w-16 border-r bg-card h-screen flex flex-col items-center py-4 gap-1 flex-shrink-0">
      <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center mb-4">
        <svg viewBox="0 0 24 24" className="w-6 h-6 text-primary" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <rect x="4" y="2" width="16" height="20" rx="2" />
          <line x1="12" y1="2" x2="12" y2="22" />
          <line x1="7" y1="7" x2="10" y2="7" />
          <line x1="7" y1="10" x2="10" y2="10" />
          <line x1="7" y1="13" x2="9" y2="13" />
          <line x1="14" y1="7" x2="17" y2="7" />
          <line x1="14" y1="10" x2="17" y2="10" />
          <line x1="14" y1="13" x2="16" y2="13" />
        </svg>
      </div>
      <nav className="flex flex-col gap-3">
        {sidebarNavigation.map(item => (
          <button
            key={item.path}
            className={`w-8 h-8 rounded-md flex items-center justify-center transition ${
              (location.pathname === item.path || (item.path === '/projects' && location.pathname.startsWith('/projects/')))
                ? 'bg-primary text-primary-foreground'
                : 'hover:bg-muted text-muted-foreground'
            }`}
            onClick={() => { void navigateWithGuard(() => navigate(item.path)) }}
            title={`${t(item.labelKey)} (${isMac ? '⌘' : 'Ctrl+'}${item.shortcut})`}
            aria-label={t(item.labelKey)}
            aria-keyshortcuts={`${isMac ? 'Meta' : 'Control'}+${item.shortcut}`}
            aria-current={location.pathname === item.path || (item.path === '/projects' && location.pathname.startsWith('/projects/')) ? 'page' : undefined}
          >
            <item.icon className="w-5 h-5" />
          </button>
        ))}
      </nav>
      <div className="mt-auto flex flex-col items-center gap-3">
        <button
          data-background-tasks-trigger="true"
          className={`relative w-8 h-8 rounded-md flex items-center justify-center transition ${
            panelOpen
              ? 'bg-primary text-primary-foreground'
              : hasErrors
                ? 'text-red-600 hover:bg-red-500/10'
                : runningCount > 0
                  ? 'text-blue-600 hover:bg-blue-500/10'
                  : 'hover:bg-muted text-muted-foreground'
          }`}
          onClick={() => setPanelOpen(!panelOpen)}
          title={panelOpen ? 'Hide Background Tasks' : 'Show Background Tasks'}
        >
          <ClipboardList className="w-5 h-5" />
          {runningCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold text-white">
              {runningCount}
            </span>
          )}
        </button>
        <button
          data-app-errors-trigger="true"
          className={`relative w-8 h-8 rounded-md flex items-center justify-center transition ${
            errorsPanelOpen
              ? 'bg-primary text-primary-foreground'
              : appErrors.length > 0
                ? 'text-red-600 hover:bg-red-500/10'
                : 'hover:bg-muted text-muted-foreground'
          }`}
          onClick={() => setErrorsPanelOpen(!errorsPanelOpen)}
          title={errorsPanelOpen ? 'Hide Errors' : 'Show Errors'}
        >
          <AlertCircle className="w-5 h-5" />
          {appErrors.length > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white">
              {appErrors.length}
            </span>
          )}
        </button>
        <SseStatusDot />
      </div>
    </aside>
  )
}

function BackgroundTasksPanel() {
  const navigate = useNavigate()
  const tasks = useBackgroundTaskStore((s) => s.tasks)
  const panelOpen = useBackgroundTaskStore((s) => s.panelOpen)
  const selectedTaskId = useBackgroundTaskStore((s) => s.selectedTaskId)
  const statusFilter = useBackgroundTaskStore((s) => s.statusFilter)
  const loading = useBackgroundTaskStore((s) => s.loading)
  const loadTasks = useBackgroundTaskStore((s) => s.loadTasks)
  const setPanelOpen = useBackgroundTaskStore((s) => s.setPanelOpen)
  const setStatusFilter = useBackgroundTaskStore((s) => s.setStatusFilter)
  const selectTask = useBackgroundTaskStore((s) => s.selectTask)
  const markRead = useBackgroundTaskStore((s) => s.markRead)
  const dismissTask = useBackgroundTaskStore((s) => s.dismissTask)
  const toasts = useBackgroundTaskStore((s) => s.toasts)
  const removeToast = useBackgroundTaskStore((s) => s.removeToast)
  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null
  const visibleTasks = statusFilter === 'all'
    ? tasks
    : tasks.filter((task) => task.status === statusFilter)
  const [meetingRoute, setMeetingRoute] = useState<{
    mode: 'record' | 'test'
    taskId: string
    result?: MeetingExtractionResult | null
    rawContent?: string
    error?: string
    extracting?: boolean
  } | null>(null)

  useEffect(() => {
    void loadTasks()
  }, [loadTasks])

  useEffect(() => {
    if (panelOpen) void loadTasks()
  }, [loadTasks, panelOpen])

  useEffect(() => {
    if (!panelOpen) return
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-background-tasks-panel="true"]')) return
      if (target?.closest('[data-background-tasks-trigger="true"]')) return
      if (target?.closest('[role="dialog"]')) return
      setPanelOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsidePointerDown, true)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointerDown, true)
  }, [panelOpen, setPanelOpen])

  async function routeDailySummaryTask(task: BackgroundTask) {
    const date = typeof task.meta?.date === 'string'
      ? task.meta.date
      : task.sourceKey.replace(/^daily_summary:/, '')
    if (!date) {
      selectTask(task.id)
      return
    }
    selectTask(null)
    setPanelOpen(false)
    navigate(`/today?date=${encodeURIComponent(date)}&dailySummary=${Date.now()}`)
  }

  async function routeTaskSummaryTask(task: BackgroundTask) {
    const result = task.result as { taskId?: unknown } | null
    const taskId = typeof task.meta?.taskId === 'string'
      ? task.meta.taskId
      : typeof result?.taskId === 'string'
        ? result.taskId
        : task.sourceKey.replace(/^task_summary:/, '')
    if (!taskId) {
      selectTask(task.id)
      return
    }
    selectTask(null)
    setPanelOpen(false)
    navigate('/')
    await useTaskStore.getState().setActiveTask(taskId)
  }

  async function routeMeetingExtractTask(task: BackgroundTask) {
    const detail = await fetchBackgroundTask(task.id).catch(() => task)
    const targetTaskIds = Array.isArray(detail.meta?.targetTaskIds) ? detail.meta.targetTaskIds : []
    const targetTaskId = targetTaskIds.find((id): id is string => typeof id === 'string')
    if (detail.status === 'success' && detail.meta?.consumedAt && targetTaskId) {
      selectTask(null)
      setPanelOpen(false)
      navigate('/')
      await useTaskStore.getState().setActiveTask(targetTaskId)
      return
    }

    const mode = detail.meta?.mode === 'test' ? 'test' : 'record'
    if (detail.status === 'success' && detail.result && 'rawContent' in detail.result) {
      setMeetingRoute({ mode, taskId: detail.id, result: detail.result as MeetingExtractionResult })
      selectTask(null)
      return
    }

    const rawContent = typeof detail.meta?.rawContent === 'string' ? detail.meta.rawContent : ''
    if (rawContent) {
      setMeetingRoute({
        mode,
        taskId: detail.id,
        rawContent,
        error: detail.status === 'error' ? (detail.error || 'Extraction failed') : '',
        extracting: detail.status === 'running',
      })
      selectTask(null)
      return
    }

    selectTask(detail.id)
  }

  async function openTask(task: BackgroundTask) {
    if (task.type === 'daily_summary') await routeDailySummaryTask(task)
    else if (task.type === 'weekly_report') {
      const weekStart = typeof task.meta?.weekStart === 'string'
        ? task.meta.weekStart
        : task.sourceKey.replace(/^weekly_report:/, '')
      selectTask(null)
      setPanelOpen(false)
      navigate(weekStart ? `/report?week=${encodeURIComponent(weekStart)}` : '/report')
    }
    else if (task.type === 'task_summary') await routeTaskSummaryTask(task)
    else if (task.type === 'meeting_extract') await routeMeetingExtractTask(task)
    else {
      const targetType = task.meta?.targetType
      const targetId = task.meta?.targetId
      if ((targetType === 'area' || targetType === 'milestone') && typeof targetId === 'string') {
        selectTask(null)
        setPanelOpen(false)
        navigate(entityPath(targetType, targetId))
      } else selectTask(task.id)
    }
    if (!task.readAt && task.status !== 'running') await markRead(task.id)
  }

  useEffect(() => {
    if (toasts.length === 0) return
    const timers = toasts.map((toast) => window.setTimeout(
      () => removeToast(toast.id),
      Math.max(0, toast.createdAt + BACKGROUND_TASK_TOAST_TTL_MS - Date.now())
    ))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [removeToast, toasts])

  return createPortal(
    <>
      {panelOpen && <div
          data-background-tasks-panel="true"
          className="fixed bottom-0 left-16 right-0 z-40 border-t border-border bg-background shadow-[0_-18px_55px_-36px_hsl(var(--foreground)/0.55)]"
        >
        <div className="flex items-center justify-between border-b border-border/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <ClipboardList className="h-4 w-4 text-muted-foreground" />
            <div className="text-sm font-semibold">Background Tasks</div>
            <div className="text-xs text-muted-foreground">{visibleTasks.length}</div>
          </div>
          <div className="flex items-center gap-2">
            {(['all', 'running', 'success', 'error'] as const).map((status) => (
              <button
                key={status}
                className={`rounded-md px-2 py-1 text-xs ${statusFilter === status ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
                onClick={() => setStatusFilter(status)}
              >
                {status[0].toUpperCase() + status.slice(1)}
              </button>
            ))}
            <button className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setPanelOpen(false)} title="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="h-80 overflow-y-auto">
          {loading && visibleTasks.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">Loading background tasks...</div>
          ) : visibleTasks.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">No background tasks in the last 30 days.</div>
          ) : (
            <div className="divide-y divide-border/60">
              {visibleTasks.map((task) => {
                return (
                  <div key={task.id} className="grid grid-cols-[24px_minmax(0,1fr)_120px_170px_36px] items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50">
                    <TaskStatusIcon status={task.status} />
                    <button className="min-w-0 text-left" onClick={() => openTask(task)}>
                      <div className="truncate font-medium">{task.title}</div>
                      {task.error && <div className="mt-0.5 truncate text-xs text-red-600">{task.error}</div>}
                    </button>
                    <div className="text-xs text-muted-foreground">{formatTaskType(task.type)}</div>
                    <div className="text-right text-xs text-muted-foreground">{new Date(task.updatedAt).toLocaleString()}</div>
                    <button className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" title="Dismiss" onClick={() => dismissTask(task.id)}>
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
        </div>}
      {toasts.length > 0 && (
        <div className="fixed bottom-6 right-6 z-50 flex w-80 flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="rounded-lg border border-border bg-background p-3 text-left text-sm shadow-lg"
            >
              <div className="flex items-start gap-2">
                <TaskStatusIcon status={toast.status} />
                <button
                  className="min-w-0 flex-1 text-left"
                  onClick={() => {
                    const task = tasks.find((item) => item.id === toast.taskId)
                    if (task) void openTask(task)
                    else {
                      setPanelOpen(true)
                      selectTask(toast.taskId)
                      void markRead(toast.taskId)
                    }
                    removeToast(toast.id)
                  }}
                >
                  <div className="font-medium">{toast.status === 'success' ? 'Background task completed' : 'Background task failed'}</div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{toast.title}</div>
                </button>
                <button
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground"
                  onClick={(event) => {
                    event.stopPropagation()
                    removeToast(toast.id)
                  }}
                  aria-label="Dismiss notification"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <BackgroundTaskResultDialog
        task={selectedTask}
        onOpenChange={(open) => !open && selectTask(null)}
      />
      <MeetingExtractionDialog
        open={Boolean(meetingRoute)}
        mode={meetingRoute?.mode ?? 'record'}
        initialResult={meetingRoute?.result ?? null}
        initialRawContent={meetingRoute?.rawContent}
        initialError={meetingRoute?.error}
        initialExtracting={meetingRoute?.extracting}
        backgroundTaskId={meetingRoute?.taskId ?? null}
        onSaved={async (task) => {
          setPanelOpen(false)
          navigate('/')
          await useTaskStore.getState().setActiveTask(task.id)
        }}
        onOpenChange={(open) => { if (!open) setMeetingRoute(null) }}
      />
    </>,
    document.body
  )
}

function AppErrorsOverlay() {
  const errors = useAppErrorStore((s) => s.errors)
  const toasts = useAppErrorStore((s) => s.toasts)
  const panelOpen = useAppErrorStore((s) => s.panelOpen)
  const dismissError = useAppErrorStore((s) => s.dismissError)
  const clearErrors = useAppErrorStore((s) => s.clearErrors)
  const removeToast = useAppErrorStore((s) => s.removeToast)
  const setPanelOpen = useAppErrorStore((s) => s.setPanelOpen)

  useEffect(() => {
    if (toasts.length === 0) return
    const timers = toasts.map((toast) => window.setTimeout(
      () => removeToast(toast.id),
      Math.max(0, toast.createdAt + APP_ERROR_TOAST_TTL_MS - Date.now())
    ))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [removeToast, toasts])

  useEffect(() => {
    if (!panelOpen) return
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-app-errors-panel="true"]')) return
      if (target?.closest('[data-app-errors-trigger="true"]')) return
      if (target?.closest('[role="dialog"]')) return
      setPanelOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsidePointerDown, true)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointerDown, true)
  }, [panelOpen, setPanelOpen])

  return createPortal(
    <>
      {panelOpen && (
        <div
          data-app-errors-panel="true"
          className="fixed bottom-0 left-16 right-0 z-40 border-t border-red-500/30 bg-background shadow-[0_-18px_55px_-36px_hsl(var(--foreground)/0.55)]"
        >
          <div className="flex items-center justify-between border-b border-border/70 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-500" />
              <div className="text-sm font-semibold">Errors</div>
              <div className="text-xs text-muted-foreground">{errors.length}</div>
            </div>
            <div className="flex items-center gap-2">
              <button className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground" onClick={clearErrors}>
                Clear
              </button>
              <button className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setPanelOpen(false)} title="Close">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="h-80 overflow-y-auto">
            {errors.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">No errors in the last 30 days.</div>
            ) : (
              <div className="divide-y divide-border/60">
                {errors.map((error) => (
                  <div key={error.id} className="grid grid-cols-[24px_minmax(0,1fr)_180px_36px] items-start gap-3 px-4 py-3 text-sm hover:bg-muted/50">
                    <AlertCircle className="mt-0.5 h-4 w-4 text-red-500" />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-red-600">{error.endpoint}</div>
                      <div className="mt-0.5 whitespace-pre-wrap break-words text-foreground">{error.message}</div>
                      {error.stack && (
                        <details className="mt-1 text-xs">
                          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Stack</summary>
                          <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-[11px] text-muted-foreground">{error.stack}</pre>
                        </details>
                      )}
                    </div>
                    <div className="pt-0.5 text-right text-xs text-muted-foreground">{new Date(error.createdAt).toLocaleString()}</div>
                    <button className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => dismissError(error.id)} aria-label="Dismiss error">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {toasts.length > 0 && (
        <div className="fixed bottom-6 right-6 z-[55] flex w-80 flex-col gap-2">
          {toasts.map((toast) => (
            <div key={toast.id} className="rounded-lg border border-red-500/30 bg-background p-3 text-left text-sm shadow-lg">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
                <button
                  className="min-w-0 flex-1 text-left"
                  onClick={() => removeToast(toast.id)}
                >
                  <div className="font-medium">Operation failed</div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{toast.endpoint}</div>
                  <div className="mt-0.5 truncate text-xs text-red-600">{toast.message}</div>
                </button>
                <button
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground"
                  onClick={(event) => {
                    event.stopPropagation()
                    removeToast(toast.id)
                  }}
                  aria-label="Dismiss error notification"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>,
    document.body
  )
}

function TaskStatusIcon({ status }: { status: BackgroundTask['status'] }) {
  if (status === 'running') return <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
  if (status === 'success') return <CheckCircle2 className="h-4 w-4 text-green-600" />
  return <AlertCircle className="h-4 w-4 text-red-600" />
}

function formatTaskType(type: BackgroundTask['type']): string {
  if (type === 'daily_summary') return 'Daily Summary'
  if (type === 'weekly_report') return 'Weekly Report'
  if (type === 'task_summary') return 'Task Summary'
  if (type === 'meeting_extract') return 'Meeting Extract'
  return 'Periodic Review'
}

function BackgroundTaskResultDialog({ task, onOpenChange }: {
  task: BackgroundTask | null
  onOpenChange: (open: boolean) => void
}) {
  const result = task?.result
  const [showSource, setShowSource] = useState(false)

  return (
    <Dialog open={Boolean(task)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{task?.title ?? 'Background Task'}</DialogTitle>
          <DialogDescription>{task ? formatTaskType(task.type) : ''}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {!result ? null : 'summaryMarkdown' in result ? (
            <div className="space-y-3">
              <div className="flex justify-end">
                <button className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted" onClick={() => setShowSource((value) => !value)}>
                  {showSource ? 'Show Rendered' : 'Show Source'}
                </button>
              </div>
              {showSource ? (
                <pre className="whitespace-pre-wrap rounded-md border border-border/70 bg-muted/20 p-4 text-sm leading-6">{result.summaryMarkdown}</pre>
              ) : (
                <MarkdownView markdown={result.summaryMarkdown} className="rounded-md border border-border/70 bg-background p-4 text-sm leading-6" />
              )}
            </div>
          ) : 'latestProgress' in result ? (
            <div className="space-y-4">
              <ResultField label="Task">{task?.meta?.taskTitle ?? result.taskId}</ResultField>
              <ResultField label="Latest Progress">{result.latestProgress}</ResultField>
              {result.nextStep && <ResultField label="Next Step">{result.nextStep}</ResultField>}
              {!result.nextStep && result.recommendedNextStep && <ResultField label="Recommendation">{result.recommendedNextStep}</ResultField>}
            </div>
          ) : 'draftId' in result ? (
            <div className="space-y-2 text-sm">
              <ResultField label="Periodic Review">{task?.title || result.draftId}</ResultField>
              <p className="text-muted-foreground">Open the related Area or Milestone to inspect the evidence-backed draft.</p>
            </div>
          ) : 'reportMarkdown' in result ? (
            <div className="space-y-3">
              <div className="flex justify-end">
                <button className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted" onClick={() => setShowSource((value) => !value)}>
                  {showSource ? 'Show Rendered' : 'Show Source'}
                </button>
              </div>
              {showSource ? (
                <pre className="whitespace-pre-wrap rounded-md border border-border/70 bg-muted/20 p-4 text-sm leading-6">{result.reportMarkdown}</pre>
              ) : (
                <MarkdownView markdown={result.reportMarkdown} className="rounded-md border border-border/70 bg-background p-4 text-sm leading-6" />
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <ResultField label="Title">{result.title || 'Untitled'}</ResultField>
              <ResultField label="Time">{formatMeetingTime(result.startedAt, result.endedAt)}</ResultField>
              <ResultField label="Participants">{result.participants.join(', ') || 'None'}</ResultField>
              <ResultField label="Tags">{result.tags.join(', ') || 'None'}</ResultField>
              {result.warnings.length > 0 && <ResultField label="Warnings">{result.warnings.join('\n')}</ResultField>}
              <div>
                <div className="mb-1 text-xs font-medium uppercase tracking-normal text-muted-foreground">Content</div>
                <div
                  className="prose-mirror-display rounded-md border border-border/70 bg-muted/10 p-3 text-sm"
                  dangerouslySetInnerHTML={{ __html: withCodeFirstListMarkers(DOMPurify.sanitize(result.content, { ALLOW_UNKNOWN_PROTOCOLS: true })) }}
                />
              </div>
            </div>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function ResultField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium uppercase tracking-normal text-muted-foreground">{label}</div>
      <div className="whitespace-pre-wrap text-sm leading-6">{children}</div>
    </div>
  )
}

function formatMeetingTime(startedAt: number | null, endedAt: number | null): string {
  if (!startedAt && !endedAt) return 'Not set'
  const start = startedAt ? new Date(startedAt).toLocaleString() : '?'
  const end = endedAt ? new Date(endedAt).toLocaleString() : '?'
  return `${start} - ${end}`
}

// Global version badge — fixed bottom-right, z-index on top of all components
// Shows both frontend and server version in dev mode
function DevVersionBadge() {
  const [serverVersion, setServerVersion] = useState('')

  useEffect(() => {
    fetch('/api/version')
      .then(r => r.json())
      .then(data => setServerVersion(data.version))
      .catch(() => {})
  }, [])

  return createPortal(
    <div
      className="fixed bottom-2 right-2 flex flex-col items-end gap-1 pointer-events-none"
      style={{ zIndex: 999999 }}
    >
      <div className="bg-amber-500/20 text-amber-500 text-[9px] font-bold px-2 py-0.5 rounded pointer-events-auto">
        DEV
      </div>
      <div className="bg-black/60 text-white text-[9px] font-mono px-2 py-0.5 rounded pointer-events-auto">
        UI {__CHRONICLE_VERSION__}
      </div>
      {serverVersion && (
        <div className="bg-black/60 text-white text-[9px] font-mono px-2 py-0.5 rounded pointer-events-auto">
          API {serverVersion}
        </div>
      )}
    </div>,
    document.body
  )
}

import { useTaskStore } from '@/stores/taskStore'
import { AutoAfkDialog } from '@/components/AutoAfkDialog'

function plainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function GlobalSearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<GlobalSearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const focusRestoreRef = useRef<HTMLElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // Optional project search sections must not invalidate otherwise usable task/note results.
  const projectSections = useMemo(() => ({
    areas: safeProjectSearchResults(result?.results.areas, 'area'),
    milestones: safeProjectSearchResults(result?.results.milestones, 'milestone'),
  }), [result])

  const flattened = useMemo(() => {
    if (!result?.results) return []
    return [
      ...result.results.tasks.map((item, i) => ({ ...item, kind: 'task' as const, flatIndex: i, section: 'tasks' as const })),
      ...result.results.taskEntries.map((item, i) => ({ ...item, kind: 'task_entry' as const, flatIndex: result.results.tasks.length + i, section: 'taskEntries' as const })),
      ...result.results.notes.map((item, i) => ({ ...item, kind: 'note' as const, flatIndex: result.results.tasks.length + result.results.taskEntries.length + i, section: 'notes' as const })),
      ...projectSections.areas.map(item => ({ ...item, section: 'areas' as const })),
      ...projectSections.milestones.map(item => ({ ...item, section: 'milestones' as const })),
    ]
  }, [result, projectSections])

  useEffect(() => {
    if (!open) return
    const persisted = useSearchPersistStore.getState().lastSearch
    if (isSearchPersistValid(persisted)) {
      setQuery(persisted.query)
      setResult(persisted.results)
      setSelectedIndex(persisted.selectedIndex)
    } else {
      setQuery('')
      setResult(null)
      setSelectedIndex(0)
    }
    focusRestoreRef.current = document.activeElement as HTMLElement
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) {
      setResult(null)
      setLoading(false)
      setSelectedIndex(0)
      return
    }
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    const timer = window.setTimeout(() => {
      api.searchAll(trimmed, 50)
        .then((next) => {
          if (!controller.signal.aborted) {
            setResult(next)
            setSelectedIndex(0)
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult(null)
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, 180)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [open, query])

  useEffect(() => {
    if (open) return
    if (abortRef.current) abortRef.current.abort()
    focusRestoreRef.current?.focus()
    focusRestoreRef.current = null
  }, [open])

  useEffect(() => {
    if (!open || flattened.length === 0) return
    const selected = listRef.current?.querySelector(`[data-search-idx="${selectedIndex}"]`)
    selected?.scrollIntoView({ block: 'nearest' })
  }, [open, selectedIndex, flattened.length])

  function persistSearchState() {
    useSearchPersistStore.getState().setLastSearch({
      query,
      results: result,
      selectedIndex,
      timestamp: Date.now(),
    })
  }

  async function openSearchTask(item: SearchResult & { kind: 'task' | 'task_entry' }) {
    persistSearchState()
    onOpenChange(false)
    setSearchJumpIntent({
      target: 'task',
      taskId: item.taskId,
      entryId: item.entryId ?? null,
      tokens: item.tokens.length ? item.tokens : result?.tokens ?? [],
      query,
      matchedSource: item.matchType,
    })
    navigate('/')
    await useTaskStore.getState().setActiveTask(item.taskId)
  }

  function openSearchNote(item: NoteSearchResult) {
    persistSearchState()
    onOpenChange(false)
    setSearchJumpIntent({
      target: 'note',
      noteId: item.noteId,
      tokens: item.tokens.length ? item.tokens : result?.tokens ?? [],
      query,
      matchedSource: item.matchedSource,
    })
    navigate(`/notes?id=${encodeURIComponent(item.noteId)}`)
  }

  function focusResult(idx: number) {
    setSelectedIndex(idx)
    requestAnimationFrame(() => {
      const el = listRef.current?.querySelector(`[data-search-idx="${idx}"]`) as HTMLElement | null
      el?.focus()
    })
  }

  function handleInputKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown' && flattened.length > 0) {
      event.preventDefault()
      focusResult(0)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onOpenChange(false)
    }
  }

  function handleResultKeyDown(event: React.KeyboardEvent, flatIdx: number) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (flatIdx < flattened.length - 1) focusResult(flatIdx + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (flatIdx === 0) {
        inputRef.current?.focus()
        setSelectedIndex(-1)
      } else {
        focusResult(flatIdx - 1)
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onOpenChange(false)
    }
  }

  function renderTaskResult(item: SearchResult & { kind: 'task' | 'task_entry' }, flatIdx: number) {
    const subtitle = item.kind === 'task'
      ? `${item.taskId} · ${item.taskStatus}`
      : `${item.taskId} · ${item.matchType.replace('entry_', '')}`
    const content = plainText(item.matchedOriginal || item.matchedContent || item.taskTitle).slice(0, 180)
    const tokens = item.tokens.length ? item.tokens : result?.tokens ?? []
    const isSelected = flatIdx === selectedIndex
    return (
      <button
        key={`${item.kind}-${item.taskId}-${item.matchType}-${flatIdx}`}
        data-search-idx={flatIdx}
        type="button"
        tabIndex={isSelected ? 0 : -1}
        className={`w-full rounded-md border px-3 py-2 text-left transition ${
          isSelected ? 'border-primary/50 bg-primary/10 ring-1 ring-primary/30' : 'border-border bg-background hover:bg-muted'
        }`}
        onClick={() => void openSearchTask(item)}
        onKeyDown={(e) => handleResultKeyDown(e, flatIdx)}
      >
        <div className="truncate text-sm font-medium">{highlightText(item.taskTitle || item.originalTitle || item.taskId, tokens)}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>
        {content && <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">{highlightText(content, tokens)}</div>}
      </button>
    )
  }

  function renderNoteResult(item: NoteSearchResult, flatIdx: number) {
    const tokens = item.tokens.length ? item.tokens : result?.tokens ?? []
    const isSelected = flatIdx === selectedIndex
    return (
      <button
        key={item.noteId}
        data-search-idx={flatIdx}
        type="button"
        tabIndex={isSelected ? 0 : -1}
        className={`w-full rounded-md border px-3 py-2 text-left transition ${
          isSelected ? 'border-primary/50 bg-primary/10 ring-1 ring-primary/30' : 'border-border bg-background hover:bg-muted'
        }`}
        onClick={() => openSearchNote(item)}
        onKeyDown={(e) => handleResultKeyDown(e, flatIdx)}
      >
        <div className="truncate text-sm font-medium">{highlightText(item.title, tokens)}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">{item.noteId} · {item.matchedSource.replace('note_', '')}</div>
        {item.snippet && <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">{highlightText(item.snippet, tokens)}</div>}
      </button>
    )
  }

  function renderProjectResult(item: ProjectSearchResult, flatIdx: number) {
    const isSelected = flatIdx === selectedIndex
    return <button key={item.id} data-search-idx={flatIdx} type="button" tabIndex={isSelected ? 0 : -1} className={`w-full rounded-md border px-3 py-2 text-left transition ${isSelected ? 'border-primary/50 bg-primary/10 ring-1 ring-primary/30' : 'border-border bg-background hover:bg-muted'}`} onClick={() => { persistSearchState(); onOpenChange(false); navigate(entityPath(item.kind, item.id)) }} onKeyDown={event => handleResultKeyDown(event, flatIdx)}><div className="text-sm font-medium">{highlightText(item.title, result?.tokens || [])}</div><div className="text-xs text-muted-foreground">{item.kind === 'area' ? t('projectShell.area') : `${item.areaTitle ? `${item.areaTitle} › ` : ''}${t('projectShell.milestone')}`}{item.archived ? ` · ${t('projectShell.archived')}` : ''}</div>{item.snippet && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{highlightText(item.snippet, result?.tokens || [])}</p>}</button>
  }
  const sections = result?.results
  const counts = result?.counts

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[82vh] sm:max-w-2xl"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onOpenChange(false)
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-base">Search</DialogTitle>
          <DialogDescription>{t('projectShell.searchDescription')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="p-4">
          <div className="mb-4 flex items-center gap-2 rounded-md border border-border px-3">
            <Search className="h-4 w-4 text-muted-foreground" />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
              className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none"
              placeholder="Search..."
            />
          </div>
          {loading ? (
            <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Searching
            </div>
          ) : !sections || result.total === 0 ? (
            <div className="px-1 text-sm text-muted-foreground">{query.trim() ? 'No results.' : 'Type to search.'}</div>
          ) : (
            <div ref={listRef} className="space-y-4">
              {sections.tasks.length > 0 && (
                <section>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-normal text-muted-foreground">
                    Tasks {counts ? `(${counts.tasks})` : `(${sections.tasks.length})`}
                  </div>
                  <div className="space-y-2">
                    {sections.tasks.map((item, i) => renderTaskResult(item, i))}
                  </div>
                </section>
              )}
              {sections.taskEntries.length > 0 && (
                <section>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-normal text-muted-foreground">
                    Task Entries {counts ? `(${counts.taskEntries})` : `(${sections.taskEntries.length})`}
                  </div>
                  <div className="space-y-2">
                    {sections.taskEntries.map((item, i) => renderTaskResult(item, sections.tasks.length + i))}
                  </div>
                </section>
              )}
              {sections.notes.length > 0 && (
                <section>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-normal text-muted-foreground">
                    Notes {counts ? `(${counts.notes})` : `(${sections.notes.length})`}
                  </div>
                  <div className="space-y-2">
                    {sections.notes.map((item, i) => renderNoteResult(item, sections.tasks.length + sections.taskEntries.length + i))}
                  </div>
                </section>
              )}
              {projectSections.areas.length > 0 && <section><div className="mb-2 text-xs font-semibold text-muted-foreground">{t('projectShell.areas')} ({projectSections.areas.length})</div><div className="space-y-2">{projectSections.areas.map((item, i) => renderProjectResult(item, sections.tasks.length + sections.taskEntries.length + sections.notes.length + i))}</div></section>}
              {projectSections.milestones.length > 0 && <section><div className="mb-2 text-xs font-semibold text-muted-foreground">{t('projectShell.milestones')} ({projectSections.milestones.length})</div><div className="space-y-2">{projectSections.milestones.map((item, i) => renderProjectResult(item, sections.tasks.length + sections.taskEntries.length + sections.notes.length + projectSections.areas.length + i))}</div></section>}
            </div>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

// Listen for auto-AFK events from Tauri backend
// Returns dialog state for rendering in Layout
function useAutoAfk() {
  const [afkDialog, setAfkDialog] = useState<{ open: boolean; reason: string; triggeredAt: number; resolvedAt: number | null; autoResumed: boolean }>({
    open: false, reason: '', triggeredAt: 0, resolvedAt: null, autoResumed: false,
  })
  const [resumeToast, setResumeToast] = useState<{ open: boolean; title: string }>({ open: false, title: '' })
  const afkInProgressRef = useRef(false)
  const pendingAutoAfkRef = useRef<{
    resumeTaskId: string | null
    reason: string
    triggeredAt: number
    resolvedAt: number | null
  } | null>(null)

  useEffect(() => {
    const p = (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        const unlistenAfk = await listen('auto-afk-triggered', async (event) => {
          const payload = event.payload as string | { reason?: unknown; triggeredAt?: unknown }
          const reason = typeof payload === 'string'
            ? payload
            : typeof payload?.reason === 'string'
              ? payload.reason
              : 'idle'
          if (afkInProgressRef.current) {
            console.log('[Auto-AFK] skipped: AFK already in progress')
            return
          }
          console.log('[Auto-AFK] event received:', reason)
          const triggeredAt = typeof payload === 'object' && typeof payload.triggeredAt === 'number'
            ? payload.triggeredAt
            : Date.now()
          afkInProgressRef.current = true
          try {
            const result = await useTaskStore.getState().doAfk(triggeredAt)
            const resolvedAt = result.currentSession && result.currentSession.startedAt > triggeredAt
              ? result.currentSession.startedAt
              : null
            pendingAutoAfkRef.current = {
              resumeTaskId: resolvedAt === null ? result.endedSession?.taskId ?? null : null,
              reason,
              triggeredAt,
              resolvedAt,
            }
            setAfkDialog({ open: true, reason, triggeredAt, resolvedAt, autoResumed: false })
          } catch (error) {
            pendingAutoAfkRef.current = null
            afkInProgressRef.current = false
            console.error('[Auto-AFK] failed to end active session:', error)
          }
        })
        const unlistenResume = await listen('auto-afk-resume-detected', async (event) => {
          const payload = event.payload as { reason?: unknown; returnedAt?: unknown }
          const returnedAt = typeof payload?.returnedAt === 'number' ? payload.returnedAt : Date.now()
          const pending = pendingAutoAfkRef.current
          if (!pending) {
            console.log('[Auto-AFK] resume skipped: no pending AFK context')
            return
          }
          if (pending.resolvedAt !== null) {
            console.log('[Auto-AFK] resume skipped: AFK interval already resolved')
            return
          }

          const currentSession = useTaskStore.getState().currentSession
          if (currentSession) {
            const resolvedAt = currentSession.startedAt > pending.triggeredAt
              ? currentSession.startedAt
              : returnedAt
            pendingAutoAfkRef.current = null
            afkInProgressRef.current = false
            setAfkDialog((prev) => prev.open ? { ...prev, resolvedAt, autoResumed: false } : prev)
            console.log('[Auto-AFK] resume skipped: a newer session is already active')
            return
          }

          if (!pending.resumeTaskId) {
            pendingAutoAfkRef.current = null
            afkInProgressRef.current = false
            setAfkDialog((prev) => prev.open ? { ...prev, resolvedAt: returnedAt, autoResumed: false } : prev)
            return
          }

          try {
            const session = await useTaskStore.getState().resumeFromAfk(pending.resumeTaskId, returnedAt)
            pendingAutoAfkRef.current = null
            afkInProgressRef.current = false
            const task = useTaskStore.getState().tasks.find((item) => item.id === session.taskId)
            setAfkDialog((prev) => prev.open
              ? { ...prev, resolvedAt: returnedAt, autoResumed: true }
              : prev)
            setResumeToast({ open: true, title: task?.title ?? pending.resumeTaskId })
            window.setTimeout(() => setResumeToast({ open: false, title: '' }), 3000)
          } catch (error) {
            await useTaskStore.getState().loadCurrentSession().catch(() => {})
            const currentSession = useTaskStore.getState().currentSession
            if (currentSession && currentSession.startedAt > pending.triggeredAt) {
              pendingAutoAfkRef.current = null
              afkInProgressRef.current = false
              setAfkDialog((prev) => prev.open
                ? { ...prev, resolvedAt: currentSession.startedAt, autoResumed: false }
                : prev)
              console.log('[Auto-AFK] resume superseded by a newer session')
              return
            }
            console.error('[Auto-AFK] failed to resume from AFK:', error)
          }
        })
        console.log('[Auto-AFK] listener registered')
        return () => {
          unlistenAfk()
          unlistenResume()
        }
      } catch (e) {
        console.log('[Auto-AFK] failed to register listener:', e)
        return null
      }
    })()
    return () => { p.then(fn => fn?.()) }
  }, [])

  const onClose = useCallback(() => {
    if (pendingAutoAfkRef.current?.resolvedAt !== null) {
      pendingAutoAfkRef.current = null
    }
    afkInProgressRef.current = false
    setAfkDialog(prev => ({ ...prev, open: false }))
  }, [])

  return {
    open: afkDialog.open,
    reason: afkDialog.reason,
    triggeredAt: afkDialog.triggeredAt,
    resolvedAt: afkDialog.resolvedAt,
    autoResumed: afkDialog.autoResumed,
    resumeToast,
    onClose,
  }
}

function Layout() {
  const { t } = useI18n()
  useSystemBrowserLinks()
  useTauriZoom()
  const afkDialog = useAutoAfk()
  const navigate = useNavigate()
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false)

  const { setSearchMode } = useTaskStore()
  const navigateRef = useRef(navigate)
  const setSearchModeRef = useRef(setSearchMode)
  const setGlobalSearchOpenRef = useRef(setGlobalSearchOpen)
  const globalSearchOpenRef = useRef(globalSearchOpen)

  useEffect(() => {
    const endActiveSession = () => {
      if (!useTaskStore.getState().currentSession) return
      const url = apiBase ? `${apiBase}/api/afk` : '/api/afk'
      navigator.sendBeacon(url)
    }
    window.addEventListener('pagehide', endActiveSession)
    return () => window.removeEventListener('pagehide', endActiveSession)
  }, [])

  // Keep refs updated
  useEffect(() => {
    navigateRef.current = navigate
  })
  useEffect(() => {
    setSearchModeRef.current = setSearchMode
  })
  useEffect(() => {
    setGlobalSearchOpenRef.current = setGlobalSearchOpen
  })
  useEffect(() => {
    globalSearchOpenRef.current = globalSearchOpen
  }, [globalSearchOpen])

  // Re-register translated labels using the same explicit bindings shown in the sidebar.
  useEffect(() => {
    const unregisters = sidebarNavigation.map(item => registerShortcut({
      id: `nav-${item.id}`,
      combo: `mod+${item.shortcut}`,
      label: t('projectShell.goTo', { page: t(item.labelKey) }),
      scope: 'app',
      handler: () => { void navigateWithGuard(() => navigateRef.current(item.path)) },
    }))
    return () => unregisters.forEach(unregister => unregister())
  }, [t])

  // Central keyboard shortcut dispatcher
  // Registered once on mount — uses refs for navigate and setSearchMode
  useEffect(() => {
    // Register app-level shortcuts
    const unregisters: (() => void)[] = []

    // Cmd+Q: AFK (prevent app quit on all pages)
    unregisters.push(registerShortcut({
      id: 'afk-session',
      combo: 'mod+q',
      label: 'AFK session',
      scope: 'app',
      handler: () => {
        const { doAfk, currentSession } = useTaskStore.getState()
        if (currentSession) doAfk()
      },
    }))

    // Cmd+W: Prevent window close (always intercepts, blurs editor if focused)
    unregisters.push(registerShortcut({
      id: 'prevent-close',
      combo: 'mod+w',
      label: 'Prevent window close',
      scope: 'page',
      handler: () => {
        const editorEl = document.activeElement?.closest('[data-rich-editor="true"] .ProseMirror') as HTMLElement | null
        if (editorEl) editorEl?.blur()
      },
    }))

    // Cmd+R: Refresh tasks (prevent page reload on all pages)
    unregisters.push(registerShortcut({
      id: 'refresh',
      combo: 'mod+r',
      label: 'Refresh tasks',
      scope: 'app',
      handler: async () => {
        const s = useTaskStore.getState()
        s.loadTodos()
        s.loadCurrentSession()
      },
    }))

    // Cmd+Shift+F: Global search across tasks, entries, and notes.
    unregisters.push(registerShortcut({
      id: 'toggle-search',
      combo: 'mod+shift+f',
      label: 'Toggle search',
      scope: 'app',
      handler: () => setGlobalSearchOpenRef.current(true),
    }))

    unregisters.push(registerShortcut({
      id: 'new-note-global',
      combo: 'mod+shift+n',
      label: 'New note',
      scope: 'app',
      handler: async () => {
        const { useNoteStore } = await import('@/stores/noteStore')
        const note = await useNoteStore.getState().createNote({ title: 'Untitled note' })
        navigateRef.current(`/notes?id=${encodeURIComponent(note.id)}`)
      },
    }))

    // Escape: Exit search mode (immediate, no registry — needs latest searchMode)
    const escapeHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && globalSearchOpenRef.current) {
        e.preventDefault()
        e.stopPropagation()
        setGlobalSearchOpenRef.current(false)
        return
      }
      if (e.key === 'Escape' && useTaskStore.getState().searchMode) {
        e.preventDefault()
        e.stopPropagation()
        setSearchModeRef.current(false)
      }
    }
    document.addEventListener('keydown', escapeHandler, true)

    // Main dispatcher for registered shortcuts
    // NOTE: no global isInput check — original code only blocked Arrow/N in inputs,
    // while modifier shortcuts (Cmd+Q, Cmd+T, etc.) worked everywhere
    const dispatcher = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && globalSearchOpenRef.current) {
        e.preventDefault()
        e.stopPropagation()
        setGlobalSearchOpenRef.current(false)
        return
      }

      // Let the preview close without submitting an unfinished task draft.
      if (e.key === 'Escape' && document.querySelector('[data-file-preview]')) return

      // Skip zoom shortcuts (handled by useTauriZoom)
      const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.platform)
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (mod && ['+', '-', '=', '0'].includes(e.key)) return

      // Dispatch to registry
      if (dispatchShortcut(e)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', dispatcher, true)

    return () => {
      for (const unregister of unregisters) unregister()
      document.removeEventListener('keydown', escapeHandler, true)
      window.removeEventListener('keydown', dispatcher, true)
    }
  }, []) // Empty deps — registered once on mount

  // Prevent file drag from navigating to file content outside the editor
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault()
      }
    }
    const handleDrop = (e: DragEvent) => {
      // Only prevent default if not dropping inside the rich editor
      const editorEl = (e.target as HTMLElement)?.closest('[data-rich-editor="true"]')
      if (e.dataTransfer?.types.includes('Files') && !editorEl) {
        e.preventDefault()
      }
    }
    window.addEventListener('dragover', handleDragOver, true)
    window.addEventListener('drop', handleDrop, true)
    return () => {
      window.removeEventListener('dragover', handleDragOver, true)
      window.removeEventListener('drop', handleDrop, true)
    }
  }, [])
  return (
    <div className="flex h-screen">
      <Sidebar />
      <main className="min-w-0 flex-1 overflow-hidden">
        <Routes>
          <Route path="/" element={<BoardPage />} />
          <Route path="/today" element={<TodayPage />} />
          <Route path="/notes" element={<NotesPage />} />
          <Route path="/report" element={<ReportPage />} />
          <Route path="/projects" element={<ProjectRoute><ProjectsPage /></ProjectRoute>} />
          <Route path="/projects/areas/:id" element={<ProjectRoute><AreaDetailPage /></ProjectRoute>} />
          <Route path="/projects/milestones/:id" element={<ProjectRoute><MilestoneDetailPage /></ProjectRoute>} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/work-outline" element={<WorkOutlinePage />} />
        </Routes>
      </main>
      <LocalFilePreview />
      <BackgroundTasksPanel />
      <AppErrorsOverlay />
      <GlobalSearchDialog open={globalSearchOpen} onOpenChange={setGlobalSearchOpen} />
      {afkDialog.resumeToast.open && (
        <div className="fixed bottom-6 right-6 z-[60] w-80 rounded-lg border border-border bg-background p-3 text-sm shadow-lg">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 text-green-500" />
            <div className="min-w-0">
              <div className="font-medium">Resumed from AFK</div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">{afkDialog.resumeToast.title}</div>
            </div>
          </div>
        </div>
      )}
      {import.meta.env.DEV && <DevVersionBadge />}
      <AutoAfkDialog
        open={afkDialog.open}
        reason={afkDialog.reason}
        triggeredAt={afkDialog.triggeredAt}
        resolvedAt={afkDialog.resolvedAt}
        autoResumed={afkDialog.autoResumed}
        onClose={afkDialog.onClose}
      />
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <FilePatternProvider>
        <Layout />
      </FilePatternProvider>
    </BrowserRouter>
  )
}
