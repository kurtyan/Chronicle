import { BtsSettingsPanel } from '@/components/BtsTickets'
import { PrSettingsPanel } from '@/components/PrLinks'
import { FileSettingsPanel } from '@/components/FilePattern'
import { useMemo, useState, useEffect } from 'react'
import { useI18n } from '../i18n/context'
import { systemLocale } from '../i18n/locale'
import DOMPurify from 'dompurify'
import { withCodeFirstListMarkers } from '@/lib/proseHtml'
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle,
  Clock,
  Database,
  Download,
  FileText,
  FlaskConical,
  Info,
  Languages,
  Loader2,
  RefreshCw,
  Save,
  Terminal,
  Upload,
} from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogBody, DialogFooter, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { save } from '@tauri-apps/plugin-dialog'
import { writeFile } from '@tauri-apps/plugin-fs'
import { isTauriEnv, ensureApiReady, clientId } from '@/services/httpApi'
import { fetchLlmSettings, fetchStartOfDayOffset, fetchTaskEntries, fetchTodos, generateDailySummary, generateWeeklyReport, saveLlmSettings, setStartOfDayOffset, testLlmConnection, testTaskSummaryPrompt } from '@/services/api'
import { MeetingExtractionDialog } from '@/components/MeetingExtractionDialog'
import type { LlmSettings, Task, TaskEntry, TaskSummaryTestResult } from '@/types'
import type { TaskDailySummarySettingsResponse } from '../../../shared/taskDailySummaryTypes'

interface SettingsInfo {
  dbPath: string
  dbSize: number
  lastBackupAt: number | null
}

interface LlmCallLogSummary {
  id: string
  feature: string
  promptVersion: string
  model: string | null
  baseUrl: string | null
  requestInput: any
  requestMessages: any
  rawProviderResponse: string | null
  rawResponse: string | null
  finishReason: string | null
  parsedOutput: any
  status: string
  errorMessage: string | null
  latencyMs: number | null
  createdAt: number
  linkedTaskId: string | null
  linkedEntryId: string | null
}

type SettingsMessage = { type: 'success' | 'error'; text: string } | null

type SettingsSectionId =
  | 'general.language'
  | 'general.workday'
  | 'general.bts'
  | 'general.prs'
  | 'general.files'
  | 'automation.autoAfk'
  | 'ai.provider'
  | 'ai.meetingExtraction'
  | 'ai.taskSummary'
  | 'ai.taskDailySummary'
  | 'ai.dailySummary'
  | 'ai.weeklyReport'
  | 'ai.areaProgress'
  | 'ai.periodicReview'
  | 'data.database'
  | 'data.importExport'
  | 'diagnostics.clientLog'
  | 'diagnostics.version'

interface SettingsTreeGroup {
  id: string
  label: string
  items: Array<{
    id: SettingsSectionId
    label: string
    description: string
  }>
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

function formatTimestamp(ts: number | null): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString()
}

function normalizeMaxTokens(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(16, Math.min(32000, Math.floor(value)))
}

type LlmTokenBudgetKey =
  | 'meetingExtractionMaxTokens'
  | 'taskSummaryMaxTokens'
  | 'taskDailySummaryMaxTokens'
  | 'dailySummaryMaxTokens'
  | 'weeklyReportMaxTokens'
  | 'areaProgressMaxTokens'
  | 'projectInsightMaxTokens'

type LlmTokenDrafts = Record<LlmTokenBudgetKey, string>

const LLM_TOKEN_BUDGET_FIELDS: Array<{
  key: LlmTokenBudgetKey
  label: string
  min: number
}> = [
  { key: 'meetingExtractionMaxTokens', label: 'Meeting Max Tokens', min: 16 },
  { key: 'taskSummaryMaxTokens', label: 'Task Summary Max Tokens', min: 16 },
  { key: 'taskDailySummaryMaxTokens', label: 'Task Daily Summary Max Tokens', min: 16 },
  { key: 'dailySummaryMaxTokens', label: 'Daily Summary Max Tokens', min: 16 },
  { key: 'weeklyReportMaxTokens', label: 'Weekly Report Max Tokens', min: 16 },
  { key: 'areaProgressMaxTokens', label: 'Area Progress Max Tokens', min: 256 },
  { key: 'projectInsightMaxTokens', label: 'Periodic Review Max Tokens', min: 256 },
]

function tokenDraftsFromSettings(settings: LlmSettings): LlmTokenDrafts {
  return {
    meetingExtractionMaxTokens: String(settings.meetingExtractionMaxTokens),
    taskSummaryMaxTokens: String(settings.taskSummaryMaxTokens),
    taskDailySummaryMaxTokens: String(settings.taskDailySummaryMaxTokens),
    dailySummaryMaxTokens: String(settings.dailySummaryMaxTokens),
    weeklyReportMaxTokens: String(settings.weeklyReportMaxTokens),
    areaProgressMaxTokens: String(settings.areaProgressMaxTokens),
    projectInsightMaxTokens: String(settings.projectInsightMaxTokens),
  }
}

function applyTokenDrafts(settings: LlmSettings, drafts: LlmTokenDrafts): LlmSettings {
  const next = { ...settings }
  for (const field of LLM_TOKEN_BUDGET_FIELDS) {
    const raw = drafts[field.key].trim()
    const value = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < field.min || value > 32000) {
      throw new Error(`${field.label} must be a whole number between ${field.min} and 32000`)
    }
    next[field.key] = value
  }
  return next
}

function LogJsonBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <textarea
        readOnly
        value={JSON.stringify(value, null, 2)}
        className="max-h-64 min-h-[120px] w-full resize-y rounded-md border border-border/60 bg-background/70 p-2 font-mono text-[11px] leading-4 outline-none focus:ring-1 focus:ring-primary"
      />
    </div>
  )
}

function LogTextBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <textarea
        readOnly
        value={value}
        className="max-h-64 min-h-[120px] w-full resize-y rounded-md border border-border/60 bg-background/70 p-2 font-mono text-[11px] leading-4 outline-none focus:ring-1 focus:ring-primary"
      />
    </div>
  )
}

function displayLlmSettings(settings: LlmSettings): LlmSettings {
  return {
    ...settings,
    meetingExtractionPrompt: settings.meetingExtractionPrompt || settings.defaultMeetingExtractionPrompt,
    taskSummaryPrompt: settings.taskSummaryPrompt || settings.defaultTaskSummaryPrompt,
    taskDailySummaryPrompt: settings.taskDailySummaryPrompt || settings.defaultTaskDailySummaryPrompt,
    dailySummaryPrompt: settings.dailySummaryPrompt || settings.defaultDailySummaryPrompt,
    weeklyReportPrompt: settings.weeklyReportPrompt || settings.defaultWeeklyReportPrompt,
    areaProgressPrompt: settings.areaProgressPrompt || settings.defaultAreaProgressPrompt,
    projectInsightPrompt: settings.projectInsightPrompt || settings.defaultProjectInsightPrompt,
  }
}

function serializeLlmSettings(settings: LlmSettings): Partial<LlmSettings> {
  const meetingPrompt = settings.meetingExtractionPrompt.trim()
  const defaultMeetingPrompt = settings.defaultMeetingExtractionPrompt.trim()
  const taskSummaryPrompt = settings.taskSummaryPrompt.trim()
  const defaultTaskSummaryPrompt = settings.defaultTaskSummaryPrompt.trim()
  const taskDailySummaryPrompt = settings.taskDailySummaryPrompt.trim()
  const defaultTaskDailySummaryPrompt = settings.defaultTaskDailySummaryPrompt.trim()
  const dailySummaryPrompt = settings.dailySummaryPrompt.trim()
  const defaultDailySummaryPrompt = settings.defaultDailySummaryPrompt.trim()
  const weeklyReportPrompt = settings.weeklyReportPrompt.trim()
  const defaultWeeklyReportPrompt = settings.defaultWeeklyReportPrompt.trim()
  const areaProgressPrompt = settings.areaProgressPrompt.trim()
  const defaultAreaProgressPrompt = settings.defaultAreaProgressPrompt.trim()
  const projectInsightPrompt = settings.projectInsightPrompt.trim()
  const defaultProjectInsightPrompt = settings.defaultProjectInsightPrompt.trim()
  return {
    baseUrl: settings.baseUrl,
    model: settings.model,
    apiKey: settings.apiKey,
    timeoutMs: settings.timeoutMs,
    meetingExtractionMaxTokens: normalizeMaxTokens(settings.meetingExtractionMaxTokens, 4000),
    taskSummaryMaxTokens: normalizeMaxTokens(settings.taskSummaryMaxTokens, 1200),
    taskDailySummaryMaxTokens: normalizeMaxTokens(settings.taskDailySummaryMaxTokens, 1200),
    dailySummaryMaxTokens: normalizeMaxTokens(settings.dailySummaryMaxTokens, 4000),
    weeklyReportMaxTokens: normalizeMaxTokens(settings.weeklyReportMaxTokens, 6000),
    areaProgressMaxTokens: Math.max(256, normalizeMaxTokens(settings.areaProgressMaxTokens, 4000)),
    projectInsightMaxTokens: Math.max(256, normalizeMaxTokens(settings.projectInsightMaxTokens, 4000)),
    meetingExtractionPrompt: meetingPrompt === defaultMeetingPrompt ? '' : settings.meetingExtractionPrompt,
    taskSummaryPrompt: taskSummaryPrompt === defaultTaskSummaryPrompt ? '' : settings.taskSummaryPrompt,
    taskDailySummaryPrompt: taskDailySummaryPrompt === defaultTaskDailySummaryPrompt ? '' : settings.taskDailySummaryPrompt,
    dailySummaryPrompt: dailySummaryPrompt === defaultDailySummaryPrompt ? '' : settings.dailySummaryPrompt,
    weeklyReportPrompt: weeklyReportPrompt === defaultWeeklyReportPrompt ? '' : settings.weeklyReportPrompt,
    areaProgressPrompt: areaProgressPrompt === defaultAreaProgressPrompt ? '' : settings.areaProgressPrompt,
    projectInsightPrompt: projectInsightPrompt === defaultProjectInsightPrompt ? '' : settings.projectInsightPrompt,
  }
}

// API base URL helper for Tauri vs non-Tauri
async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const base = isTauriEnv ? await ensureApiReady() : ''
  const url = `${base}${path}`
  return fetch(url, {
    ...init,
    headers: {
      ...init?.headers,
      'X-Client-Id': clientId,
    },
  })
}

