import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { FileText, X } from 'lucide-react'
import { useI18n } from '@/i18n/context'
import { localPath } from '@/lib/localFiles'
import { fetchFilePreviewContentWidth, setFilePreviewContentWidth } from '@/services/api'
import { MarkdownView } from './MarkdownView'

const MAX_BYTES = 5 * 1024 * 1024
const CONTENT_WIDTH_DEFAULT = 72
const CONTENT_WIDTH_MIN = 36
const CONTENT_WIDTH_MAX = 100
const images: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
}
type Preview = { text: string } | { src: string; pdf: boolean } | { message: string }
type HostRect = { top: number; left: number; width: number; height: number }
type Selection = { path: string; modal: boolean; hostIndex: number }

function clampContentWidth(value: unknown) {
  const width = Math.round(Number(value))
  if (!Number.isFinite(width)) return CONTENT_WIDTH_DEFAULT
  return Math.max(CONTENT_WIDTH_MIN, Math.min(CONTENT_WIDTH_MAX, width))
}

function previewHosts(modal: boolean) {
  if (modal) {
    return [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
      .filter(dialog => !dialog.querySelector('[data-file-preview]'))
  }
  const hosts = [...document.querySelectorAll<HTMLElement>('[data-file-preview-host]')]
  return hosts.length ? hosts : [...document.querySelectorAll<HTMLElement>('main')]
}

function overlayHostForLink(link: Element, modal: boolean) {
  if (modal) return link.closest('[role="dialog"]') as HTMLElement | null
  const host = link.closest('[data-file-preview-host]') as HTMLElement | null
  if (host) return host
  // Focus sits beside the task page. File links there should cover the task page, not the editor.
  if (link.closest('[data-file-preview-from]')) {
    return document.querySelector<HTMLElement>('[data-file-preview-host]')
  }
  return document.querySelector('main')
}

function previewHostIndex(link: Element, modal: boolean) {
  const host = overlayHostForLink(link, modal)
  const index = host ? previewHosts(modal).indexOf(host) : -1
  return index >= 0 ? index : 0
}

function readHostRect(modal: boolean, hostIndex: number): HostRect {
  const hosts = previewHosts(modal)
  const target = hosts[hostIndex] ?? hosts[0] ?? document.querySelector('main')
  const rect = (target ?? document.documentElement).getBoundingClientRect()
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
}

async function readDesktopFile(path: string, signal: AbortSignal) {
  if (path.startsWith('~/')) {
    const { homeDir } = await import('@tauri-apps/api/path')
    path = (await homeDir()).replace(/[\\/]$/, '') + path.slice(1)
  }
  // Tauri's existing asset scope is enforced by the desktop runtime. No HTTP file endpoint.
  const url = (window as any).__TAURI__.core.convertFileSrc(path)
  const response = await fetch(url, { signal, headers: { Range: 'bytes=0-' + MAX_BYTES } })
  if (!response.ok) throw new Error('file.unavailable')
  const total = response.headers.get('content-range')?.split('/')[1] ?? response.headers.get('content-length')
  if (Number(total) > MAX_BYTES) throw new Error('file.large')
  const blob = await response.blob()
  if (Number(total) > blob.size) throw new Error('file.unavailable')
  return blob
}

function PreviewContent({ path, close, contentWidth, onContentWidth }: {
  path: string
  close: () => void
  contentWidth: number
  onContentWidth: (width: number, persist: boolean) => void
}) {
  const { t } = useI18n()
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<Preview>({ message: 'board.loading' })
  const name = path.split(/[\\/]/).pop()!
  const extension = name.split('.').pop()!.toLowerCase()
  const picker = useRef<HTMLInputElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    async function load(): Promise<Preview> {
      if (file && file.name !== name) return { message: 'file.mismatch' }
      if (!file && !(window as any).__TAURI__) return { message: 'file.pickHint' }
      const blob = file || await readDesktopFile(path, controller.signal)
      if (blob.size > MAX_BYTES) return { message: 'file.large' }
      if (controller.signal.aborted) throw new Error()
      const pdf = extension === 'pdf'
      if (pdf || Object.hasOwnProperty.call(images, extension)) {
        url = URL.createObjectURL(blob.slice(0, blob.size, pdf ? 'application/pdf' : images[extension]))
        return { src: url, pdf }
      }
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (bytes.includes(0)) return { message: 'file.binary' }
      try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) } }
      catch { return { message: 'file.binary' } }
    }
    setPreview({ message: 'board.loading' })
    load().then(result => {
      if (!controller.signal.aborted) setPreview(result)
    }).catch(error => {
      if (!controller.signal.aborted) setPreview({ message: error.message === 'file.large' ? 'file.large' : 'file.unavailable' })
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [file, path, name, extension])

  const dragMargin = (side: 'left' | 'right') => (event: ReactPointerEvent<HTMLButtonElement>) => {
    const box = stage.current
    if (!box) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = contentWidth
    const stageWidth = box.getBoundingClientRect().width || 1
    const move = (next: PointerEvent) => {
      const delta = ((next.clientX - startX) / stageWidth) * 100
      onContentWidth(clampContentWidth(side === 'left' ? startWidth - delta * 2 : startWidth + delta * 2), false)
    }
    const stop = (next: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      const delta = ((next.clientX - startX) / stageWidth) * 100
      onContentWidth(clampContentWidth(side === 'left' ? startWidth - delta * 2 : startWidth + delta * 2), true)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
  }

  return (
    <aside aria-label={t('file.preview')} data-file-preview data-testid="local-file-preview"
      className="flex h-full w-full flex-col bg-background shadow-xl">
      <header className="flex items-start gap-3 border-b p-4">
        <FileText size={18} className="mt-1 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold" title={name}>{name}</h2>
          <div className="mt-1 break-all font-mono text-xs text-muted-foreground">{path}</div>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <span>{t('file.contentWidth')}</span>
          <input type="range" min={CONTENT_WIDTH_MIN} max={CONTENT_WIDTH_MAX} value={contentWidth}
            data-testid="local-file-preview-width" aria-label={t('file.contentWidth')}
            className="w-28"
            onChange={e => onContentWidth(clampContentWidth(e.target.value), true)} />
        </label>
        <button type="button" aria-label={t('search.close')} className="rounded p-1 hover:bg-muted" onClick={close}><X size={18} /></button>
      </header>
      <div ref={stage} className="relative flex-1 overflow-auto bg-muted/40">
        <button type="button" aria-label={t('file.contentMargin')} data-testid="local-file-preview-margin-left"
          className="absolute inset-y-0 z-10 w-3 cursor-col-resize bg-transparent hover:bg-primary/10"
          style={{ left: `calc(${(100 - contentWidth) / 2}% - 6px)` }}
          onPointerDown={dragMargin('left')} />
        <button type="button" aria-label={t('file.contentMargin')} data-testid="local-file-preview-margin-right"
          className="absolute inset-y-0 z-10 w-3 cursor-col-resize bg-transparent hover:bg-primary/10"
          style={{ left: `calc(${(100 + contentWidth) / 2}% - 6px)` }}
          onPointerDown={dragMargin('right')} />
        <div data-testid="local-file-preview-content" className="mx-auto min-h-full bg-background p-5 text-sm shadow-sm"
          style={{ width: `${contentWidth}%` }}>
          {'message' in preview ? <div className="space-y-4 text-muted-foreground">
            <p role="status">{t(preview.message)}</p>
            {['file.pickHint', 'file.mismatch', 'file.unavailable'].includes(preview.message) && <>
              <input ref={picker} hidden type="file" onChange={e => { if (e.target.files?.[0]) setFile(e.target.files[0]) }} />
              <button type="button" onClick={() => picker.current?.click()} className="dialog-button-secondary">{t('file.pick')}</button>
            </>}
          </div> : 'src' in preview ? preview.pdf
            ? <iframe className="h-full min-h-[60vh] w-full" sandbox="" title={name} src={preview.src} />
            : <img src={preview.src} alt={name} className="mx-auto max-w-full" onError={() => setPreview({ message: 'file.binary' })} />
          : /^(md|markdown|mdown)$/.test(extension)
            ? <MarkdownView markdown={preview.text} localPreview className="break-words" />
            : <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5">{preview.text}</pre>}
        </div>
      </div>
    </aside>
  )
}

export function LocalFilePreview() {
  const { pathname } = useLocation()
  const { t } = useI18n()
  const [selection, setSelection] = useState<Selection>()
  const [rect, setRect] = useState<HostRect>({ top: 0, left: 0, width: 0, height: 0 })
  const [contentWidth, setContentWidth] = useState(CONTENT_WIDTH_DEFAULT)
  const close = () => setSelection(undefined)
  // Close before the next page paints. A markdown preview left mounted across
  // navigation can otherwise keep mutating the document and freeze the UI.
  useLayoutEffect(() => { setSelection(undefined) }, [pathname])
  useEffect(() => {
    fetchFilePreviewContentWidth().then(width => setContentWidth(clampContentWidth(width))).catch(() => {})
  }, [])
  useLayoutEffect(() => {
    if (!selection) return
    const update = () => {
      const hosts = previewHosts(selection.modal)
      const host = hosts[selection.hostIndex] ?? hosts[0]
      if (!host?.isConnected) {
        setSelection(undefined)
        return
      }
      setRect(prev => {
        const next = readHostRect(selection.modal, selection.hostIndex)
        return prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.height === next.height ? prev : next
      })
    }
    update()
    const observer = new ResizeObserver(update)
    previewHosts(selection.modal).forEach(host => observer.observe(host))
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [selection])
  useEffect(() => {
    const activate = (e: MouseEvent | KeyboardEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('[data-file-links]')) return
      const link = e.target.closest<HTMLElement>('[data-local-file], a[href]')
      if (!link) return
      const href = link.getAttribute('href')
      const value = link.dataset.localFile || (href && /^file:\/\//i.test(href) ? href : '')
      const selected = localPath(value)
      if (!selected) return
      e.preventDefault()
      e.stopPropagation()
      const modal = !!link.closest('[role="dialog"]')
      setSelection({ path: selected, modal, hostIndex: previewHostIndex(link, modal) })
    }
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Enter') activate(e)
      if (selection && e.key === 'Escape' && !document.querySelector('[role="dialog"]')) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('click', activate, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('click', activate, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [selection])
  const changeWidth = (width: number, persist: boolean) => {
    setContentWidth(width)
    if (persist) void setFilePreviewContentWidth(width).catch(() => {})
  }
  if (!selection) return null
  const panel = <PreviewContent key={selection.path} path={selection.path} close={close} contentWidth={contentWidth} onContentWidth={changeWidth} />
  const frame = { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
  if (!selection.modal) return createPortal(
    <div className="fixed z-[80]" style={frame}>{panel}</div>,
    document.body,
  )

  // Keep Radix's focus trap and pointer handling above the original editor dialog.
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed z-[79] bg-black/20" style={frame} />
      <Dialog.Content aria-describedby={undefined} className="fixed z-[80]" style={frame}>
        <Dialog.Title className="sr-only">{t('file.preview')}</Dialog.Title>
        {panel}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
