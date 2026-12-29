export const DEFAULT_BTS_URL_PATTERN = String.raw`https://bts\.company\.net/[A-Z][A-Z0-9_]*-\d+/?(?:[?#]\S*)?`
export const DEFAULT_PR_URL_PATTERN = String.raw`https://(?:www\.)?github\.com/[^/\s]+/[^/\s]+/pull/\d+(?:/[^\s?#]*)?/?(?:[?#]\S*)?`

export interface WeeklyReportOverviewRow {
  taskId: string
  title: string
  bts: string[]
  prs: string[]
  summary: string
}

export interface WeeklyReportSnapshot {
  weekStart: string
  rangeStart: number
  rangeEnd: number
  reportMarkdown: string
  overview: WeeklyReportOverviewRow[]
  narrativeMarkdown: string
  llmCallLogId: string | null
  updatedAt: number
  fingerprintStatus: 'fresh' | 'stale'
  cached: boolean
}

export interface WeeklyReportView {
  weekStart: string
  rangeStart: number
  rangeEnd: number
  offsetHours: number
  snapshot: WeeklyReportSnapshot | null
}

export interface WeeklyReportGenerateResult extends WeeklyReportSnapshot {}
