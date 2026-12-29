import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Copy, ExternalLink } from 'lucide-react'
import { htmlUrlSources } from '@/lib/urlLinks'
import { useI18n } from '@/i18n/context'
import type { TaskEntry } from '@/types'

type PatternKind = {
  storageKey: string
  defaultPattern: string
  readPattern: () => string
  validate: (pattern: string) => string
  prefix: string
  button: string
  icon: ReactNode
  sample: string
  patternTestId: string
  saveTestId: string
  buttonTestId: string
  menuTestId: string
  labelForUrl: (url: string) => string
}

function usePatternUrls(pattern: string, sources: string[], prefix: string) {
  const [result, setResult] = useState<{ urls: string[]; error?: string }>({ urls: [] })
  useEffect(() => {
    setResult({ urls: [] })
    if (!pattern || !sources.length) return
    const worker = new Worker(new URL('../lib/urlLinks.worker.ts', import.meta.url), { type: 'module' })
    function finish(urls: string[], error?: string) {
      dispose()
      setResult({ urls, error })
    }
    const timer = window.setTimeout(() => finish([], prefix + '.timeout'), 1500)
    function dispose() {
      window.clearTimeout(timer)
      worker.terminate()
    }
    worker.onmessage = event => finish(event.data)
    worker.onerror = () => finish([], prefix + '.invalid')
    worker.postMessage({ pattern, sources })
    return dispose
  }, [pattern, sources, prefix])
  return result
}

export function PatternSettingsPanel({ kind }: { kind: PatternKind }) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(kind.readPattern)
  const [message, setMessage] = useState('')
  const [sample, setSample] = useState(kind.sample)
  const sources = useMemo(() => sample ? [sample] : [], [sample])
  const error = kind.validate(draft)
  const result = usePatternUrls(error ? '' : draft, sources, kind.prefix)
  const invalid = error || result.error
  const field = 'mt-1 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm'
  return (
    <form className="space-y-4 rounded-lg border bg-card p-5 text-sm" onSubmit={event => {
      event.preventDefault()
      if (invalid) return
      try {
        localStorage.setItem(kind.storageKey, draft)
        setMessage(kind.prefix + '.saved')
      } catch { setMessage(kind.prefix + '.failed') }
    }}>
      <h2 className="flex items-center gap-2 text-lg font-semibold">{kind.icon}{t(kind.prefix + '.title')}</h2>
      <label className="block">{t(kind.prefix + '.pattern')}
        <input data-testid={kind.patternTestId} className={field} spellCheck={false} value={draft} placeholder={kind.defaultPattern}
          onChange={e => { setDraft(e.target.value); setMessage('') }} />
      </label>
      <p className="text-xs text-muted-foreground">{t(kind.prefix + '.hint')}</p>
      <label className="block">{t(kind.prefix + '.sample')}
        <input className={field} value={sample} onChange={e => setSample(e.target.value)} />
      </label>
      {invalid ? <p role="alert" className="text-destructive">{t(invalid)}</p> :
        <div className="rounded-md bg-muted p-3 text-sm break-all">{result.urls.join(' · ') || t(kind.prefix + '.none')}</div>}
      <div className="flex items-center gap-3">
        <button type="submit" data-testid={kind.saveTestId} className="dialog-button-primary" disabled={!!invalid}>{t('task.save')}</button>
        <button type="button" className="dialog-button-secondary" onClick={() => { setDraft(kind.defaultPattern); setMessage('') }}>{t(kind.prefix + '.reset')}</button>
        <span role="status">{message && t(message)}</span>
      </div>
    </form>
  )
}

export function PatternLinks({ kind, taskId, entries, pinned }: { kind: PatternKind; taskId: string; entries: TaskEntry[]; pinned: TaskEntry | null }) {
  const sources = useMemo(() => (pinned ? [pinned, ...entries] : entries)
    .filter(entry => entry.taskId === taskId).flatMap(entry => htmlUrlSources(entry.content)), [taskId, entries, pinned])
  return <PatternLinksFromSources kind={kind} sources={sources} />
}

export function PatternLinksFromSources({
  kind,
  sources,
  buttonTestId,
  menuTestId,
  buttonClassName,
}: {
  kind: PatternKind
  sources: string[]
  buttonTestId?: string
  menuTestId?: string
  buttonClassName?: string
}) {
  const { t } = useI18n()
  const [pattern, setPattern] = useState(kind.readPattern)
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const { urls, error } = usePatternUrls(pattern, sources, kind.prefix)
  useEffect(() => {
    const update = (e: StorageEvent) => { if (e.key === kind.storageKey) setPattern(kind.readPattern()) }
    window.addEventListener('storage', update)
    return () => window.removeEventListener('storage', update)
  }, [kind])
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
    <button type="button" data-testid={buttonTestId ?? kind.buttonTestId} aria-haspopup="dialog" aria-expanded={open} disabled={!urls.length}
      title={t(error || (urls.length ? kind.prefix + '.title' : kind.prefix + '.none'))}
      className={buttonClassName ?? 'flex items-center gap-1 rounded p-1 text-xs font-medium hover:bg-muted disabled:opacity-30'}
      onClick={() => { setOpen(!open); setCopied('') }}>
      {kind.button} {error ? '!' : urls.length || ''} {!!urls.length && <ChevronDown size={12} />}
    </button>
    {open && !!urls.length && <div role="dialog" aria-label={t(kind.prefix + '.title')} data-testid={menuTestId ?? kind.menuTestId} className="absolute right-0 top-full z-50 mt-1 w-60 max-h-64 overflow-y-auto rounded-md border bg-popover p-1 shadow-lg">
      {urls.map(url => {
        const id = kind.labelForUrl(url)
        return <div key={url} className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted">
          <a className="flex min-w-0 flex-1 items-center gap-1 text-primary hover:underline" href={url} title={url} target="_blank" rel="noreferrer">
            <span className="truncate font-mono">{id}</span><ExternalLink className="shrink-0" size={12} />
          </a>
          <button type="button" title={t(kind.prefix + '.copy')} className="rounded p-1 hover:bg-background"
            onClick={async () => {
              try { await navigator.clipboard.writeText(url); setCopied(url) }
              catch { window.prompt(t(kind.prefix + '.copy'), url) }
            }}>
            {copied === url ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
      })}
    </div>}
  </div>
}

export function lastPathLabel(url: string) {
  try { return new URL(url).pathname.split('/').filter(Boolean).pop() || url }
  catch { return url }
}
