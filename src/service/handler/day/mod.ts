/**
 * The day the threads live in — what the day-first shell renders around
 * its conversations. The day's saved chats are the store's, and the days
 * are the notebook's own layout walked backwards. Streaks have their own
 * report, shared by the day check-ins and the history page.
 */

import * as path from 'node:path'
import { Hono } from 'hono'
import { checkSummaryFreshness, findOpenPastDays } from '#lib/dayRecovery/mod.ts'
import type { DictationNames } from '#lib/dictation/names.ts'
import type { MostImportantAI } from '#lib/mostImportant/types.ts'
import { blockRaw } from '#lib/nbfs/listBlocks.ts'
import { computeReminderExpiry, dayStartedEpochMs } from '#lib/nbfs/reminderExpiry.ts'
import {
  loadRecurringReminderKeys,
  metadataForNow,
  normalizeReminderKey,
  parseInstantMs,
  recordDayActive,
  updateReminderState,
} from '#lib/nbfs/reminderState.ts'
import { planningDate } from '#lib/nbfs/taskDestination.ts'
import type { DayMoon, NeedsResponseHost } from '#lib/needsResponse/mod.ts'
import { readOptional } from '#lib/outbox/files.ts'
import { OutboxError } from '#lib/outbox/types.ts'
import { resolveWorkstreamDayItems } from '#lib/workstreams/day.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import { WorkstreamError } from '#lib/workstreams/types.ts'
import { DAY_REVIEW_DEFAULTS, REMINDERS_DEFAULTS } from '#shared/config/loader.ts'
import type { DayReviewConfig, RemindersConfig } from '#shared/config/types.ts'
import { exists } from '#shared/fs/mod.ts'
import { chatActivityDays, type DayChatActivity } from '#shared/models/Chat/ChatStore/dayActivity.ts'
import { listDayChats } from '#shared/models/Chat/ChatStore/mod.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayAIChatsDir, dayDir, dayFile, fetchNowSync } from '#shared/nbfs/mod.ts'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../activity.ts'
import { nextViewVersion, type ViewVersion } from '../../viewVersion.ts'
import { formatDateLabel } from '../home/today.ts'
import { editableRow } from './editingText.ts'
import { createDayFilesRoutes, type DayFilesOptions } from './files.ts'
import isDay from './isDay.ts'
import { createItemRoutes } from './item.ts'
import type { ItemRoutesOptions } from './itemContext.ts'
import { createMostImportantRoutes } from './mostImportant.ts'
import { createNeedsResponseRoutes } from './needsResponse.ts'
import { createNoteRoutes } from './notes.ts'
import { createDayPriority, type DayPriorityOptions } from './priority.ts'
import { buildDayRecord, type DayRecord, loadOwnerNames } from './record.ts'
import { createScheduleRoutes, type ScheduleHost } from './schedule.ts'
import { readDaySummary, type DaySummary } from './summary.ts'

export interface DayRoutesOptions {
  chatActivity?: (day: string) => Promise<{ chats: DayChatActivity[]; errors: string[] }>
  /** The notebook root that saved-chat paths are shown relative to */
  markdownBaseDir: string
  /** Notebook time root — where a day's chats are filed */
  timeDir: string
  /** me/about.md — the owner's names, for telling involved messages from archival ones */
  aboutMePath?: string
  /** Test seam — production reads the notebook clock */
  today?: () => PlainDate
  planningToday?: () => PlainDate
  /** The notebook clock itself, for the hour past midnight; production reads it, tests script it */
  now?: () => ZonedDateTime
  /** Runs day:start for the page; without it the start route stays off. */
  commands?: DayCommands
  /** Test seam — production reads me/about.md */
  ownerNames?: string[]
  /** The owner's email addresses: each connected Google account and its Gmail aliases */
  ownerAddresses?: () => Promise<string[]>
  /** The day's files live under the user-data directory; without it the files routes stay off */
  files?: DayFilesOptions
  /** The day's calendar schedule for the rail; without it the schedule route stays off */
  schedule?: ScheduleHost
  workstreams?: WorkstreamStore
  /** Test seam for a failed planning write. */
  writePlanning?: ItemRoutesOptions['writePlanning']
  mostImportant?: MostImportantAI
  /** What the notebook knows about its own names, for live dictation */
  dictation?: DictationNames
  needsResponse?: NeedsResponseHost
  /** Day review recovery settings (all off by default). */
  dayReviewSettings?: () => DayReviewConfig
  /** Reminder expiry state and settings (outside the notebook); omitted disables expiry enrichment. */
  reminders?: {
    stateDir: string
    remindersFile?: string
    settings?: () => RemindersConfig
  }
  /** Re-runs `summary:day --force` when Refreshable closed days is enabled. */
  refreshSummary?: (ymd: string, signal: AbortSignal) => Promise<void>
  todoPriority?: Pick<DayPriorityOptions, 'rank' | 'context'>
  reminderPriority?: Pick<DayPriorityOptions, 'rank' | 'context'>
}

