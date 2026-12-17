import * as path from 'node:path'
import type { Context } from 'hono'
import type { DictationNames } from '#lib/dictation/names.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import { exists, readTextFile } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import isDay from './isDay.ts'
import type { DayView } from './mod.ts'

export interface ReminderStateHook {
  stateDir: string
  now: () => ZonedDateTime
  expireDays: () => number
}

export interface ItemRoutesOptions {
  /** Notebook time root — where the day files are */
  timeDir: string
  /** The view to answer with once the file is written */
  view: (ymd: string) => Promise<DayView>
  workstreams?: WorkstreamStore
  /** What the notebook knows about its own names, for live dictation; without it names go unchecked */
  dictation?: DictationNames
  markdownBaseDir: string
  stateDir?: string
  taskStateDir?: string
  /** Reminder expiry state store, clock, and configured expireDays (outside the synced notebook). */
  reminderState?: ReminderStateHook
  today: () => PlainDate
  /** Test seam for a failed multi-file write. */
  writePlanning?: (file: string, content: string) => Promise<void>
  /** When true, summarized days allow late edits instead of returning 409 (default: false). */
  allowSummarizedEdits?: () => boolean
}

/** The day file the request addresses, read — or the refusal to send instead. */
export async function dayFileOf(
  c: Context,
  options: ItemRoutesOptions,
  allowMissing = false,
): Promise<{ ymd: string; file: string; content: string; exists: boolean } | Response> {
  const ymd = c.req.param('ymd') ?? ''
  if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
  const file = path.join(options.timeDir, dayFile(new PlainDate(ymd)))
  const present = await exists(file)
  if (!present && !allowMissing) return c.json({ error: `no day file for ${ymd}` }, 404)
  const content = present ? await readTextFile(file) : DayDocument.createFutureDay(new PlainDate(ymd)).toMarkdown()
  if (!options.allowSummarizedEdits?.() && (await hasDaySummary(file))) {
    return c.json(
      { error: 'This day has a saved summary. Remove its summary to edit tasks again.', view: await options.view(ymd) },
      409,
    )
  }
  return { ymd, file, content, exists: present }
}

/** The body as an object, or null when it is not one. */
export async function bodyOf(c: Context): Promise<Record<string, unknown> | null> {
  const body = (await c.req.json().catch(() => null)) as unknown
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : null
}
