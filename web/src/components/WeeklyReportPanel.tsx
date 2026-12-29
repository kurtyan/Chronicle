import { useCallback, useEffect, useMemo, useState } from 'react'
import { format } from 'date-fns'
import { Bot, Copy, Loader2, RefreshCw } from 'lucide-react'
import { fetchBackgroundTask, fetchWeeklyReport, generateWeeklyReportInBackground } from '@/services/api'
import { readBtsPattern } from '@/lib/bts'
import { readPrPattern } from '@/lib/prs'
import { useBackgroundTaskStore, weeklyReportSourceKey } from '@/stores/backgroundTaskStore'
import type { WeeklyReportView } from '@/types'
import { useI18n } from '@/i18n/context'
import { MarkdownView } from '@/components/MarkdownView'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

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
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<WeeklyReportView | null>(null)
  const [loading, setLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [showSource, setShowSource] = useState(false)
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
    setOpen(false)
    setView(null)
    setConfirm(null)
    setShowSource(false)
    setError('')
  }, [weekStart])

  useEffect(() => {
    if (!open) return
    void loadView()
  }, [loadView, open])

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
  const linkHref = (value: string) => value.replace(/（历史）$/, '')
  const renderLinks = (urls: string[]) => urls.length === 0 ? '—' : urls.map((url, index) => (
    <span key={url}>
      {index > 0 ? ', ' : ''}
      <a className="text-primary underline underline-offset-2 break-all" href={linkHref(url)} target="_blank" rel="noreferrer">{url}</a>
    </span>
  ))

  return (
    <>
      <button
        type="button"
        className="text-xs px-3 py-1.5 rounded border hover:bg-muted"
        data-testid="weekly-report-open"
        onClick={() => {
          setShowSource(false)
          setOpen(true)
        }}
      >
        {busy ? t('report.weeklyGenerating') : t('report.weeklyOpen')}
      </button>
      <Dialog open={open} onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setConfirm(null)
          setError('')
        }
      }}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl" data-testid="weekly-report-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bot className="h-4 w-4" />
              {t('report.weeklyTitle')}
            </DialogTitle>
            {view && (
              <p className="text-xs text-muted-foreground" data-testid="weekly-report-range">
                {formatRange(view.rangeStart, view.rangeEnd)}
              </p>
            )}
            {snapshot?.fingerprintStatus === 'stale' && (
              <p className="text-xs text-amber-600">{t('report.weeklyStale')}</p>
            )}
          </DialogHeader>
          <DialogBody className="min-h-0 flex-1 overflow-y-auto">
            {confirm && view ? (
              <div className="space-y-3" data-testid="weekly-report-confirm">
                <h3 className="text-sm font-semibold">{t('report.weeklyConfirmTitle')}</h3>
                <p className="text-sm text-muted-foreground">{t('report.weeklyConfirmBody')}</p>
                <p className="font-mono text-sm" data-testid="weekly-report-confirm-range">{formatRange(view.rangeStart, view.rangeEnd)}</p>
              </div>
            ) : (
              <>
                {loading && <p className="text-sm text-muted-foreground">{t('report.loading')}</p>}
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                {(busy && !snapshot) && (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('report.weeklyGenerating')}
                  </div>
                )}
                {!loading && !snapshot && !error && !busy && (
                  <p className="text-sm text-muted-foreground">{t('report.weeklyEmpty')}</p>
                )}
                {snapshot && (
                  <div className="space-y-3">
                    <div className="flex justify-end">
                      <button className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted" onClick={() => setShowSource((value) => !value)}>
                        {showSource ? t('report.weeklyShowRendered') : t('report.weeklyShowSource')}
                      </button>
                    </div>
                    {showSource ? (
                      <textarea
                        readOnly
                        data-testid="weekly-report-markdown"
                        value={snapshot.reportMarkdown}
                        className="min-h-[320px] w-full resize-y rounded-md border bg-background p-3 font-mono text-sm leading-6 outline-none focus:ring-1 focus:ring-primary"
                      />
                    ) : (
                      <div data-testid="weekly-report-markdown">
                        <MarkdownView markdown={snapshot.narrativeMarkdown || snapshot.reportMarkdown} className="min-h-[240px] rounded-md border bg-background p-4 text-sm leading-6" />
                      </div>
                    )}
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
                              <td className="py-2 pr-3 text-xs">{renderLinks(row.bts)}</td>
                              <td className="py-2 pr-3 text-xs">{renderLinks(row.prs)}</td>
                              <td className="py-2">{row.summary}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </DialogBody>
          <DialogFooter>
            {confirm ? (
              <>
                <button className="dialog-button-secondary" onClick={() => setConfirm(null)}>{t('common.cancel')}</button>
                <button
                  className="dialog-button-primary"
                  data-testid="weekly-report-confirm-generate"
                  onClick={() => void startGenerate(confirm.refresh)}
                >
                  {confirm.refresh ? t('report.weeklyRegenerate') : t('report.weeklyGenerate')}
                </button>
              </>
            ) : (
              <>
                {snapshot && (
                  <button className="dialog-button-secondary" data-testid="weekly-report-copy" onClick={() => void copyReport()}>
                    <Copy className="h-4 w-4" />
                    {copied ? t('report.weeklyCopied') : t('report.weeklyCopy')}
                  </button>
                )}
                <button className="dialog-button-secondary" onClick={() => setOpen(false)}>
                  {t('report.weeklyClose')}
                </button>
                {!snapshot && (
                  <button
                    className="dialog-button-primary"
                    data-testid="weekly-report-generate"
                    disabled={busy || loading || !view}
                    onClick={() => setConfirm({ refresh: false })}
                  >
                    {busy ? t('report.weeklyGenerating') : t('report.weeklyGenerate')}
                  </button>
                )}
                {snapshot && (
                  <button
                    className="dialog-button-secondary"
                    data-testid="weekly-report-regenerate"
                    disabled={busy}
                    onClick={() => setConfirm({ refresh: true })}
                  >
                    <RefreshCw className="h-4 w-4" />
                    {busy ? t('report.weeklyGenerating') : t('report.weeklyRegenerate')}
                  </button>
                )}
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
