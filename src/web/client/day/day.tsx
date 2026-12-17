import { ActionIcon, Button, Checkbox, Popover, SegmentedControl, Tooltip, UnstyledButton } from '@mantine/core'
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { documentWorkWhen, workDurationLabel } from '#commands/all/notes/lib/documentInput.ts'
import {
  EXPIRING_SOON_MS,
  formatReminderExpiry,
  reminderExpiryUrgency,
  type ReminderExpiry,
  type ReminderExpiryUrgency,
} from '#lib/nbfs/reminderExpiry.ts'
import type { DayMoon } from '#lib/needsResponse/store.ts'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { dayItemKey, type CommitmentOrder } from '../../../service/handler/day/organizingTypes.ts'
import { comparePlanItems } from '../../../service/handler/day/planningTypes.ts'
import type { DayPriorityStatus } from '../../../service/handler/day/record.ts'
import type { DaySummary } from '../../../service/handler/day/summary.ts'
import type { ViewVersion } from '../../../service/viewVersion.ts'
import { type Kept, KeptToast } from '../attachments/files.tsx'
import { fileHref, resolvePath } from '../explorer/explorer.tsx'
import { DocumentImportNotice } from '../import/documentImport.tsx'
import { type Dragged, DropOverlay, type ImportJob, type MeetingImport, useFileDrop } from '../import/import.tsx'
import { journalHref } from '../journal/journalRoutes.ts'
import { useJournal } from '../journal/useJournal.ts'
import { meetingHref } from '../meetings/meetingPage.tsx'
import { messageHref } from '../messages/messageRoute.ts'
import { FormatIcon } from '../notes/FormatIcon.tsx'
import { NEW_NOTE, noteHref, noteHrefOf } from '../notes/noteRoute.ts'
import { canKeepChanges, waiting, type WaitingChange } from '../offline/waiting.ts'
import { useRail } from '../shell/rail.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { DayStreaks } from '../streaks/streaks.tsx'
import { type ChatCloseNotice, DayChatClose } from './dayChatClose.tsx'
import { DayChatResume } from './dayChatResume.tsx'
import { chatState, chatTurnCount, type DayChatRow, dayChatRows } from './dayChats.ts'
import { DayItemEditing, InlineItemEditor, ItemDetailsIcon, useItemEditing } from './dayItemEditing.tsx'
import { DayItemHelp, ItemHelpButton } from './dayItemHelp.tsx'
import { itemDocLinked } from './dayItemLinks.ts'
import { DayItemNotes, itemNotes } from './dayItemNotes.tsx'
import { ItemText } from './dayItemText.tsx'
import { DayMostImportant } from './dayMostImportant.tsx'
import {
  DayItemGrip,
  DayOrganizeButton,
  DayOrganizingBar,
  DayOrganizingContext,
  DayOrganizingFeedback,
  DayOrganizingHint,
  useDayOrganizing,
  useItemOrganizing,
} from './dayOrganizing.tsx'
import { useDayPlanning } from './dayPlanning.tsx'
import { DayRail } from './dayRail.tsx'
import { NextDayBlock, NightStartLine, StartButton, useStartDay } from './dayStart.tsx'
import { DaySummaryView } from './daySummary.tsx'
import { DayTracking } from './dayTracking.tsx'
import { NeedsResponseCard } from './NeedsResponseCard.tsx'
import { OutOfReachLine } from './OutOfReachLine.tsx'
import { organizeGroup, priorityItems } from './priorityItems.ts'
import { PriorityStatus } from './PriorityStatus.tsx'
import { ReminderExpiryNotice } from './ReminderExpiryNotice.tsx'
import { SavedChangesProblem } from './SavedChangesProblem.tsx'
import { revealOpacity, useSwipeToDelete } from './swipe.ts'
import { useDayPriority } from './useDayPriority.ts'
import { type ReminderExpiryActions, useReminderExpiryActions } from './useReminderExpiryActions.ts'
import { type AwayActions, awayActions, type TakeBack } from './waitingDay.ts'
import { WaitingProblems } from './WaitingProblems.tsx'

/**
 * The day is the page. Its column is what needs to get done — with
 * checkboxes that write back to the day file — then the day's record, the
 * conversations listed in its record. A checked
 * to-do stays available under Completed; a checked reminder leaves; an item
 * can also be taken off the day through Delete or a swipe on the
 * phone. Undo holds the door for eight seconds whichever way a row left.
 */

// -----------------------------------------------------------------------------
// What the service knows about the day
// -----------------------------------------------------------------------------

export interface DayRef {
  ymd: string
  label: string
  meta: string
  dayRelativePath: string | null
}

/** The day waiting to be started, once the clock has moved past the notebook's day. */
export interface DayDue {
  ymd: string
  /** Monday … Sunday */
  weekday: string
  /** `Friday, September 27, 2030` */
  dateLabel: string
  /** Before 04:00 on the new date: a late night, so the page only whispers */
  night: boolean
}

export interface DayData {
  version?: ViewVersion
  today: DayRef
  planningToday?: string
  /** The day waiting to be started; null while the clock and the calendar agree */
  due: DayDue | null
  /** The day on the page — today unless a past day was asked for */
  day: DayRef & { dateLabel: string }
  days: DayRef[]
  section: null
  chats: Array<{
    started?: string
    path: string
    time: string
    summary: string
    exchanges: number
    /** The chat this one branched from, and the turn it left after; null for one that began on its own */
    parent: { chat: string; turn: number } | null
  }>
  record: DayRecord
  summary?: DaySummary | null
  /** Present on a summarized day when everyone who wrote got an answer */
  moon?: DayMoon
  /** The calendar day before the planning day, which today's page offers for review; null without a day file */
  yesterday?: { ymd: string; reviewed: boolean } | null
  allowSummarizedEdits?: boolean
  canRefreshSummary?: boolean
  catchUp?: { days: string[] } | null
  /** The notebook clock when the Mac gave this day, `YYYY-MM-DD HH:MM`; absent before any day was started */
  asOf?: string
  /**
   * Set on this device while the Mac is out of reach: the day is as last saved, not as it is now.
   * Such a day is shown read-only (web/docs, Opening without the Mac).
   */
  saved?: boolean
}

/** One bullet from the day file: a plan, a promise, or a thing done. */
export interface DayItem {
  text: string
  done: boolean
  category: string | null
  time: string | null
  priority?: number
  priorityManual?: boolean
  minutes?: number
  link: { title: string; path: string } | null
  /** The exact list heading the item lives under — the write-back address */
  list: string
  /** The item exactly as stored — the write-back address */
  raw: string
  occurrence?: number
  revision?: string
  workstream?: { id: string; activityId: string; kind: string; error?: string }
  expiry?: ReminderExpiry
  /** Set on this device: the change, still waiting for the Mac, that this row shows (offline/waiting.ts) */
  waiting?: string
  /** Set on this device: the row itself is waiting, and is not on the Mac yet */
  added?: boolean
}

export interface DayDocRow {
  title: string
  path: string
  when: string | null
  summary: string | null
}

export interface DayRecord {
  /** `HH:MM` the day started; null for a day that never did */
  started: string | null
  summarized: boolean
  manualOrder?: string[]
  commitmentsOrder?: CommitmentOrder
  todoOrderRevision?: string
  reminderOrderRevision?: string
  todoPriority?: DayPriorityStatus
  reminderPriority?: DayPriorityStatus
  reminderExpireDays?: number
  mostImportant: DayItem[]
  commitments: DayItem[]
  todos: DayItem[]
  reminders: DayItem[]
  done: DayItem[]
  meetings: Array<DayDocRow & { who: string | null; inline?: boolean; minutes?: number }>
  events: Array<DayDocRow & { who: string | null; where: string | null }>
  videos: Array<DayDocRow & { from: string | null; to: string | null; medium: string | null }>
  messages: {
    involved: Array<DayDocRow & { from: string | null; to: string | null; medium: string | null }>
    archive: Array<DayDocRow & { from: string | null; to: string | null; medium: string | null }>
  }
  notes: DayDocRow[]
  journals: DayDocRow[]
  skipped: number
}

export type ThreadState = 'new' | 'reading' | 'thinking' | 'streaming' | 'waiting' | 'done' | 'failed' | 'saving'

export interface ThreadSummary {
  id: string
  title: string | null
  state: ThreadState
  line: string | null
  when: string | null
  /** The day the thread started, `YYYY-MM-DD` */
  day: string
  activity?: Record<string, { when: string; turns: number }>
  turns: number
  busy: boolean
  /** False for a thread that will not be kept */
  saves?: boolean
  /** The chat this thread branched from, with the live thread it left when there is one */
  parent: { chat: string; turn: number; id: string | null; title: string | null } | null
  /** Messages at the head of the thread that are its parent's */
  inherited: number
  /** The saved chat this thread continues; null for one with no file yet */
  saved: string | null
}

const THREADS_CHANGED = 'sky:threads-changed'

/** Ask mounted live-thread lists to re-read `/chat` immediately after a send, approval, or close. */
export function threadsChanged() {
  window.dispatchEvent(new Event(THREADS_CHANGED))
}

/** The live threads, re-read every few seconds — the list is in memory on the service, so this is cheap. */
export function useThreads(): ThreadSummary[] {
  const [threads, setThreads] = useState<ThreadSummary[]>([])
  useEffect(() => {
    let alive = true
    const read = () =>
      fetch('/chat')
        .then((r) => (r.ok ? r.json() : { threads: [] }))
        .then((body) => alive && setThreads((body as { threads: ThreadSummary[] }).threads))
        .catch(() => {})
    void read()
    window.addEventListener(THREADS_CHANGED, read)
    const timer = setInterval(read, 2500)
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener(THREADS_CHANGED, read)
    }
  }, [])
  return threads
}

// -----------------------------------------------------------------------------
// Checking things off
// -----------------------------------------------------------------------------

/** How long Undo holds the door. */
const UNDO_MS = 8000
/** Sorts untimed items after every timed one. */
const NO_TIME = 100000

/** Each repeated row keeps its own render and pending-action state. */
function itemKey(item: DayItem): string {
  if (item.workstream) return `${item.workstream.id}:${item.workstream.activityId}`
  return dayItemKey(item)
}

