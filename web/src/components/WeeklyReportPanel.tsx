import { useCallback, useEffect, useMemo, useState } from 'react'
import { format } from 'date-fns'
import { Copy, RefreshCw } from 'lucide-react'
import { fetchBackgroundTask, fetchWeeklyReport, generateWeeklyReportInBackground } from '@/services/api'
import { readBtsPattern } from '@/lib/bts'
import { readPrPattern } from '@/lib/prs'
import { useBackgroundTaskStore, weeklyReportSourceKey } from '@/stores/backgroundTaskStore'
import type { WeeklyReportView } from '@/types'
import { useI18n } from '@/i18n/context'

function formatRange(start: number, end: number): string {
  return `${format(start, 'yyyy-MM-dd HH:mm')} ~ ${format(end, 'yyyy-MM-dd HH:mm')}`
}

export function weekStartKey(date: Date): string {
  const monday = new Date(date)
  monday.setHours(0, 0, 0, 0)
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  return format(monday, 'yyyy-MM-dd')
}

export function WeeklyReportPanel({ selectedDate }: { selectedDate: Date }) {
  const { t } = useI18n()
  const weekStart = useMemo(() => weekStartKey(selectedDate), [selectedDate])
  const [view, setView] = useState<WeeklyReportView | null>(null)
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [confirm, setConfirm] = useState<null | { refresh: boolean }>(null)
  const backgroundTasks = useBackgroundTaskStore((state) => state.tasks)
  const loadBackgroundTasks = useBackgroundTaskStore((state) => state.loadTasks)
  const sourceKey = weeklyReportSourceKey(weekStart)
  const runningTask = backgroundTasks.find((task) => task.type === 'weekly_report' && task.sourceKey === sourceKey && task.status === 'running')
  const finishedTask = backgroundTasks.find((task) => task.type === 'weekly_report' && task.sourceKey === sourceKey && task.status !== 'running')

  const patterns = useCallback(() => ({
    btsPattern: readBtsPattern(),
    prPattern: readPrPattern(),
  }), [])

  const loadView = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const next = await fetchWeeklyReport(weekStart, patterns())
      setView(next)
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || t('report.weeklyLoadFailed'))
    } finally {
      setLoading(false)
    }
  }, [patterns, t, weekStart])

  useEffect(() => {
    void loadView()
  }, [loadView])

  useEffect(() => {
    if (finishedTask?.status === 'error' && !runningTask && !generating) {
      setError(finishedTask.error || t('report.weeklyGenerateFailed'))
    }
  }, [finishedTask, generating, runningTask, t])

  const startGenerate = async (refresh: boolean) => {
    setConfirm(null)
    setGenerating(true)
    setError('')
    try {
      const started = await generateWeeklyReportInBackground({ weekStart, refresh, ...patterns() })
      await loadBackgroundTasks()
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const current = await fetchBackgroundTask(started.id)
        if (current.status === 'success') {
          await loadView()
          return
        }
        if (current.status === 'error') {
          throw new Error(current.error || t('report.weeklyGenerateFailed'))
        }
        await new Promise((resolve) => window.setTimeout(resolve, 200))
      }
      throw new Error(t('report.weeklyGenerateFailed'))
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || t('report.weeklyGenerateFailed'))
    } finally {
      setGenerating(false)
    }
  }

  const copyReport = async () => {
    if (!view?.snapshot?.reportMarkdown) return
    await navigator.clipboard.writeText(view.snapshot.reportMarkdown)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  const snapshot = view?.snapshot ?? null
  const busy = generating || Boolean(runningTask)

  return (
    <section className="max-h-[42vh] shrink-0 overflow-y-auto rounded-lg border" data-testid="weekly-report-panel">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <h2 className="text-sm font-medium">{t('report.weeklyTitle')}</h2>
        {view && (
          <span className="text-xs text-muted-foreground" data-testid="weekly-report-range">
            {formatRange(view.rangeStart, view.rangeEnd)}
          </span>
        )}
        {snapshot?.fingerprintStatus === 'stale' && (
          <span className="text-xs text-amber-600">{t('report.weeklyStale')}</span>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {!snapshot && (
            <button
              className="dialog-button-primary"
              data-testid="weekly-report-generate"
              disabled={busy || loading}
              onClick={() => setConfirm({ refresh: false })}
            >
              {busy ? t('report.weeklyGenerating') : t('report.weeklyGenerate')}
            </button>
          )}
          {snapshot && (
            <>
              <button className="dialog-button-secondary" data-testid="weekly-report-copy" onClick={() => void copyReport()}>
                <Copy className="h-4 w-4" />
                {copied ? t('report.weeklyCopied') : t('report.weeklyCopy')}
              </button>
              <button
                className="dialog-button-secondary"
                data-testid="weekly-report-regenerate"
                disabled={busy}
                onClick={() => setConfirm({ refresh: true })}
              >
                <RefreshCw className="h-4 w-4" />
                {busy ? t('report.weeklyGenerating') : t('report.weeklyRegenerate')}
              </button>
            </>
          )}
        </div>
      </div>
      <div className="space-y-3 px-4 py-3">
        {loading && <p className="text-sm text-muted-foreground">{t('report.loading')}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!loading && !snapshot && !error && (
          <p className="text-sm text-muted-foreground">{t('report.weeklyEmpty')}</p>
        )}
        {snapshot && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm" data-testid="weekly-report-overview">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">{t('report.weeklyTask')}</th>
                    <th className="py-2 pr-3 font-medium">BTS</th>
                    <th className="py-2 pr-3 font-medium">PR</th>
                    <th className="py-2 font-medium">{t('report.weeklySummary')}</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.overview.length === 0 ? (
                    <tr>
                      <td className="py-2 text-muted-foreground" colSpan={4}>{t('report.weeklyNoTasks')}</td>
                    </tr>
                  ) : snapshot.overview.map((row) => (
                    <tr key={row.taskId} className="border-b align-top">
                      <td className="py-2 pr-3">
                        <div className="font-medium">{row.title}</div>
                        <div className="font-mono text-xs text-muted-foreground">{row.taskId}</div>
                      </td>
                      <td className="py-2 pr-3 text-xs">{row.bts.length > 0 ? row.bts.join(', ') : '—'}</td>
                      <td className="py-2 pr-3 text-xs">{row.prs.length > 0 ? row.prs.join(', ') : '—'}</td>
                      <td className="py-2">{row.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <pre className="whitespace-pre-wrap rounded-md bg-muted/40 p-3 text-sm" data-testid="weekly-report-markdown">
              {snapshot.reportMarkdown}
            </pre>
          </>
        )}
      </div>
      {confirm && view && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" data-testid="weekly-report-confirm">
          <div className="w-full max-w-md rounded-lg border bg-card p-4 shadow-lg">
            <h3 className="text-sm font-semibold">{t('report.weeklyConfirmTitle')}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t('report.weeklyConfirmBody')}</p>
            <p className="mt-2 font-mono text-sm" data-testid="weekly-report-confirm-range">{formatRange(view.rangeStart, view.rangeEnd)}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button className="dialog-button-secondary" onClick={() => setConfirm(null)}>{t('common.cancel')}</button>
              <button
                className="dialog-button-primary"
                data-testid="weekly-report-confirm-generate"
                onClick={() => void startGenerate(confirm.refresh)}
              >
                {confirm.refresh ? t('report.weeklyRegenerate') : t('report.weeklyGenerate')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