/** The day commands the pages run in-process — each exactly as the terminal runs it. */
export interface DayCommands {
  /** day:start for the day waiting to begin, run the moment Start is pressed */
  startDay: (day: PlainDate) => Promise<void>
}

/**
 * The day waiting to be started: the calendar's date, once the notebook clock
 * has run past 24:00 on the day still open. Until the next start, the open day
 * keeps everything that files — so the pages say so, and offer the start.
 */
export interface DayDue {
  ymd: string
  /** Monday … Sunday */
  weekday: string
  /** `Friday, September 27, 2030` */
  dateLabel: string
  /** Before 04:00 on the new date: a late night, not a morning, so the page only whispers */
  night: boolean
}

/** The hour the night ends — the same boundary a day with no start is assumed to begin at. */
const NIGHT_ENDS = 4

/** A day in the sidebar: what to call it, and the short stamp beside it. */
export interface DayRef {
  ymd: string
  /** "Today", "Yesterday", else the weekday */
  label: string
  /** `Fri 08-01` — the stamp beside the label */
  meta: string
  /** The day file, relative to the notebook root; null when the day has none yet */
  dayRelativePath: string | null
}

export interface SavedChatSummary {
  started?: string
  /** Relative to the notebook root */
  path: string
  time: string
  summary: string
  /** Complete exchanges attributed to the viewed day. */
  exchanges: number
  /** The chat this one branched from (relative to the notebook root) and the turn it left after; null for a chat that began on its own */
  parent: { chat: string; turn: number } | null
}

export interface DayView {
  version: ViewVersion
  today: DayRef
  /** Calendar date used by task date pickers and the scheduling boundary. */
  planningToday?: string
  /** The day waiting to be started; null while the clock and the calendar agree */
  due: DayDue | null
  /** The day on the page — today unless a past day was asked for */
  day: DayRef & { dateLabel: string }
  /** Today and the six days before it, newest first */
  days: DayRef[]
  /** Legacy homepage field; streak check-ins now use the dedicated streak report. */
  section: null
  /** Chats already filed under the day */
  chats: SavedChatSummary[]
  /** The day's plan, promises, meetings, messages, and what got done */
  record: DayRecord
  /** The saved summary's opening and meaningful moments, when the file exists. */
  summary: DaySummary | null
  /** Present on a summarized day when everyone who wrote got an answer. */
  moon?: DayMoon
  /** The calendar day before the planning day, which today's page offers for review; null without a day file. A review closes with the day's summary. */
  yesterday: { ymd: string; reviewed: boolean } | null
  /** True when Refreshable closed days is enabled in Settings so late edits stay allowed on summarized days. */
  allowSummarizedEdits?: boolean
  /** True when this summarized past day can be refreshed from the UI. */
  canRefreshSummary?: boolean
  /** Present on Today when Multi-day Catch-Up is enabled and >=2 past days are open. */
  catchUp?: { days: string[] } | null
  /**
   * The notebook clock when this view was built, `YYYY-MM-DD HH:MM`. A device that shows its saved
   * copy while this Mac is out of reach says how old the copy is. Absent before any day was started.
   */
  asOf?: string
}

