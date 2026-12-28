import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { FileSearch } from 'lucide-react'
import { DEFAULT_FILE_PATTERN, FILE_KEY, FILE_PATTERN_EVENT, fileReferences, readFilePattern, saveFilePattern, validateFilePattern } from '@/lib/localFiles'
import { useI18n } from '@/i18n/context'

const FilePatternContext = createContext(0)

export function FilePatternProvider({ children }: { children: ReactNode }) {
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const update = () => setRevision(value => value + 1)
    window.addEventListener('storage', update)
    window.addEventListener(FILE_PATTERN_EVENT, update)
    return () => {
      window.removeEventListener('storage', update)
      window.removeEventListener(FILE_PATTERN_EVENT, update)
    }
  }, [])
  return <FilePatternContext.Provider value={revision}>{children}</FilePatternContext.Provider>
}

export function useFilePattern() {
  useContext(FilePatternContext)
  return readFilePattern()
}

export function FileSettingsPanel() {
  const { t } = useI18n()
  const [draft, setDraft] = useState(readFilePattern)
  const [message, setMessage] = useState('')
  const [sample, setSample] = useState('查看/Users/kuyan/IdeaProjects/foo.ts /Users/kuyan/IdeaProjects/bar.ts:12')
  const error = validateFilePattern(draft)
  const paths = error || !draft ? [] : fileReferences(sample, draft).map(ref => ref.path)
  const field = 'mt-1 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm'
  return (
    <form className="space-y-4 rounded-lg border bg-card p-5 text-sm" onSubmit={event => {
      event.preventDefault()
      if (error) return
      try {
        saveFilePattern(draft)
        setMessage('file.saved')
      } catch { setMessage('file.failed') }
    }}>
      <h2 className="flex items-center gap-2 text-lg font-semibold"><FileSearch size={18} />{t('file.title')}</h2>
      <label className="block">{t('file.pattern')}
        <input data-testid="file-pattern" className={field} spellCheck={false} value={draft} placeholder={DEFAULT_FILE_PATTERN}
          onChange={e => { setDraft(e.target.value); setMessage('') }} />
      </label>
      <p className="text-xs text-muted-foreground">{t('file.hint')}</p>
      <label className="block">{t('file.sample')}
        <input className={field} value={sample} onChange={e => setSample(e.target.value)} />
      </label>
      {error ? <p role="alert" className="text-destructive">{t(error)}</p> :
        <div className="rounded-md bg-muted p-3 text-sm break-all">{paths.join(' · ') || t('file.none')}</div>}
      <div className="flex items-center gap-3">
        <button type="submit" data-testid="file-save" className="dialog-button-primary" disabled={!!error}>{t('task.save')}</button>
        <button type="button" className="dialog-button-secondary" onClick={() => { setDraft(DEFAULT_FILE_PATTERN); setMessage('') }}>{t('file.reset')}</button>
        <span role="status">{message && t(message)}</span>
      </div>
    </form>
  )
}

export { FILE_KEY }