function minutesOf(time: string | null): number | null {
  const parts = /^(\d{1,2}):(\d{2})$/.exec(time ?? '')
  return parts ? Number(parts[1]) * 60 + Number(parts[2]) : null
}

/** `09:30` reads as `9:30`; ranges keep both ends readable. */
export function clock(when: string): string {
  return when.replace(/\b0(\d:\d\d)/g, '$1')
}

function noteDuration(day: string, when: string | null): string | null {
  if (!when) return null
  try {
    return workDurationLabel(documentWorkWhen(`${day} ${when}`).durationMinutes)
  } catch {
    return null
  }
}

const MESSAGE_SOURCES = new Map(
  ['Email', 'Slack', 'iMessage', 'WhatsApp', 'Signal', 'Telegram', 'SMS', 'Discord', 'Teams'].map((label) => [
    label.toLowerCase(),
    label,
  ]),
)

/** Frontmatter says `slack`; the page says `Slack`. */
function mediumLabel(medium: string | null): string | null {
  const name = medium?.trim()
  if (!name) return null
  if (name.toLowerCase() === 'imessage audio') return 'iMessage Audio'
  return MESSAGE_SOURCES.get(name.toLowerCase()) ?? name.charAt(0).toUpperCase() + name.slice(1)
}

function messageSource(medium: string | null): string {
  const source = medium?.trim().toLowerCase() || 'unknown'
  return source === 'imessage audio' ? 'imessage' : source
}

function currentMinutes(): number {
  return minutesOf(new PlainDateTime().time) ?? 0
}

/* Checking stays visible; only deletion collapses a row. */
type ItemPhase = 'struck' | 'reopened' | 'removed'

function itemDone(item: DayItem, phases: Record<string, ItemPhase>): boolean {
  const phase = phases[itemKey(item)]
  return phase === 'struck' || (phase !== 'reopened' && item.done)
}

/** The action offered by Undo: checked off, a reminder cleared, or deleted. */
type Leaving = 'done' | 'cleared' | 'deleted'

const UNDO_WORDS: Record<Leaving, string> = { done: 'Done', cleared: 'Reminder cleared', deleted: 'Deleted' }

interface UndoState {
  key: string
  list: string
  raw: string
  text: string
  how: Leaving
  /** Where a deleted item stood in its list — the address Undo puts it back at */
  at: number | null
  id?: string
  /** Takes back a change kept on this device while the Mac is out of reach */
  back?: TakeBack
}

interface CheckOff {
  readOnly: boolean
  /** A box can be ticked: on a day that can be edited, and on a saved one whose ticks are kept for the Mac */
  tickable: boolean
  phases: Record<string, ItemPhase>
  undo: UndoState | null
  check: (item: DayItem) => void
  /** Take an item off the day — the row's ×, or the phone's swipe */
  remove: (item: DayItem) => void
  revert: () => void
  dismissUndo: () => void
}

/**
 * Task checkboxes strike locally, stay in their lists, and can be unchecked
 * there or through Undo. Completing a reminder uses deletion: the row
 * collapses, the line leaves the file, and Undo puts it back where it was.
 *
 * With the Mac out of reach (`away`) the rows stay read-only, but a tick is kept on this device,
 * shown at once, and sent when the Mac answers. Undo takes the kept change back.
 */