const DAYS_BACK = 6

async function dayRef(day: PlainDate, offset: number, options: DayRoutesOptions): Promise<DayRef> {
  const label = offset === 0 ? 'Today' : offset === 1 ? 'Yesterday' : day.dayLong
  const file = path.join(options.timeDir, dayFile(day))
  const dayRelativePath = (await exists(file)) ? path.relative(options.markdownBaseDir, file) : null
  return { ymd: day.ymd, label, meta: `${day.dayShort} ${day.ymd.slice(5)}`, dayRelativePath }
}

/** The notebook clock: the last started day, with hours past 24 until the next start. Null when no day was ever started. */
function readClock(options: DayRoutesOptions): ZonedDateTime | null {
  try {
    return (options.now ?? (() => fetchNowSync({ timeDir: options.timeDir })))()
  } catch {
    return null
  }
}

function taskStateDir(options: DayRoutesOptions) {
  return options.files ? path.join(options.files.userDataDir, 'state') : options.reminders?.stateDir
}

function notebookToday(options: DayRoutesOptions): PlainDate {
  if (options.today) return options.today()
  return readClock(options)?.plainDateTime.plainDate ?? PlainDate.today()
}

function planningToday(options: DayRoutesOptions): PlainDate {
  if (options.planningToday) return options.planningToday()
  if (options.today && !options.now) return options.today()
  const now = readClock(options)
  return now ? planningDate(now) : PlainDate.today()
}

/** The calendar day waiting to be started, when the clock has moved past the notebook's day. */
function dueDay(options: DayRoutesOptions, today: PlainDate): DayDue | null {
  const due = planningToday(options)
  if (PlainDate.compare(due, today) <= 0) return null
  const hour = Number(readClock(options)?.time.split(':')[0] ?? NIGHT_ENDS)
  return { ymd: due.ymd, weekday: due.dayLong, dateLabel: formatDateLabel(due), night: hour % 24 < NIGHT_ENDS }
}

/** Attach approximate expiry countdowns to open ad-hoc reminders on Today when expiry is enabled. */
async function enrichReminderExpiries(
  options: DayRoutesOptions,
  day: PlainDate,
  today: PlainDate,
  record: DayRecord,
): Promise<void> {
  if (!options.reminders || day.ymd !== today.ymd || record.summarized) return
  const settings = options.reminders.settings?.() ?? REMINDERS_DEFAULTS
  if (!settings.autoRollover || settings.expireDays <= 0) return

  record.reminderExpireDays = settings.expireDays
  const nowZdt = readClock(options) ?? new ZonedDateTime()
  const file = path.join(options.timeDir, dayFile(day))
  const dayContent = await readOptional(file)
  const dayDoc = dayContent !== undefined ? DayDocument.fromMarkdown(dayContent) : null
  const rawTz =
    dayDoc && typeof dayDoc.yaml['tz'] === 'string' && dayDoc.yaml['tz'].trim()
      ? dayDoc.yaml['tz'].trim()
      : dayDoc && typeof dayDoc.yaml['timezone'] === 'string' && dayDoc.yaml['timezone'].trim()
        ? dayDoc.yaml['timezone'].trim()
        : null
  const dayTz = rawTz ?? nowZdt.timezone
  const nowMs = nowZdt.epochMilliseconds
  const dayStartedMs = dayStartedEpochMs(day.ymd, record.started, dayTz)
  const dayFirstActiveMs =
    dayStartedMs !== null
      ? await recordDayActive(options.reminders.stateDir, day.ymd, nowMs, dayTz, dayStartedMs)
      : null

  const openReminders = record.reminders.filter((item) => !item.done)
  if (openReminders.length === 0) return

  const recurringKeys = await loadRecurringReminderKeys(options.reminders.remindersFile)
  const addressed = openReminders.map((item) => {
    let block = item.raw
    if (dayContent !== undefined) {
      try {
        block = editableRow(dayContent, item.list, item.raw, item.occurrence).block
      } catch {
        /* Fallback to item.raw when block lookup fails. */
      }
    }
    const key = normalizeReminderKey(block)
    const titleKey = blockRaw(block)
    return { item, key, isRecurring: recurringKeys.has(titleKey) }
  })

  const nonRecurring = addressed.filter((entry) => !entry.isRecurring)
  if (nonRecurring.length === 0) return

  const itemsState = await updateReminderState(options.reminders.stateDir, dayTz, (state) => {
    let dirty = false
    const fresh = metadataForNow(nowZdt)
    for (const entry of nonRecurring) {
      if (entry.key && !state.items[entry.key]) {
        state.items[entry.key] = fresh
        dirty = true
      }
    }
    return { result: { ...state.items }, dirty }
  })

  for (const entry of nonRecurring) {
    const createdAtMs = parseInstantMs(itemsState[entry.key]?.createdAt) ?? nowMs
    entry.item.expiry = computeReminderExpiry({
      createdAtMs,
      expireDays: settings.expireDays,
      nowMs,
      timezone: dayTz,
      dayStartedMs,
      dayFirstActiveMs,
    })
  }
}