function SettingsMessageBanner({ message }: { message: SettingsMessage }) {
  if (!message) return null
  return (
    <div className={`flex items-center gap-2 rounded-md p-3 text-sm ${
      message.type === 'success'
        ? 'bg-green-500/10 text-green-500'
        : 'bg-red-500/10 text-red-500'
    }`}>
      {message.type === 'success' ? (
        <CheckCircle className="h-4 w-4 shrink-0" />
      ) : (
        <AlertCircle className="h-4 w-4 shrink-0" />
      )}
      {message.text}
    </div>
  )
}

function SectionPanel({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border/70 bg-card p-4">
      <div className="mb-4 flex items-center gap-2">
        {icon}
        <h2 className="text-lg font-medium">{title}</h2>
      </div>
      {children}
    </section>
  )
}

function SettingsTree({
  groups,
  activeSection,
  onSelect,
}: {
  groups: SettingsTreeGroup[]
  activeSection: SettingsSectionId
  onSelect: (id: SettingsSectionId) => void
}) {
  return (
    <aside className="w-full shrink-0 border-b border-border/70 bg-card/40 p-3 md:h-full md:w-56 md:border-b-0 md:border-r">
      <div className="md:hidden">
        <select
          value={activeSection}
          onChange={(e) => onSelect(e.target.value as SettingsSectionId)}
          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
        >
          {groups.map((group) => (
            <optgroup key={group.id} label={group.label}>
              {group.items.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      <nav className="hidden space-y-5 md:block">
        {groups.map((group) => (
          <div key={group.id}>
            <div className="mb-1 px-2 text-sm font-semibold text-foreground">
              {group.label}
            </div>
            <div className="space-y-0.5 pl-3">
              {group.items.map((item) => (
                <button
                  key={item.id}
                  onClick={() => onSelect(item.id)}
                  className={`w-full rounded-md px-2 py-1.5 text-left text-xs transition ${
                    activeSection === item.id
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  )
}

function WorkdaySettingsSection({
  dayOffset,
  setDayOffset,
}: {
  dayOffset: number
  setDayOffset: (offset: number) => void
}) {
  const saveOffset = () => setStartOfDayOffset(dayOffset).catch(() => {})
  return (
    <SectionPanel icon={<Clock className="h-5 w-5 text-muted-foreground" />} title="Workday">
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={23}
          value={dayOffset}
          onChange={(e) => setDayOffset(parseInt(e.target.value, 10))}
          onMouseUp={saveOffset}
          onTouchEnd={saveOffset}
          className="flex-1"
        />
        <span className="w-16 text-right font-mono text-sm">+{dayOffset}h</span>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Hours to shift the day boundary. Times before this hour count as the previous day in Today and Report.
      </p>
    </SectionPanel>
  )
}

function LanguageSettingsSection({
  t,
  uiLanguage,
  onSaveLanguage,
}: {
  t: (key: string) => string
  uiLanguage: string
  onSaveLanguage: (lang: string) => void
}) {
  return (
    <SectionPanel icon={<Languages className="h-5 w-5 text-muted-foreground" />} title={t('settings.language')}>
      <div className="flex flex-wrap gap-2">
        {[
          { value: 'auto', label: t('settings.languageAuto') },
          { value: 'zh-CN', label: t('settings.languageZh') },
          { value: 'en', label: t('settings.languageEn') },
        ].map(({ value, label }) => (
          <button
            key={value}
            className={`rounded-md border px-4 py-2 text-sm transition ${
              uiLanguage === value
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border hover:bg-muted'
            }`}
            onClick={() => onSaveLanguage(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t('settings.languageDesc')}</p>
    </SectionPanel>
  )
}

function AutoAfkSettingsSection({
  t,
  autoAfkEnabled,
  screenLockEnabled,
  idleEnabled,
  idleTimeoutMinutes,
  setAutoAfkEnabled,
  setScreenLockEnabled,
  setIdleEnabled,
  setIdleTimeoutMinutes,
  onSave,
}: {
  t: (key: string) => string
  autoAfkEnabled: boolean
  screenLockEnabled: boolean
  idleEnabled: boolean
  idleTimeoutMinutes: number
  setAutoAfkEnabled: (value: boolean) => void
  setScreenLockEnabled: (value: boolean) => void
  setIdleEnabled: (value: boolean) => void
  setIdleTimeoutMinutes: (value: number) => void
  onSave: () => void
}) {
  return (
    <SectionPanel icon={<Clock className="h-5 w-5 text-muted-foreground" />} title={t('settings.autoAfkTitle')}>
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={autoAfkEnabled}
            onChange={(e) => setAutoAfkEnabled(e.target.checked)}
            className="h-4 w-4 rounded"
          />
          <span className="text-sm font-medium">{t('settings.autoAfkEnabled')}</span>
        </label>

        {autoAfkEnabled && (
          <div className="space-y-4 border-l-2 border-muted pb-2 pl-4">
            <div>
              <label className="flex cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={screenLockEnabled}
                  onChange={(e) => setScreenLockEnabled(e.target.checked)}
                  className="h-4 w-4 rounded"
                />
                <span className="text-sm font-medium">{t('settings.screenLockAfk')}</span>
              </label>
              <p className="ml-7 mt-1 text-xs text-muted-foreground">{t('settings.screenLockAfkDesc')}</p>
            </div>

            <div>
              <label className="flex cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={idleEnabled}
                  onChange={(e) => setIdleEnabled(e.target.checked)}
                  className="h-4 w-4 rounded"
                />
                <span className="text-sm font-medium">{t('settings.idleAfk')}</span>
              </label>
              <p className="ml-7 mt-1 text-xs text-muted-foreground">{t('settings.idleAfkDesc')}</p>

              {idleEnabled && (
                <div className="ml-7 mt-2 flex items-center gap-2">
                  <label className="text-sm text-muted-foreground">{t('settings.idleTimeout')}:</label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={idleTimeoutMinutes}
                    onChange={(e) => setIdleTimeoutMinutes(Math.max(1, Math.min(60, parseInt(e.target.value, 10) || 1)))}
                    className="w-16 rounded border bg-background px-2 py-1 text-sm"
                  />
                  <span className="text-sm text-muted-foreground">{t('settings.idleTimeoutMinutes')}</span>
                </div>
              )}
            </div>

            <button onClick={onSave} className="dialog-button-primary">
              {t('settings.saveAutoAfk')}
            </button>
          </div>
        )}
      </div>
    </SectionPanel>
  )
}

function LlmProviderSettingsSection({
  settings,
  tokenDrafts,
  saving,
  testing,
  onUpdate,
  onTokenDraftChange,
  onSave,
  onTest,
}: {
  settings: LlmSettings
  tokenDrafts: LlmTokenDrafts
  saving: boolean
  testing: boolean
  onUpdate: (patch: Partial<LlmSettings>) => void
  onTokenDraftChange: (key: LlmTokenBudgetKey, value: string) => void
  onSave: () => void
  onTest: () => void
}) {
  return (
    <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title="Provider">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Base URL</span>
          <input
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={settings.baseUrl}
            onChange={(e) => onUpdate({ baseUrl: e.target.value })}
            placeholder="http://localhost:11434/v1"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Model</span>
          <input
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={settings.model}
            onChange={(e) => onUpdate({ model: e.target.value })}
            placeholder="qwen2.5:7b"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">API Key</span>
          <input
            type="password"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={settings.apiKey}
            onChange={(e) => onUpdate({ apiKey: e.target.value })}
            placeholder="Optional"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Timeout</span>
          <input
            type="number"
            min={1000}
            step={1000}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={settings.timeoutMs}
            onChange={(e) => onUpdate({ timeoutMs: parseInt(e.target.value, 10) || 30000 })}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Meeting Max Tokens</span>
          <input
            type="number"
            min={16}
            max={32000}
            step={100}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={tokenDrafts.meetingExtractionMaxTokens}
            onChange={(e) => onTokenDraftChange('meetingExtractionMaxTokens', e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Task Summary Max Tokens</span>
          <input
            type="number"
            min={16}
            max={32000}
            step={100}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={tokenDrafts.taskSummaryMaxTokens}
            onChange={(e) => onTokenDraftChange('taskSummaryMaxTokens', e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Daily Summary Max Tokens</span>
          <input
            type="number"
            min={16}
            max={32000}
            step={100}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={tokenDrafts.dailySummaryMaxTokens}
            onChange={(e) => onTokenDraftChange('dailySummaryMaxTokens', e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Weekly Report Max Tokens</span>
          <input
            type="number"
            min={16}
            max={32000}
            step={100}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={tokenDrafts.weeklyReportMaxTokens}
            onChange={(e) => onTokenDraftChange('weeklyReportMaxTokens', e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Task Daily Summary Max Tokens</span>
          <input type="number" min={16} max={32000} step={100}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={tokenDrafts.taskDailySummaryMaxTokens}
            onChange={(e) => onTokenDraftChange('taskDailySummaryMaxTokens', e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Area Progress Max Tokens</span>
          <input
            type="number"
            min={256}
            max={32000}
            step={100}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={tokenDrafts.areaProgressMaxTokens}
            onChange={(e) => onTokenDraftChange('areaProgressMaxTokens', e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Periodic Review Max Tokens</span>
          <input
            type="number"
            min={256}
            max={32000}
            step={100}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
            value={tokenDrafts.projectInsightMaxTokens}
            onChange={(e) => onTokenDraftChange('projectInsightMaxTokens', e.target.value)}
          />
        </label>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button onClick={onSave} disabled={saving} className="dialog-button-primary">
          <Save className="h-4 w-4" />
          {saving ? 'Saving...' : 'Save Provider'}
        </button>
        <button onClick={onTest} disabled={testing} className="dialog-button-secondary">
          <FlaskConical className="h-4 w-4" />
          {testing ? 'Testing...' : 'Test Connection'}
        </button>
      </div>
    </SectionPanel>
  )
}

function LlmCallLogsSection({
  featureLabel,
  logs,
  loading,
  expandedLogId,
  onLoad,
  onToggleExpanded,
}: {
  featureLabel: string
  logs: LlmCallLogSummary[]
  loading: boolean
  expandedLogId: string | null
  onLoad: () => void
  onToggleExpanded: (id: string | null) => void
}) {
  return (
    <section className="rounded-lg border border-border/70 bg-card p-4">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <FileText className="h-5 w-5 text-muted-foreground" />
          <h2 className="text-lg font-medium">Call Logs</h2>
        </div>
        <button onClick={onLoad} disabled={loading} className="dialog-button-secondary">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {logs.length === 0 ? 'Load Logs' : 'Refresh'}
        </button>
      </div>
      {logs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No logs loaded. Click Load Logs to inspect recent {featureLabel} calls.
        </p>
      ) : (
        <div className="space-y-2">
          {logs.map((log) => {
            const mode = log.requestInput?.mode ?? 'unknown'
            const expanded = expandedLogId === log.id
            const isTruncated = log.finishReason === 'length' || log.status === 'truncated'
            return (
              <div key={log.id} className="rounded-md border border-border/70 bg-muted/10">
                <button
                  className="w-full px-3 py-2 text-left transition hover:bg-muted/40"
                  onClick={() => onToggleExpanded(expanded ? null : log.id)}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`rounded px-1.5 py-0.5 text-xs ${
                          log.status === 'success'
                            ? 'bg-green-500/10 text-green-600'
                            : log.status === 'parse_error'
                              ? 'bg-amber-500/10 text-amber-600'
                              : 'bg-red-500/10 text-red-600'
                        }`}>
                          {log.status}
                        </span>
                        <span className="text-xs text-muted-foreground">{mode}</span>
                        {log.finishReason && (
                          <span className={`rounded px-1.5 py-0.5 text-xs ${
                            isTruncated ? 'bg-red-500/10 text-red-600' : 'bg-muted text-muted-foreground'
                          }`}>
                            finish: {log.finishReason}
                          </span>
                        )}
                        {isTruncated && (
                          <span className="rounded bg-red-500/10 px-1.5 py-0.5 text-xs text-red-600">
                            output truncated
                          </span>
                        )}
                        <span className="truncate text-xs text-muted-foreground">{log.promptVersion}</span>
                      </div>
                      <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
                        {log.id}
                      </div>
                    </div>
                    <div className="shrink-0 text-right text-xs text-muted-foreground">
                      <div>{formatTimestamp(log.createdAt)}</div>
                      <div>{log.latencyMs ?? 0} ms{log.linkedTaskId ? ` · ${log.linkedTaskId}` : ''}</div>
                    </div>
                  </div>
                </button>
                {expanded && (
                  <div className="space-y-3 border-t border-border/70 p-3">
                    {isTruncated && (
                      <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-600">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>LLM output was truncated because finish_reason is length. Increase max tokens and retry.</div>
                      </div>
                    )}
                    <LogJsonBlock label="Request Input" value={log.requestInput} />
                    <LogJsonBlock label="Request Messages" value={log.requestMessages} />
                    {log.finishReason && <LogTextBlock label="Finish Reason" value={log.finishReason} />}
                    <LogJsonBlock label="Parsed Output" value={log.parsedOutput} />
                    {log.rawProviderResponse && <LogTextBlock label="Provider Raw Response" value={log.rawProviderResponse} />}
                    {log.rawResponse && <LogTextBlock label="Assistant Message Content" value={log.rawResponse} />}
                    {log.errorMessage && <LogTextBlock label="Error" value={log.errorMessage} />}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function MeetingExtractionSettingsSection({
  settings,
  saving,
  logs,
  logsLoading,
  expandedLogId,
  onUpdate,
  onSave,
  onTestPrompt,
  onLoadLogs,
  onToggleExpandedLog,
}: {
  settings: LlmSettings
  saving: boolean
  logs: LlmCallLogSummary[]
  logsLoading: boolean
  expandedLogId: string | null
  onUpdate: (patch: Partial<LlmSettings>) => void
  onSave: () => void
  onTestPrompt: () => void
  onLoadLogs: () => void
  onToggleExpandedLog: (id: string | null) => void
}) {
  return (
    <div className="space-y-4">
      <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title="Meeting Extraction">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Prompt</span>
          <textarea
            className="min-h-[390px] w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-primary"
            value={settings.meetingExtractionPrompt}
            onChange={(e) => onUpdate({ meetingExtractionPrompt: e.target.value })}
            placeholder="Meeting extraction prompt"
          />
          <span className="text-[11px] text-muted-foreground">
            The default prompt is shown when no custom prompt is saved. Editing it makes this scene use a custom prompt.
          </span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={onSave} disabled={saving} className="dialog-button-primary">
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Prompt'}
          </button>
          <button
            onClick={() => onUpdate({ meetingExtractionPrompt: settings.defaultMeetingExtractionPrompt })}
            className="dialog-button-secondary"
          >
            Restore Default
          </button>
          <button onClick={onTestPrompt} className="dialog-button-secondary">
            <FlaskConical className="h-4 w-4" />
            Test Prompt
          </button>
        </div>
      </SectionPanel>
      <LlmCallLogsSection
        featureLabel="meeting extraction"
        logs={logs}
        loading={logsLoading}
        expandedLogId={expandedLogId}
        onLoad={onLoadLogs}
        onToggleExpanded={onToggleExpandedLog}
      />
    </div>
  )
}

function TaskSummarySettingsSection({
  settings,
  saving,
  logs,
  logsLoading,
  expandedLogId,
  onUpdate,
  onSave,
  onTestPrompt,
  onLoadLogs,
  onToggleExpandedLog,
}: {
  settings: LlmSettings
  saving: boolean
  logs: LlmCallLogSummary[]
  logsLoading: boolean
  expandedLogId: string | null
  onUpdate: (patch: Partial<LlmSettings>) => void
  onSave: () => void
  onTestPrompt: () => void
  onLoadLogs: () => void
  onToggleExpandedLog: (id: string | null) => void
}) {
  return (
    <div className="space-y-4">
      <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title="Task Summary">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Prompt</span>
          <textarea
            className="min-h-[390px] w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-primary"
            value={settings.taskSummaryPrompt}
            onChange={(e) => onUpdate({ taskSummaryPrompt: e.target.value })}
            placeholder="Task summary prompt"
          />
          <span className="text-[11px] text-muted-foreground">
            The prompt must return JSON with latestProgress, nextStep, and recommendedNextStep. Leave recommendedNextStep empty when nextStep is present.
          </span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={onSave} disabled={saving} className="dialog-button-primary">
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Prompt'}
          </button>
          <button
            onClick={() => onUpdate({ taskSummaryPrompt: settings.defaultTaskSummaryPrompt })}
            className="dialog-button-secondary"
          >
            Restore Default
          </button>
          <button onClick={onTestPrompt} className="dialog-button-secondary">
            <FlaskConical className="h-4 w-4" />
            Test Prompt
          </button>
        </div>
      </SectionPanel>
      <LlmCallLogsSection
        featureLabel="task summary"
        logs={logs}
        loading={logsLoading}
        expandedLogId={expandedLogId}
        onLoad={onLoadLogs}
        onToggleExpanded={onToggleExpandedLog}
      />
    </div>
  )
}

function WeeklyReportSettingsSection({
  settings,
  saving,
  logs,
  logsLoading,
  expandedLogId,
  onUpdate,
  onSave,
  onTestPrompt,
  onLoadLogs,
  onToggleExpandedLog,
}: {
  settings: LlmSettings
  saving: boolean
  logs: LlmCallLogSummary[]
  logsLoading: boolean
  expandedLogId: string | null
  onUpdate: (patch: Partial<LlmSettings>) => void
  onSave: () => void
  onTestPrompt: () => void
  onLoadLogs: () => void
  onToggleExpandedLog: (id: string | null) => void
}) {
  return (
    <div className="space-y-4">
      <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title="Weekly Report">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Prompt</span>
          <textarea
            className="min-h-[390px] w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-primary"
            value={settings.weeklyReportPrompt}
            onChange={(e) => onUpdate({ weeklyReportPrompt: e.target.value })}
            placeholder="Weekly report prompt"
          />
          <span className="text-[11px] text-muted-foreground">
            The prompt should return JSON with taskSummaries and narrativeMarkdown. The app builds the overview table from deterministic BTS/PR extraction.
          </span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={onSave} disabled={saving} className="dialog-button-primary">
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Prompt'}
          </button>
          <button
            onClick={() => onUpdate({ weeklyReportPrompt: settings.defaultWeeklyReportPrompt })}
            className="dialog-button-secondary"
          >
            Restore Default
          </button>
          <button onClick={onTestPrompt} className="dialog-button-secondary">
            <FlaskConical className="h-4 w-4" />
            Test Prompt
          </button>
        </div>
      </SectionPanel>
      <LlmCallLogsSection
        featureLabel="weekly report"
        logs={logs}
        loading={logsLoading}
        expandedLogId={expandedLogId}
        onLoad={onLoadLogs}
        onToggleExpanded={onToggleExpandedLog}
      />
    </div>
  )
}

function DailySummarySettingsSection({
  settings,
  saving,
  logs,
  logsLoading,
  expandedLogId,
  onUpdate,
  onSave,
  onTestPrompt,
  onLoadLogs,
  onToggleExpandedLog,
}: {
  settings: LlmSettings
  saving: boolean
  logs: LlmCallLogSummary[]
  logsLoading: boolean
  expandedLogId: string | null
  onUpdate: (patch: Partial<LlmSettings>) => void
  onSave: () => void
  onTestPrompt: () => void
  onLoadLogs: () => void
  onToggleExpandedLog: (id: string | null) => void
}) {
  return (
    <div className="space-y-4">
      <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title="Daily Summary">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Prompt</span>
          <textarea
            className="min-h-[390px] w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-primary"
            value={settings.dailySummaryPrompt}
            onChange={(e) => onUpdate({ dailySummaryPrompt: e.target.value })}
            placeholder="Daily summary prompt"
          />
          <span className="text-[11px] text-muted-foreground">
            The prompt should return Markdown covering work sessions, AFK/time analysis, hourly activity, task review, and tomorrow suggestions.
          </span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={onSave} disabled={saving} className="dialog-button-primary">
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Prompt'}
          </button>
          <button
            onClick={() => onUpdate({ dailySummaryPrompt: settings.defaultDailySummaryPrompt })}
            className="dialog-button-secondary"
          >
            Restore Default
          </button>
          <button onClick={onTestPrompt} className="dialog-button-secondary">
            <FlaskConical className="h-4 w-4" />
            Test Prompt
          </button>
        </div>
      </SectionPanel>
      <LlmCallLogsSection
        featureLabel="daily summary"
        logs={logs}
        loading={logsLoading}
        expandedLogId={expandedLogId}
        onLoad={onLoadLogs}
        onToggleExpanded={onToggleExpandedLog}
      />
    </div>
  )
}

type TaskDailyScheduleSettings = TaskDailySummarySettingsResponse

async function taskDailySettingsRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init)
  const body = await response.json()
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`)
  return body as T
}

function TaskDailySummarySettingsSection({ settings, tokenDraft, onUpdate, onTokenChange }: {
  settings: LlmSettings
  tokenDraft: string
  onUpdate: (patch: Partial<LlmSettings>) => void
  onTokenChange: (value: string) => void
}) {
  const { t } = useI18n()
  const [schedule, setSchedule] = useState<TaskDailyScheduleSettings | null>(null)
  const [numericDrafts, setNumericDrafts] = useState({ intervalMinutes: '', maxInputChars: '', dailyCallBudget: '', backfillDays: '', logRetentionDays: '' })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<SettingsMessage>(null)
  const [logs, setLogs] = useState<LlmCallLogSummary[]>([])
  const [logsLoading, setLogsLoading] = useState(false)
  const [expandedLog, setExpandedLog] = useState<string | null>(null)
  const [showTest, setShowTest] = useState(false)
  const [tasks, setTasks] = useState<Task[]>([])
  const [taskId, setTaskId] = useState('')
  const [date, setDate] = useState('')
  const [testing, setTesting] = useState(false)
  const [loadingTasks, setLoadingTasks] = useState(false)
  const [result, setResult] = useState<{ summaryText: string; sourceEntryIds: string[]; llmCallLogId: string | null } | null>(null)
  const inputClass = 'w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary'
  const numberFields = [
    { key: 'intervalMinutes', min: 1, max: 1440 },
    { key: 'maxInputChars', min: 4000, max: 200000 },
    { key: 'dailyCallBudget', min: 0, max: 10000 },
    { key: 'backfillDays', min: 0, max: 3650 },
    { key: 'logRetentionDays', min: 0, max: 3650 },
  ] as const

  const applySchedule = (value: TaskDailyScheduleSettings) => {
    setSchedule(value)
    setNumericDrafts({ intervalMinutes: String(value.intervalMinutes), maxInputChars: String(value.maxInputChars), dailyCallBudget: String(value.dailyCallBudget), backfillDays: String(value.backfillDays), logRetentionDays: String(value.logRetentionDays) })
    setDate(current => current || value.calendar.lastClosedWorkDate)
  }
  const load = async () => {
    setLoading(true)
    setMessage(null)
    try { applySchedule(await taskDailySettingsRequest<TaskDailyScheduleSettings>('/api/settings/task-daily-summary')) }
    catch (error: any) { setMessage({ type: 'error', text: error.message }) }
    finally { setLoading(false) }
  }
  useEffect(() => {
    let active = true
    taskDailySettingsRequest<TaskDailyScheduleSettings>('/api/settings/task-daily-summary')
      .then(value => { if (active) applySchedule(value) })
      .catch(error => { if (active) setMessage({ type: 'error', text: error.message }) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!showTest) return
    let active = true
    setLoadingTasks(true)
    fetchTodos(undefined, 'PENDING,DOING,DONE,DROPPED,ON_HOLD')
      .then(values => { if (active) { setTasks(values); setTaskId(current => current || values[0]?.id || '') } })
      .catch(error => { if (active) setMessage({ type: 'error', text: error.message }) })
      .finally(() => { if (active) setLoadingTasks(false) })
    return () => { active = false }
  }, [showTest])

  const integer = (raw: string, min: number, max: number, label: string) => {
    const value = Number(raw)
    if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(t('settings.taskDailySummary.invalidNumber', { label, min: String(min), max: String(max) }))
    }
    return value
  }
  const maxTokens = () => integer(tokenDraft, 16, 32000, t('settings.taskDailySummary.maxTokens'))
  const saveSettings = async () => {
    if (!schedule || saving) return
    setSaving(true); setMessage(null)
    try {
      const numbers = Object.fromEntries(numberFields.map(field => [field.key, integer(numericDrafts[field.key], field.min, field.max, t(`settings.taskDailySummary.${field.key}`))]))
      const prompt = settings.taskDailySummaryPrompt.trim() === settings.defaultTaskDailySummaryPrompt.trim() ? '' : settings.taskDailySummaryPrompt
      const saved = await taskDailySettingsRequest<TaskDailyScheduleSettings>('/api/settings/task-daily-summary', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...numbers, enabled: schedule.enabled, taskDailySummaryMaxTokens: maxTokens(), taskDailySummaryPrompt: prompt }),
      })
      applySchedule(saved)
      onUpdate({ taskDailySummaryPrompt: saved.taskDailySummaryPrompt || settings.defaultTaskDailySummaryPrompt, taskDailySummaryMaxTokens: saved.taskDailySummaryMaxTokens })
      onTokenChange(String(saved.taskDailySummaryMaxTokens))
      setMessage({ type: 'success', text: t('settings.taskDailySummary.saved') })
    } catch (error: any) { setMessage({ type: 'error', text: error.message }) }
    finally { setSaving(false) }
  }
  const loadLogs = async () => {
    setLogsLoading(true)
    try { setLogs(await taskDailySettingsRequest<LlmCallLogSummary[]>('/api/llm-call-logs?feature=task_daily_summary&limit=50')) }
    catch (error: any) { setMessage({ type: 'error', text: error.message }) }
    finally { setLogsLoading(false) }
  }
  const runTest = async () => {
    if (!taskId || !date || testing) return
    setTesting(true); setMessage(null); setResult(null)
    try {
      const latest = await taskDailySettingsRequest<TaskDailyScheduleSettings>('/api/settings/task-daily-summary')
      setSchedule(current => current ? { ...current, calendar: latest.calendar } : latest)
      if (date > latest.calendar.lastClosedWorkDate) throw new Error(t('settings.taskDailySummary.closedOnly'))
      setResult(await taskDailySettingsRequest(`/api/tasks/${encodeURIComponent(taskId)}/days/${encodeURIComponent(date)}/summary-test`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: settings.taskDailySummaryPrompt || settings.defaultTaskDailySummaryPrompt, maxTokens: maxTokens() }),
      }))
      await loadLogs()
    } catch (error: any) { setMessage({ type: 'error', text: error.message }) }
    finally { setTesting(false) }
  }

  return <div className="space-y-4" data-testid="task-daily-summary-settings">
    <SettingsMessageBanner message={message} />
    <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title={t('settings.taskDailySummary.title')}>
      <p className="mb-4 text-sm text-muted-foreground">{t('settings.taskDailySummary.providerHint')}</p>
      {loading && <p role="status">{t('settings.taskDailySummary.loading')}</p>}
      {!loading && !schedule && <button className="dialog-button-secondary" onClick={() => void load()}>{t('settings.taskDailySummary.reload')}</button>}
      <fieldset disabled={loading || !schedule || saving || testing} className="space-y-4">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={schedule?.enabled ?? false} onChange={event => setSchedule(current => current ? { ...current, enabled: event.target.checked } : current)} />{t('settings.taskDailySummary.enabled')}</label>
        <p className="text-xs text-muted-foreground">{t('settings.taskDailySummary.pollHint')}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {numberFields.map(field => <label className="space-y-1" key={field.key}><span className="text-xs font-medium text-muted-foreground">{t(`settings.taskDailySummary.${field.key}`)}</span><input type="number" min={field.min} max={field.max} step={1} className={inputClass} value={numericDrafts[field.key]} onChange={event => setNumericDrafts(current => ({ ...current, [field.key]: event.target.value }))} /></label>)}
          <label className="space-y-1"><span className="text-xs font-medium text-muted-foreground">{t('settings.taskDailySummary.maxTokens')}</span><input type="number" min={16} max={32000} step={1} className={inputClass} value={tokenDraft} onChange={event => onTokenChange(event.target.value)} /></label>
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.taskDailySummary.backfillHint')}</p>
        {schedule && <p className="text-xs text-muted-foreground">{t('settings.taskDailySummary.calendar', { zone: schedule.calendar.timeZone, hour: String(schedule.calendar.startOfDayHour), date: schedule.calendar.lastClosedWorkDate })}</p>}
        <label className="block space-y-1"><span className="text-xs font-medium text-muted-foreground">{t('settings.taskDailySummary.prompt')}</span><textarea className={`${inputClass} min-h-[330px] resize-y font-mono text-xs leading-5`} value={settings.taskDailySummaryPrompt} onChange={event => onUpdate({ taskDailySummaryPrompt: event.target.value })} /></label>
        <p className="text-xs text-muted-foreground">{t('settings.taskDailySummary.promptHint')}</p>
        {schedule && schedule.summariesInWindow > 0 && (schedule.taskDailySummaryPrompt || schedule.defaultTaskDailySummaryPrompt).trim() !== settings.taskDailySummaryPrompt.trim() && <p role="alert" data-testid="task-daily-summary-prompt-impact" className="text-xs text-amber-700 dark:text-amber-400">{t('settings.taskDailySummary.promptImpact', { count: String(schedule.summariesInWindow) })}</p>}
        <div className="flex flex-wrap gap-2">
          <button className="dialog-button-primary" onClick={() => void saveSettings()}><Save className="h-4 w-4" />{t('settings.taskDailySummary.save')}</button>
          <button className="dialog-button-secondary" onClick={() => onUpdate({ taskDailySummaryPrompt: settings.defaultTaskDailySummaryPrompt })}>{t('settings.taskDailySummary.reset')}</button>
          <button className="dialog-button-secondary" onClick={() => setShowTest(current => !current)}><FlaskConical className="h-4 w-4" />{t('settings.taskDailySummary.test')}</button>
        </div>
      </fieldset>
      {showTest && <div className="mt-4 space-y-3 border-t pt-4" data-testid="task-daily-summary-test">
        <p className="text-sm text-muted-foreground">{t('settings.taskDailySummary.testHint')}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1"><span className="text-xs font-medium">{t('settings.taskDailySummary.task')}</span><select className={inputClass} disabled={loadingTasks || testing} value={taskId} onChange={event => { setTaskId(event.target.value); setResult(null) }}><option value="">{t('settings.taskDailySummary.selectTask')}</option>{tasks.map(task => <option key={task.id} value={task.id}>{task.title} · {task.status}</option>)}</select></label>
          <label className="space-y-1"><span className="text-xs font-medium">{t('settings.taskDailySummary.date')}</span><input type="date" className={inputClass} max={schedule?.calendar.lastClosedWorkDate} disabled={testing} value={date} onChange={event => { setDate(event.target.value); setResult(null) }} /></label>
        </div>
        <button className="dialog-button-primary" disabled={!taskId || !date || loadingTasks || testing || saving || !schedule || date > schedule.calendar.lastClosedWorkDate} onClick={() => void runTest()}>{testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />}{t('settings.taskDailySummary.runTest')}</button>
        {result && <div className="rounded-md border p-3 text-sm" data-testid="task-daily-summary-test-result"><p className="whitespace-pre-wrap">{result.summaryText}</p><p className="mt-2 text-xs text-muted-foreground">{t('settings.taskDailySummary.sources')}: {result.sourceEntryIds.join(', ') || '—'}</p></div>}
      </div>}
    </SectionPanel>
    <LlmCallLogsSection featureLabel="task daily summary" logs={logs} loading={logsLoading} expandedLogId={expandedLog} onLoad={() => void loadLogs()} onToggleExpanded={setExpandedLog} />
  </div>
}

function AreaProgressSettingsSection({
  settings,
  saving,
  logs,
  logsLoading,
  expandedLogId,
  onUpdate,
  onSave,
  onLoadLogs,
  onToggleExpandedLog,
}: {
  settings: LlmSettings
  saving: boolean
  logs: LlmCallLogSummary[]
  logsLoading: boolean
  expandedLogId: string | null
  onUpdate: (patch: Partial<LlmSettings>) => void
  onSave: () => void
  onLoadLogs: () => void
  onToggleExpandedLog: (id: string | null) => void
}) {
  return (
    <div className="space-y-4">
      <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title="Area Progress Drafting">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Prompt</span>
          <textarea
            className="min-h-[390px] w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-primary"
            value={settings.areaProgressPrompt}
            onChange={(e) => onUpdate({ areaProgressPrompt: e.target.value })}
            placeholder="Area progress drafting prompt"
          />
          <span className="text-[11px] text-muted-foreground">
            Drafts source-grounded Area progress and next steps for the selected period. Keep the required JSON shape and exact-source citation rules.
          </span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={onSave} disabled={saving} className="dialog-button-primary">
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Prompt'}
          </button>
          <button onClick={() => onUpdate({ areaProgressPrompt: settings.defaultAreaProgressPrompt })} className="dialog-button-secondary">
            Restore Default
          </button>
        </div>
      </SectionPanel>
      <LlmCallLogsSection
        featureLabel="area progress drafting"
        logs={logs}
        loading={logsLoading}
        expandedLogId={expandedLogId}
        onLoad={onLoadLogs}
        onToggleExpanded={onToggleExpandedLog}
      />
    </div>
  )
}

function PeriodicReviewSettingsSection({
  settings,
  saving,
  logs,
  logsLoading,
  expandedLogId,
  onUpdate,
  onSave,
  onLoadLogs,
  onToggleExpandedLog,
}: {
  settings: LlmSettings
  saving: boolean
  logs: LlmCallLogSummary[]
  logsLoading: boolean
  expandedLogId: string | null
  onUpdate: (patch: Partial<LlmSettings>) => void
  onSave: () => void
  onLoadLogs: () => void
  onToggleExpandedLog: (id: string | null) => void
}) {
  return (
    <div className="space-y-4">
      <SectionPanel icon={<Bot className="h-5 w-5 text-muted-foreground" />} title="Periodic Review">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Prompt</span>
          <textarea
            className="min-h-[390px] w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-primary"
            value={settings.projectInsightPrompt}
            onChange={(e) => onUpdate({ projectInsightPrompt: e.target.value })}
            placeholder="Periodic review prompt"
          />
          <span className="text-[11px] text-muted-foreground">
            Keep the required JSON shape and exact-source citation rules. Use {'{{language}}'} where the selected review language should be inserted.
          </span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={onSave} disabled={saving} className="dialog-button-primary">
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Prompt'}
          </button>
          <button onClick={() => onUpdate({ projectInsightPrompt: settings.defaultProjectInsightPrompt })} className="dialog-button-secondary">
            Restore Default
          </button>
        </div>
      </SectionPanel>
      <LlmCallLogsSection
        featureLabel="periodic review"
        logs={logs}
        loading={logsLoading}
        expandedLogId={expandedLogId}
        onLoad={onLoadLogs}
        onToggleExpanded={onToggleExpandedLog}
      />
    </div>
  )
}

function DailySummaryPromptTestDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const today = new Date().toISOString().slice(0, 10)
  const [date, setDate] = useState(today)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState('')
  const [cached, setCached] = useState(false)
  const [logId, setLogId] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setDate(today)
    setResult('')
    setCached(false)
    setLogId(null)
    setError('')
  }, [open])

  const runTest = async () => {
    setLoading(true)
    setError('')
    setResult('')
    try {
      const summary = await generateDailySummary(date, { refresh: true, mode: 'test' })
      setResult(summary.summaryMarkdown)
      setCached(summary.cached)
      setLogId(summary.llmCallLogId)
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Daily summary test failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Test Daily Summary Prompt</DialogTitle>
          <DialogDescription>Generate a Markdown daily summary for the selected date using the real LLM provider.</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto">
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">Date</span>
              <input
                type="date"
                className="rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
            {error && <div className="text-sm text-destructive">{error}</div>}
            {result && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  {cached && <span className="rounded bg-muted px-2 py-0.5">Cached</span>}
                  {logId && <span className="font-mono">Log: {logId}</span>}
                </div>
                <textarea
                  readOnly
                  value={result}
                  className="min-h-[520px] w-full resize-y rounded-md border bg-background p-3 font-mono text-sm leading-6 outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <button className="dialog-button-secondary" onClick={() => onOpenChange(false)} disabled={loading}>Close</button>
          <button className="dialog-button-primary" onClick={runTest} disabled={loading || !date}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />}
            Generate
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function mondayWeekStart(date = new Date()): string {
  const monday = new Date(date)
  monday.setHours(0, 0, 0, 0)
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const year = monday.getFullYear()
  const month = String(monday.getMonth() + 1).padStart(2, '0')
  const day = String(monday.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function WeeklyReportPromptTestDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const currentWeek = mondayWeekStart()
  const [weekStart, setWeekStart] = useState(currentWeek)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState('')
  const [logId, setLogId] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setWeekStart(currentWeek)
    setResult('')
    setLogId(null)
    setError('')
  }, [open, currentWeek])

  const runTest = async () => {
    setLoading(true)
    setError('')
    setResult('')
    try {
      const report = await generateWeeklyReport({ weekStart, refresh: true, mode: 'test' })
      setResult(report.reportMarkdown)
      setLogId(report.llmCallLogId)
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Weekly report test failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Test Weekly Report Prompt</DialogTitle>
          <DialogDescription>Generate a weekly report for the selected Monday without replacing the saved snapshot.</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto">
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">Week start (Monday)</span>
              <input
                type="date"
                className="rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
                value={weekStart}
                onChange={(event) => setWeekStart(event.target.value)}
              />
            </label>
            {error && <div className="text-sm text-destructive">{error}</div>}
            {result && (
              <div className="space-y-2">
                {logId && <span className="font-mono text-xs text-muted-foreground">Log: {logId}</span>}
                <textarea
                  readOnly
                  value={result}
                  className="min-h-[520px] w-full resize-y rounded-md border bg-background p-3 font-mono text-sm leading-6 outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <button className="dialog-button-secondary" onClick={() => onOpenChange(false)} disabled={loading}>Close</button>
          <button className="dialog-button-primary" onClick={runTest} disabled={loading || !weekStart}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />}
            Generate
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TaskSummaryPromptTestDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [entries, setEntries] = useState<TaskEntry[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [loadingTasks, setLoadingTasks] = useState(false)
  const [loadingEntries, setLoadingEntries] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [result, setResult] = useState<TaskSummaryTestResult | null>(null)
  const [error, setError] = useState('')

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoadingTasks(true)
    setError('')
    fetchTodos(undefined, 'PENDING,DOING')
      .then((nextTasks) => {
        if (cancelled) return
        setTasks(nextTasks)
        setSelectedTaskId((current) => current ?? nextTasks[0]?.id ?? null)
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.response?.data?.error || err?.message || 'Failed to load tasks')
      })
      .finally(() => {
        if (!cancelled) setLoadingTasks(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    if (!open || !selectedTaskId) {
      setEntries([])
      return
    }
    let cancelled = false
    setLoadingEntries(true)
    setResult(null)
    setError('')
    fetchTaskEntries(selectedTaskId)
      .then((nextEntries) => {
        if (!cancelled) setEntries(nextEntries)
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.response?.data?.error || err?.message || 'Failed to load task detail')
      })
      .finally(() => {
        if (!cancelled) setLoadingEntries(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, selectedTaskId])

  useEffect(() => {
    if (open) return
    setTasks([])
    setEntries([])
    setSelectedTaskId(null)
    setResult(null)
    setError('')
    setSummarizing(false)
  }, [open])

  const runSummary = async () => {
    if (!selectedTaskId) return
    setSummarizing(true)
    setError('')
    setResult(null)
    try {
      setResult(await testTaskSummaryPrompt(selectedTaskId))
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Task summary test failed')
    } finally {
      setSummarizing(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] sm:max-w-6xl flex flex-col">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <Bot className="h-5 w-5 text-muted-foreground" />
            <DialogTitle>Test Task Summary Prompt</DialogTitle>
          </div>
          <DialogDescription>Select a task, inspect its read-only detail, then run the current task summary prompt.</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0">
          <div className="grid min-h-[520px] grid-cols-1 overflow-hidden rounded-lg border border-border lg:grid-cols-[280px_minmax(0,1fr)]">
            <aside className="min-h-0 border-b border-border bg-card/60 lg:border-b-0 lg:border-r">
              <div className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-normal text-muted-foreground">Tasks</div>
              <div className="max-h-[520px] overflow-y-auto p-2">
                {loadingTasks ? (
                  <div className="flex items-center gap-2 p-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading tasks...
                  </div>
                ) : tasks.length === 0 ? (
                  <div className="p-2 text-sm text-muted-foreground">No pending or doing tasks.</div>
                ) : (
                  <div className="space-y-1">
                    {tasks.map((task) => (
                      <button
                        key={task.id}
                        className={`w-full rounded-md px-3 py-2 text-left transition ${
                          selectedTaskId === task.id
                            ? 'bg-primary text-primary-foreground'
                            : 'hover:bg-muted'
                        }`}
                        onClick={() => setSelectedTaskId(task.id)}
                      >
                        <div className="truncate text-sm font-medium">{task.title}</div>
                        <div className="mt-0.5 text-xs opacity-75">{task.status} · {task.id}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </aside>
            <section className="min-h-0 overflow-y-auto p-4">
              {selectedTask ? (
                <div className="space-y-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-xl font-semibold">{selectedTask.title}</h3>
                      <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">{selectedTask.status}</span>
                    </div>
                    <div className="mt-1 font-mono text-xs text-muted-foreground">{selectedTask.id}</div>
                  </div>
                  <div className="space-y-2">
                    <div className="text-xs font-medium uppercase tracking-normal text-muted-foreground">Recent Entries</div>
                    {loadingEntries ? (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Loading detail...
                      </div>
                    ) : entries.length === 0 ? (
                      <div className="rounded-md border border-border/70 bg-muted/20 p-3 text-sm text-muted-foreground">No entries recorded.</div>
                    ) : (
                      <div className="space-y-2">
                        {entries.slice(-10).map((entry) => (
                          <div key={entry.id} className="rounded-md border border-border/70 bg-muted/10 p-3">
                            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span className="rounded bg-muted px-1.5 py-0.5">{entry.type}</span>
                              <span>{formatTimestamp(entry.createdAt)}</span>
                            </div>
                            <div
                              className="prose-mirror-display text-sm"
                              dangerouslySetInnerHTML={{ __html: withCodeFirstListMarkers(DOMPurify.sanitize(entry.content, { ALLOW_UNKNOWN_PROTOCOLS: true })) }}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {result && (
                    <div className="space-y-3 rounded-md border border-border bg-card p-3">
                      <div className="text-xs font-semibold uppercase tracking-normal text-muted-foreground">Result</div>
                      <div>
                        <div className="text-xs font-medium uppercase tracking-normal text-muted-foreground">Summary</div>
                        <div className="mt-1 whitespace-pre-wrap text-sm">{result.latestProgress}</div>
                      </div>
                      {result.nextStep && (
                        <div>
                          <div className="text-xs font-medium uppercase tracking-normal text-muted-foreground">Next Step</div>
                          <div className="mt-1 whitespace-pre-wrap text-sm">{result.nextStep}</div>
                        </div>
                      )}
                      {!result.nextStep && result.recommendedNextStep && (
                        <div>
                          <div className="text-xs font-medium uppercase tracking-normal text-muted-foreground">Recommended Next Step</div>
                          <div className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{result.recommendedNextStep}</div>
                        </div>
                      )}
                      {result.llmCallLogId && <div className="font-mono text-xs text-muted-foreground">Log: {result.llmCallLogId}</div>}
                    </div>
                  )}
                  {error && <div className="text-sm text-destructive">{error}</div>}
                </div>
              ) : (
                <div className="text-sm text-muted-foreground">Select a task to inspect.</div>
              )}
            </section>
          </div>
        </DialogBody>
        <DialogFooter>
          <button className="dialog-button-secondary" onClick={() => onOpenChange(false)} disabled={summarizing}>
            Close
          </button>
          <button className="dialog-button-primary" onClick={runSummary} disabled={!selectedTaskId || summarizing}>
            {summarizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />}
            Summarize
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DatabaseSettingsSection({ t, info }: { t: (key: string) => string; info: SettingsInfo | null }) {
  return (
    <SectionPanel icon={<Database className="h-5 w-5 text-muted-foreground" />} title={t('settings.databaseInfo')}>
      {info ? (
        <div className="space-y-2 text-sm">
          <div className="grid gap-1 sm:grid-cols-[140px_minmax(0,1fr)]">
            <span className="text-muted-foreground">{t('settings.dbPath')}</span>
            <span className="break-all font-mono text-xs sm:text-right">{info.dbPath}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t('settings.dbSize')}</span>
            <span>{formatBytes(info.dbSize)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t('settings.lastBackup')}</span>
            <span>{info.lastBackupAt ? formatTimestamp(info.lastBackupAt) : t('settings.never')}</span>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Loading...</p>
      )}
    </SectionPanel>
  )
}

function ImportExportSettingsSection({
  t,
  exporting,
  importing,
  onExport,
  onImport,
}: {
  t: (key: string) => string
  exporting: boolean
  importing: boolean
  onExport: () => void
  onImport: (e: React.ChangeEvent<HTMLInputElement>) => void
}) {
  return (
    <SectionPanel icon={<Upload className="h-5 w-5 text-muted-foreground" />} title="Import / Export">
      <div className="flex flex-wrap gap-3">
        <button onClick={onExport} disabled={exporting} className="dialog-button-primary">
          <Download className="h-4 w-4" />
          {exporting ? t('settings.exporting') : t('settings.export')}
        </button>

        <label className="dialog-button-secondary cursor-pointer">
          <Upload className="h-4 w-4" />
          {importing ? t('settings.importing') : t('settings.import')}
          <input
            type="file"
            accept=".zip,.db"
            onChange={onImport}
            className="hidden"
            disabled={importing}
          />
        </label>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Export creates a complete backup bundle (database and attachments). Import accepts that bundle or a legacy .db file; legacy imports leave existing attachments unchanged.
      </p>
    </SectionPanel>
  )
}

function ClientLogSettingsSection({
  showLog,
  clientLog,
  logLoading,
  setShowLog,
}: {
  showLog: boolean
  clientLog: string
  logLoading: boolean
  setShowLog: (value: boolean | ((current: boolean) => boolean)) => void
}) {
  return (
    <SectionPanel icon={<Terminal className="h-5 w-5 text-muted-foreground" />} title="Client Log">
      <button onClick={() => setShowLog(v => !v)} className="dialog-button-secondary">
        {showLog ? 'Close' : 'View Log'}
      </button>
      {showLog && (
        <textarea
          readOnly
          value={clientLog}
          rows={16}
          className="mt-3 w-full resize-none rounded border bg-background p-2 font-mono text-xs"
          placeholder={logLoading ? 'Loading...' : 'No log available'}
        />
      )}
    </SectionPanel>
  )
}

function VersionSettingsSection({ t, serverVersion }: { t: (key: string) => string; serverVersion: string }) {
  return (
    <SectionPanel icon={<Info className="h-5 w-5 text-muted-foreground" />} title={t('settings.versionInfo')}>
      <div className="space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">{t('settings.uiVersion')}</span>
          <span className="font-mono text-xs">{__CHRONICLE_VERSION__}</span>
        </div>
        {serverVersion && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t('settings.serverVersion')}</span>
            <span className="font-mono text-xs">{serverVersion}</span>
          </div>
        )}
      </div>
    </SectionPanel>
  )
}

export function SettingsPage() {
  const { t, setLocale } = useI18n()
  const [info, setInfo] = useState<SettingsInfo | null>(null)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [dayOffset, setDayOffset] = useState(5)
  const [message, setMessage] = useState<SettingsMessage>(null)
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null)
  const [showConfirmDialog, setShowConfirmDialog] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const [clientLog, setClientLog] = useState('')
  const [logLoading, setLogLoading] = useState(false)
  const [uiLanguage, setUiLanguage] = useState<string>('auto')
  const [serverVersion, setServerVersion] = useState('')
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(isTauriEnv ? 'general.language' : 'general.workday')
  const [llmSettings, setLlmSettings] = useState<LlmSettings>({
    baseUrl: '',
    model: '',
    apiKey: '',
    timeoutMs: 30000,
    meetingExtractionMaxTokens: 4000,
    taskSummaryMaxTokens: 1200,
    taskDailySummaryMaxTokens: 1200,
    dailySummaryMaxTokens: 4000,
    weeklyReportMaxTokens: 6000,
    areaProgressMaxTokens: 4000,
    projectInsightMaxTokens: 4000,
    meetingExtractionPrompt: '',
    defaultMeetingExtractionPrompt: '',
    taskSummaryPrompt: '',
    defaultTaskSummaryPrompt: '',
    taskDailySummaryPrompt: '',
    defaultTaskDailySummaryPrompt: '',
    dailySummaryPrompt: '',
    defaultDailySummaryPrompt: '',
    weeklyReportPrompt: '',
    defaultWeeklyReportPrompt: '',
    areaProgressPrompt: '',
    defaultAreaProgressPrompt: '',
    projectInsightPrompt: '',
    defaultProjectInsightPrompt: '',
  })
  const [llmTokenDrafts, setLlmTokenDrafts] = useState<LlmTokenDrafts>({
    meetingExtractionMaxTokens: '4000',
    taskSummaryMaxTokens: '1200',
    taskDailySummaryMaxTokens: '1200',
    dailySummaryMaxTokens: '4000',
    weeklyReportMaxTokens: '6000',
    areaProgressMaxTokens: '4000',
    projectInsightMaxTokens: '4000',
  })
  const [llmSaving, setLlmSaving] = useState(false)
  const [llmTesting, setLlmTesting] = useState(false)
  const [showPromptTest, setShowPromptTest] = useState(false)
  const [showTaskSummaryPromptTest, setShowTaskSummaryPromptTest] = useState(false)
  const [showDailySummaryPromptTest, setShowDailySummaryPromptTest] = useState(false)
  const [showWeeklyReportPromptTest, setShowWeeklyReportPromptTest] = useState(false)
  const [meetingExtractionLogs, setMeetingExtractionLogs] = useState<LlmCallLogSummary[]>([])
  const [meetingExtractionLogsLoading, setMeetingExtractionLogsLoading] = useState(false)
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null)
  const [taskSummaryLogs, setTaskSummaryLogs] = useState<LlmCallLogSummary[]>([])
  const [taskSummaryLogsLoading, setTaskSummaryLogsLoading] = useState(false)
  const [expandedTaskSummaryLogId, setExpandedTaskSummaryLogId] = useState<string | null>(null)
  const [dailySummaryLogs, setDailySummaryLogs] = useState<LlmCallLogSummary[]>([])
  const [dailySummaryLogsLoading, setDailySummaryLogsLoading] = useState(false)
  const [expandedDailySummaryLogId, setExpandedDailySummaryLogId] = useState<string | null>(null)
  const [weeklyReportLogs, setWeeklyReportLogs] = useState<LlmCallLogSummary[]>([])
  const [weeklyReportLogsLoading, setWeeklyReportLogsLoading] = useState(false)
  const [expandedWeeklyReportLogId, setExpandedWeeklyReportLogId] = useState<string | null>(null)
  const [areaProgressLogs, setAreaProgressLogs] = useState<LlmCallLogSummary[]>([])
  const [areaProgressLogsLoading, setAreaProgressLogsLoading] = useState(false)
  const [expandedAreaProgressLogId, setExpandedAreaProgressLogId] = useState<string | null>(null)
  const [projectInsightLogs, setProjectInsightLogs] = useState<LlmCallLogSummary[]>([])
  const [projectInsightLogsLoading, setProjectInsightLogsLoading] = useState(false)
  const [expandedProjectInsightLogId, setExpandedProjectInsightLogId] = useState<string | null>(null)

  const [autoAfkEnabled, setAutoAfkEnabled] = useState(false)
  const [screenLockEnabled, setScreenLockEnabled] = useState(true)
  const [idleEnabled, setIdleEnabled] = useState(true)
  const [idleTimeoutMinutes, setIdleTimeoutMinutes] = useState(5)

  const settingsGroups = useMemo<SettingsTreeGroup[]>(() => {
    const groups: SettingsTreeGroup[] = [
      {
        id: 'general',
        label: 'General',
        items: [
          ...(isTauriEnv ? [{
            id: 'general.language' as const,
            label: t('settings.language'),
            description: 'Choose the UI language.',
          }] : []),
          {
            id: 'general.workday',
            label: 'Workday',
            description: 'Configure the day boundary used by reports.',
          },
          { id: 'general.bts', label: t('bts.title'), description: t('bts.description') },
          { id: 'general.prs', label: t('pr.title'), description: t('pr.description') },
          { id: 'general.files', label: t('file.title'), description: t('file.description') },
        ],
      },
      {
        id: 'automation',
        label: 'Automation',
        items: isTauriEnv ? [{
          id: 'automation.autoAfk' as const,
          label: t('settings.autoAfkTitle'),
          description: 'Control automatic AFK triggers.',
        }] : [],
      },
      {
        id: 'ai',
        label: 'AI',
        items: [
          {
            id: 'ai.provider',
            label: 'Provider',
            description: 'Configure the shared LLM connection.',
          },
          {
            id: 'ai.meetingExtraction',
            label: 'Meeting Extraction',
            description: 'Edit the prompt, test it, and inspect this scene logs.',
          },
          {
            id: 'ai.taskSummary',
            label: 'Task Summary',
            description: 'Edit the prompt and inspect task summary calls.',
          },
          {
            id: 'ai.dailySummary',
            label: 'Daily Summary',
            description: 'Edit the daily review prompt and inspect summary calls.',
          },
          {
            id: 'ai.weeklyReport',
            label: 'Weekly Report',
            description: 'Edit the weekly report prompt and inspect report calls.',
          },
          {
            id: 'ai.taskDailySummary',
            label: t('settings.taskDailySummary.title'),
            description: t('settings.taskDailySummary.description'),
          },
          {
            id: 'ai.areaProgress',
            label: 'Area Progress Drafting',
            description: 'Configure AI-drafted Area progress and next steps.',
          },
          {
            id: 'ai.periodicReview',
            label: 'Periodic Review',
            description: 'Configure evidence-backed Area and Milestone review drafts.',
          },
        ],
      },
      {
        id: 'data',
        label: 'Data',
        items: [
          {
            id: 'data.database',
            label: 'Database',
            description: 'Inspect the current SQLite database.',
          },
          {
            id: 'data.importExport',
            label: 'Import / Export',
            description: 'Move Chronicle data in or out.',
          },
        ],
      },
      {
        id: 'diagnostics',
        label: 'Diagnostics',
        items: [
          ...(isTauriEnv ? [{
            id: 'diagnostics.clientLog' as const,
            label: 'Client Log',
            description: 'Inspect the desktop client log.',
          }] : []),
          ...(isTauriEnv ? [{
            id: 'diagnostics.version' as const,
            label: 'Version',
            description: 'Check UI and server versions.',
          }] : []),
        ],
      },
    ]
    return groups.filter(group => group.items.length > 0)
  }, [t])

  const activeItem = settingsGroups
    .flatMap(group => group.items)
    .find(item => item.id === activeSection) ?? settingsGroups[0]?.items[0]

  useEffect(() => {
    if (!settingsGroups.some(group => group.items.some(item => item.id === activeSection))) {
      setActiveSection(settingsGroups[0]?.items[0]?.id ?? 'general.workday')
    }
  }, [activeSection, settingsGroups])

  useEffect(() => {
    apiFetch('/api/settings/info')
      .then(r => r.json())
      .then(setInfo)
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!showLog || !isTauriEnv) return
    setLogLoading(true)
    ;(window as any).__TAURI__.core.invoke('get_client_log')
      .then((log: string) => { setClientLog(log); setLogLoading(false) })
      .catch(() => { setClientLog(t('settings.logUnavailable')); setLogLoading(false) })
  }, [showLog, t])

  useEffect(() => {
    if (!isTauriEnv) return
    ;(window as any).__TAURI__.core.invoke('get_auto_afk_config')
      .then((cfg: any) => {
        setAutoAfkEnabled(cfg.enabled)
        setScreenLockEnabled(cfg.screen_lock_enabled)
        setIdleEnabled(cfg.idle_enabled)
        setIdleTimeoutMinutes(Math.round(cfg.idle_timeout_seconds / 60))
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!isTauriEnv) return
    ;(window as any).__TAURI__.core.invoke('get_ui_language')
      .then((lang: string) => setUiLanguage(lang))
      .catch(() => {})
  }, [])

  useEffect(() => {
    apiFetch('/api/version')
      .then(r => r.json())
      .then(data => setServerVersion(data.version))
      .catch(() => {})
  }, [])

  useEffect(() => {
    fetchStartOfDayOffset().then(setDayOffset).catch(() => {})
  }, [])

  useEffect(() => {
    fetchLlmSettings().then((settings) => {
      const displayed = displayLlmSettings(settings)
      setLlmSettings(displayed)
      setLlmTokenDrafts(tokenDraftsFromSettings(displayed))
    }).catch(() => {})
  }, [])

  const updateLlmSettings = (patch: Partial<LlmSettings>) => {
    setLlmSettings((current) => ({ ...current, ...patch }))
  }

  const updateLlmTokenDraft = (key: LlmTokenBudgetKey, value: string) => {
    setLlmTokenDrafts((current) => ({ ...current, [key]: value }))
  }

  const currentSerializedLlmSettings = () => (
    serializeLlmSettings(applyTokenDrafts(llmSettings, llmTokenDrafts))
  )

  const applySavedLlmSettings = (settings: LlmSettings) => {
    const displayed = displayLlmSettings(settings)
    setLlmSettings(displayed)
    setLlmTokenDrafts(tokenDraftsFromSettings(displayed))
  }

  const handleSaveLlmSettings = async () => {
    setLlmSaving(true)
    setMessage(null)
    try {
      const saved = await saveLlmSettings(currentSerializedLlmSettings())
      applySavedLlmSettings(saved)
      setMessage({ type: 'success', text: 'LLM settings saved' })
      setTimeout(() => setMessage(null), 3000)
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.response?.data?.error || err?.message || 'Failed to save LLM settings' })
    } finally {
      setLlmSaving(false)
    }
  }

  const handleTestLlmConnection = async () => {
    setLlmTesting(true)
    setMessage(null)
    try {
      await saveLlmSettings(currentSerializedLlmSettings())
      const result = await testLlmConnection()
      setMessage({ type: 'success', text: `LLM connection OK (${result.latencyMs ?? 0} ms)` })
      setTimeout(() => setMessage(null), 3000)
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.response?.data?.error || err?.message || 'LLM connection failed' })
    } finally {
      setLlmTesting(false)
    }
  }

  const handleTestMeetingExtractionPrompt = async () => {
    try {
      const saved = await saveLlmSettings(currentSerializedLlmSettings())
      applySavedLlmSettings(saved)
      setShowPromptTest(true)
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.response?.data?.error || err?.message || 'Failed to save prompt before test' })
    }
  }

  const handleTestTaskSummaryPrompt = async () => {
    try {
      const saved = await saveLlmSettings(currentSerializedLlmSettings())
      applySavedLlmSettings(saved)
      setShowTaskSummaryPromptTest(true)
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.response?.data?.error || err?.message || 'Failed to save prompt before test' })
    }
  }

  const handleTestDailySummaryPrompt = async () => {
    try {
      const saved = await saveLlmSettings(currentSerializedLlmSettings())
      applySavedLlmSettings(saved)
      setShowDailySummaryPromptTest(true)
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.response?.data?.error || err?.message || 'Failed to save prompt before test' })
    }
  }

  const handleTestWeeklyReportPrompt = async () => {
    try {
      const saved = await saveLlmSettings(currentSerializedLlmSettings())
      applySavedLlmSettings(saved)
      setShowWeeklyReportPromptTest(true)
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.response?.data?.error || err?.message || 'Failed to save prompt before test' })
    }
  }

  const loadMeetingExtractionLogs = async () => {
    setMeetingExtractionLogsLoading(true)
    try {
      const res = await apiFetch('/api/llm-call-logs?feature=meeting_extract&limit=50')
      if (!res.ok) throw new Error('Failed to load LLM logs')
      setMeetingExtractionLogs(await res.json())
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load LLM logs' })
    } finally {
      setMeetingExtractionLogsLoading(false)
    }
  }

  const loadTaskSummaryLogs = async () => {
    setTaskSummaryLogsLoading(true)
    try {
      const res = await apiFetch('/api/llm-call-logs?feature=task_summary&limit=50')
      if (!res.ok) throw new Error('Failed to load LLM logs')
      setTaskSummaryLogs(await res.json())
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load LLM logs' })
    } finally {
      setTaskSummaryLogsLoading(false)
    }
  }

  const loadDailySummaryLogs = async () => {
    setDailySummaryLogsLoading(true)
    try {
      const res = await apiFetch('/api/llm-call-logs?feature=daily_summary&limit=50')
      if (!res.ok) throw new Error('Failed to load LLM logs')
      setDailySummaryLogs(await res.json())
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load LLM logs' })
    } finally {
      setDailySummaryLogsLoading(false)
    }
  }

  const loadWeeklyReportLogs = async () => {
    setWeeklyReportLogsLoading(true)
    try {
      const res = await apiFetch('/api/llm-call-logs?feature=weekly_report&limit=50')
      if (!res.ok) throw new Error('Failed to load LLM logs')
      setWeeklyReportLogs(await res.json())
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load LLM logs' })
    } finally {
      setWeeklyReportLogsLoading(false)
    }
  }

  const loadProjectInsightLogs = async () => {
    setProjectInsightLogsLoading(true)
    try {
      const res = await apiFetch('/api/llm-call-logs?feature=project_insight&limit=50')
      if (!res.ok) throw new Error('Failed to load LLM logs')
      setProjectInsightLogs(await res.json())
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load LLM logs' })
    } finally {
      setProjectInsightLogsLoading(false)
    }
  }

  const loadAreaProgressLogs = async () => {
    setAreaProgressLogsLoading(true)
    try {
      const res = await apiFetch('/api/llm-call-logs?feature=area_progress&limit=50')
      if (!res.ok) throw new Error('Failed to load LLM logs')
      setAreaProgressLogs(await res.json())
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load LLM logs' })
    } finally {
      setAreaProgressLogsLoading(false)
    }
  }

  const handleSaveLanguage = async (lang: string) => {
    setUiLanguage(lang)
    if (lang === 'zh-CN' || lang === 'zh') setLocale('zh-CN')
    else if (lang === 'en') setLocale('en')
    else setLocale(systemLocale())
    if (isTauriEnv) {
      try {
        await (window as any).__TAURI__.core.invoke('set_ui_language', { language: lang })
        setMessage({ type: 'success', text: t('settings.languageSaved') })
        setTimeout(() => setMessage(null), 3000)
      } catch {
        setMessage({ type: 'error', text: 'Failed to save language setting' })
      }
    }
  }

  const handleSaveAutoAfk = async () => {
    try {
      await (window as any).__TAURI__.core.invoke('set_auto_afk_config', {
        config: {
          enabled: autoAfkEnabled,
          screen_lock_enabled: screenLockEnabled,
          idle_enabled: idleEnabled,
          idle_timeout_seconds: idleTimeoutMinutes * 60,
        },
      })
      setMessage({ type: 'success', text: t('settings.autoAfkSaved') })
      setTimeout(() => setMessage(null), 3000)
    } catch {
      setMessage({ type: 'error', text: 'Failed to save Auto-AFK settings' })
    }
  }

  const handleExport = async () => {
    setExporting(true)
    setMessage(null)
    try {
      const res = await apiFetch('/api/settings/export')
      if (!res.ok) throw new Error('Export failed')
      const buffer = await res.arrayBuffer()

      try {
        const filePath = await save({
          title: 'Export Chronicle Backup',
          defaultPath: 'chronicle-backup.zip',
          filters: [{ name: 'Chronicle Backup', extensions: ['zip'] }],
        })
        if (!filePath) { setExporting(false); return }
        await writeFile(filePath, new Uint8Array(buffer))
      } catch {
        const blob = new Blob([buffer], { type: 'application/zip' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = 'chronicle-backup.zip'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
      }

      setMessage({ type: 'success', text: t('settings.exportSuccess') })
    } catch {
      setMessage({ type: 'error', text: t('settings.exportError') })
    } finally {
      setExporting(false)
    }
  }

  const SQLITE_MAGIC = new Uint8Array([0x53, 0x51, 0x4C, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6F, 0x72, 0x6D, 0x61, 0x74, 0x20, 0x33, 0x00])

  function isValidImportFile(file: File): Promise<boolean> {
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = (e) => {
        const arr = new Uint8Array(e.target?.result as ArrayBuffer)
        const isSqlite = arr.length >= 16 && arr.slice(0, 16).every((b, i) => b === SQLITE_MAGIC[i])
        const isZip = arr.length >= 4 && arr[0] === 0x50 && arr[1] === 0x4b && arr[2] === 0x03 && arr[3] === 0x04
        resolve(isSqlite || isZip)
      }
      reader.onerror = () => resolve(false)
      reader.readAsArrayBuffer(file.slice(0, 16))
    })
  }

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''

    const isValid = await isValidImportFile(file)
    if (!isValid) {
      setMessage({ type: 'error', text: t('settings.importInvalidFormat') })
      return
    }

    setPendingImportFile(file)
    setShowConfirmDialog(true)
  }

  const confirmImport = async () => {
    if (!pendingImportFile) return
    setShowConfirmDialog(false)
    setImporting(true)
    setMessage(null)
    try {
      const formData = new FormData()
      formData.set('file', pendingImportFile)
      const res = await apiFetch('/api/settings/import', { method: 'POST', body: formData })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Import failed')
      const infoRes = await apiFetch('/api/settings/info')
      setInfo(await infoRes.json())
      setMessage({ type: 'success', text: t('settings.importSuccess') })
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('settings.importError') })
    } finally {
      setImporting(false)
      setPendingImportFile(null)
    }
  }

  const renderActiveSection = () => {
    switch (activeSection) {
      case 'general.language':
        return isTauriEnv ? (
          <LanguageSettingsSection t={t} uiLanguage={uiLanguage} onSaveLanguage={handleSaveLanguage} />
        ) : null
      case 'general.bts':
        return <BtsSettingsPanel />
      case 'general.prs':
        return <PrSettingsPanel />
      case 'general.files':
        return <FileSettingsPanel />
      case 'general.workday':
        return <WorkdaySettingsSection dayOffset={dayOffset} setDayOffset={setDayOffset} />
      case 'automation.autoAfk':
        return isTauriEnv ? (
          <AutoAfkSettingsSection
            t={t}
            autoAfkEnabled={autoAfkEnabled}
            screenLockEnabled={screenLockEnabled}
            idleEnabled={idleEnabled}
            idleTimeoutMinutes={idleTimeoutMinutes}
            setAutoAfkEnabled={setAutoAfkEnabled}
            setScreenLockEnabled={setScreenLockEnabled}
            setIdleEnabled={setIdleEnabled}
            setIdleTimeoutMinutes={setIdleTimeoutMinutes}
            onSave={handleSaveAutoAfk}
          />
        ) : null
      case 'ai.provider':
        return (
          <LlmProviderSettingsSection
            settings={llmSettings}
            tokenDrafts={llmTokenDrafts}
            saving={llmSaving}
            testing={llmTesting}
            onUpdate={updateLlmSettings}
            onTokenDraftChange={updateLlmTokenDraft}
            onSave={handleSaveLlmSettings}
            onTest={handleTestLlmConnection}
          />
        )
      case 'ai.meetingExtraction':
        return (
          <MeetingExtractionSettingsSection
            settings={llmSettings}
            saving={llmSaving}
            logs={meetingExtractionLogs}
            logsLoading={meetingExtractionLogsLoading}
            expandedLogId={expandedLogId}
            onUpdate={updateLlmSettings}
            onSave={handleSaveLlmSettings}
            onTestPrompt={handleTestMeetingExtractionPrompt}
            onLoadLogs={loadMeetingExtractionLogs}
            onToggleExpandedLog={setExpandedLogId}
          />
        )
      case 'ai.taskSummary':
        return (
          <TaskSummarySettingsSection
            settings={llmSettings}
            saving={llmSaving}
            logs={taskSummaryLogs}
            logsLoading={taskSummaryLogsLoading}
            expandedLogId={expandedTaskSummaryLogId}
            onUpdate={updateLlmSettings}
            onSave={handleSaveLlmSettings}
            onTestPrompt={handleTestTaskSummaryPrompt}
            onLoadLogs={loadTaskSummaryLogs}
            onToggleExpandedLog={setExpandedTaskSummaryLogId}
          />
        )
      case 'ai.dailySummary':
        return (
          <DailySummarySettingsSection
            settings={llmSettings}
            saving={llmSaving}
            logs={dailySummaryLogs}
            logsLoading={dailySummaryLogsLoading}
            expandedLogId={expandedDailySummaryLogId}
            onUpdate={updateLlmSettings}
            onSave={handleSaveLlmSettings}
            onTestPrompt={handleTestDailySummaryPrompt}
            onLoadLogs={loadDailySummaryLogs}
            onToggleExpandedLog={setExpandedDailySummaryLogId}
          />
        )
      case 'ai.weeklyReport':
        return (
          <WeeklyReportSettingsSection
            settings={llmSettings}
            saving={llmSaving}
            logs={weeklyReportLogs}
            logsLoading={weeklyReportLogsLoading}
            expandedLogId={expandedWeeklyReportLogId}
            onUpdate={updateLlmSettings}
            onSave={handleSaveLlmSettings}
            onTestPrompt={handleTestWeeklyReportPrompt}
            onLoadLogs={loadWeeklyReportLogs}
            onToggleExpandedLog={setExpandedWeeklyReportLogId}
          />
        )
      case 'ai.taskDailySummary':
        return <TaskDailySummarySettingsSection settings={llmSettings}
          tokenDraft={llmTokenDrafts.taskDailySummaryMaxTokens}
          onUpdate={updateLlmSettings}
          onTokenChange={value => updateLlmTokenDraft('taskDailySummaryMaxTokens', value)} />
      case 'ai.areaProgress':
        return (
          <AreaProgressSettingsSection
            settings={llmSettings}
            saving={llmSaving}
            logs={areaProgressLogs}
            logsLoading={areaProgressLogsLoading}
            expandedLogId={expandedAreaProgressLogId}
            onUpdate={updateLlmSettings}
            onSave={handleSaveLlmSettings}
            onLoadLogs={loadAreaProgressLogs}
            onToggleExpandedLog={setExpandedAreaProgressLogId}
          />
        )
      case 'ai.periodicReview':
        return (
          <PeriodicReviewSettingsSection
            settings={llmSettings}
            saving={llmSaving}
            logs={projectInsightLogs}
            logsLoading={projectInsightLogsLoading}
            expandedLogId={expandedProjectInsightLogId}
            onUpdate={updateLlmSettings}
            onSave={handleSaveLlmSettings}
            onLoadLogs={loadProjectInsightLogs}
            onToggleExpandedLog={setExpandedProjectInsightLogId}
          />
        )
      case 'data.database':
        return <DatabaseSettingsSection t={t} info={info} />
      case 'data.importExport':
        return (
          <ImportExportSettingsSection
            t={t}
            exporting={exporting}
            importing={importing}
            onExport={handleExport}
            onImport={handleImport}
          />
        )
      case 'diagnostics.clientLog':
        return isTauriEnv ? (
          <ClientLogSettingsSection
            showLog={showLog}
            clientLog={clientLog}
            logLoading={logLoading}
            setShowLog={setShowLog}
          />
        ) : null
      case 'diagnostics.version':
        return isTauriEnv ? <VersionSettingsSection t={t} serverVersion={serverVersion} /> : null
      default:
        return null
    }
  }

  return (
    <div className="flex h-screen min-w-0 flex-col overflow-hidden md:flex-row">
      <SettingsTree
        groups={settingsGroups}
        activeSection={activeSection}
        onSelect={setActiveSection}
      />

      <main className="min-w-0 flex-1 overflow-y-auto p-5 md:p-6">
        <div className="mx-auto max-w-4xl space-y-5">
          <header>
            <h1 className="text-2xl font-semibold">{t('settings.title')}</h1>
            {activeItem && (
              <div className="mt-2">
                <div className="text-sm font-medium text-foreground">{activeItem.label}</div>
                <p className="text-sm text-muted-foreground">{activeItem.description}</p>
              </div>
            )}
          </header>

          <SettingsMessageBanner message={message} />
          {renderActiveSection()}
        </div>
      </main>

      <Dialog open={showConfirmDialog} onOpenChange={setShowConfirmDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" />
              <DialogTitle>{t('settings.importWarning')}</DialogTitle>
            </div>
          </DialogHeader>
          <DialogBody className="pt-4">
            <DialogDescription>{t('settings.importWarningDesc')}</DialogDescription>
          </DialogBody>
          <DialogFooter>
            <button onClick={() => setShowConfirmDialog(false)} className="dialog-button-secondary">
              {t('common.cancel')}
            </button>
            <button onClick={confirmImport} className="dialog-button-danger">
              {t('settings.importConfirm')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <MeetingExtractionDialog
        open={showPromptTest}
        mode="test"
        onOpenChange={setShowPromptTest}
      />
      <TaskSummaryPromptTestDialog
        open={showTaskSummaryPromptTest}
        onOpenChange={setShowTaskSummaryPromptTest}
      />
      <DailySummaryPromptTestDialog
        open={showDailySummaryPromptTest}
        onOpenChange={setShowDailySummaryPromptTest}
      />
      <WeeklyReportPromptTestDialog
        open={showWeeklyReportPromptTest}
        onOpenChange={setShowWeeklyReportPromptTest}
      />
    </div>
  )
}
