import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { FileText, X } from 'lucide-react'
import { useI18n } from '@/i18n/context'
import { localPath } from '@/lib/localFiles'
import { MarkdownView } from './MarkdownView'

const MAX_BYTES = 5 * 1024 * 1024
const images: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
}
type Preview = { text: string } | { src: string; pdf: boolean } | { message: string }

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

function PreviewContent({ path, close, modal }: { path: string; close: () => void; modal: boolean }) {
  const { t } = useI18n()
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<Preview>({ message: 'board.loading' })
  const name = path.split(/[\\/]/).pop()!
  const extension = name.split('.').pop()!.toLowerCase()
  const picker = useRef<HTMLInputElement>(null)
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
  return (
    <aside aria-label={t('file.preview')} data-file-preview data-testid="local-file-preview"
      className={'flex w-full shrink-0 flex-col border-l bg-background shadow-xl ' + (modal
        ? 'h-full' : 'fixed inset-y-0 right-0 z-[80] max-w-[min(560px,100vw)] xl:static xl:w-[38vw] xl:shadow-none')}>
      <header className="flex items-start gap-3 border-b p-4">
        <FileText size={18} className="mt-1 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold" title={name}>{name}</h2>
          <div className="mt-1 break-all font-mono text-xs text-muted-foreground">{path}</div>
        </div>
        <button type="button" aria-label={t('search.close')} className="rounded p-1 hover:bg-muted" onClick={close}><X size={18} /></button>
      </header>
      <div className="flex-1 overflow-auto p-5 text-sm">
        {'message' in preview ? <div className="space-y-4 text-muted-foreground">
          <p role="status">{t(preview.message)}</p>
          {['file.pickHint', 'file.mismatch', 'file.unavailable'].includes(preview.message) && <>
            <input ref={picker} hidden type="file" onChange={e => { if (e.target.files?.[0]) setFile(e.target.files[0]) }} />
            <button type="button" onClick={() => picker.current?.click()} className="dialog-button-secondary">{t('file.pick')}</button>
          </>}
        </div> : 'src' in preview ? preview.pdf
          ? <iframe className="h-full w-full" sandbox="" title={name} src={preview.src} />
          : <img src={preview.src} alt={name} className="mx-auto max-w-full" onError={() => setPreview({ message: 'file.binary' })} />
        : /^(md|markdown|mdown)$/.test(extension)
          ? <MarkdownView markdown={preview.text} localPreview className="break-words" />
          : <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5">{preview.text}</pre>}
      </div>
    </aside>
  )
}

export function LocalFilePreview() {
  const { pathname } = useLocation()
  const { t } = useI18n()
  const [selection, setSelection] = useState<{ path: string; modal: boolean }>()
  const close = () => setSelection(undefined)
  useEffect(() => { setSelection(undefined) }, [pathname])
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
      setSelection({ path: selected, modal: !!link.closest('[role="dialog"]') })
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
  if (!selection) return null
  const panel = <PreviewContent key={selection.path} {...selection} close={close} />
  if (!selection.modal) return panel

  // Keep Radix's focus trap and pointer handling above the original editor dialog.
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[79] bg-black/20" />
      <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 right-0 z-[80] w-full max-w-[min(560px,100vw)]">
        <Dialog.Title className="sr-only">{t('file.preview')}</Dialog.Title>
        {panel}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
