import { Ticket } from 'lucide-react'
import { BTS_KEY, DEFAULT_BTS_PATTERN, readBtsPattern, validateBts } from '@/lib/bts'
import { PatternLinks, PatternSettingsPanel, lastPathLabel } from '@/components/PatternLinks'
import type { TaskEntry } from '@/types'

const kind = {
  storageKey: BTS_KEY,
  defaultPattern: DEFAULT_BTS_PATTERN,
  readPattern: readBtsPattern,
  validate: validateBts,
  prefix: 'bts',
  button: 'BTS',
  icon: <Ticket size={18} />,
  sample: 'https://bts.company.net/AADE-6613, https://bts.company.net/AADE-6614',
  patternTestId: 'bts-pattern',
  saveTestId: 'bts-save',
  buttonTestId: 'task-bts-button',
  menuTestId: 'task-bts-menu',
  labelForUrl: lastPathLabel,
}

export function BtsSettingsPanel() {
  return <PatternSettingsPanel kind={kind} />
}

export function BtsTickets({ taskId, entries, pinned }: { taskId: string; entries: TaskEntry[]; pinned: TaskEntry | null }) {
  return <PatternLinks kind={kind} taskId={taskId} entries={entries} pinned={pinned} />
}
