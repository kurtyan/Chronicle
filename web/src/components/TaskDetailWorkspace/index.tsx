import { BtsTickets } from '@/components/BtsTickets'
import { PrLinks } from '@/components/PrLinks'
import { ProjectRelations } from '@/components/Projects/ProjectRelations'
import { ProjectFeatureBoundary } from '@/components/Projects/ProjectFeatureBoundary'
import { useState, useRef, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTaskStore } from '@/stores/taskStore'
import { useI18n } from '@/i18n/context'
import type { AgentConversation, Note, TaskEntry, WorkSession, Task, TaskProgressContext } from '@/types'
import { TaskEntryBlock } from '@/components/TaskEntryBlock'
import { PinnedSection } from '@/components/PinnedSection'
import { addTaskEntryToNote, appendToNote, createNoteFromTask, deleteTaskLogDraft, fetchTaskAgentConversations, fetchTaskLogDraft, fetchTaskNotes, saveTaskLogDraft } from '@/services/api'
import { isTauriEnv } from '@/services/httpApi'
import { registerShortcut } from '@/shortcuts/registry'
import { Copy, AlertTriangle, FilePlus2, FileText } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogBody, DialogFooter, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { NotePickerDialog } from '@/components/NotePickerDialog'
import { consumeSearchJumpIntent, hasSearchJumpIntent } from '@/lib/searchJump'
import { highlightText } from '@/lib/highlight'

function isHtmlEmpty(html: string): boolean {
  if (!html) return true
  if (/<(?:img|video|audio|iframe|object|embed)\b/i.test(html)) return false
  const text = html.replace(/<[^>]*>/g, '').trim()
  return text.length === 0
}

interface TaskDetailWorkspaceProps {
  highlightEntryId?: string
  showTrackingStatus?: boolean
  keepCompletedTaskVisible?: boolean
  findTokens?: string[]
  shortcutScopeRef?: React.RefObject<HTMLElement>
}

