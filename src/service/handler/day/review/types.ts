import type { Tracker } from '#lib/tracking/types.ts'
import type { DayItemAddress } from '../organizingTypes.ts'

export type ReviewKind = 'important' | 'carry' | 'streak' | 'tracking' | 'meeting' | 'check'
export const REVIEW_STEPS = [
  'important',
  'streak',
  'tracking',
  'meeting',
  'carry',
  'reminder',
  'chat',
  'summary',
] as const
export type ReviewStep = (typeof REVIEW_STEPS)[number]
export const reviewSteps = (includeReminders: boolean, hasMostImportant: boolean): ReviewStep[] =>
  REVIEW_STEPS.filter((step) => (step !== 'reminder' || includeReminders) && (step !== 'important' || hasMostImportant))
/** A `carry` item from the Reminders list: reminders are moved to today, where to-dos are copied. */
export const isReminder = (item: ReviewItem) =>
  item.kind === 'carry' && /^reminders$/i.test(item.address?.list.trim() ?? '')
export const reviewItemStep = (item: ReviewItem): ReviewStep =>
  isReminder(item) ? 'reminder' : item.kind === 'check' ? 'meeting' : item.kind
export interface ReviewItem {
  id: string
  kind: ReviewKind
  title: string
  detail?: string
  href?: string
  blocked?: string
  /** An unfinished Most Important can be copied even when its source day is read-only. */
  canCopy?: boolean
  address?: DayItemAddress
  name?: string
  tracker?: Tracker
  meeting?: { title: string; when: string; durationMinutes?: number }
}

/** A recap is `missing` with no file and no run here, `skipped` when the person let the summary go ahead without it. */
export type JobStatus = 'waiting' | 'running' | 'done' | 'error' | 'stopped' | 'skipped' | 'missing'
export interface ReviewJob {
  id: string
  title: string
  status: JobStatus
  message?: string
}

export interface ReviewRecapSource {
  id: string
  title: string
  saved: boolean
}

export interface ReviewRecapJob extends ReviewJob {
  /** An explicit rerun must read the source even when the day already has this recap. */
  force?: boolean
}

/** The automatic start after an idle gap, with the failure reason when it could not finish. */
export interface ReviewStart {
  ymd: string
  /** Monday … Sunday */
  weekday: string
  status: 'running' | 'done' | 'error'
  message?: string
}

export interface ReviewState {
  day: string
  paused: boolean
  step?: ReviewStep
  /** A `copied` to-do stayed on its day; a `moved` reminder left it, as did tasks in reviews saved before copying. */
  answers: Record<string, { item: ReviewItem; result: 'skipped' | 'done' | 'copied' | 'moved'; target?: string }>
  drafts: Record<string, Record<string, string>>
  recaps: ReviewRecapJob[]
  summary: ReviewJob
}

export interface ReviewView extends ReviewState {
  decisionsToConfirm?: number
  step: ReviewStep
  steps: ReviewStep[]
  today: string
  items: ReviewItem[]
  completedMostImportant?: ReviewItem[]
  hasDay: boolean
  summarized: boolean
  summaryHref: string | null
  chats: ReviewChat[]
  /** The automatic start that followed this notebook day. */
  start: ReviewStart | null
}

export interface ReviewChat {
  id: string
  title: string
  started: string
  lastActive: string | null
  saves: boolean
  busy: boolean
}

export interface ReviewPromptStatus {
  pending: string | null
  supported: boolean
  startedDay?: string
}

export interface ReviewRuntime {
  status(): Promise<ReviewPromptStatus>
  acknowledge(day: string): Promise<void>
  startStatus?(day: string): Promise<ReviewStart | null>
  startAgain?(day: string): Promise<void>
  /** When the owner last left a day for the night, seen as the computer went idle; null when Sky never saw it. */
  lastLeft?(): Promise<{ day: string; at: number } | null>
  /** Every installed recap in display order, `saved` when the day has its file; `id` is the app, run as `recap:<id>`. */
  recaps(day: string): Promise<ReviewRecapSource[]>
  /** Runs one recap; a message says why no file came of it. */
  recap(id: string, day: string, options?: { force?: boolean }): Promise<string | void>
  /** The signal is the person's Stop: the run ends before it writes. Pass `force: true` to refresh an existing summary. */
  summarize(day: string, signal: AbortSignal, options?: { force?: boolean }): Promise<void>
}

export interface CatchUpDay {
  ymd: string
  weekday: string
  /** Short date stamp such as `Mon 06-17`. */
  label: string
  summarized: boolean
  recapsReady: number
  recapsTotal: number
}

export interface CatchUpStreakCell {
  ymd: string
  tracked: boolean
  done: boolean
  blocked?: string
}

export interface CatchUpStreakRow {
  name: string
  title: string
  rule: string
  cells: CatchUpStreakCell[]
}

export interface CatchUpTrackerCell {
  ymd: string
  scheduled: boolean
  answered: boolean
  values: Record<string, string>
}

export interface CatchUpTrackerRow {
  name: string
  title: string
  question: string
  revision: string
  columns: Tracker['columns']
  cells: CatchUpTrackerCell[]
}

export interface CatchUpMeeting {
  id: string
  ymd: string
  dayLabel: string
  title: string
  detail?: string
  href?: string
  meeting?: { title: string; when: string; durationMinutes?: number }
}

export type CatchUpCloseStage = 'waiting' | 'recaps' | 'summarizing' | 'done' | 'error' | 'stopped'

export interface CatchUpCloseDayStatus {
  ymd: string
  label: string
  status: CatchUpCloseStage
  message?: string
}

export interface CatchUpCloseStatus {
  running: boolean
  days: CatchUpCloseDayStatus[]
}

export interface CatchUpView {
  enabled: boolean
  today: string
  windowDays: number
  meetingExpireDays: number
  expiredMeetingsCount: number
  days: CatchUpDay[]
  streaks: CatchUpStreakRow[]
  trackers: CatchUpTrackerRow[]
  meetings: CatchUpMeeting[]
  closing: CatchUpCloseStatus | null
}
