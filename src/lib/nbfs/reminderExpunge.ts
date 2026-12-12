import * as path from 'node:path'
import { readJson } from '#lib/jobs/files.ts'
import { readOptional } from '#lib/outbox/files.ts'
import type { WorkstreamStorageConfig } from '#lib/workstreams/storagePaths.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { Instant, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { blockRaw, planSection, removeBlock } from './listBlocks.ts'
import { writePlanningChanges } from './planningChanges.ts'
import { rebasePriorityOrder } from './priorityOrder.ts'
import {
  ACTIVE_IDLE_THRESHOLD_MS,
  activeDayGraceFloorMs,
  computeReminderExpiry,
  dayStartedEpochMs,
  isReminderQuietHour,
} from './reminderExpiry.ts'
import {
  loadRecurringReminderKeys,
  metadataForNow,
  normalizeReminderKey,
  parseInstantMs,
  pruneDayFirstActive,
  updateReminderState,
} from './reminderState.ts'
import withDayWrite from './withDayWrite.ts'

const REMINDERS_LIST = 'Reminders'
/** Same slack ReviewIdle uses so a background Mac wake isn't mistaken for user input. */
const WAKE_SLACK_MS = 2000

export interface ReminderExpungeConfig extends WorkstreamStorageConfig {
  HEADLESS?: boolean
  DIR_TIME: string
  DIR_STATE: string
  FILE_REMINDERS?: string
  DIR_USER_DATA?: string
}

export interface ReminderExpungeOptions {
  config: ReminderExpungeConfig
  now: ZonedDateTime
  autoRollover: boolean
  expireDays: number
  /** Active notebook day (from notebook clock). Must equal system day unless `force` is true. */
  notebookDay: PlainDate | null
  /** Current OS HID idle time in ms (null if unavailable). */
  idleMs: number | null
  /** Epoch ms of the Mac's last wake (null/undefined if unavailable). */
  wokeAt?: number | null
  /** Fallback last input epoch ms from ReviewIdle state (state/day-review/idle.json). */
  lastInputMs?: number | null
  /** Bypass day-match, quiet-hour, idle, and 6-hour grace guards (for explicit manual CLI runs). */
  force?: boolean
}

export interface ReminderExpungeResult {
  outcome: 'acted' | 'nothing'
  expunged: string[]
  remaining: number
  skippedReason?: string
}

interface IdleFileShape {
  lastInput?: number
}

/** Read last recorded user input epoch ms from ReviewIdle's state file, if available. */
export async function readReviewLastInputMs(userDataDir: string | undefined): Promise<number | null> {
  if (!userDataDir) return null
  const state = await readJson<IdleFileShape>(path.join(userDataDir, 'state', 'day-review', 'idle.json'))
  return typeof state?.lastInput === 'number' && Number.isFinite(state.lastInput) ? state.lastInput : null
}

/** Sleep-aware estimate of the owner's most recent real input (epoch ms), or null if unknown. */
export function resolveLastActiveMs(
  nowMs: number,
  idleMs: number | null,
  wokeAt: number | null | undefined,
  fallbackLastInputMs: number | null | undefined,
): number | null {
  if (idleMs !== null && idleMs >= 0) {
    const afterWake = wokeAt == null || idleMs < nowMs - wokeAt - WAKE_SLACK_MS
    if (afterWake) return nowMs - idleMs
  }
  return typeof fallbackLastInputMs === 'number' && Number.isFinite(fallbackLastInputMs) ? fallbackLastInputMs : null
}

/**
 * Expunge untouched ad-hoc reminders whose approximate expiry window has elapsed.
 *
 * Safety guards (unless `force` is true):
 * 1. Automatic rollover and expiry (`expireDays > 0`) are enabled.
 * 2. System calendar day equals the active notebook day.
 * 3. Current local hour is outside overnight quiet hours (22:00-07:00).
 * 4. Today's day file exists, is started, and is not summarized.
 * 5. The owner has recent input (< 30m idle, sleep-aware).
 * 6. At least 6 hours have passed since max(day.started, firstActiveToday).
 */
