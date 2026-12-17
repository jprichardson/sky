import * as path from 'node:path'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { calendarDayStart, calendarLocal, Instant, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../../activity.ts'
import type { ReviewStart } from './types.ts'

interface IdleDayStart extends ReviewStart {
  previousDay: string
  at: number
  timezone: string
  /** The last input on the previous day: when its owner left for the night. */
  leftAt?: number
}

interface IdleState {
  lastInput?: number
  armed?: boolean
  pending?: string
  offered: string[]
  start?: IdleDayStart
}

/** Someone came back after the configured hours away: how long it was, and the day offered for review, if any. */
export interface IdleReturn {
  awayMs: number
  offered: string | null
}

interface IdleSample {
  now: number
  idleMs: number | null
  notebookDay: string | null
  timezone: string
  hours: number
  wokeAt?: number | null
}

/** A wake and the key that caused it are stamped within a moment of each other; input that close is not counted. */
const WAKE_SLACK_MS = 2000

/** Use OS inactivity to start the new day and actual input to offer the old day's review. */
export class ReviewIdle {
  private primed = false
  private supported = false
  private starting = false
  constructor(
    private readonly dir: string,
    private readonly startDay?: (when: ZonedDateTime) => Promise<void>,
  ) {}

  private get file() {
    return path.join(this.dir, 'idle.json')
  }

  private async update<T>(run: (state: IdleState) => T): Promise<T> {
    return withProcessLock(path.join(this.dir, 'idle.lock'), async () => {
      const state = (await readJson<IdleState>(this.file)) ?? { offered: [] }
      const result = run(state)
      await writeJson(this.file, state)
      return result
    })
  }

  /**
   * `now` is read before `idleMs`; `wokeAt` is when the computer last woke, background wakes included.
   * The idle timer does not count time asleep, and a closed Mac wakes itself every few minutes, so the
   * timer names a moment someone touched the keys only when it is younger than the last wake. Until then the
   * last input stands and the time asleep counts as time away. Without `wokeAt` the computer never slept.
   */
  async sample({
    now,
    idleMs,
    notebookDay,
    timezone,
    hours,
    wokeAt = Number.NEGATIVE_INFINITY,
  }: IdleSample): Promise<IdleReturn | undefined> {
    this.supported = idleMs !== null && wokeAt !== null
    if (hours === 0) {
      await this.update((state) => {
        delete state.pending
        delete state.start
        state.armed = false
        delete state.lastInput
      })
      this.primed = false
      return
    }
    if (idleMs === null || idleMs < 0 || wokeAt === null) return
    const today = Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone).toPlainDate().toString()
    const midnight = calendarDayStart(today, timezone)
    const threshold = Math.ceil(hours * 3_600_000)
    const { back, start } = await this.update((state) => {
      let idleSince = state.lastInput
      let idleThrough = now
      let awayMs: number | undefined
      if (idleMs < now - wokeAt - WAKE_SLACK_MS) {
        const input = now - idleMs
        if (idleSince === undefined || input > idleSince + 1000) {
          const gap = idleSince === undefined ? 0 : input - idleSince
          // After a restart, a gap between inputs counts only when the old process observed the idle period.
          if (gap >= threshold && (state.armed || this.primed)) {
            awayMs = gap
            idleThrough = input
          } else {
            idleSince = input
          }
          state.lastInput = input
        }
      }
      const previousDay = notebookDay && notebookDay < today ? notebookDay : null
      if (state.start?.ymd === today && notebookDay === today && state.start.status !== 'done' && !this.starting) {
        // An interrupted start or a manual Start can already have published the day.
        state.start = { ...state.start, status: 'done', message: undefined }
      }
      if (this.startDay && previousDay && idleSince !== undefined && state.start?.ymd !== today && !this.starting) {
        const at = Math.max(midnight, idleSince + threshold)
        if (at <= idleThrough) {
          state.start = {
            previousDay,
            ymd: today,
            weekday: new PlainDate(today).dayLong,
            at,
            timezone,
            status: 'running',
            leftAt: idleSince,
          }
        }
      }
      let back: IdleReturn | undefined
      if (awayMs !== undefined) {
        // Starting in the background can move the clock before the person returns.
        const reviewDay = state.start?.ymd === today ? state.start.previousDay : previousDay
        const offered = reviewDay && idleThrough >= midnight && !state.offered.includes(reviewDay) ? reviewDay : null
        if (offered) state.pending = offered
        back = { awayMs, offered }
      }
      state.armed = state.lastInput !== undefined && now - state.lastInput >= threshold
      this.primed = true
      const start = state.start?.ymd === today && state.start.status === 'running' ? state.start : undefined
      return { back, start }
    })
    if (start) this.beginStart(start)
    return back
  }

  async status() {
    const state = await readJson<IdleState>(this.file)
    return {
      pending: state?.pending ?? null,
      supported: this.supported,
      ...(state?.start?.status === 'done' ? { startedDay: state.start.ymd } : {}),
    }
  }

  async startStatus(day: string): Promise<ReviewStart | null> {
    const start = (await readJson<IdleState>(this.file))?.start
    if (start?.previousDay !== day) return null
    const { ymd, weekday, status, message } = start
    return { ymd, weekday, status, message }
  }

  /** The last night the owner left a day behind, and when. Null until a day has started on its own. */
  async lastLeft(): Promise<{ day: string; at: number } | null> {
    const start = (await readJson<IdleState>(this.file))?.start
    return start?.leftAt === undefined ? null : { day: start.previousDay, at: start.leftAt }
  }

  async startAgain(day: string): Promise<void> {
    const start = await this.update((state) => {
      if (state.start?.previousDay !== day || state.start.status !== 'error')
        throw new Error('Only a start that failed can be tried again.')
      const next: IdleDayStart = { ...state.start, status: 'running', message: undefined }
      state.start = next
      return next
    })
    this.beginStart(start)
  }

  private beginStart(start: IdleDayStart): void {
    const startDay = this.startDay
    if (!startDay || this.starting) return
    const release = hold('starting the day')
    this.starting = true
    void (async () => {
      let message: string | undefined
      try {
        const local = calendarLocal(Instant.fromEpochMilliseconds(start.at).toString(), start.timezone)
        await startDay(new ZonedDateTime(local, start.timezone))
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
        console.warn(`Could not start ${start.ymd} automatically. ${message}`)
      }
      await this.update((state) => {
        // The setting may have been disabled while the command was running.
        if (state.start?.ymd === start.ymd) {
          state.start = { ...start, status: message === undefined ? 'done' : 'error', message }
        }
      })
    })()
      .catch((error: unknown) => console.warn('Could not save the automatic day start status.', error))
      .finally(() => {
        this.starting = false
        release()
      })
  }

  /** The day stays pending, shown in every tab, until a person acts on it in one of them. */
  async acknowledge(day: string) {
    await this.update((state) => {
      state.offered = [...new Set([...state.offered, day])].slice(-366)
      if (state.pending === day) delete state.pending
    })
  }
}