/** The view of one day: today by default, or the day named by `ymd`. */
export async function buildDayView(options: DayRoutesOptions, ymd?: string): Promise<DayView> {
  const version = nextViewVersion()
  const clock = readClock(options)
  const today = notebookToday(options)
  const day = ymd ? new PlainDate(ymd) : today
  const days = await Promise.all(
    Array.from({ length: DAYS_BACK + 1 }, (_, offset) => dayRef(today.addDays(-offset), offset, options)),
  )
  const ref = days.find((d) => d.ymd === day.ymd) ?? (await dayRef(day, DAYS_BACK + 1, options))

  const dayDirPath = path.join(options.timeDir, dayDir(day))
  const [saved, record, summary] = await Promise.all([
    listDayChats(path.join(options.timeDir, dayAIChatsDir(day))),
    buildDayRecord({
      day,
      timeDir: options.timeDir,
      stateDir: taskStateDir(options),
      dayDirPath,
      markdownBaseDir: options.markdownBaseDir,
      ownerNames: options.ownerNames ?? (await loadOwnerNames(options.aboutMePath)),
      ownerAddresses: await options.ownerAddresses?.(),
    }),
    readDaySummary(dayDirPath, options.markdownBaseDir),
  ])
  const chats: SavedChatSummary[] = saved
    .filter((c) => c.parent?.kind !== 'thread')
    .map((c) => ({
      path: path.relative(options.markdownBaseDir, c.path),
      time: c.time,
      summary: c.summary,
      exchanges: c.exchanges,
      parent: c.parent,
    }))
  if (options.chatActivity) {
    const activity = await options.chatActivity(day.ymd)
    for (const chat of activity.chats) {
      if (!chat.path || chat.parent?.kind === 'thread') continue
      const relative = path.relative(options.markdownBaseDir, chat.path)
      const existing = chats.findIndex((item) => item.path === relative)
      const row: SavedChatSummary = {
        path: relative,
        summary: chat.title,
        started: chat.started,
        time: chatActivityDays(chat.messages)[day.ymd]?.when ?? '',
        exchanges: Math.floor(chat.messages.length / 2),
        parent: chat.parent,
      }
      if (existing < 0) chats.push(row)
      else chats[existing] = row
    }
  }

  if (options.workstreams) {
    for (const key of ['mostImportant', 'commitments', 'todos', 'reminders', 'done'] as const) {
      record[key] = await resolveWorkstreamDayItems(
        options.workstreams,
        day.ymd,
        record.summarized ? null : today.ymd,
        record[key],
      )
    }
  }

  await enrichReminderExpiries(options, day, today, record)

  const reviewSettings = options.dayReviewSettings?.() ?? DAY_REVIEW_DEFAULTS
  if (summary && reviewSettings.autoRefreshSummaries) {
    const freshness = await checkSummaryFreshness(dayDirPath)
    summary.stale = freshness.stale
  }

  const moon = summary && ((await options.needsResponse?.moon(day.ymd)) ?? null)

  const planningDay = planningToday(options)
  const yesterday = planningDay.addDays(-1)
  const yesterdayFile = path.join(options.timeDir, dayFile(yesterday))
  let catchUp: { days: string[] } | null = null
  if (reviewSettings.multiDayCatchUp && day.ymd === planningDay.ymd) {
    const openDays = await findOpenPastDays({ timeDir: options.timeDir, today: planningDay, maxDaysBack: 14 })
    if (openDays.length >= 2) catchUp = { days: openDays }
  }
  return {
    version,
    today: days[0],
    planningToday: planningDay.ymd,
    due: dueDay(options, today),
    day: { ...ref, dateLabel: formatDateLabel(day) },
    days,
    section: null,
    chats,
    record,
    summary,
    ...(moon ? { moon } : {}),
    yesterday: (await exists(yesterdayFile))
      ? { ymd: yesterday.ymd, reviewed: await hasDaySummary(yesterdayFile) }
      : null,
    ...(reviewSettings.autoRefreshSummaries ? { allowSummarizedEdits: true } : {}),
    ...(reviewSettings.autoRefreshSummaries && options.refreshSummary && summary && day.ymd < planningDay.ymd
      ? { canRefreshSummary: true }
      : {}),
    ...(catchUp ? { catchUp } : {}),
    ...(clock ? { asOf: clock.plainDateTime.toString() } : {}),
  }
}

