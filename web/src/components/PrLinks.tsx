import { GitPullRequest } from 'lucide-react'
import { DEFAULT_PR_PATTERN, PR_KEY, prLabel, readPrPattern, validatePr } from '@/lib/prs'
import { PatternLinks, PatternLinksFromSources, PatternSettingsPanel } from '@/components/PatternLinks'
import type { TaskEntry } from '@/types'

const kind = {
  storageKey: PR_KEY,
  defaultPattern: DEFAULT_PR_PATTERN,
  readPattern: readPrPattern,
  validate: validatePr,
  prefix: 'pr',
  button: 'PR',
  icon: <GitPullRequest size={18} />,
  sample: 'https://github.com/example/repo/pull/42, https://github.com/example/repo/pull/43',
  patternTestId: 'pr-pattern',
  saveTestId: 'pr-save',
  buttonTestId: 'task-pr-button',
  menuTestId: 'task-pr-menu',
  labelForUrl: prLabel,
}

export function PrSettingsPanel() {
  return <PatternSettingsPanel kind={kind} />
}

export function PrLinks({ taskId, entries, pinned }: { taskId: string; entries: TaskEntry[]; pinned: TaskEntry | null }) {
  return <PatternLinks kind={kind} taskId={taskId} entries={entries} pinned={pinned} />
}

export function PrFocusLinks({ sources }: { sources: string[] }) {
  return (
    <PatternLinksFromSources
      kind={kind}
      sources={sources}
      buttonTestId="focus-pr-button"
      menuTestId="focus-pr-menu"
      buttonClassName="flex h-10 shrink-0 items-center gap-1 rounded-lg border border-border px-2 text-xs font-medium hover:bg-muted disabled:opacity-30"
    />
  )
}
