/**
 * A day when everyone who wrote got an answer is a full moon. See docs/README.md, "The moon".
 *
 * A message counts for the day it came in, up to the moment the owner left for the night. What comes in later counts
 * for the next day. It has until the next day begins to be answered.
 */

import { Instant, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { localDateOf } from './clock.ts'
import type { EarnedEntry } from './earned.ts'
import { QUIET_HOURS } from './marks.ts'
import type { DismissedEntry, StoredNeedsResponseEntry } from './types.ts'

/** When the notebook's days began, and when the owner left each one for the night. Instants in milliseconds. */
export interface NotebookDays {
  /** When a date's day was started, or null when it never was. */
  startOf: (date: string) => number | null
  /** The owner's last input of that day before the next one began on its own, or null when Sky did not see it. */
  leftAt: (date: string) => number | null
}

/** One wait: the conversation, and when its message came in. */
interface Wait {
  id: string
  waitingSince: string
}

/** How a day went, written once the next day has begun. */
export interface AnsweredDay {
  /** Notebook day, `YYYY-MM-DD`. */
  day: string
  /** UTC instants. Messages that came in after `from` and up to `until` count for the day. */
  from: string
  until: string
  /** When the next day began. A later answer is too late for this day. */
  closedAt: string
  answered: number
  left: number
  /** Which ones were left, kept for as long as a scan can still find a reply that went out in time. */
  waiting?: Wait[]
}

export interface MoonsFile {
  version: 1
  /** The open day at the last scan. When it changes, that day has ended and is counted. */
  watching?: string
  days: Record<string, AnsweredDay>
}

/** A month's moon: its full day with the most answers. */
export interface Moon {
  /** `YYYY-MM` */
  month: string
  day: string
  answered: number
}

/** The scanners look back seven days, so no reply turns up later than this. */
const SETTLE_MS = 8 * 24 * 3_600_000
const DAYS_BACK = 14

const epoch = (iso: string) => Instant.from(iso).epochMilliseconds
const iso = (ms: number) => Instant.fromEpochMilliseconds(ms).toString()
const keyOf = (wait: Wait) => `${wait.id} ${wait.waitingSince}`

export function emptyMoons(): MoonsFile {
  return { version: 1, days: {} }
}

/** The last started day before `day`, or null when there was none in two weeks. */
function startedBefore(days: NotebookDays, day: string): string | null {
  let date = new PlainDate(day)
  for (let back = 0; back < DAYS_BACK; back++) {
    date = date.addDays(-1)
    if (days.startOf(date.ymd) !== null) return date.ymd
  }
  return null
}

/** The first started day after `day`, no later than `today`. */
function startedAfter(days: NotebookDays, day: string, today: string): string | null {
  for (let date = new PlainDate(day).addDays(1); date.ymd <= today; date = date.addDays(1)) {
    if (days.startOf(date.ymd) !== null) return date.ymd
  }
  return null
}

/**
 * When `day` stopped taking messages. Sky knows the moment the owner left when the next day began on its own.
 * A day started by hand does not say, so the evening then ends where the score's clock stops.
 */
function endOfEvening(days: NotebookDays, day: string, next: string, timezone: string): number {
  const started = days.startOf(day) ?? Number.NEGATIVE_INFINITY
  const closedAt = days.startOf(next)!
  const left = days.leftAt(day)
  if (left !== null && left > started && left <= closedAt) return left
  const evening = (date: string) => new ZonedDateTime({ date, time: QUIET_HOURS.from, timezone }).epochMilliseconds
  const date = localDateOf(closedAt, timezone)
  const last = evening(date) <= closedAt ? evening(date) : evening(new PlainDate(date).addDays(-1).ymd)
  return last > started ? last : closedAt
}

/** Messages that came in after this instant count for `day`. Null for a day that was never started. */
export function countsFrom(file: MoonsFile, days: NotebookDays, day: string, timezone: string): number | null {
  const started = days.startOf(day)
  if (started === null) return null
  const before = startedBefore(days, day)
  // Nothing came before the first day: it counts from its own start.
  if (before === null) return started - 1
  return file.days[before] ? epoch(file.days[before].until) : endOfEvening(days, before, day, timezone)
}

/** The waits that came in during a span and had their answer by `by`. */
function answeredWithin(
  earned: readonly EarnedEntry[],
  span: { from: number; until: number; by: number },
): Map<string, EarnedEntry> {
  const answered = new Map<string, EarnedEntry>()
  for (const entry of earned) {
    if (entry.how === 'expired' || epoch(entry.closedAt) > span.by) continue
    const since = epoch(entry.waitingSince)
    if (since > span.from && since <= span.until) answered.set(keyOf(entry), entry)
  }
  return answered
}

/** How many of the messages that came in after `from` already have an answer. */
export function answeredSince(earned: readonly EarnedEntry[], from: number): number {
  return answeredWithin(earned, { from, until: Number.POSITIVE_INFINITY, by: Number.POSITIVE_INFINITY }).size
}

function closeDay(input: {
  day: string
  from: number
  until: number
  closedAt: number
  listed: readonly StoredNeedsResponseEntry[]
  dismissed: Readonly<Record<string, DismissedEntry>>
  earned: readonly EarnedEntry[]
}): AnsweredDay {
  const { day, from, until, closedAt } = input
  const cameIn = (since: string) => epoch(since) > from && epoch(since) <= until
  const waiting = new Map<string, Wait>()
  const hold = ({ id, waitingSince }: Wait) => waiting.set(keyOf({ id, waitingSince }), { id, waitingSince })

  // A listed message answered after the next day had begun has already left the list.
  for (const entry of input.earned) {
    if (entry.listed && cameIn(entry.waitingSince) && epoch(entry.closedAt) > closedAt) hold(entry)
  }
  for (const entry of input.listed) {
    const waitingSince = entry.waitingSince ?? entry.receivedAt
    if (!cameIn(waitingSince)) continue
    // Sky listed it only after the owner had left, so the list they left was clear of it.
    if (entry.listedAt && epoch(entry.listedAt) > until) continue
    // The X says it never needed an answer. A tick is an answer, and is in `earned` with its time.
    const cleared = input.dismissed[entry.id]
    if (cleared?.version === entry.version && cleared.how !== 'responded' && epoch(cleared.dismissedAt) <= closedAt) {
      continue
    }
    hold({ id: entry.id, waitingSince })
  }
  const answered = answeredWithin(input.earned, { from, until, by: closedAt })
  for (const key of answered.keys()) waiting.delete(key)
  return {
    day,
    from: iso(from),
    until: iso(until),
    closedAt: iso(closedAt),
    answered: answered.size,
    left: waiting.size,
    waiting: [...waiting.values()],
  }
}

/** A reply sent from a phone overnight is only found once the Mac wakes. It still counts when it went out in time. */
function settleDay(record: AnsweredDay, earned: readonly EarnedEntry[], nowMs: number): AnsweredDay {
  if (!record.waiting) return record
  const { waiting: held, ...counted } = record
  if (nowMs - epoch(record.closedAt) > SETTLE_MS) return counted
  const answered = answeredWithin(earned, {
    from: epoch(record.from),
    until: epoch(record.until),
    by: epoch(record.closedAt),
  })
  const waiting = held.filter((wait) => !answered.has(keyOf(wait)))
  return { ...counted, answered: answered.size, left: waiting.length, waiting }
}

/**
 * Called on every scan. Settles the recent days with any reply just found, and counts the day that ended since the
 * last scan. The day a person starts using Sky is the first one watched, so no day is judged that Sky did not see.
 */
export function countDays(
  file: MoonsFile,
  input: {
    today: string
    days: NotebookDays
    timezone: string
    nowMs: number
    /** The list as the last scan left it. */
    listed: readonly StoredNeedsResponseEntry[]
    dismissed: Readonly<Record<string, DismissedEntry>>
    /** Finished waits, with the replies this scan found. */
    earned: readonly EarnedEntry[]
  },
): MoonsFile {
  const { today, days, timezone } = input
  const counted = Object.fromEntries(
    Object.entries(file.days).map(([day, record]) => [day, settleDay(record, input.earned, input.nowMs)]),
  )
  const ended = file.watching
  if (ended && ended < today && !counted[ended]) {
    const next = startedAfter(days, ended, today)
    const from = countsFrom(file, days, ended, timezone)
    if (next !== null && from !== null) {
      counted[ended] = closeDay({
        day: ended,
        from,
        until: endOfEvening(days, ended, next, timezone),
        closedAt: days.startOf(next)!,
        listed: input.listed,
        dismissed: input.dismissed,
        earned: input.earned,
      })
    }
  }
  return { version: 1, watching: today, days: counted }
}

/** Everyone who wrote had an answer. A day nobody wrote is not a full one. */
export function isFull(record: AnsweredDay): boolean {
  return record.left === 0 && record.answered > 0
}

/** The full days, oldest first. */
export function fullDays(file: MoonsFile): AnsweredDay[] {
  return Object.values(file.days)
    .filter(isFull)
    .toSorted((a, b) => a.day.localeCompare(b.day))
}

/** One moon a month: the full day with the most answers, and the earlier of two that match. */
export function monthlyMoons(file: MoonsFile): Moon[] {
  const moons = new Map<string, Moon>()
  for (const { day, answered } of fullDays(file)) {
    const month = day.slice(0, 7)
    if (answered > (moons.get(month)?.answered ?? 0)) moons.set(month, { month, day, answered })
  }
  return [...moons.values()]
}

/** The month the first day was counted, where the row of moons begins. */
export function firstMonth(file: MoonsFile, today: string): string {
  return (Object.keys(file.days).toSorted()[0] ?? today).slice(0, 7)
}