function useCheckOff(
  ymd: string,
  applyView: (view: DayData) => void,
  readOnly: boolean,
  away: AwayActions | null,
): CheckOff {
  const [phases, setPhases] = useState<Record<string, ItemPhase>>({})
  const [undo, setUndo] = useState<UndoState | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setPhases({})
    setUndo(null)
    if (undoTimer.current) clearTimeout(undoTimer.current)
    return () => {
      if (undoTimer.current) clearTimeout(undoTimer.current)
    }
  }, [ymd, readOnly, away])

  const dropPhase = (key: string) =>
    setPhases((p) => {
      if (!(key in p)) return p
      const next = { ...p }
      delete next[key]
      return next
    })

  /** A write to the item routes; null when it did not land. */
  const send = async <T,>(route: string, body: unknown): Promise<T | null> => {
    if (readOnly) return null
    try {
      const response = await fetch(`/day/${ymd}/item${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (response.status === 409) {
        const rejected = (await response.json()) as { view?: DayData }
        if (rejected.view) applyView(rejected.view)
        return null
      }
      return response.ok ? ((await response.json()) as T) : null
    } catch {
      return null
    }
  }
  const post = (item: Pick<DayItem, 'list' | 'raw' | 'occurrence' | 'revision'>, done: boolean) =>
    send<DayData & { itemUndo?: string; item?: DayItem }>('', {
      list: item.list,
      raw: item.raw,
      occurrence: item.occurrence,
      revision: item.revision,
      done,
    })

  const hold = (undo: UndoState) => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setUndo(undo)
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS)
  }

  /** With the Mac out of reach a tick is kept on this device, and the row shows it at once. */
  const keep = (item: DayItem) => {
    const key = itemKey(item)
    if (!away || phases[key]) return
    const done = !item.done
    setPhases((p) => ({ ...p, [key]: done ? 'struck' : 'reopened' }))
    // Unticking the row whose Undo is showing is that undo.
    setUndo((held) => {
      if (held && held.key === key) {
        if (undoTimer.current) clearTimeout(undoTimer.current)
        return null
      }
      return held
    })
    void away.tick(item).then((back) => {
      dropPhase(key)
      if (back && done) hold({ key, list: item.list, raw: item.raw, text: item.text, how: 'done', at: null, back })
    })
  }

  const check = (item: DayItem) => {
    if (readOnly && !away) return
    if (/^reminders$/i.test(item.list.trim())) {
      remove(item, 'cleared')
      return
    }
    if (away) {
      keep(item)
      return
    }
    if (item.done) {
      uncheck(item)
      return
    }
    const key = itemKey(item)
    if (phases[key]) return
    setPhases((p) => ({ ...p, [key]: 'struck' }))
    void post(item, true).then((view) => {
      dropPhase(key)
      if (!view) return
      applyView(view)
      hold({
        key: view.item ? itemKey(view.item) : key,
        list: item.list,
        raw: item.raw,
        text: item.text,
        how: 'done',
        at: null,
        id: view.itemUndo,
      })
    })
  }

  const remove = (item: DayItem, how: 'cleared' | 'deleted' = 'deleted') => {
    // Out of reach only a reminder's tick is kept; taking a row off the day waits for the Mac.
    if (readOnly && !(away && how === 'cleared')) return
    const key = itemKey(item)
    if (phases[key]) return
    setPhases((p) => ({ ...p, [key]: 'removed' }))
    // The row finishes collapsing before the view without it lands, so it never blinks out.
    const collapsed = new Promise<void>((done) => window.setTimeout(done, 380))
    if (away) {
      void Promise.all([away.clear(item), collapsed]).then(([back]) => {
        dropPhase(key)
        if (back) hold({ key, list: item.list, raw: item.raw, text: item.text, how, at: null, back })
      })
      return
    }
    const written = send<{ at: number; view: DayData; undo?: string }>('/delete', {
      list: item.list,
      raw: item.raw,
      occurrence: item.occurrence,
      revision: item.revision,
    })
    void Promise.all([written, collapsed]).then(([result]) => {
      if (!result) {
        // The write did not land — the row pops back untouched.
        dropPhase(key)
        return
      }
      applyView(result.view)
      dropPhase(key)
      hold({ key, list: item.list, raw: item.raw, text: item.text, how, at: result.at, id: result.undo })
    })
  }

  const revert = () => {
    if (readOnly && !away) return
    const held = undo
    if (!held) return
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setUndo(null)
    if (held.back) {
      void held
        .back()
        .catch(() => {})
        .then(() => dropPhase(held.key))
      return
    }
    const back = held.id
      ? send<DayData>('/row/undo', { id: held.id })
      : held.at !== null
        ? send<DayData>('/restore', { list: held.list, raw: held.raw, at: held.at })
        : post(held, false)
    void back.then((view) => {
      dropPhase(held.key)
      if (view) applyView(view)
    })
  }

  const uncheck = (item: DayItem) => {
    if (readOnly) return
    const key = itemKey(item)
    if (phases[key]) return
    setPhases((p) => ({ ...p, [key]: 'reopened' }))
    // If this very item's undo pill is up, this IS the undo — take the pill down with it.
    setUndo((held) => {
      if (held && held.key === key) {
        if (undoTimer.current) clearTimeout(undoTimer.current)
        return null
      }
      return held
    })
    void post(item, false).then((view) => {
      dropPhase(key)
      if (view) applyView(view)
    })
  }

  return {
    readOnly,
    tickable: !readOnly || Boolean(away),
    phases,
    undo: readOnly && !away ? null : undo,
    check,
    remove,
    revert,
    dismissUndo: () => setUndo(null),
  }
}

// -----------------------------------------------------------------------------
// Rendering
// -----------------------------------------------------------------------------

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

export function Tick() {
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M2.5 7.5L5.5 10.5L11.5 3.5"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function Cross() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function StaticCheck({ done }: { done: boolean }) {
  return (
    <span className="sky-check-static" role="img" aria-label={done ? 'Complete' : 'Incomplete'}>
      <span className="sky-check-box" data-on={done}>
        {done && <Tick />}
      </span>
    </span>
  )
}

function SummarizedBadge() {
  return (
    <Tooltip
      label="This day has a saved summary. Remove its summary to edit tasks again."
      withArrow
      events={{ hover: true, focus: true, touch: true }}
    >
      <span className="sky-day-summarized" tabIndex={0}>
        Summarized
      </span>
    </Tooltip>
  )
}

function DayFileIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4 1.75h5.25L13 5.5v8.75H4z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M9.25 1.75V5.5H13" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M6.25 8.5h4.5M6.25 11h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

export function Block({
  head,
  mini,
  action,
  children,
  className,
}: {
  head: string
  mini?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div className={className ? `sky-block ${className}` : 'sky-block'}>
      <div className="sky-block-head sky-bhead">
        {head}
        <span className="sky-spacer" />
        {mini && <span className="sky-count">{mini}</span>}
        {action}
      </div>
      <div className="sky-block-pad">{children}</div>
    </div>
  )
}

/** Markdown URLs encode filenames and carry fragments separately from the Explorer file path. */
function itemHref(item: DayItem, at: string): string {
  const link = item.link?.path ?? ''
  if (item.workstream || /^https?:\/\//i.test(link)) return link
  const [, encoded, suffix] = /^([^?#]*)(.*)$/.exec(link)!
  let file = encoded
  try {
    file = decodeURIComponent(encoded)
  } catch {
    /* A literal percent sign is still a valid filename. */
  }
  return fileHref(resolvePath(at, file).replace(/^\/+/, '')) + suffix
}

interface PlanRowExpiryInfo {
  label: string
  urgency: ReminderExpiryUrgency
  keepDays?: number
  busy: boolean
  onKeep: () => void
  onMoveToTodo: () => void
}

/**
 * One plan item: checkbox, its time when the list is timed, the text,
 * Personal when it's the exception, and Details and Delete controls.
 * Plain text edits in place; on the phone a swipe left still bares Delete.
 */
function PlanRow({
  item,
  readOnly,
  tickable,
  phase,
  timed,
  trailingTime = false,
  tone,
  chip,
  soft,
  at,
  expiryInfo,
  onCheck,
  onDelete,
}: {
  item: DayItem
  readOnly: boolean
  /** The box works though the row is read-only: a tick made with the Mac out of reach is kept for it */
  tickable: boolean
  phase: ItemPhase | undefined
  /** Render the time gutter (the card has timed items) */
  timed: boolean
  /** Combined to-dos share a title edge; their optional time follows the body. */
  trailingTime?: boolean
  /** 'next' | 'late' | undefined — today's emphasis on the time */
  tone: 'next' | 'late' | undefined
  /** Show the category in lists that mix personal and professional items. */
  chip: boolean
  /** The lighter reminder voice */
  soft: boolean
  at: string
  expiryInfo?: PlanRowExpiryInfo
  onCheck: (item: DayItem) => void
  onDelete: (item: DayItem) => void
}) {
  const struck = phase === 'struck' || (phase !== 'reopened' && item.done)
  const notes = itemNotes(item.raw)
  const editor = useItemEditing()
  const organize = useItemOrganizing()
  const organizing = organize.active
  const active = Boolean(editor.draft && dayItemKey(editor.draft.item) === dayItemKey(item))
  const inline = active && editor.draft?.mode === 'inline'
  const locked = Boolean(editor.draft) || editor.busy || organize.busy || organizing
  const editable = !readOnly && !phase && !item.workstream && !organizing && !organize.busy
  const late = tone === 'late' && !struck
  const category = chip ? item.category : null
  // A notebook link takes the whole text; web addresses sit beside the words as chips, which stay editable.
  const docLinked = itemDocLinked(item)
  const pointer = useRef<{ x: number; y: number; at: number } | null>(null)
  const swipe = useSwipeToDelete(() => onDelete(item))
  // While a row of this card is lifted: how far this row stands aside, or, for the row itself, where its slot waits.
  const shift = organize.sorting?.shifts.get(dayItemKey(item))
  // A row whose write did not land stands where it was — slid back if it had gone.
  useEffect(() => {
    if (!phase || readOnly || locked) swipe.close()
  }, [phase, readOnly, locked])
  return (
    <div
      className={'sky-prow sky-irow' + (trailingTime ? ' sky-todo-row' : '')}
      data-timed={Boolean(item.time) || undefined}
      data-linked={docLinked || undefined}
      data-workstream={Boolean(item.workstream) || undefined}
      data-phase={phase}
      data-soft={soft || undefined}
      data-editing={inline || undefined}
      data-organize-key={dayItemKey(item)}
      data-organize-list={item.list}
      data-organize-group={organizeGroup(item)}
      data-organizing={organizing || undefined}
      data-selected={(organizing && organize.selected.has(dayItemKey(item))) || undefined}
      data-sort={shift === undefined ? undefined : organize.sorting?.key === dayItemKey(item) ? 'slot' : 'row'}
      style={shift ? { transform: `translateY(${shift}px)` } : undefined}
      ref={swipe.ref}
      onClick={(event) => {
        if (organizing && !(event.target as HTMLElement).closest('button')) {
          event.preventDefault()
          organize.toggle(item)
        }
      }}
    >
      {!readOnly && swipe.offset < 0 && (
        <div className="sky-irow-back" style={{ width: -swipe.offset }}>
          <button
            type="button"
            className="sky-irow-delete"
            style={{ opacity: revealOpacity(swipe.offset) }}
            tabIndex={swipe.open ? 0 : -1}
            onClick={swipe.commit}
          >
            Delete
          </button>
        </div>
      )}
      <div
        className="sky-irow-front"
        data-dragging={(!readOnly && swipe.dragging) || undefined}
        style={!readOnly && swipe.offset ? { transform: `translateX(${swipe.offset}px)` } : undefined}
        onClickCapture={(event) => {
          // A tap on an open row puts it back; nothing under the finger fires.
          if (readOnly || !swipe.open) return
          event.preventDefault()
          event.stopPropagation()
          swipe.close()
        }}
        {...(readOnly || locked ? {} : swipe.handlers)}
      >
        <span className="sky-item-grip-slot">
          {!readOnly && !inline && (
            <DayItemGrip
              item={item}
              disabled={Boolean(phase) || Boolean(editor.draft) || editor.busy || organize.busy}
            />
          )}
        </span>
        {organizing ? (
          <button
            type="button"
            className="sky-check sky-select-item"
            role="checkbox"
            aria-checked={organize.selected.has(dayItemKey(item))}
            aria-label={`Select ${item.text}`}
            disabled={organize.busy || !organize.canMove(item)}
            title={
              item.workstream
                ? 'Schedule this activity from its project'
                : !item.revision
                  ? 'Open the day file to organize this item'
                  : undefined
            }
            onClick={() => organize.toggle(item)}
          >
            <span className="sky-check-box" data-on={organize.selected.has(dayItemKey(item))}>
              {organize.selected.has(dayItemKey(item)) && <Tick />}
            </span>
          </button>
        ) : readOnly && !(tickable && !item.workstream) ? (
          <StaticCheck done={struck} />
        ) : (
          <button
            type="button"
            className="sky-check"
            aria-label={struck ? 'Mark not done' : item.workstream?.kind === 'decision' ? 'Open decision' : 'Mark done'}
            aria-pressed={struck}
            disabled={Boolean(phase) || Boolean(item.workstream?.error) || locked}
            onClick={() => {
              if (
                !struck &&
                item.workstream &&
                ['decision', 'subworkstream'].includes(item.workstream.kind) &&
                item.link
              )
                window.location.assign(item.link.path)
              else onCheck(item)
            }}
          >
            <span className="sky-check-box" data-on={struck}>
              {struck && <Tick />}
            </span>
          </button>
        )}
        {timed && !trailingTime && (
          <span className="sky-when" data-tone={struck ? undefined : tone}>
            {item.time ? clock(item.time) : '—'}
          </span>
        )}
        <div
          className="sky-item-body"
          data-notes={Boolean(notes) || undefined}
          data-expiring={Boolean(expiryInfo && !struck) || undefined}
        >
          <div className="sky-item-title">
            {inline ? (
              <InlineItemEditor />
            ) : (
              <span
                className="sky-ptext"
                data-done={struck}
                role={editable && !item.link ? 'button' : undefined}
                tabIndex={editable && !item.link ? 0 : undefined}
                aria-label={editable && !item.link ? `Edit text: ${item.text}` : undefined}
                onDoubleClick={(event) => {
                  if (editable && !docLinked && !(event.target as HTMLElement).closest('a'))
                    editor.begin(item, 'inline', window.getSelection()?.toString())
                }}
                onKeyDown={(event) => {
                  if (editable && !item.link && (event.key === 'Enter' || event.key === 'F2')) {
                    event.preventDefault()
                    editor.begin(item, 'inline')
                  }
                }}
                onPointerDown={(event) => {
                  pointer.current =
                    event.pointerType === 'touch' ? { x: event.clientX, y: event.clientY, at: performance.now() } : null
                }}
                onPointerCancel={() => {
                  pointer.current = null
                }}
                onPointerUp={(event) => {
                  const start = pointer.current
                  pointer.current = null
                  if (
                    editable &&
                    !docLinked &&
                    !(event.target as HTMLElement).closest('a') &&
                    start &&
                    performance.now() - start.at < 450 &&
                    Math.hypot(event.clientX - start.x, event.clientY - start.y) < 8 &&
                    !window.getSelection()?.toString()
                  )
                    editor.begin(item, 'inline')
                }}
              >
                <ItemText item={item} href={docLinked ? itemHref(item, at) : null} inert={organizing} />
                {item.workstream?.error && <span className="sky-pchip">{item.workstream.error}</span>}
              </span>
            )}
            {!readOnly && !inline && !organizing && (
              <span className="sky-item-actions">
                <ItemHelpButton
                  item={item}
                  href={item.link ? itemHref(item, at) : null}
                  disabled={Boolean(phase) || locked}
                />
                <button
                  type="button"
                  className="sky-item-details"
                  data-item={dayItemKey({ ...item, raw: item.raw.split(/\r?\n/)[0] })}
                  aria-label="Item details"
                  title={item.workstream ? 'Open activity details' : 'Item details'}
                  disabled={Boolean(phase) || editor.busy || (locked && !active)}
                  onClick={() =>
                    item.workstream && item.link
                      ? window.location.assign(item.link.path)
                      : editor.begin(item, 'details')
                  }
                >
                  <ItemDetailsIcon />
                </button>
                <button
                  type="button"
                  className="sky-x"
                  aria-label="Delete"
                  title="Delete"
                  disabled={Boolean(phase) || locked}
                  onClick={() => onDelete(item)}
                >
                  <Cross />
                </button>
              </span>
            )}
          </div>
          {notes && <DayItemNotes source={notes} at={at} />}
          {expiryInfo && !struck && (
            <div className="sky-reminder-expiry-row">
              <span className="sky-reminder-expiry-badge" data-urgency={expiryInfo.urgency}>
                {expiryInfo.label}
              </span>
              {!readOnly && !organizing && !inline && (
                <span className="sky-reminder-expiry-actions">
                  <button
                    type="button"
                    className="sky-reminder-expiry-action"
                    aria-label={`Keep reminder: ${item.text}`}
                    title={
                      expiryInfo.keepDays
                        ? `Keep for another ${expiryInfo.keepDays} ${expiryInfo.keepDays === 1 ? 'day' : 'days'}`
                        : 'Reset expiry clock'
                    }
                    disabled={Boolean(phase) || locked || expiryInfo.busy}
                    onClick={expiryInfo.onKeep}
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    className="sky-reminder-expiry-action"
                    aria-label={`Move to To-dos: ${item.text}`}
                    title="Move to To-dos so this reminder does not expire"
                    disabled={Boolean(phase) || locked || expiryInfo.busy}
                    onClick={expiryInfo.onMoveToTodo}
                  >
                    Move to To-dos
                  </button>
                </span>
              )}
            </div>
          )}
          {organizing && (trailingTime || soft) && !struck && organize.canPromote(item) && (
            <Button
              variant="secondary"
              className="sky-todo-promote"
              disabled={organize.busy}
              onClick={() => organize.moveToTop(item)}
              aria-label={`Move to top: ${item.text}`}
            >
              Move to top
            </Button>
          )}
          {(late || category || item.waiting) && (
            <span className="sky-item-meta">
              {late && <span className="sky-late">overdue</span>}
              {category && <span className="sky-pchip">{category}</span>}
              {item.waiting && (
                <span className="sky-pchip" data-waiting title="Waiting for your Mac">
                  waiting
                </span>
              )}
            </span>
          )}
        </div>
        {trailingTime &&
          item.time &&
          (readOnly || item.workstream || organizing ? (
            <span className="sky-when sky-todo-time" data-tone={struck ? undefined : tone}>
              {clock(item.time)}
            </span>
          ) : (
            <UnstyledButton
              className="sky-when sky-todo-time"
              data-tone={struck ? undefined : tone}
              aria-label={`Edit time: ${item.text}, ${clock(item.time)}`}
              disabled={!editable || locked}
              onClick={() => editor.begin(item, 'details')}
            >
              {clock(item.time)}
            </UnstyledButton>
          ))}
      </div>
    </div>
  )
}

/** Most important retains its own card and ordering. */
function PlanCard({
  head,
  items,
  today,
  checkOff,
  at,
  className,
  action,
  children,
}: {
  head: string
  items: DayItem[]
  today: boolean
  checkOff: CheckOff
  at: string
  className?: string
  action?: ReactNode
  children?: ReactNode
}) {
  const organize = useItemOrganizing()
  if (items.length === 0 && !children) return null
  const timed = items.some((item) => item.time)
  const manual = items.some((item) => organize.manualOrder.includes(item.list))
  const sorted = manual
    ? items
    : [...items].sort((a, b) =>
        comparePlanItems(
          { ...a, done: itemDone(a, checkOff.phases) },
          { ...b, done: itemDone(b, checkOff.phases) },
          timed,
        ),
      )
  const nowMin = today && !checkOff.readOnly ? currentMinutes() : null
  const open = (item: DayItem) => !itemDone(item, checkOff.phases) && !checkOff.phases[itemKey(item)]
  const next =
    nowMin === null
      ? null
      : [...items]
          .sort((a, b) => (minutesOf(a.time) ?? NO_TIME) - (minutesOf(b.time) ?? NO_TIME))
          .find((i) => open(i) && (minutesOf(i.time) ?? -1) >= nowMin)
  const doneCount = sorted.filter((item) => itemDone(item, checkOff.phases)).length
  const mini = `${doneCount} of ${sorted.length} done` + (next?.time ? ` · next at ${clock(next.time)}` : '')
  return (
    <Block
      head={head}
      mini={items.length && head !== 'Most important' ? mini : undefined}
      className={className}
      action={action}
    >
      {sorted.map((item) => {
        const key = itemKey(item)
        const minutes = minutesOf(item.time)
        // every open item due at the next time is "next", so a tie looks the same
        const tone =
          next && open(item) && minutes !== null && minutes === minutesOf(next.time)
            ? ('next' as const)
            : nowMin !== null && minutes !== null && minutes < nowMin && open(item)
              ? ('late' as const)
              : undefined
        return (
          <Fragment key={key}>
            <PlanRow
              item={item}
              readOnly={checkOff.readOnly}
              tickable={checkOff.tickable}
              phase={checkOff.phases[key]}
              timed={timed}
              tone={tone}
              chip
              soft={false}
              at={at}
              onCheck={checkOff.check}
              onDelete={checkOff.remove}
            />
          </Fragment>
        )
      })}
      {children}
    </Block>
  )
}

/** Commitments and to-dos share one view; their source lists remain their write-back addresses. */
function TodoCard({
  items,
  today,
  checkOff,
  at,
  children,
  action,
}: {
  items: DayItem[]
  today: boolean
  checkOff: CheckOff
  at: string
  children?: ReactNode
  action?: ReactNode
}) {
  const organize = useItemOrganizing()
  const [expanded, setExpanded] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const editor = useItemEditing()
  const suggestions = useDayPriority(
    organize.priorityDay,
    'todos',
    organize.active ||
      organize.busy ||
      Boolean(organize.sorting) ||
      Boolean(editor.draft) ||
      editor.busy ||
      Object.keys(checkOff.phases).length > 0,
    organize.applyPriorityView,
  )
  if (items.length === 0 && !children) return null
  const { open, completed } = priorityItems(items, (item) => itemDone(item, checkOff.phases))
  const nowMin = today && !checkOff.readOnly ? currentMinutes() : null
  const next =
    nowMin === null
      ? null
      : [...open]
          .sort((a, b) => (minutesOf(a.time) ?? NO_TIME) - (minutesOf(b.time) ?? NO_TIME))
          .find((item) => !checkOff.phases[itemKey(item)] && (minutesOf(item.time) ?? -1) >= nowMin)
  const renderRow = (item: DayItem) => {
    const key = itemKey(item)
    const minutes = minutesOf(item.time)
    // every open item due at the next time is "next", so a tie looks the same
    const tone =
      next &&
      !itemDone(item, checkOff.phases) &&
      !checkOff.phases[key] &&
      minutes !== null &&
      minutes === minutesOf(next.time)
        ? ('next' as const)
        : nowMin !== null && minutes !== null && minutes < nowMin && !itemDone(item, checkOff.phases)
          ? ('late' as const)
          : undefined
    return (
      <PlanRow
        key={key}
        item={item}
        readOnly={checkOff.readOnly}
        tickable={checkOff.tickable}
        phase={checkOff.phases[key]}
        timed={false}
        trailingTime
        tone={tone}
        chip={false}
        soft={false}
        at={at}
        onCheck={checkOff.check}
        onDelete={checkOff.remove}
      />
    )
  }
  const renderGroups = (rows: DayItem[]) => {
    const categories = [...new Set(['Professional', 'Personal', ...items.map((item) => item.category)])]
    const groups = new Map<string | null, DayItem[]>(categories.map((category) => [category, []]))
    for (const item of rows) {
      groups.get(item.category)!.push(item)
    }
    return [...groups]
      .filter(([, group]) => group.length)
      .map(([category, group]) => (
        <div className="sky-todos-group" key={category ?? ''}>
          {category && (
            <div className="sky-igroup" role="heading" aria-level={3}>
              {category}
            </div>
          )}
          {group.map(renderRow)}
        </div>
      ))
  }
  const showCompleted = expanded || organize.active
  return (
    <Block
      head="To-dos"
      mini={
        items.length
          ? `${open.length > 5 && !showAll && !organize.active ? 'Top 5 · ' : ''}${open.length} left`
          : undefined
      }
      action={
        <>
          {organize.active && organize.hasPriorityOverrides('todos') && (
            <Button variant="secondary" disabled={organize.busy} onClick={() => organize.useSkyOrder('todos')}>
              Use Sky's order
            </Button>
          )}
          {action}
        </>
      }
    >
      <PriorityStatus status={organize.priorityStatus('todos')} suggestions={suggestions} paused={organize.active} />
      <div className="sky-todos-open">{renderGroups(showAll || organize.active ? open : open.slice(0, 5))}</div>
      {open.length > 5 && !organize.active && (
        <UnstyledButton className="sky-todos-disclosure" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          <span aria-hidden="true">{showAll ? '⌄' : '›'}</span>
          {showAll ? 'Show top 5' : `Show ${open.length - 5} more`}
        </UnstyledButton>
      )}
      {completed.length > 0 && (
        <div className="sky-todos-completed">
          <UnstyledButton
            className="sky-todos-disclosure"
            aria-expanded={showCompleted}
            onClick={() => setExpanded(!showCompleted)}
            disabled={organize.active}
          >
            <span aria-hidden="true">{showCompleted ? '⌄' : '›'}</span>
            Completed · {completed.length}
          </UnstyledButton>
          {showCompleted && <div className="sky-todos-completed-list">{renderGroups(completed)}</div>}
        </div>
      )}
      {children}
    </Block>
  )
}

/** Reminders: lighter rows; a checked one leaves and lands nowhere. */
function ReminderCard({
  items,
  expireDays,
  checkOff,
  expiryActions,
  at,
  children,
  action,
}: {
  items: DayItem[]
  expireDays?: number
  checkOff: CheckOff
  expiryActions: ReminderExpiryActions
  at: string
  children?: ReactNode
  action?: ReactNode
}) {
  const organize = useItemOrganizing()
  const editor = useItemEditing()
  const [showAll, setShowAll] = useState(false)
  const capturedAt = useRef(performance.now())
  const [elapsedMs, setElapsedMs] = useState(0)
  const hasExpiry = items.some((item) => !item.done && Boolean(item.expiry))
  useEffect(() => {
    capturedAt.current = performance.now()
    setElapsedMs(0)
  }, [items])
  useEffect(() => {
    if (!hasExpiry) return
    const timer = window.setInterval(() => {
      setElapsedMs(performance.now() - capturedAt.current)
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [hasExpiry])
  const suggestions = useDayPriority(
    organize.priorityDay,
    'reminders',
    organize.active ||
      organize.busy ||
      Boolean(organize.sorting) ||
      Boolean(editor.draft) ||
      editor.busy ||
      Boolean(expiryActions.busyKey) ||
      Object.keys(checkOff.phases).length > 0,
    organize.applyPriorityView,
  )
  const visible = priorityItems(items, () => false).open.filter((i) => !i.done || checkOff.phases[itemKey(i)])
  if (visible.length === 0 && !children && !action) return null
  const open = items.filter((i) => !i.done).length
  const remainingOf = (item: DayItem): number | null => (item.expiry ? item.expiry.remainingMs - elapsedMs : null)
  const isExpiring = (item: DayItem): boolean => {
    if (!item.expiry || item.done) return false
    const left = remainingOf(item)
    return item.expiry.soon || (left !== null && left <= EXPIRING_SOON_MS)
  }
  const expiring = visible
    .filter(isExpiring)
    .sort((a, b) => (remainingOf(a) ?? Number.MAX_SAFE_INTEGER) - (remainingOf(b) ?? Number.MAX_SAFE_INTEGER))
  const regular = visible.filter((item) => !isExpiring(item))
  // Never hide expiring reminders behind the Top 5 fold.
  const limit = Math.max(5, expiring.length)
  const shownRegular = showAll || organize.active ? regular : regular.slice(0, Math.max(0, limit - expiring.length))
  const hiddenCount = regular.length - shownRegular.length
  const renderRow = (item: DayItem) => {
    const key = itemKey(item)
    const left = isExpiring(item) ? remainingOf(item) : null
    const expiryInfo: PlanRowExpiryInfo | undefined =
      left !== null
        ? {
            label: formatReminderExpiry(left),
            urgency: reminderExpiryUrgency(left),
            keepDays: expireDays,
            busy: Boolean(expiryActions.busyKey),
            onKeep: () => expiryActions.keep(item),
            onMoveToTodo: () => expiryActions.moveToTodo(item),
          }
        : undefined
    return (
      <Fragment key={key}>
        <PlanRow
          item={item}
          readOnly={checkOff.readOnly}
          tickable={checkOff.tickable}
          phase={checkOff.phases[key]}
          timed={false}
          tone={undefined}
          chip={false}
          soft
          at={at}
          expiryInfo={expiryInfo}
          onCheck={checkOff.check}
          onDelete={checkOff.remove}
        />
      </Fragment>
    )
  }
  return (
    <Block
      head="Reminders"
      mini={`${open > limit && !showAll && !organize.active ? (limit === 5 ? 'Top 5 · ' : `${limit} shown · `) : ''}${open} left`}
      action={
        <>
          {organize.active && organize.hasPriorityOverrides('reminders') && (
            <Button variant="secondary" disabled={organize.busy} onClick={() => organize.useSkyOrder('reminders')}>
              Use Sky's order
            </Button>
          )}
          {action}
        </>
      }
    >
      <PriorityStatus
        status={organize.priorityStatus('reminders')}
        suggestions={suggestions}
        paused={organize.active}
      />
      {expiring.length > 0 && (
        <ReminderExpiryNotice
          items={expiring.map((item) => ({ text: item.text, remainingMs: remainingOf(item) ?? 0 }))}
        />
      )}
      <div className="sky-reminders-open">
        {expiring.length > 0 ? (
          <>
            <div className="sky-reminders-group" data-group="expiring">
              <div className="sky-igroup sky-igroup-expiring" role="heading" aria-level={3}>
                Expiring soon
              </div>
              {expiring.map(renderRow)}
            </div>
            {shownRegular.length > 0 && (
              <div className="sky-reminders-group" data-group="other">
                <div className="sky-igroup" role="heading" aria-level={3}>
                  Other reminders
                </div>
                {shownRegular.map(renderRow)}
              </div>
            )}
          </>
        ) : (
          shownRegular.map(renderRow)
        )}
      </div>
      {(hiddenCount > 0 || (showAll && regular.length > Math.max(0, limit - expiring.length))) && !organize.active && (
        <UnstyledButton className="sky-todos-disclosure" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          <span aria-hidden="true">{showAll ? '⌄' : '›'}</span>
          {showAll ? (limit === 5 ? 'Show top 5' : 'Show less') : `Show ${hiddenCount} more`}
        </UnstyledButton>
      )}
      {children}
    </Block>
  )
}

/**
 * A card head's link to the recurring manager, in the same style as "View all streaks →".
 * Phones show "Recurring" so the head stays on one line; the link's name stays "Manage recurring".
 */
function RecurringLink({ href, navigate }: { href: string; navigate: (path: string) => void }) {
  return (
    <a
      className="sky-manage-recurring"
      href={href}
      aria-label="Manage recurring"
      onClick={(event) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}
    >
      <span className="sky-manage-recurring-full">Manage recurring</span>
      <span className="sky-manage-recurring-short">Recurring</span>
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 12h15m-5-5 5 5-5 5" />
      </svg>
    </a>
  )
}

/** A filed document with its time in the day's record. */
function DocLine({ when, tag, children }: { when: string | null; tag?: string | null; children: ReactNode }) {
  return (
    <div className="sky-rec-line">
      <span className="sky-dat">{when ? clock(when) : ''}</span>
      <span className="sky-rec-txt">{children}</span>
      {tag && <span className="sky-medium">{tag}</span>}
    </div>
  )
}

function MessageLine({
  message,
  onImport,
}: {
  message: DayRecord['messages']['involved'][number]
  onImport?: (files: File[], conversation: string) => void
}) {
  const canDrop = message.medium === 'iMessage Audio' && Boolean(onImport)
  const drop = useFileDrop(canDrop, (files) => onImport?.(files, message.path))
  return (
    <div
      className="sky-audio-message"
      data-conversation-drop={canDrop || undefined}
      data-dragging={drop.dragging || undefined}
      {...drop.handlers}
    >
      <DocLine when={message.when} tag={mediumLabel(message.medium)}>
        <a className="sky-message-title" href={messageHref(message.path) ?? fileHref(message.path)}>
          {message.title}
        </a>
        {(message.from || message.to) && (
          <span className="sky-rec-sub sky-message-participants">
            {[message.from, message.to].filter(Boolean).join(' → ')}
          </span>
        )}
        {drop.dragging && <span className="sky-audio-drop-hint">Add to this conversation</span>}
      </DocLine>
    </div>
  )
}

/** An open chat's title opens its conversation; a closed chat's opens its document, with Continue chat beside it. */
function ChatsCard({
  rows,
  ymd,
  returnTo,
  onOpenSaved,
}: {
  rows: DayChatRow[]
  ymd: string
  returnTo: string
  onOpenSaved: (path: string) => void
}) {
  if (rows.length === 0) return null
  return (
    <Block head="Chats" mini={count(rows.length, 'chat')}>
      {rows.map((row) => {
        const { target } = row
        return (
          <div
            className="sky-day-chat"
            key={row.key}
            data-depth={row.depth}
            style={{ marginInlineStart: row.depth * 18 }}
          >
            <DocLine when={row.time} tag={chatState(row)}>
              <span className="sky-day-chat-heading">
                <a
                  className="sky-day-chat-open"
                  href={
                    target.kind === 'live'
                      ? `/thread/${encodeURIComponent(target.id)}?returnTo=${encodeURIComponent(returnTo)}`
                      : fileHref(target.path)
                  }
                >
                  {row.title}
                </a>
                {target.kind === 'saved' && <DayChatResume onClick={() => onOpenSaved(target.path)} />}
              </span>
              <span className="sky-day-chat-meta">
                {chatTurnCount(row)}
                {row.started && row.started !== ymd && ` · Started ${row.started}`}
                {row.parent && ` · from turn ${row.parent.turn} of ${row.parent.title}`}
              </span>
            </DocLine>
          </div>
        )
      })}
    </Block>
  )
}

/** Long blocks show a few rows and the rest on request — the day stays scannable. */
function Fold<T>({ rows, render, limit = 6 }: { rows: T[]; render: (row: T, i: number) => ReactNode; limit?: number }) {
  const [open, setOpen] = useState(false)
  const folded = !open && rows.length > limit + 2
  const shown = folded ? rows.slice(0, limit) : rows
  return (
    <>
      {shown.map((row, i) => (
        <Fragment key={i}>{render(row, i)}</Fragment>
      ))}
      {folded && (
        <button type="button" className="sky-more" onClick={() => setOpen(true)}>
          Show all {rows.length}
        </button>
      )}
    </>
  )
}

function MessagesCard({
  messages,
  selectedSources,
  onSourcesChange,
  onImport,
}: {
  messages: DayRecord['messages']['involved']
  selectedSources: string[] | null
  onSourcesChange: (sources: string[] | null) => void
  onImport?: (files: File[], conversation: string) => void
}) {
  const [opened, setOpened] = useState(false)
  const sources = new Map(MESSAGE_SOURCES)
  const counts = new Map<string, number>()
  for (const message of messages) {
    const value = messageSource(message.medium)
    if (!sources.has(value)) sources.set(value, mediumLabel(message.medium) ?? 'Unknown source')
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  for (const source of selectedSources ?? []) {
    if (!sources.has(source)) sources.set(source, source === 'unknown' ? 'Unknown source' : mediumLabel(source)!)
  }
  const selected = new Set(selectedSources ?? sources.keys())
  const all = [...sources.keys()].every((source) => selected.has(source))
  const labels = [...selected].map((source) => sources.get(source)!)
  const filterLabel = all
    ? 'All sources'
    : labels.length === 0
      ? 'Select sources'
      : labels.length <= 2
        ? labels.join(', ')
        : `${labels.length} sources`
  const filtered =
    selectedSources === null ? messages : messages.filter((message) => selected.has(messageSource(message.medium)))
  const toggleSource = (source: string) => {
    const next = new Set(selected)
    if (next.has(source)) next.delete(source)
    else next.add(source)
    onSourcesChange(next.size === sources.size ? null : [...next])
  }
  if (messages.length === 0 && selectedSources === null) return null
  return (
    <Block
      head="Messages"
      className="sky-messages"
      mini={
        selectedSources !== null
          ? `${filtered.length} of ${count(messages.length, 'conversation')}`
          : count(messages.length, 'conversation')
      }
      action={
        <Popover
          opened={opened}
          onChange={setOpened}
          position="bottom-end"
          width={280}
          middlewares={{ size: true }}
          shadow="md"
          trapFocus
          returnFocus
        >
          <Popover.Target>
            <Button
              className="sky-message-filter"
              aria-label={`Filter messages by source: ${filterLabel}`}
              aria-expanded={opened}
              size="sm"
              onClick={() => setOpened((value) => !value)}
              rightSection={
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="m4 6 4 4 4-4"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              }
            >
              {filterLabel}
            </Button>
          </Popover.Target>
          <Popover.Dropdown className="sky-message-source-popover" aria-label="Message sources">
            <Checkbox
              className="sky-message-source-all"
              classNames={{
                body: 'sky-message-source-body',
                labelWrapper: 'sky-message-source-label-wrap',
                label: 'sky-message-source-label',
              }}
              label="All sources"
              checked={all}
              indeterminate={!all && selected.size > 0}
              onChange={() => onSourcesChange(all ? [] : null)}
              color="var(--sky-action-primary)"
              iconColor="var(--sky-action-primary-text)"
              size="sm"
            />
            {[...sources].map(([value, label]) => (
              <Checkbox
                key={value}
                classNames={{
                  body: 'sky-message-source-body',
                  labelWrapper: 'sky-message-source-label-wrap',
                  label: 'sky-message-source-label',
                }}
                aria-label={label}
                label={
                  <>
                    <span>{label}</span>
                    <span className="sky-message-source-count">{counts.get(value) ?? 0}</span>
                  </>
                }
                checked={selected.has(value)}
                onChange={() => toggleSource(value)}
                color="var(--sky-action-primary)"
                iconColor="var(--sky-action-primary-text)"
                size="sm"
              />
            ))}
          </Popover.Dropdown>
        </Popover>
      }
    >
      {filtered.length > 0 ? (
        <Fragment key={selectedSources === null ? 'all' : JSON.stringify([...selectedSources].sort())}>
          <Fold rows={filtered} render={(message) => <MessageLine message={message} onImport={onImport} />} />
        </Fragment>
      ) : (
        <div className="sky-message-empty">
          <span>
            {selected.size === 0
              ? 'Select one or more sources to see messages.'
              : selected.size === 1
                ? `No ${labels[0]} conversations on this day.`
                : 'No conversations from the selected sources on this day.'}
          </span>
          <Button size="compact-sm" onClick={() => onSourcesChange(null)}>
            Show all sources
          </Button>
        </div>
      )}
    </Block>
  )
}

/** The archive, folded to a line: the conversations filed for reference. */
function FiledCard({
  archive,
  onImport,
}: {
  archive: DayRecord['messages']['archive']
  onImport?: (files: File[], conversation: string) => void
}) {
  const [showArchive, setShowArchive] = useState(false)
  if (archive.length === 0) return null
  return (
    <Block head="Filed">
      {archive.length > 0 && (
        <>
          <div className="sky-fold-line">
            <span>{count(archive.length, 'conversation')} filed for reference</span>
            <button type="button" className="sky-showlink" onClick={() => setShowArchive((v) => !v)}>
              {showArchive ? 'Hide' : 'Show'}
            </button>
          </div>
          {showArchive &&
            archive.map((m) => (
              <Fragment key={m.path}>
                <MessageLine message={m} onImport={onImport} />
              </Fragment>
            ))}
        </>
      )}
    </Block>
  )
}

export function DayView({
  trackingDate = null,
  search = '',
  navigate = (path: string) => window.location.assign(path),
  day: view,
  applyView: setView,
  threads,
  imports = [],
  importNotice,
  onDismissImportNotice = () => {},
  importDialogOpen = false,
  chatNotice,
  onDismissChatNotice = () => {},
  onHelp,
  onOpenSaved = () => {},
  onOpenImport = () => {},
  onImportMeeting,
  dragging = false,
  onImportFiles,
  onImportConversation,
  kept = [],
  onKept = () => {},
  onUndoKept = () => {},
  onDismissKept = () => {},
  onStarted = () => {},
  onReview,
  onCatchUp,
  onOpenDays,
}: {
  onReview?: (day: string) => void
  onCatchUp?: () => void
  /** On a phone, the date opens the other days and weeks */
  onOpenDays?: () => void
  trackingDate?: string | null
  search?: string
  navigate?: (path: string) => void
  day: DayData | null
  applyView: (view: DayData) => void
  threads: ThreadSummary[]
  /** Files dropped on the day, running or done — rows beside the threads */
  imports?: ImportJob[]
  importNotice?: ImportJob
  onDismissImportNotice?: (id: string) => void
  importDialogOpen?: boolean
  chatNotice?: ChatCloseNotice
  onDismissChatNotice?: (id: string) => void
  onHelp?: (message: string) => Promise<void>
  /** A saved chat, by its notebook-relative path, opened to continue */
  onOpenSaved?: (chat: string) => void
  onOpenImport?: (id: string) => void
  onImportMeeting?: (files: File[], meeting: MeetingImport) => void
  /** Files, or text, are held over the page */
  dragging?: Dragged | false
  onImportFiles?: (files: File[]) => void
  onImportConversation?: (files: File[], conversation: string) => void
  /** Files just kept: the toast holds Undo for a moment */
  kept?: Kept[]
  /** The rail's pad moved or copied these */
  onKept?: (kept: Kept[]) => void
  onUndoKept?: () => void
  onDismissKept?: () => void
  /** Start was pressed and day:start finished: the shell re-reads the day and the week */
  onStarted?: () => void
}) {
  const ymd = view?.day.ymd
  const journal = useJournal(ymd ?? null)
  const reflectionHref = (file: string) => {
    const topic = journal.view?.session?.topics.find((t) => t.file === file)
    return topic && ymd ? journalHref(ymd, topic.id) : fileHref(file)
  }
  const selectedView = new URLSearchParams(search).get('view')
  const showingSummary = Boolean(view?.summary && selectedView !== 'record')
  const selectView = (mode: string) => {
    const query = new URLSearchParams(search)
    query.set('view', mode)
    navigate(`${trackingDate ? `/${trackingDate}` : '/'}?${query}`)
  }
  const sourceParams = new URLSearchParams(search)
  const selectedMessageSources = sourceParams.has('messageSource')
    ? [
        ...new Set(
          sourceParams
            .getAll('messageSource')
            .filter((source) => source.trim())
            .map(messageSource),
        ),
      ]
    : null
  const selectMessageSources = (sources: string[] | null) => {
    const query = new URLSearchParams(search)
    query.delete('messageSource')
    if (sources?.length === 0) query.set('messageSource', '')
    else for (const source of sources ?? []) query.append('messageSource', source)
    navigate(`${trackingDate ? `/${trackingDate}` : '/'}${query.size ? `?${query}` : ''}`)
  }
  const currentDay = view && view.day.ymd === (trackingDate ?? view.today.ymd)
  const dateTitle = currentDay ? view.day.dateLabel : (trackingDate ?? 'Today')
  const modeTitle = currentDay
    ? showingSummary
      ? 'Summary'
      : 'Day record'
    : selectedView === 'summary'
      ? 'Summary'
      : selectedView === 'record'
        ? 'Day record'
        : null
  useEffect(() => {
    document.title = `sky · ${dateTitle}${modeTitle ? ` · ${modeTitle}` : ''}`
  }, [dateTitle, modeTitle])
  const summarized = view?.record.summarized ?? false
  const closed = summarized && !(view?.allowSummarizedEdits === true)
  // A day shown from its saved copy is the day as the Mac last had it. A tick or a new row made on
  // it is kept on this device until the Mac answers; everything else that changes the day waits.
  const outOfReach = Boolean(view?.saved)
  const locked = outOfReach || closed
  const changes = useSyncExternalStore(waiting.subscribe, waiting.snapshot)
  const awayDay = outOfReach && !closed && canKeepChanges() ? (view?.day.ymd ?? null) : null
  const away = useMemo(() => (awayDay ? awayActions(waiting, awayDay) : null), [awayDay])
  const refused = changes.filter((change) => change.problem)
  const addToToday = async (change: WaitingChange) => {
    if (change.op !== 'add' || !view) return
    // Replace the refused operation under the shared device lock. A second tab
    // that also offers today cannot enqueue the same addition a second time.
    await waiting.amend(change.id, (kept) =>
      kept.op === 'add' && kept.problem
        ? { id: crypto.randomUUID(), ymd: view.today.ymd, op: 'add', input: kept.input, done: kept.done }
        : kept,
    )
  }
  const [refreshingSummary, setRefreshingSummary] = useState(false)
  const [refreshSummaryError, setRefreshSummaryError] = useState<string | null>(null)
  useEffect(() => {
    setRefreshingSummary(false)
    setRefreshSummaryError(null)
  }, [ymd])
  const refreshSummary = async () => {
    if (!view || refreshingSummary) return
    setRefreshingSummary(true)
    setRefreshSummaryError(null)
    try {
      const response = await fetch(`/day/${view.day.ymd}/summary/refresh`, { method: 'POST' })
      const body = (await response.json().catch(() => ({}))) as DayData & { error?: string }
      if (!response.ok) throw new Error(body.error ?? 'Could not refresh this summary. Try again.')
      setView(body)
    } catch (error) {
      setRefreshSummaryError(error instanceof Error ? error.message : String(error))
    } finally {
      setRefreshingSummary(false)
    }
  }
  // The day waiting to be started shows on two pages: the open day's (a whisper at night, a block
  // from 4 am) and its own, beside the count. Pressing Start runs day:start as the week page does.
  const due = view?.due ?? null
  const starting = useStartDay(() => onStarted())
  const waitingOnOpenDay = Boolean(view && due && view.day.ymd === view.today.ymd)
  const waitingOwnPage = Boolean(view && due && view.day.ymd === due.ymd && !view.record.started)
  const todayWeekday = view ? new PlainDate(view.today.ymd).dayLong : ''
  const startDue = () => {
    if (due) void starting.run(due.ymd)
  }
  const checkOff = useCheckOff(view?.day.ymd ?? '', setView, locked, away)
  const [responseUndoActive, setResponseUndoActive] = useState(false)
  const planning = useDayPlanning(view, setView, checkOff.dismissUndo, checkOff.undo, away)
  const organize = useDayOrganizing(
    view,
    setView,
    () => {
      checkOff.dismissUndo()
      planning.dismissUndo()
    },
    checkOff.undo ?? planning.undo,
    navigate,
  )
  const reminderActions = useReminderExpiryActions(
    view?.day.ymd ?? '',
    setView,
    locked,
    () => {
      checkOff.dismissUndo()
      planning.dismissUndo()
      organize.dismissUndo()
    },
    checkOff.undo ?? planning.undo ?? organize.undo,
  )
  // The rail beside the day: a third column on a wide window, an overlay from
  // the header on a narrow one — the same rule as a document's Details.
  const rail = useRail(view?.day.ymd ?? null)
  const record = view?.record ?? null
  const chats = view ? dayChatRows(view.day.ymd, view.chats, threads, view.day.ymd === view.today.ymd) : []
  const events = record?.events ?? []
  const videos = record?.videos ?? []
  const isToday = view ? view.day.ymd === view.today.ymd : false
  // The day file's directory: the items in it link to files from there.
  const at = view?.day.dayRelativePath ? view.day.dayRelativePath.split('/').slice(0, -1).join('/') : ''
  const tasks = record ? [...record.mostImportant, ...record.commitments, ...record.todos] : []

  // Checked tasks stay in the plan; Done today holds the separate Complete lists.
  const doneToday = [...(record?.done ?? [])].sort(
    (a, b) => (minutesOf(a.time) ?? NO_TIME) - (minutesOf(b.time) ?? NO_TIME),
  )
  const entryComposer = !organize.active ? planning.composer('complete') : null
  const completedTasks = doneToday.length + tasks.filter((item) => itemDone(item, checkOff.phases)).length
  const totalTasks = doneToday.length + tasks.length

  // The review the page offers, by the calendar: a day behind the calendar's today can be reviewed, even the
  // notebook's own open day before the next one starts. A past day's page offers its own review, today's page
  // offers yesterday's. A review closes with the day's summary; a closed one can still be opened from its day.
  const review = (() => {
    if (!view || !onReview) return null
    const calendarToday = view.planningToday ?? view.today.ymd
    if (view.day.ymd < calendarToday) {
      if (!view.day.dayRelativePath) return null
      const yesterday = !trackingDate && view.day.ymd === view.yesterday?.ymd
      return {
        day: view.day.ymd,
        words: yesterday ? 'Yesterday not reviewed' : 'Not reviewed',
        name: yesterday ? 'Review yesterday' : 'Review this day',
        reviewed: view.record.summarized,
      }
    }
    const yesterday = view.day.ymd === calendarToday ? view.yesterday : null
    return yesterday && !yesterday.reviewed
      ? { day: yesterday.ymd, words: 'Yesterday not reviewed', name: 'Review yesterday', reviewed: false }
      : null
  })()

  const catchUpDays = view?.catchUp?.days ?? null
  const showCatchUp = Boolean(
    view &&
    onCatchUp &&
    catchUpDays &&
    catchUpDays.length >= 2 &&
    view.day.ymd === (view.planningToday ?? view.today.ymd),
  )

  const recordStatus = (summarized || totalTasks > 0 || waitingOwnPage || review || showCatchUp) && (
    <div className="sky-day-statusline">
      {waitingOwnPage && (
        <>
          <span>Not started</span>
          {totalTasks > 0 && <span aria-hidden="true">·</span>}
        </>
      )}
      {(summarized || totalTasks > 0) && (
        <span className="sky-day-progress" role="status" aria-atomic="true">
          {summarized && <SummarizedBadge />}
          {summarized && totalTasks > 0 && <span aria-hidden="true">·</span>}
          {totalTasks > 0 && (
            <span>
              {completedTasks} of {count(totalTasks, 'task')} complete
            </span>
          )}
        </span>
      )}
      {waitingOwnPage && due && (
        <>
          <span aria-hidden="true">·</span>
          <StartButton due={due} busy={starting.busy} onStart={startDue} />
          {starting.error && (
            <span className="sky-day-start-error" role="alert">
              {starting.error}
            </span>
          )}
        </>
      )}
      {showCatchUp && catchUpDays ? (
        <>
          {(summarized || totalTasks > 0 || waitingOwnPage) && <span aria-hidden="true">·</span>}
          <span className="sky-day-review">
            <span>{catchUpDays.length} days not reviewed</span>
            <span aria-hidden="true">·</span>
            <UnstyledButton
              className="sky-day-review-link"
              aria-label={`Catch up on ${catchUpDays.length} days`}
              onClick={() => onCatchUp?.()}
            >
              Catch up
            </UnstyledButton>
          </span>
        </>
      ) : (
        review && (
          <>
            {(summarized || totalTasks > 0 || waitingOwnPage) && <span aria-hidden="true">·</span>}
            <span className="sky-day-review">
              {!review.reviewed && (
                <>
                  <span>{review.words}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <UnstyledButton
                className="sky-day-review-link"
                aria-label={review.reviewed ? undefined : review.name}
                title={review.reviewed ? undefined : review.name}
                onClick={() => onReview?.(review.day)}
              >
                {review.reviewed ? 'Open review' : 'Review'}
              </UnstyledButton>
            </span>
          </>
        )
      )}
    </div>
  )

  // Organize is the one control that changes this page; the folded rail's chevron waits after it, at the
  // header's end. Journal, New note and the import picker live with their results instead.
  const recordActions = (
    <>
      <DayOrganizeButton disabled={planning.editing || Object.keys(checkOff.phases).length > 0} />
      {!rail.open && <RailToggle open={false} onClick={rail.toggle} disabled={!view} />}
    </>
  )

  const header = (
    <header className="sky-head">
      <span className="sky-title">
        {onOpenDays ? (
          <UnstyledButton
            className="sky-day-date"
            aria-haspopup="dialog"
            title="Go to another day"
            onClick={onOpenDays}
          >
            {view?.day.dateLabel ?? 'Today'}
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="m6 9.5 6 6 6-6" />
            </svg>
          </UnstyledButton>
        ) : (
          (view?.day.dateLabel ?? 'Today')
        )}
        {!showingSummary && view?.day.dayRelativePath && (
          <ActionIcon
            component="a"
            href={fileHref(view.day.dayRelativePath)}
            size="sm"
            radius="sm"
            className="sky-day-file"
            aria-label="Day file"
            title="Day file"
          >
            <DayFileIcon />
          </ActionIcon>
        )}
      </span>
      {view?.saved && <OutOfReachLine asOf={view.asOf} waiting={changes.filter((change) => !change.problem).length} />}
      {!view?.summary && recordStatus}
      {waitingOnOpenDay && due?.night && (
        <NightStartLine today={todayWeekday} due={due} busy={starting.busy} error={starting.error} onStart={startDue} />
      )}
      <nav className="sky-tabs">
        {view?.summary && (
          <SegmentedControl
            className="sky-day-view-switch"
            aria-label="Day view"
            size="xs"
            radius="md"
            value={showingSummary ? 'summary' : 'record'}
            onChange={selectView}
            data={[
              { value: 'summary', label: 'Summary' },
              { value: 'record', label: 'Day record' },
            ]}
          />
        )}
        {view?.summary && (
          <ActionIcon
            component="a"
            href={fileHref(view.summary.path)}
            aria-label="Summary file"
            title="Summary file"
            size="sm"
          >
            <DayFileIcon />
          </ActionIcon>
        )}
        {!view?.summary && recordActions}
      </nav>
      {view?.summary && !showingSummary && (
        <div className="sky-day-record-toolbar">
          {recordStatus}
          <nav className="sky-day-record-actions" aria-label="Day record tools">
            {recordActions}
          </nav>
        </div>
      )}
    </header>
  )

  const content = (
    <div
      className="sky-main sky-day"
      data-view={showingSummary ? 'summary' : 'record'}
      data-has-summary={Boolean(view?.summary)}
    >
      {view?.summary && header}
      <div className="sky-split">
        <div className="sky-split-main">
          {!view?.summary && header}
          {!showingSummary && <DayOrganizingHint />}

          <div className="sky-scroll">
            <SavedChangesProblem />
            {view && refused.length > 0 && (
              <div className="sky-col sky-waiting-problems-col">
                <WaitingProblems
                  refused={refused}
                  today={view.today.ymd}
                  onDismiss={(change) => void waiting.drop(change.id).catch(() => {})}
                  onAddToToday={(change) => void addToToday(change).catch(() => {})}
                />
              </div>
            )}
            {waitingOnOpenDay && due && !due.night && (
              <div className="sky-col">
                <NextDayBlock
                  today={todayWeekday}
                  due={due}
                  busy={starting.busy}
                  error={starting.error}
                  onStart={startDue}
                />
              </div>
            )}
            {showingSummary && view?.summary ? (
              <DaySummaryView
                summary={view.summary}
                weekday={new PlainDate(view.day.ymd).dayLong}
                ymd={view.day.ymd}
                moon={view.moon}
                onNavigate={navigate}
                canRefresh={Boolean(view.canRefreshSummary)}
                refreshing={refreshingSummary}
                refreshError={refreshSummaryError}
                onRefresh={() => void refreshSummary()}
              />
            ) : (
              <div className="sky-col">
                {record && (
                  <>
                    <DayMostImportant key={view!.day.ymd} day={view!} onSaved={setView}>
                      {({ action, body }) => (
                        <PlanCard
                          head="Most important"
                          className={record.mostImportant.length ? 'sky-day-priority' : undefined}
                          items={record.mostImportant}
                          today={isToday}
                          checkOff={checkOff}
                          at={at}
                          action={!organize.active && action}
                        >
                          {!organize.active && body}
                        </PlanCard>
                      )}
                    </DayMostImportant>
                    <NeedsResponseCard
                      enabled={isToday && !summarized && !outOfReach}
                      navigate={navigate}
                      onUndoActive={setResponseUndoActive}
                    />
                    <TodoCard
                      key={'todos-' + view!.day.ymd}
                      items={[...record.commitments, ...record.todos]}
                      today={isToday}
                      checkOff={checkOff}
                      at={at}
                      action={!organize.active && <RecurringLink href="/recurring" navigate={navigate} />}
                    >
                      {!organize.active && planning.composer('todos')}
                      {!organize.active && planning.nextButton}
                    </TodoCard>
                    <ReminderCard
                      key={`reminders-${view!.day.ymd}`}
                      items={record.reminders}
                      expireDays={record.reminderExpireDays}
                      checkOff={checkOff}
                      expiryActions={reminderActions}
                      at={at}
                      action={
                        !organize.active && <RecurringLink href="/recurring?category=reminders" navigate={navigate} />
                      }
                    >
                      {!organize.active && planning.composer('reminders')}
                    </ReminderCard>

                    <DayStreaks ymd={view!.day.ymd} onNavigate={navigate} summarized={locked} />

                    <DayTracking date={view!.day.ymd} readOnly={locked} navigate={navigate} />

                    {record.meetings.length > 0 && (
                      <Block head="Meetings" mini={String(record.meetings.length)}>
                        {record.meetings.map((m) => (
                          <Fragment key={`${m.path}:${m.when}:${m.title}`}>
                            <DocLine when={m.when}>
                              <a href={meetingHref(m.path) ?? fileHref(m.path)}>{m.title}</a>
                              {m.minutes ? (
                                <span className="sky-entry-length">{workDurationLabel(m.minutes)}</span>
                              ) : null}
                              {(m.inline ? m.summary : m.who) && (
                                <span className="sky-rec-sub">{m.inline ? m.summary : m.who}</span>
                              )}
                            </DocLine>
                          </Fragment>
                        ))}
                      </Block>
                    )}

                    {events.length > 0 && (
                      <Block head="Events" mini={String(events.length)}>
                        {events.map((event) => (
                          <Fragment key={event.path}>
                            <DocLine when={event.when}>
                              <a href={fileHref(event.path)}>{event.title}</a>
                              {(event.who || event.where) && (
                                <span className="sky-rec-sub">
                                  {[event.who, event.where].filter(Boolean).join(' · ')}
                                </span>
                              )}
                            </DocLine>
                          </Fragment>
                        ))}
                      </Block>
                    )}

                    <MessagesCard
                      messages={record.messages.involved}
                      selectedSources={selectedMessageSources}
                      onSourcesChange={selectMessageSources}
                      onImport={onImportConversation}
                    />

                    {videos.length > 0 && (
                      <Block head="Videos" mini={String(videos.length)}>
                        <Fold
                          rows={videos}
                          render={(video: DayRecord['videos'][number]) => (
                            <DocLine when={video.when} tag={mediumLabel(video.medium)}>
                              <a href={fileHref(video.path)}>{video.title}</a>
                              {(video.from || video.to) && (
                                <span className="sky-rec-sub">
                                  {[video.from, video.to].filter(Boolean).join(' → ')}
                                </span>
                              )}
                            </DocLine>
                          )}
                        />
                      </Block>
                    )}

                    <ChatsCard
                      ymd={view!.day.ymd}
                      returnTo={view?.day.ymd === view?.today.ymd ? '/' : `/${view?.day.ymd}`}
                      rows={chats}
                      onOpenSaved={onOpenSaved}
                    />

                    {(doneToday.length > 0 || entryComposer) && (
                      <Block head={isToday ? 'Done today' : 'Done'} mini={String(doneToday.length)}>
                        {doneToday.length === 0 && <p className="sky-plan-note">Record something from your day.</p>}
                        <Fold
                          rows={doneToday}
                          render={(item: DayItem) => (
                            <div className="sky-prow">
                              <span className="sky-done-tick">
                                <Tick />
                              </span>
                              <span className="sky-when">{item.time ? clock(item.time) : ''}</span>
                              <span className="sky-ptext sky-done-text">
                                <ItemText item={item} href={itemDocLinked(item) ? itemHref(item, at) : null} />
                                {item.minutes ? (
                                  <span className="sky-entry-length">{workDurationLabel(item.minutes)}</span>
                                ) : null}
                              </span>
                              {item.category === 'Personal' && <span className="sky-pchip">Personal</span>}
                            </div>
                          )}
                        />
                        {entryComposer}
                      </Block>
                    )}

                    <Block head="Reflections" mini={String(record.journals.length)}>
                      <div className="sky-day-journal-entry">
                        <Button component="a" href={`${journalHref(view!.day.ymd)}?start`} variant="primary-quiet">
                          {journal.view?.session ? 'Continue journaling' : 'Start journaling'} →
                        </Button>
                        {record.journals.length === 0 && (
                          <p className="sky-journal-note">
                            Check in with yourself. Health, Mood, and a few thoughtful questions for the day.
                          </p>
                        )}
                      </div>
                      {record.journals.map((row) => (
                        <Fragment key={row.path}>
                          <DocLine when={row.when}>
                            <a href={reflectionHref(row.path)}>{row.title}</a>
                            {row.summary?.trim() && <span className="sky-day-journal-summary">{row.summary}</span>}
                          </DocLine>
                        </Fragment>
                      ))}
                    </Block>

                    {/* Always here, like Reflections: a note starts from the day, blank. */}
                    <Block head="Notes" mini={String(record.notes.length)}>
                      <div className="sky-day-note-entry">
                        <Button
                          component="a"
                          href={noteHref(view!.day.ymd, NEW_NOTE)}
                          variant="primary-quiet"
                          leftSection={<FormatIcon name="note" size={18} />}
                        >
                          New note
                        </Button>
                        {record.notes.length === 0 && (
                          <p className="sky-day-note-hint">
                            Meeting notes, ideas, anything worth keeping with this day.
                          </p>
                        )}
                      </div>
                      {record.notes.map((row) => (
                        <Fragment key={row.path}>
                          <DocLine when={row.when} tag={noteDuration(view!.day.ymd, row.when)}>
                            <a href={noteHrefOf(row.path) ?? fileHref(row.path)}>{row.title}</a>
                          </DocLine>
                        </Fragment>
                      ))}
                    </Block>

                    <FiledCard archive={record.messages.archive} onImport={onImportConversation} />
                  </>
                )}
              </div>
            )}
          </div>
          {!showingSummary && <DayOrganizingBar />}
        </div>
        {!showingSummary && rail.open && view && (
          <DayRail
            ymd={view.day.ymd}
            today={view.day.ymd === view.today.ymd}
            chats={view.chats}
            threads={threads}
            imports={imports}
            onOpenImport={onOpenImport}
            onImportMeeting={onImportMeeting}
            onImportFiles={onImportFiles}
            onKept={onKept}
            onToggle={rail.toggle}
          />
        )}
      </div>

      {planning.picker}
      {planning.toast}
      {organize.picker}
      <DayOrganizingFeedback />

      {reminderActions.undo && !planning.toast && !organize.undo && !organize.error && !checkOff.undo && (
        <div className="sky-undo" key={reminderActions.undo.id}>
          <span className="sky-undo-tick" data-how="done">
            <Tick />
          </span>
          <span className="sky-undo-text">
            {reminderActions.undo.message} — “{reminderActions.undo.text}”
          </span>
          <button type="button" className="sky-undo-btn" onClick={reminderActions.revert}>
            Undo
          </button>
          <span className="sky-undo-track">
            <span className="sky-undo-fill" />
          </span>
        </div>
      )}

      {reminderActions.error && !planning.toast && !organize.undo && !organize.error && !checkOff.undo && (
        <div className="sky-undo" role="alert">
          <span className="sky-undo-text">{reminderActions.error}</span>
          <button type="button" className="sky-undo-btn" onClick={reminderActions.dismissError}>
            Dismiss
          </button>
        </div>
      )}

      {checkOff.undo && !planning.toast && !organize.undo && !organize.error && (
        <div className="sky-undo" key={checkOff.undo.key}>
          <span className="sky-undo-tick" data-how={checkOff.undo.how}>
            {checkOff.undo.how === 'deleted' ? <Cross /> : <Tick />}
          </span>
          <span className="sky-undo-text">
            {UNDO_WORDS[checkOff.undo.how]} — “{checkOff.undo.text}”
          </span>
          <button type="button" className="sky-undo-btn" onClick={checkOff.revert}>
            Undo
          </button>
          <span className="sky-undo-track">
            <span className="sky-undo-fill" />
          </span>
        </div>
      )}

      {kept.length > 0 &&
        !checkOff.undo &&
        !reminderActions.undo &&
        !reminderActions.error &&
        !planning.toast &&
        !organize.undo &&
        !organize.error && (
          <KeptToast kept={kept} todayYmd={view?.today.ymd ?? null} onUndo={onUndoKept} onDone={onDismissKept} />
        )}

      {chatNotice && (
        <Fragment key={chatNotice.id}>
          <DayChatClose
            notice={chatNotice}
            blocked={Boolean(
              responseUndoActive ||
              checkOff.undo ||
              reminderActions.undo ||
              reminderActions.error ||
              planning.toast ||
              organize.undo ||
              organize.error ||
              kept.length,
            )}
            onDismiss={onDismissChatNotice}
          />
        </Fragment>
      )}

      {importNotice && (
        <Fragment key={importNotice.id}>
          <DocumentImportNotice
            job={importNotice}
            blocked={Boolean(
              checkOff.undo ||
              reminderActions.undo ||
              reminderActions.error ||
              planning.toast ||
              organize.undo ||
              organize.error ||
              kept.length ||
              chatNotice ||
              importDialogOpen,
            )}
            onDismiss={onDismissImportNotice}
            onOpen={onOpenImport}
          />
        </Fragment>
      )}

      {dragging && <DropOverlay what={dragging} />}
    </div>
  )
  return (
    <DayItemHelp key={view?.day.ymd} day={view?.day ?? null} onStart={onHelp}>
      <DayItemEditing
        day={view}
        applyView={setView}
        onDelete={checkOff.remove}
        otherUndo={checkOff.undo ?? planning.undo ?? organize.undo ?? reminderActions.undo}
        navigate={navigate}
        dismissOtherUndo={() => {
          checkOff.dismissUndo()
          planning.dismissUndo()
          organize.dismissUndo()
          reminderActions.dismissUndo()
        }}
      >
        <DayOrganizingContext.Provider value={organize}>{content}</DayOrganizingContext.Provider>
      </DayItemEditing>
    </DayItemHelp>
  )
}