export function TaskDetailWorkspace({ highlightEntryId, showTrackingStatus = true, keepCompletedTaskVisible = false, findTokens, shortcutScopeRef }: TaskDetailWorkspaceProps) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const {
    selectedTask, entries, entryLoading, activeTaskId, tasks, pinnedEntry,
    currentSession, searchMode, searchTokens,
    updateTask, markDone, submitEntry, updateEntry, deleteEntry,
    takeOver, doAfk, autoTakeOver, doDrop,
    setActiveTask, setLogContentDraft, clearLogContentDraft,
    appendToPinned, unpinEntry,
  } = useTaskStore()
  const taskContexts = useTaskStore((s) => s.taskContexts)
  const taskSummaryUpdating = useTaskStore((s) => s.taskSummaryUpdating)
  const loadTaskContexts = useTaskStore((s) => s.loadTaskContexts)

  const logContent = activeTaskId ? (useTaskStore.getState().logContentDraft[activeTaskId] || '') : ''

  // Editing state — persisted to localStorage so it survives task switches
  const [editingEntryId, setEditingEntryId] = useState<string | null>(() => {
    if (activeTaskId) {
      return localStorage.getItem(`chronicle:editing_entry_id:${activeTaskId}`) ?? null
    }
    return null
  })
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleInput, setTitleInput] = useState('')
  const [showDropDialog, setShowDropDialog] = useState(false)
  const [dropReason, setDropReason] = useState('')
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [agentConversations, setAgentConversations] = useState<AgentConversation[]>([])
  const [agentMenuOpen, setAgentMenuOpen] = useState(false)
  const [linkedNotes, setLinkedNotes] = useState<Note[]>([])
  const [notePickerOpen, setNotePickerOpen] = useState(false)
  const [pendingNoteAppend, setPendingNoteAppend] = useState<{ content: string; entryId?: string } | null>(null)
  const [jumpHighlightTokens, setJumpHighlightTokens] = useState<string[]>([])
  const [jumpHighlightEntryId, setJumpHighlightEntryId] = useState<string | null>(null)
  const [jumpHighlightTitle, setJumpHighlightTitle] = useState(false)
  const [jumpSignal, setJumpSignal] = useState(0)
  const workspaceScrollRef = useRef<HTMLDivElement | null>(null)
  const taskTitleRef = useRef<HTMLDivElement | null>(null)
  const suppressBottomScrollTaskRef = useRef<string | null>(null)

  // Serialize draft saves per taskId so rapid Cmd+S presses cannot race.
  const silentSaveLockRef = useRef<Record<string, Promise<void> | null>>({})

  const DRAFT_ID = '__draft__'
  const isDraftActive = activeTaskId === DRAFT_ID
  const activeSummaryContext = activeTaskId ? taskContexts[activeTaskId] : undefined
  const activeSummaryUpdating = activeTaskId ? taskSummaryUpdating.has(activeTaskId) : false

  useEffect(() => {
    const handler = () => setJumpSignal((value) => value + 1)
    window.addEventListener('chronicle:search-jump', handler)
    return () => window.removeEventListener('chronicle:search-jump', handler)
  }, [])

  useEffect(() => {
    if (!activeTaskId || isDraftActive || !selectedTask) return
    loadTaskContexts(selectedTask.status).catch((error) => console.error('Failed to load task summary:', error))
  }, [activeTaskId, isDraftActive, selectedTask?.status, loadTaskContexts])

  useEffect(() => {
    if (!activeTaskId || isDraftActive) {
      setLinkedNotes([])
      return
    }
    let cancelled = false
    fetchTaskNotes(activeTaskId)
      .then((notes) => { if (!cancelled) setLinkedNotes(notes) })
      .catch(() => { if (!cancelled) setLinkedNotes([]) })
    return () => { cancelled = true }
  }, [activeTaskId, isDraftActive])

  const scrollWorkspaceToBottom = useCallback(() => {
    const el = workspaceScrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [])

  const handleStartTask = async () => {
    if (!activeTaskId || isDraftActive) return
    await updateTask(activeTaskId, { status: 'DOING' })
  }

  const handleCompleteTask = useCallback(async () => {
    if (!activeTaskId || isDraftActive) return
    if (!isHtmlEmpty(logContent)) {
      await submitEntry(activeTaskId, logContent.trim(), 'log')
      await deleteTaskLogDraft(activeTaskId).catch((err) => console.error('Failed to delete log draft:', err))
      clearLogContentDraft(activeTaskId)
      localStorage.removeItem(`chronicle:editing_entry_id:${activeTaskId}`)
      localStorage.removeItem(`chronicle:entry_draft:${activeTaskId}:__new__`)
      setEditingEntryId(null)
    }
    if (keepCompletedTaskVisible) {
      if (currentSession?.taskId === activeTaskId) {
        await doAfk()
      }
      await updateTask(activeTaskId, { status: 'DONE' })
    } else {
      await markDone(activeTaskId)
    }
  }, [activeTaskId, clearLogContentDraft, currentSession, doAfk, isDraftActive, keepCompletedTaskVisible, logContent, markDone, submitEntry, updateTask])

  const handleContinueTask = async () => {
    if (!activeTaskId || isDraftActive) return
    await updateTask(activeTaskId, { status: 'DOING' })
  }

  const handleDropTask = (taskId: string) => {
    setDropTargetId(taskId)
    setDropReason('')
    setShowDropDialog(true)
  }

  const handleDropConfirm = async () => {
    if (!dropTargetId || !dropReason.trim()) return
    await doDrop(dropTargetId, dropReason.trim())
    setShowDropDialog(false)
    setDropReason('')
    setDropTargetId(null)
  }

  const handleTakeOver = async () => {
    if (!activeTaskId || isDraftActive) return
    if (currentSession) await doAfk()
    await takeOver(activeTaskId)
  }

  const handleAfk = async () => { await doAfk() }

  const handleFirstMeaningfulEdit = useCallback(() => {
    if (activeTaskId && activeTaskId !== DRAFT_ID) {
      autoTakeOver(activeTaskId)
    }
  }, [activeTaskId, autoTakeOver])

  const handleTitleEdit = () => {
    if (!selectedTask) return
    setTitleInput(selectedTask.title)
    setEditingTitle(true)
  }

  const handleTitleSave = async () => {
    if (!activeTaskId || !titleInput.trim()) { setEditingTitle(false); return }
    await updateTask(activeTaskId, { title: titleInput.trim() })
    setEditingTitle(false)
  }

  const compositionJustEnded = useRef(false)
  const handleTitleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.nativeEvent as KeyboardEvent).isComposing) return
    if (compositionJustEnded.current && e.key === 'Enter') { e.preventDefault(); return }
    if (e.key === 'Enter') handleTitleSave()
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditingTitle(false) }
  }

  const shellQuote = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`

  const resumeCommand = (conversation: AgentConversation) =>
    `cd -- "$HOME/IdeaProjects" && ${conversation.agent} -r ${shellQuote(conversation.conversationId)}`

  const runAgentConversation = async (conversation: AgentConversation) => {
    if (!conversation.launchable) {
      alert('This historical Agent conversation ID is not safe to launch.')
      return
    }
    const cmd = resumeCommand(conversation)
    if (isTauriEnv) {
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('run_agent_conversation', {
          agent: conversation.agent,
          conversationId: conversation.conversationId,
        })
        return
      } catch { /* fallback */ }
    }
    await navigator.clipboard.writeText(cmd)
    alert(`Copied to clipboard:\n${cmd}`)
  }

  const handleAgentClick = async () => {
    if (agentConversations.length === 0) return
    if (agentConversations.length === 1) {
      await runAgentConversation(agentConversations[0])
      return
    }
    setAgentMenuOpen((open) => !open)
  }

  const handleCreateNoteFromTask = async () => {
    if (!activeTaskId || isDraftActive) return
    const note = await createNoteFromTask(activeTaskId)
    setLinkedNotes((current) => [note, ...current.filter((item) => item.id !== note.id)])
    navigate(`/notes?id=${encodeURIComponent(note.id)}`)
  }

  const handleAddContentToNote = (content: string, entryId?: string) => {
    setPendingNoteAppend({ content, entryId })
    setNotePickerOpen(true)
  }

  const handlePickNoteForAppend = async (note: Note) => {
    if (!activeTaskId || !pendingNoteAppend) return
    const selected = pendingNoteAppend
    if (selected.entryId && selected.content === entries.find((entry) => entry.id === selected.entryId)?.content) {
      const updated = await addTaskEntryToNote(activeTaskId, selected.entryId, note.id)
      setLinkedNotes((current) => [updated, ...current.filter((item) => item.id !== updated.id)])
      return
    }
    const updated = await appendToNote(note.id, selected.content, {
      taskId: activeTaskId,
      entryId: selected.entryId,
      label: `From ${selectedTask?.id} - ${selectedTask?.title}`,
    })
    setLinkedNotes((current) => [updated, ...current.filter((item) => item.id !== updated.id)])
  }

  // Submit entry from the new-entry editor
  const handleSubmitLog = async (content?: string) => {
    if (!activeTaskId || isDraftActive) return
    const toSubmit = content ?? useTaskStore.getState().logContentDraft[activeTaskId] ?? ''
    if (isHtmlEmpty(toSubmit)) return

    await submitEntry(activeTaskId, toSubmit.trim(), 'log')
    await deleteTaskLogDraft(activeTaskId).catch((err) => console.error('Failed to delete log draft:', err))
    clearLogContentDraft(activeTaskId)
    localStorage.removeItem(`chronicle:editing_entry_id:${activeTaskId}`)
    localStorage.removeItem(`chronicle:entry_draft:${activeTaskId}:__new__`)
    setEditingEntryId(null)
  }

  // Save the new-entry working draft without creating a formal task log.
  const handleSilentSave = useCallback(async (content: string) => {
    if (!activeTaskId || isDraftActive) return
    if (isHtmlEmpty(content)) return

    const chain = silentSaveLockRef.current[activeTaskId] ?? Promise.resolve()
    silentSaveLockRef.current[activeTaskId] = chain.then(async () => {
      try {
        await saveTaskLogDraft(activeTaskId, content)
      } catch (err) {
        console.error('Draft save failed:', err)
      }
    })
    return silentSaveLockRef.current[activeTaskId]
  }, [activeTaskId, isDraftActive])

  // Restore editing state and the new-entry working draft when task changes.
  useEffect(() => {
    if (!activeTaskId || activeTaskId === DRAFT_ID) {
      setEditingEntryId(null)
      return
    }

    let cancelled = false
    const restore = async () => {
      const editingId = localStorage.getItem(`chronicle:editing_entry_id:${activeTaskId}`)
      setEditingEntryId(editingId)

      const draftKey = `chronicle:entry_draft:${activeTaskId}:__new__`
      const localDraft = localStorage.getItem(draftKey)
      if (localDraft !== null) {
        setLogContentDraft(activeTaskId, localDraft)
        return
      }

      try {
        const savedDraft = await fetchTaskLogDraft(activeTaskId)
        if (cancelled) return
        if (savedDraft?.content) {
          setLogContentDraft(activeTaskId, savedDraft.content)
        } else {
          clearLogContentDraft(activeTaskId)
        }
      } catch (err) {
        console.error('Failed to restore log draft:', err)
      }
    }
    restore()
    return () => { cancelled = true }
  }, [activeTaskId, clearLogContentDraft, setLogContentDraft])

  useEffect(() => {
    if (!activeTaskId || activeTaskId === DRAFT_ID || entryLoading) return
    if (suppressBottomScrollTaskRef.current === activeTaskId || hasSearchJumpIntent('task', activeTaskId)) return

    const animationFrame = window.requestAnimationFrame(scrollWorkspaceToBottom)
    const delayedScroll = window.setTimeout(scrollWorkspaceToBottom, 80)
    return () => {
      window.cancelAnimationFrame(animationFrame)
      window.clearTimeout(delayedScroll)
    }
  }, [activeTaskId, entryLoading, entries, scrollWorkspaceToBottom])

  useEffect(() => {
    if (!activeTaskId || activeTaskId === DRAFT_ID || entryLoading) return
    const intent = consumeSearchJumpIntent('task', activeTaskId)
    if (!intent) return

    suppressBottomScrollTaskRef.current = activeTaskId
    setJumpHighlightTokens(intent.tokens)
    setJumpHighlightEntryId(intent.entryId ?? null)
    setJumpHighlightTitle(!intent.entryId || intent.matchedSource === 'task')

    const clearTimer = window.setTimeout(() => {
      if (suppressBottomScrollTaskRef.current === activeTaskId) suppressBottomScrollTaskRef.current = null
      setJumpHighlightEntryId(null)
      setJumpHighlightTitle(false)
    }, 3000)

    const frame = window.requestAnimationFrame(() => {
      const target = intent.entryId
        ? document.querySelector(`[data-task-entry-id="${CSS.escape(intent.entryId)}"]`) as HTMLElement | null
        : taskTitleRef.current
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      const firstMatch = target?.querySelector('.search-highlight') as HTMLElement | null
      firstMatch?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })

    return () => {
      window.clearTimeout(clearTimer)
      window.cancelAnimationFrame(frame)
    }
  }, [activeTaskId, entryLoading, entries, jumpSignal])

  useEffect(() => {
    if (!activeTaskId || activeTaskId === DRAFT_ID) {
      setAgentConversations([])
      setAgentMenuOpen(false)
      return
    }

    let cancelled = false
    fetchTaskAgentConversations(activeTaskId)
      .then((items) => {
        if (!cancelled) setAgentConversations(items)
      })
      .catch((error) => {
        console.error('Failed to load agent conversations:', error)
        if (!cancelled) setAgentConversations([])
      })
    return () => { cancelled = true }
  }, [activeTaskId, entries.length])

  // Register task-detail keyboard shortcuts (work on both Board and Today pages)
  useEffect(() => {
    const unregisters: (() => void)[] = []
    const registerTaskShortcut = (definition: Parameters<typeof registerShortcut>[0]) => registerShortcut({
      ...definition,
      context: () => (!shortcutScopeRef || !!shortcutScopeRef.current?.contains(document.activeElement))
        && (!definition.context || definition.context()),
    })

    // Ctrl+Enter: Submit entry
    unregisters.push(registerTaskShortcut({
      id: 'submit-entry',
      combo: 'ctrl+enter',
      label: 'Submit entry',
      scope: 'page',
      // The Focus editor owns Ctrl+Enter even when selecting a line opens Task details.
      context: () => !shortcutScopeRef && !document.activeElement?.closest('.day-script-editor'),
      handler: async () => {
        const state = useTaskStore.getState()
        if (state.activeTaskId) {
          const storeLog = state.logContentDraft[state.activeTaskId] || ''
          if (!isHtmlEmpty(storeLog)) {
            await submitEntry(state.activeTaskId, storeLog.trim(), 'log')
            await deleteTaskLogDraft(state.activeTaskId).catch((err) => console.error('Failed to delete log draft:', err))
            clearLogContentDraft(state.activeTaskId)
            localStorage.removeItem(`chronicle:editing_entry_id:${state.activeTaskId}`)
            localStorage.removeItem(`chronicle:entry_draft:${state.activeTaskId}:__new__`)
            setEditingEntryId(null)
          }
        }
      },
    }))

    // ArrowRight: Focus log editor (only when not already editing)
    unregisters.push(registerTaskShortcut({
      id: 'focus-log-editor',
      combo: 'ArrowRight',
      label: 'Focus log editor',
      scope: 'page',
      context: () => {
        const tag = (document.activeElement as HTMLElement)?.tagName
        const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || (document.activeElement as HTMLElement)?.isContentEditable
        const isInEditor = document.activeElement?.closest('[data-rich-editor="true"]') !== null
        return !(isInput || isInEditor)
      },
      handler: () => {
        const proseMirror = document.querySelector('[data-rich-editor="true"] .ProseMirror') as HTMLElement | null
        proseMirror?.focus()
      },
    }))

    // Cmd+Shift+T: Take Over
    unregisters.push(registerTaskShortcut({
      id: 'take-over',
      combo: 'mod+shift+t',
      label: 'Take Over task',
      scope: 'page',
      context: () => {
        const s = useTaskStore.getState()
        return Boolean(s.activeTaskId && s.activeTaskId !== '__draft__')
      },
      handler: async () => {
        const s = useTaskStore.getState()
        if (s.currentSession) await doAfk()
        takeOver(s.activeTaskId!)
      },
    }))

    // Cmd+Shift+S: Start task (when PENDING)
    unregisters.push(registerTaskShortcut({
      id: 'start-task',
      combo: 'mod+shift+s',
      label: 'Start task',
      scope: 'page',
      context: () => {
        const s = useTaskStore.getState()
        return Boolean(s.activeTaskId && s.activeTaskId !== '__draft__' && s.selectedTask?.status === 'PENDING')
      },
      handler: () => {
        const s = useTaskStore.getState()
        updateTask(s.activeTaskId!, { status: 'DOING' })
      },
    }))

    // Cmd+Shift+D: Mark done (when DOING)
    unregisters.push(registerTaskShortcut({
      id: 'mark-done',
      combo: 'mod+shift+d',
      label: 'Mark done',
      scope: 'page',
      context: () => {
        const s = useTaskStore.getState()
        return Boolean(s.activeTaskId && s.activeTaskId !== '__draft__' && s.selectedTask?.status === 'DOING')
      },
      handler: () => {
        void handleCompleteTask()
      },
    }))

    return () => unregisters.forEach(fn => fn())
  }, [handleCompleteTask, shortcutScopeRef])

  if (!selectedTask) return null

  return (
    <>
      {/* Fixed top section */}
      <div className="flex-shrink-0">
        {/* Task Info Bar */}
        <div className="h-10 px-[30px] flex items-center justify-between" data-testid="workspace-info-bar">
          <div className="flex items-center gap-3">
            <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground">
              {t(`type.${selectedTask.type.toLowerCase()}`)}
            </span>
            <span className={`text-xs px-2 py-0.5 rounded ${
              selectedTask.status === 'DONE' ? 'bg-green-500/10 text-green-600' :
              selectedTask.status === 'DOING' ? 'bg-blue-500/10 text-blue-600' :
              selectedTask.status === 'DROPPED' ? 'bg-red-500/10 text-red-600' :
              selectedTask.status === 'ON_HOLD' ? 'bg-orange-500/10 text-orange-600' :
              'bg-muted text-muted-foreground'
            }`}>
              {t(`status.${selectedTask.status.toLowerCase()}`)}
            </span>
            {selectedTask.status === 'PENDING' && (
              <>
                <button className="text-xs px-3 py-1 rounded bg-blue-500 text-white hover:bg-blue-600 transition" onClick={handleStartTask}>
                  {t('workspace.start')}
                </button>
                <button className="text-xs px-3 py-1 rounded border border-red-300 text-red-600 hover:bg-red-50 transition" onClick={() => handleDropTask(activeTaskId!)}>
                  {t('workspace.drop')}
                </button>
              </>
            )}
            {selectedTask.status === 'DOING' && (
              <>
                <button className="text-xs px-3 py-1 rounded bg-green-500 text-white hover:bg-green-600 transition" onClick={handleCompleteTask}>
                  {t('workspace.complete')}
                </button>
                <button className="text-xs px-3 py-1 rounded border border-red-300 text-red-600 hover:bg-red-50 transition" onClick={() => handleDropTask(activeTaskId!)}>
                  {t('workspace.drop')}
                </button>
              </>
            )}
            {selectedTask.status === 'DONE' && (
              <button className="text-xs px-3 py-1 rounded border border-muted text-muted-foreground hover:bg-muted transition" onClick={handleContinueTask}>
                {t('workspace.redo')}
              </button>
            )}
            {selectedTask.status === 'DROPPED' && null}
            {selectedTask.status === 'ON_HOLD' && (
              <>
                <button className="text-xs px-3 py-1 rounded bg-blue-500 text-white hover:bg-blue-600 transition" onClick={handleContinueTask}>
                  {t('workspace.continue')}
                </button>
                <button className="text-xs px-3 py-1 rounded border border-red-300 text-red-600 hover:bg-red-50 transition" onClick={() => handleDropTask(activeTaskId!)}>
                  {t('workspace.drop')}
                </button>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            {showTrackingStatus ? (
              currentSession ? (
                <TrackingStatusIndicator
                  currentSession={currentSession}
                  tasks={tasks}
                  onNavigate={() => {
                    if (currentSession.taskId) setActiveTask(currentSession.taskId)
                  }}
                />
              ) : (
                <IdleTimeIndicator />
              )
            ) : null}
            {currentSession && activeTaskId && activeTaskId !== DRAFT_ID && currentSession.taskId !== activeTaskId && (
              <button className="flex items-center gap-1 text-xs px-3 py-1 rounded bg-blue-500 text-white hover:bg-blue-600 transition" onClick={handleTakeOver}>
                {t('workspace.takeOver')}
              </button>
            )}
            {currentSession && (
              <button className="flex items-center gap-1 text-xs px-3 py-1 rounded bg-amber-500 text-white hover:bg-amber-600 transition" onClick={handleAfk}>
                {t('workspace.afk')}
              </button>
            )}
            {!currentSession && (
              <button className="flex items-center gap-1 text-xs px-3 py-1 rounded bg-blue-500 text-white hover:bg-blue-600 transition" onClick={handleTakeOver}>
                {t('workspace.takeOver')}
              </button>
            )}
          </div>
        </div>

        {/* Title with task ID */}
        <div
          ref={taskTitleRef}
          className={`px-[30px] py-2 flex items-start gap-3 rounded ${jumpHighlightTitle ? 'bg-primary/10 ring-1 ring-primary animate-highlight-flash' : ''}`}
        >
          {editingTitle ? (
            <input
              className="text-xl font-bold flex-1 bg-transparent border-b border-primary focus:outline-none"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              onBlur={handleTitleSave}
              onKeyDown={handleTitleKeyDown}
              autoFocus
            />
          ) : (
            <h1
              className="text-xl font-bold cursor-pointer hover:text-muted-foreground transition flex-1"
              onClick={handleTitleEdit}
            >
              {highlightText(selectedTask.title, findTokens ?? [])}
            </h1>
          )}
          <div className="flex items-center gap-1 shrink-0 mt-1">
            <span className="text-xs text-muted-foreground/60 font-mono" title={selectedTask.id}>{selectedTask.id}</span>
            <button className="opacity-50 hover:opacity-100 transition p-1 hover:bg-muted rounded" onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(selectedTask.id) }} title="Copy ID">
              <Copy className="w-3 h-3" />
            </button>
            <button className="opacity-60 hover:opacity-100 transition p-1 hover:bg-muted rounded" onClick={(e) => { e.stopPropagation(); void handleCreateNoteFromTask() }} title="Create note from task">
              <FilePlus2 className="w-3.5 h-3.5" />
            </button>
            {!entryLoading && <BtsTickets key={selectedTask.id} taskId={selectedTask.id} entries={entries} pinned={pinnedEntry} />}
            {!entryLoading && <PrLinks key={'pr-' + selectedTask.id} taskId={selectedTask.id} entries={entries} pinned={pinnedEntry} />}
            <div className="relative">
              <button
                className={`transition p-1 hover:bg-muted rounded text-xs font-medium ${agentConversations.some((conversation) => conversation.launchable) ? 'opacity-70 hover:opacity-100' : 'opacity-30 cursor-default'}`}
                onClick={(e) => { e.stopPropagation(); handleAgentClick() }}
                disabled={!agentConversations.some((conversation) => conversation.launchable)}
                title={t('workspace.agent')}
                data-testid="task-agent-button"
              >
                {t('workspace.agent')}
              </button>
              {agentMenuOpen && agentConversations.length > 1 && (
                <div className="absolute right-0 top-full z-50 mt-1 min-w-56 overflow-hidden rounded-md border border-border bg-popover py-1 shadow-lg" data-testid="task-agent-menu">
                  {agentConversations.map((conversation) => (
                    <button
                      key={`${conversation.agent}:${conversation.conversationId}`}
                      className={`block w-full px-3 py-2 text-left text-xs ${conversation.launchable ? 'hover:bg-muted' : 'cursor-not-allowed opacity-40'}`}
                      disabled={!conversation.launchable}
                      onClick={(e) => {
                        e.stopPropagation()
                        setAgentMenuOpen(false)
                        runAgentConversation(conversation)
                      }}
                    >
                      <span className="font-medium capitalize">{conversation.agent}</span>
                      <span className="ml-2 font-mono text-muted-foreground">{conversation.conversationId}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
        {activeTaskId && !isDraftActive && <div className="px-[30px] pb-2"><ProjectFeatureBoundary resetKey={activeTaskId} label={t('projectShell.references')}><ProjectRelations key={activeTaskId} sourceType="task" sourceId={activeTaskId} task={selectedTask} /></ProjectFeatureBoundary></div>}
        {activeTaskId && !isDraftActive && (
          <div className="px-[30px] pb-2">
            <TaskSummaryWidget context={activeSummaryContext} updating={activeSummaryUpdating} />
          </div>
        )}
        {activeTaskId && !isDraftActive && linkedNotes.length > 0 && (
          <div className="px-[30px] pb-2">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card/80 px-3 py-2 text-xs">
              <span className="font-semibold uppercase tracking-normal text-muted-foreground">Linked notes</span>
              {linkedNotes.map((note) => (
                <button
                  key={note.id}
                  className="inline-flex max-w-60 items-center gap-1 rounded-md bg-muted px-2 py-1 text-foreground hover:bg-primary/10"
                  onClick={() => navigate(`/notes?id=${encodeURIComponent(note.id)}`)}
                >
                  <FileText className="h-3 w-3 shrink-0" />
                  <span className="truncate">{note.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {activeTaskId && !isDraftActive && pinnedEntry?.taskId === activeTaskId && (
              <div className="px-[30px] pb-2">
                <PinnedSection
                  entry={pinnedEntry}
              taskId={activeTaskId}
              onUpdate={async (entryId, content) => { await updateEntry(activeTaskId, entryId, content) }}
              onUnpin={async (entryId) => { await unpinEntry(activeTaskId, entryId) }}
                  highlightTokens={(searchMode ? searchTokens : jumpHighlightEntryId === pinnedEntry.id ? jumpHighlightTokens : findTokens)}
                  highlightActive={jumpHighlightEntryId === pinnedEntry.id}
                />
              </div>
        )}
      </div>

      {/* Drop dialog */}
      <Dialog open={showDropDialog} onOpenChange={(open) => { if (!open) { setShowDropDialog(false); setDropReason(''); setDropTargetId(null) } }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl bg-destructive/10">
                <AlertTriangle className="w-5 h-5 text-red-600" />
              </div>
              <div>
                <DialogTitle>{t('workspace.dropConfirm')}</DialogTitle>
                <p className="text-sm text-muted-foreground mt-0.5">
                  此操作将废弃任务「<span className="font-medium text-foreground">{dropTargetId ? tasks.find(t => t.id === dropTargetId)?.title : ''}</span>」，并终止当前工作记录
                </p>
              </div>
            </div>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <DialogDescription>请说明废弃原因，以便后续追溯</DialogDescription>
            <textarea className="dialog-textarea min-h-[100px]" value={dropReason} onChange={(e) => setDropReason(e.target.value)} placeholder="请输入废弃原因..." rows={3} autoFocus />
          </DialogBody>
          <DialogFooter>
            <button className="dialog-button-secondary" onClick={() => { setShowDropDialog(false); setDropReason(''); setDropTargetId(null) }}>
              {t('task.cancel')}
            </button>
            <button className="dialog-button-danger" disabled={!dropReason.trim()} onClick={handleDropConfirm}>
              {t('workspace.drop')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Scrollable content */}
      <div ref={workspaceScrollRef} className="flex-1 overflow-y-auto px-[30px] pb-[10px]">
        <div className="space-y-4 pt-2">
          {/* Entries list */}
          {entryLoading ? (
            <div className="text-sm text-muted-foreground">{t('workspace.loading')}</div>
          ) : entries.length > 0 ? (
            <div className="space-y-4">
              {entries.map((entry: TaskEntry) => (
                <TaskEntryBlock
                  key={entry.id}
                  entry={entry}
                  onSave={(id, newContent) => updateEntry(selectedTask.id, id, newContent)}
                  onDelete={(id) => deleteEntry(selectedTask.id, id)}
                  onPin={(content) => appendToPinned(selectedTask.id, content)}
                  onAddToNote={handleAddContentToNote}
                  editing={editingEntryId === entry.id}
                  highlightTokens={searchMode ? searchTokens : jumpHighlightEntryId === entry.id ? jumpHighlightTokens : findTokens}
                  highlightPlan={entry.id === highlightEntryId || jumpHighlightEntryId === entry.id}
                  taskId={selectedTask.id}
                  onFirstMeaningfulEdit={handleFirstMeaningfulEdit}
                  onEditingChange={(editing) => {
                    if (editing) {
                      setEditingEntryId(entry.id)
                      if (activeTaskId && activeTaskId !== DRAFT_ID) {
                        localStorage.setItem(`chronicle:editing_entry_id:${activeTaskId}`, entry.id)
                      }
                    } else {
                      setEditingEntryId(null)
                      if (activeTaskId) {
                        localStorage.removeItem(`chronicle:editing_entry_id:${activeTaskId}`)
                        localStorage.removeItem(`chronicle:entry_draft:${activeTaskId}:${entry.id}`)
                      }
                    }
                  }}
                />
              ))}
            </div>
          ) : null}

          {/* Quick log entry — hidden when editing an entry */}
          {selectedTask.status !== 'DONE' && selectedTask.status !== 'DROPPED' && !editingEntryId && (
            <TaskEntryBlock
              isNewEntry
              onChange={(content) => { if (activeTaskId) setLogContentDraft(activeTaskId, content) }}
              onSubmit={handleSubmitLog}
              onSilentSave={handleSilentSave}
              onFirstMeaningfulEdit={handleFirstMeaningfulEdit}
              initialContent={logContent}
              taskId={activeTaskId ?? undefined}
              onSave={() => {}}
            />
          )}
        </div>
      </div>
      <NotePickerDialog
        open={notePickerOpen}
        onOpenChange={(open) => {
          setNotePickerOpen(open)
          if (!open) setPendingNoteAppend(null)
        }}
        onPick={handlePickNoteForAppend}
        defaultTitle={selectedTask.title}
      />
    </>
  )
}

function TaskSummaryWidget({ context, updating }: { context?: TaskProgressContext; updating: boolean }) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('chronicle_task_summary_collapsed') === '1')
  const [expanded, setExpanded] = useState(false)
  const summary = context?.summary
  const latestProgress = summary?.latestProgress || 'Summary pending.'
  const nextStep = summary?.nextStep.trim() ?? ''
  const recommendedNextStep = summary?.recommendedNextStep.trim() ?? ''
  const visibleRecommendedNextStep = nextStep ? '' : recommendedNextStep
  const canExpand =
    latestProgress.length > 160 ||
    nextStep.length > 120 ||
    visibleRecommendedNextStep.length > 120 ||
    latestProgress.includes('\n') ||
    nextStep.includes('\n') ||
    visibleRecommendedNextStep.includes('\n')
  const stateLabel = updating
    ? 'Updating'
    : summary?.errorMessage
      ? 'Failed'
      : summary?.stale
        ? 'Stale'
        : summary?.summaryUpdatedAt
          ? 'Current'
          : 'Pending'
  const stateClass = updating
    ? 'bg-blue-500/10 text-blue-600'
    : summary?.errorMessage
      ? 'bg-red-500/10 text-red-600'
      : summary?.stale
        ? 'bg-amber-500/10 text-amber-600'
        : 'bg-green-500/10 text-green-600'

  const toggle = () => {
    const next = !collapsed
    setCollapsed(next)
    localStorage.setItem('chronicle_task_summary_collapsed', next ? '1' : '0')
  }

  useEffect(() => {
    setExpanded(false)
  }, [context?.taskId, latestProgress, nextStep, visibleRecommendedNextStep])

  return (
    <div className="ml-auto w-full max-w-[560px] rounded-lg border border-border bg-card/95 px-3 py-2 shadow-sm">
      <button className="flex w-full items-center justify-between gap-3 text-left" onClick={toggle}>
        <span className="text-xs font-semibold uppercase tracking-normal text-muted-foreground">Task summary</span>
        <span className={`shrink-0 rounded px-2 py-0.5 text-[11px] ${stateClass}`}>{stateLabel}</span>
      </button>
      {!collapsed && (
        <div className="mt-2 grid gap-2 text-sm">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-normal text-muted-foreground">Progress</div>
            <div className={`${expanded ? 'whitespace-pre-wrap' : 'line-clamp-2'} text-foreground`}>{latestProgress}</div>
          </div>
          {nextStep && (
            <div>
              <div className="text-[11px] font-medium uppercase tracking-normal text-muted-foreground">Next step</div>
              <div className={`${expanded ? 'whitespace-pre-wrap' : 'line-clamp-2'} text-foreground`}>{nextStep}</div>
            </div>
          )}
          {!nextStep && visibleRecommendedNextStep && (
            <div>
              <div className="text-[11px] font-medium uppercase tracking-normal text-muted-foreground">Recommended next step</div>
              <div className={`${expanded ? 'whitespace-pre-wrap' : 'line-clamp-2'} text-muted-foreground`}>{visibleRecommendedNextStep}</div>
            </div>
          )}
          {canExpand && (
            <button
              type="button"
              className="w-fit text-xs font-medium text-primary hover:underline"
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? 'Show less' : 'Show more'}
            </button>
          )}
          {summary?.errorMessage && <div className="text-xs text-red-600">{summary.errorMessage}</div>}
        </div>
      )}
    </div>
  )
}

export function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function TrackingStatusIndicator({ currentSession, tasks, onNavigate }: {
  currentSession: WorkSession
  tasks: Task[]
  onNavigate: () => void
}) {
  const { t } = useI18n()
  const trackedTask = tasks.find(tk => tk.id === currentSession.taskId)
  const titleRef = useRef<HTMLSpanElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [isOverflowing, setIsOverflowing] = useState(false)
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const titleEl = titleRef.current
    const containerEl = containerRef.current
    if (!titleEl || !containerEl) return
    setIsOverflowing(titleEl.scrollWidth > containerEl.clientWidth)
  }, [trackedTask?.title])

  useEffect(() => {
    setElapsed(Date.now() - currentSession.startedAt)
    const timer = setInterval(() => setElapsed(Date.now() - currentSession.startedAt), 1000)
    return () => clearInterval(timer)
  }, [currentSession.startedAt])

  return (
    <div className="text-xs px-2 py-1 rounded bg-green-500/10 text-green-600 overflow-hidden cursor-pointer hover:brightness-125 transition flex items-center gap-1.5" style={{ width: '32ch', maxWidth: '32ch' }} onClick={onNavigate} title={trackedTask?.title}>
      <span className="whitespace-nowrap shrink-0 font-mono">{t('workspace.tracking')} {formatDuration(elapsed)}</span>
      <span ref={containerRef} className="overflow-hidden min-w-0 leading-[1]">
        <span ref={titleRef} className={`block whitespace-nowrap ${isOverflowing ? 'animate-marquee' : 'truncate'}`}>
          {trackedTask?.title ?? ''}
        </span>
      </span>
    </div>
  )
}

export function IdleTimeIndicator() {
  const { t } = useI18n()
  const lastAfkTime = useTaskStore(s => s.lastAfkTime)
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (lastAfkTime == null) return
    setElapsed(Date.now() - lastAfkTime)
    const timer = setInterval(() => setElapsed(Date.now() - lastAfkTime), 1000)
    return () => clearInterval(timer)
  }, [lastAfkTime])

  if (lastAfkTime == null) {
    return <span className="text-xs px-2 py-1 rounded bg-muted text-muted-foreground">{t('workspace.notTracking')}</span>
  }
  return <span className="text-xs px-2 py-1 rounded bg-amber-500/10 text-amber-600 font-mono">{t('workspace.idle')} {formatDuration(elapsed)}</span>
}