export function createDayRoutes(options: DayRoutesOptions): Hono {
  const app = new Hono()
  const priority = createDayPriority({
    markdownBaseDir: options.markdownBaseDir,
    timeDir: options.timeDir,
    stateDir: options.files ? path.join(options.files.userDataDir, 'state', 'todo-priority') : undefined,
    time: () => (options.today && !options.now ? '' : (readClock(options)?.time ?? '')),
    ...options.todoPriority,
  })
  const reminders = createDayPriority(
    {
      markdownBaseDir: options.markdownBaseDir,
      timeDir: options.timeDir,
      stateDir: options.files ? path.join(options.files.userDataDir, 'state', 'reminder-priority') : undefined,
      time: () => (options.today && !options.now ? '' : (readClock(options)?.time ?? '')),
      ...options.reminderPriority,
    },
    'reminders',
  )
  const view = async (ymd?: string) => reminders.apply(await priority.apply(await buildDayView(options, ymd)))
  app.route(
    '/',
    priority.routes(async (ymd) => reminders.apply(await buildDayView(options, ymd))),
  )
  app.route(
    '/',
    reminders.routes(async (ymd) => priority.apply(await buildDayView(options, ymd))),
  )
  app.onError((error, c) =>
    c.json(
      { error: error.message },
      error instanceof WorkstreamError || error instanceof OutboxError ? error.status : 500,
    ),
  )
  // Mounted before `/:ymd` so `/day/needs-response` never hits the date wildcard.
  if (options.needsResponse) app.route('/', createNeedsResponseRoutes(options.needsResponse))
  else app.get('/needs-response', (c) => c.json({ items: [], lastScanAt: null }))
  app.get('/', async (c) => c.json(await view()))
  app.get('/:ymd', async (c) => {
    const ymd = c.req.param('ymd')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    return c.json(await view(ymd))
  })
  // Poll just the saved file while reading; the rest of the day's record need not be rebuilt.
  app.get('/:ymd/summary', async (c) => {
    const ymd = c.req.param('ymd')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    const dir = path.join(options.timeDir, dayDir(new PlainDate(ymd)))
    const summary = await readDaySummary(dir, options.markdownBaseDir)
    if (summary && (options.dayReviewSettings?.() ?? DAY_REVIEW_DEFAULTS).autoRefreshSummaries) {
      summary.stale = (await checkSummaryFreshness(dir)).stale
    }
    return c.json({ summary })
  })
  const refreshingSummaries = new Map<string, Promise<void>>()
  app.post('/:ymd/summary/refresh', async (c) => {
    const origin = c.req.header('origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site') {
      return c.json({ error: 'Open the day from the Sky app.' }, 403)
    }
    const ymd = c.req.param('ymd')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    const settings = options.dayReviewSettings?.() ?? DAY_REVIEW_DEFAULTS
    if (!settings.autoRefreshSummaries || !options.refreshSummary) {
      return c.json({ error: 'Enable Refreshable closed days in Settings to refresh summaries.' }, 409)
    }
    if (ymd >= planningToday(options).ymd) {
      return c.json({ error: 'Only past summarized days can be refreshed.' }, 409)
    }
    const file = path.join(options.timeDir, dayFile(new PlainDate(ymd)))
    if (!(await hasDaySummary(file))) {
      return c.json({ error: 'This day does not have a saved summary yet.' }, 409)
    }
    let pending = refreshingSummaries.get(ymd)
    if (!pending) {
      const release = hold('refreshing day summary')
      const abort = new AbortController()
      pending = options.refreshSummary(ymd, abort.signal).finally(() => {
        refreshingSummaries.delete(ymd)
        release()
      })
      refreshingSummaries.set(ymd, pending)
    }
    try {
      await pending
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 500)
    }
    return c.json(await view(ymd))
  })
  const commands = options.commands
  if (commands) {
    // Starting the day that is waiting: day:start the moment Start is pressed, as the week page runs it.
    app.post('/:ymd/start', async (c) => {
      const ymd = c.req.param('ymd')
      if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
      const view = await buildDayView(options, ymd)
      if (view.record.started) return c.json({ error: 'This day has already started.', view }, 409)
      if (ymd > planningToday(options).ymd)
        return c.json({ error: `${new PlainDate(ymd).dayLong} has not come yet.`, view }, 409)
      try {
        await commands.startDay(new PlainDate(ymd))
      } catch (error) {
        return c.json({ error: (error as Error).message, view: await buildDayView(options, ymd) }, 422)
      }
      return c.json(await buildDayView(options, ymd))
    })
  }

  // The day view's writes to one item — checkbox, delete, undo — each answering with the fresh view.
  app.route(
    '/',
    createItemRoutes({
      timeDir: options.timeDir,
      markdownBaseDir: options.markdownBaseDir,
      taskStateDir: taskStateDir(options),
      stateDir: options.files ? path.join(options.files.userDataDir, 'day-planning') : undefined,
      reminderState: options.reminders
        ? {
            stateDir: options.reminders.stateDir,
            now: () => readClock(options) ?? new ZonedDateTime(),
            expireDays: () => (options.reminders?.settings?.() ?? REMINDERS_DEFAULTS).expireDays,
          }
        : undefined,
      writePlanning: options.writePlanning,
      today: () => planningToday(options),
      view: (ymd) => view(ymd),
      workstreams: options.workstreams,
      dictation: options.dictation,
      allowSummarizedEdits: () => (options.dayReviewSettings?.() ?? DAY_REVIEW_DEFAULTS).autoRefreshSummaries,
    }),
  )
  // The day's files: listed, served, kept from a drop, put back, removed.
  if (options.files) app.route('/', createDayFilesRoutes(options.files))
  // The day's schedule: the calendar's meetings against the notebook clock, for the rail.
  if (options.schedule) app.route('/', createScheduleRoutes(options.schedule))
  // A note written on the day's page: its first save files it under the day, as notes:new does.
  app.route(
    '/',
    createNoteRoutes({
      timeDir: options.timeDir,
      markdownBaseDir: options.markdownBaseDir,
      stateDir: options.files ? path.join(options.files.userDataDir, 'day-planning') : undefined,
      dayLockDir: options.workstreams?.stateDir,
      clock: () => readClock(options),
    }),
  )
  app.route(
    '/',
    createMostImportantRoutes({
      timeDir: options.timeDir,
      markdownBaseDir: options.markdownBaseDir,
      stateDir: options.files ? path.join(options.files.userDataDir, 'day-planning') : undefined,
      writePlanning: options.writePlanning,
      today: options.today ?? (() => fetchNowSync().plainDateTime.plainDate),
      view: (ymd) => view(ymd),
      workstreams: options.workstreams,
      ai: options.mostImportant,
    }),
  )
  return app
}