export async function expungeReminders(options: ReminderExpungeOptions): Promise<ReminderExpungeResult> {
  const { config, now, autoRollover, expireDays, notebookDay, idleMs, wokeAt, lastInputMs, force = false } = options

  if (!autoRollover || expireDays <= 0) {
    return { outcome: 'nothing', expunged: [], remaining: 0, skippedReason: 'Reminder expiry is turned off.' }
  }

  const normalizedNow = now.normalize()
  const systemDayYmd = normalizedNow.date
  const nowMs = now.epochMilliseconds
  const timezone = now.timezone

  if (!force && (!notebookDay || notebookDay.ymd !== systemDayYmd)) {
    return {
      outcome: 'nothing',
      expunged: [],
      remaining: 0,
      skippedReason: `System day (${systemDayYmd}) does not match active notebook day (${notebookDay?.ymd ?? 'none'}).`,
    }
  }

  const localNow = Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(timezone)
  if (!force && isReminderQuietHour(localNow.hour)) {
    return {
      outcome: 'nothing',
      expunged: [],
      remaining: 0,
      skippedReason: 'Inside overnight quiet hours (22:00-07:00).',
    }
  }

  const targetDay = new PlainDate(systemDayYmd)
  const targetFile = path.join(config.DIR_TIME, dayFile(targetDay))

  if (await hasDaySummary(targetFile)) {
    return { outcome: 'nothing', expunged: [], remaining: 0, skippedReason: 'Today is already summarized.' }
  }

  const initialContent = await readOptional(targetFile)
  if (initialContent === undefined) {
    return { outcome: 'nothing', expunged: [], remaining: 0, skippedReason: 'No day file for today.' }
  }

  const initialDoc = DayDocument.fromMarkdown(initialContent)
  const startedRaw = typeof initialDoc.yaml['started'] === 'string' ? initialDoc.yaml['started'] : null
  const rawTz =
    typeof initialDoc.yaml['tz'] === 'string' && initialDoc.yaml['tz'].trim()
      ? initialDoc.yaml['tz'].trim()
      : typeof initialDoc.yaml['timezone'] === 'string' && initialDoc.yaml['timezone'].trim()
        ? initialDoc.yaml['timezone'].trim()
        : null
  const dayTz = rawTz ?? timezone
  const dayStartedMs = dayStartedEpochMs(systemDayYmd, startedRaw, dayTz)

  if (!force && dayStartedMs === null) {
    return { outcome: 'nothing', expunged: [], remaining: 0, skippedReason: 'Today has not started yet.' }
  }

  // An unattended day starts at its calendar boundary. Retain expiry and grace safeguards.
  const lastActiveMs = config.HEADLESS ? dayStartedMs : resolveLastActiveMs(nowMs, idleMs, wokeAt, lastInputMs)
  if (!force && !config.HEADLESS && (lastActiveMs === null || nowMs - lastActiveMs >= ACTIVE_IDLE_THRESHOLD_MS)) {
    return { outcome: 'nothing', expunged: [], remaining: 0, skippedReason: 'Owner appears idle or away.' }
  }

  const recurringKeys = await loadRecurringReminderKeys(config.FILE_REMINDERS)

  return withDayWrite(config, systemDayYmd, () =>
    updateReminderState<ReminderExpungeResult>(config.DIR_STATE, timezone, async (state) => {
      // Record earliest observed active moment on this day (clamped >= dayStartedMs).
      let stateDirty = false
      let dayFirstActiveMs = parseInstantMs(state.dayFirstActive[systemDayYmd])
      if (dayFirstActiveMs !== null && dayStartedMs !== null && dayFirstActiveMs < dayStartedMs) {
        dayFirstActiveMs = null
      }
      if (lastActiveMs !== null) {
        const candidate = dayStartedMs !== null ? Math.max(lastActiveMs, dayStartedMs) : lastActiveMs
        if (dayFirstActiveMs === null || candidate < dayFirstActiveMs) {
          dayFirstActiveMs = candidate
          state.dayFirstActive[systemDayYmd] = Instant.fromEpochMilliseconds(candidate).toString()
          state.dayFirstActive = pruneDayFirstActive(state.dayFirstActive, targetDay)
          stateDirty = true
        }
      }

      const graceFloorMs = activeDayGraceFloorMs(dayStartedMs, dayFirstActiveMs)
      if (!force && graceFloorMs !== null && nowMs < graceFloorMs) {
        return {
          result: {
            outcome: 'nothing' as const,
            expunged: [],
            remaining: 0,
            skippedReason: 'Within the 6-hour grace window after active day start.',
          },
          dirty: stateDirty,
        }
      }

      const content = await readOptional(targetFile)
      if (content === undefined || (await hasDaySummary(targetFile))) {
        return {
          result: { outcome: 'nothing' as const, expunged: [], remaining: 0, skippedReason: 'Day changed or closed.' },
          dirty: stateDirty,
        }
      }

      const section = planSection(content, REMINDERS_LIST)
      const openRows = section?.rows.filter((row) => row.raw && DayDocument.isItemNotDone(row.raw)) ?? []
      if (!openRows.length) {
        return { result: { outcome: 'nothing' as const, expunged: [], remaining: 0 }, dirty: stateDirty }
      }

      // Compute exact occurrence index for every row in the Reminders list so removals target the right copy.
      const occurrences = new Map<string, number>()
      const indexed = (section?.rows ?? [])
        .filter((row) => row.raw)
        .map((row) => {
          const occ = occurrences.get(row.raw) ?? 0
          occurrences.set(row.raw, occ + 1)
          return { row, occurrence: occ }
        })

      const toRemove: Array<{ raw: string; key: string; occurrence: number; title: string }> = []
      let surviving = 0

      for (const { row, occurrence } of indexed) {
        if (!DayDocument.isItemNotDone(row.raw)) continue
        const key = normalizeReminderKey(row.block)
        const titleKey = blockRaw(row.block)

        // Recurring reminders expire on day:start rollover, never via mid-day expunge.
        if (recurringKeys.has(titleKey)) {
          surviving++
          continue
        }

        let meta = state.items[key]
        if (!meta) {
          // Lazily seed untracked reminders so they are never expunged on first sight.
          meta = metadataForNow(now)
          state.items[key] = meta
          stateDirty = true
          surviving++
          continue
        }

        const createdAtMs = parseInstantMs(meta.createdAt)
        if (createdAtMs === null) {
          surviving++
          continue
        }

        const expiry = computeReminderExpiry({
          createdAtMs,
          expireDays,
          nowMs,
          timezone,
          dayStartedMs: force ? null : dayStartedMs,
          dayFirstActiveMs: force ? null : dayFirstActiveMs,
        })

        const eligible = force ? nowMs >= createdAtMs + expireDays * 24 * 3_600_000 : nowMs >= expiry.expiresAtMs

        if (eligible) {
          toRemove.push({ raw: row.raw, key, occurrence, title: titleKey })
        } else {
          surviving++
        }
      }

      if (!toRemove.length) {
        return {
          result: { outcome: 'nothing' as const, expunged: [], remaining: surviving },
          dirty: stateDirty,
        }
      }

      // Remove from bottom to top so earlier occurrence numbers stay valid.
      let after = content
      for (const item of [...toRemove].reverse()) {
        after = removeBlock(after, REMINDERS_LIST, item.raw, item.occurrence)
      }
      after = rebasePriorityOrder(
        content,
        after,
        toRemove.map((item) => ({ before: { list: REMINDERS_LIST, raw: item.raw, occurrence: item.occurrence } })),
      )

      if (after !== content) {
        await writePlanningChanges([{ file: targetFile, before: content, after }])
      }

      // Drop state entries for expunged keys no longer present on the day.
      const remainingKeys = new Set(
        (planSection(after, REMINDERS_LIST)?.rows ?? [])
          .filter((row) => row.raw && DayDocument.isItemNotDone(row.raw))
          .map((row) => normalizeReminderKey(row.block)),
      )
      for (const item of toRemove) {
        if (!remainingKeys.has(item.key)) delete state.items[item.key]
      }

      return {
        result: {
          outcome: 'acted' as const,
          expunged: toRemove.map((item) => item.title),
          remaining: surviving,
        },
        dirty: true,
      }
    }),
  )
}
