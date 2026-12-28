import { useMemo, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { FileText } from 'lucide-react'
import { fileReferences } from '@/lib/localFiles'
import { useFilePattern } from '@/components/FilePattern'

export function LocalFileText({ children }: { children: string }) {
  const pattern = useFilePattern()
  const refs = fileReferences(children, pattern)
  if (!refs.length) return children
  const parts: ReactNode[] = []
  let offset = 0
  for (const { from, to, path } of refs) {
    parts.push(children.slice(offset, from),
      <span key={from} data-local-file={path} role="link" tabIndex={0}>{children.slice(from, to)}</span>)
    offset = to
  }
  return <span data-file-links>{parts}{children.slice(offset)}</span>
}

// Native textareas cannot contain links. Keep the editable value and label intact.
export function FileTextarea({ label, ...props }: ComponentPropsWithoutRef<'textarea'> & { label?: string; value: string }) {
  const pattern = useFilePattern()
  const paths = useMemo(() => [...new Set(fileReferences(props.value, pattern).map(ref => ref.path))], [props.value, pattern])
  const input = <textarea {...props} />
  return <div>
    {label ? <label className="flex flex-col gap-1.5 text-sm"><span className="font-medium">{label}</span>{input}</label> : input}
    {!!paths.length && <div data-file-links className="mt-1 flex max-h-24 min-w-0 flex-wrap gap-1 overflow-auto text-xs font-normal">
      {paths.map(path => <button key={path} type="button" role="link" data-local-file={path}
        onMouseDown={event => event.preventDefault()}
        className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-2 py-1" title={path}>
        <FileText className="shrink-0" size={12} /><span className="truncate">{path}</span>
      </button>)}
    </div>}
  </div>
}
