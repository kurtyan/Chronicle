import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Copy, ExternalLink, Ticket } from 'lucide-react'
import { BTS_KEY, DEFAULT_BTS_PATTERN, readBtsPattern, ticketSources, validateBts } from '@/lib/bts'
import { useI18n } from '@/i18n/context'
import type { TaskEntry } from '@/types'

function useTickets(pattern: string, sources: string[]) {
  const [result, setResult] = useState<{ urls: string[]; error?: string }>({ urls: [] })
  useEffect(() => {
    setResult({ urls: [] })
    if (!pattern || !sources.length) return
    const worker = new Worker(new URL('../lib/bts.worker.ts', import.meta.url), { type: 'module' })
    function finish(urls: string[], error?: string) {
      dispose()
      setResult({ urls, error })
    }
    const timer = window.setTimeout(() => finish([], 'bts.timeout'), 1500)
    function dispose() {
      window.clearTimeout(timer)
      worker.terminate()
    }
    worker.onmessage = event => finish(event.data)
    worker.onerror = () => finish([], 'bts.invalid')
    worker.postMessage({ pattern, sources })
    return dispose
  }, [pattern, sources])
  return result
}

export function BtsSettingsPanel() {
  const { t } = useI18n()
  const [draft, setDraft] = useState(readBtsPattern)
  const [message, setMessage] = useState('')
  const [sample, setSample] = useState('https://bts.company.net/AADE-6613, https://bts.company.net/AADE-6614')
  const sources = useMemo(() => sample ? [sample] : [], [sample])
  const error = validateBts(draft)
  const result = useTickets(error ? '' : draft, sources)
  const invalid = error || result.error
  const field = 'mt-1 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm'
  return (
    <form className="space-y-4 rounded-lg border bg-card p-5 text-sm" onSubmit={event => {
      event.preventDefault()
      if (invalid) return
      try {
        localStorage.setItem(BTS_KEY, draft)
        setMessage('bts.saved')
      } catch { setMessage('bts.failed') }
    }}>
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Ticket size={18} />{t('bts.title')}</h2>
      <label className="block">{t('bts.pattern')}
        <input data-testid="bts-pattern" className={field} spellCheck={false} value={draft} placeholder={DEFAULT_BTS_PATTERN}
          onChange={e => { setDraft(e.target.value); setMessage('') }} />
      </label>
      <p className="text-xs text-muted-foreground">{t('bts.hint')}</p>
      <label className="block">{t('bts.sample')}
        <input className={field} value={sample} onChange={e => setSample(e.target.value)} />
      </label>
      {invalid ? <p role="alert" className="text-destructive">{t(invalid)}</p> :
        <div className="rounded-md bg-muted p-3 text-sm break-all">{result.urls.join(' · ') || t('bts.none')}</div>}
      <div className="flex items-center gap-3">
        <button type="submit" data-testid="bts-save" className="dialog-button-primary" disabled={!!invalid}>{t('task.save')}</button>
        <button type="button" className="dialog-button-secondary" onClick={() => { setDraft(DEFAULT_BTS_PATTERN); setMessage('') }}>{t('bts.reset')}</button>
        <span role="status">{message && t(message)}</span>
      </div>
    </form>
  )
}

export function BtsTickets({ taskId, entries, pinned }: { taskId: string; entries: TaskEntry[]; pinned: TaskEntry | null }) {
  const { t } = useI18n()
  const [pattern, setPattern] = useState(readBtsPattern)
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const sources = useMemo(() => (pinned ? [pinned, ...entries] : entries)
    .filter(entry => entry.taskId === taskId).flatMap(entry => ticketSources(entry.content)), [taskId, entries, pinned])
  const { urls, error } = useTickets(pattern, sources)
  useEffect(() => {
    const update = (e: StorageEvent) => { if (e.key === BTS_KEY) setPattern(readBtsPattern()) }
    window.addEventListener('storage', update)
    return () => window.removeEventListener('storage', update)
  }, [])
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        ref.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])
  if (!pattern) return null
  return <div className="relative" ref={ref}>
    <button type="button" data-testid="task-bts-button" aria-haspopup="dialog" aria-expanded={open} disabled={!urls.length}
      title={t(error || (urls.length ? 'bts.title' : 'bts.none'))}
      className="flex items-center gap-1 rounded p-1 text-xs font-medium hover:bg-muted disabled:opacity-30"
      onClick={() => { setOpen(!open); setCopied('') }}>
      BTS {error ? '!' : urls.length || ''} {!!urls.length && <ChevronDown size={12} />}
    </button>
    {open && !!urls.length && <div role="dialog" aria-label={t('bts.title')} data-testid="task-bts-menu" className="absolute right-0 top-full z-50 mt-1 w-60 max-h-64 overflow-y-auto rounded-md border bg-popover p-1 shadow-lg">
      {urls.map(url => {
        const id = new URL(url).pathname.split('/').filter(Boolean).pop() || url
        return <div key={url} className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted">
          <a className="flex min-w-0 flex-1 items-center gap-1 text-primary hover:underline" href={url} title={url} target="_blank" rel="noreferrer">
            <span className="truncate font-mono">{id}</span><ExternalLink className="shrink-0" size={12} />
          </a>
          <button type="button" title={t('bts.copy')} className="rounded p-1 hover:bg-background"
            onClick={async () => {
              try { await navigator.clipboard.writeText(url); setCopied(url) }
              catch { window.prompt(t('bts.copy'), url) }
            }}>
            {copied === url ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
      })}
    </div>}
  </div>
}
