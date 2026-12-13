/**
 * The day view's writes to one list item: the checkbox that strikes or
 * un-strikes it, the × (or the phone's swipe) that takes it out, and the
 * Undo that puts it back. Each answers with the fresh view so the page
 * renders what the file now says. The edits are the Day model's, beside
 * `isItemDone`: completion changes one line, then groups finished tasks first.
 * Reordering carries whole task blocks; the rest of the file stays intact.
 */

import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { Hono, type MiddlewareHandler } from 'hono'
import { decisionOfStep, markFirstStep } from '#commands/all/decisions/lib/firstStep.ts'
import { setMostImportantComplete } from '#lib/mostImportant/store.ts'
import { hash, withLock } from '#lib/outbox/files.ts'
import { updateWorkstreamDay, workstreamDayReference, workstreamDayRemoval } from '#lib/workstreams/day.ts'
import { writeTextFile } from '#shared/fs/mod.ts'
import { logger } from '#shared/log.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import { createItemCategoryRoutes } from './category.ts'
import { createDictationRoutes } from './dictation.ts'
import { createEditingRoutes } from './editing.ts'
import { ItemEditError } from './editingText.ts'
import isDay from './isDay.ts'
import { bodyOf, dayFileOf, type ItemRoutesOptions } from './itemContext.ts'
import { offlineRequest } from './offline.ts'
import { orderPlanList } from './order.ts'
import { createDayOrganizer } from './organizing.ts'
import { createPlanningRoutes } from './planning.ts'
import { createReminderActionRoutes } from './reminderActions.ts'
import { createRowActions } from './rowActions.ts'

type ItemAddress = Record<string, unknown> & { list: string; raw: string }
const logFirstStep = logger('day.first-step')

function isItemAddress(body: Record<string, unknown> | null): body is ItemAddress {
  return body !== null && typeof body.list === 'string' && typeof body.raw === 'string'
}

export function createItemRoutes(options: ItemRoutesOptions): Hono {
  const app = new Hono()
  const firstStep = async (raw: string, list: string, day: string, done: boolean) => {
    const name = decisionOfStep(raw)
    if (!name) return
    await markFirstStep({
      name,
      done,
      day,
      list,
      decisionsDir: path.join(options.markdownBaseDir, 'decisions'),
      timeDir: options.timeDir,
    }).catch((error) =>
      logFirstStep.warn('Could not update the decision behind a first step {name}: {error}', {
        name,
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  }
  const rows = createRowActions(options, firstStep)
  app.onError((error, c) => c.json({ error: error.message }, error instanceof ItemEditError ? error.status : 500))
  const guard: MiddlewareHandler = async (c, next) => {
    if (
      c.req.method !== 'POST' ||
      !/\/item(?:\/(?:delete|restore|add|pull|undo|outcome|next\/delete|row\/undo|edit(?:\/undo)?|reminder\/keep(?:\/undo)?|organize\/(?:move|reorder|order|priority|undo)))?$/.test(
        c.req.path,
      )
    )
      return next()
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ error: 'Open the day from the Sky app.' }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json'))
      return c.json({ error: 'Expected a JSON request.' }, 400)
    const ymd = /\/(\d{4}-\d\d-\d\d)\/item(?:\/|$)/.exec(c.req.path)?.[1] ?? ''
    const stateDir = options.stateDir ?? path.join(tmpdir(), `sky-day-${hash(options.timeDir)}`)
    // Next lists are shared across days; keep these locks outside the synced notebook.
    await withLock(path.join(stateDir, 'planning.lock'), async () => {
      const apply = () => offlineRequest(c, options, stateDir, ymd, next)
      if (options.workstreams && isDay(ymd))
        return withLock(path.join(options.workstreams.stateDir, `day-${ymd}.lock`), apply)
      await apply()
    })
  }
  app.use('*', guard)

  // The checkbox: mark one item done (strike) or not (un-strike).
  app.post('/:ymd/item', async (c) => {
    const body = await bodyOf(c)
    if (!isItemAddress(body) || typeof body.done !== 'boolean')
      return c.json({ error: 'expected {list, raw, done}' }, 400)
    if (body.occurrence !== undefined && !workstreamDayReference(body.raw)) return rows.change(c, body, body.done)
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const result = DayDocument.toggleItem(day.content, body.list, body.raw, body.done)
    if (result.kind === 'missing') return c.json({ error: 'no such item — the day changed under the view' }, 404)
    if (options.workstreams)
      await updateWorkstreamDay(
        { store: options.workstreams, timeDir: options.timeDir },
        {
          day: day.ymd,
          raw: body.raw,
          action: body.done ? 'done' : 'reopen',
        },
      )
    const content = orderPlanList(result.kind === 'written' ? result.content : day.content, body.list)
    const rollback = await setMostImportantComplete(options.timeDir, day.file, body.raw, body.done, day.content)
    try {
      if (content !== day.content) await writeTextFile(day.file, content)
    } catch (error) {
      await rollback()
      throw error
    }
    // A decision's first step: checking it off marks the decision actioned, and opening it again takes that back.
    await firstStep(body.raw, body.list, day.ymd, body.done)
    return c.json(await options.view(day.ymd))
  })

  // The × on a row, or a swipe on the phone: the item leaves the day file.
  // The answer carries where it was, so Undo can put it back there.
  app.post('/:ymd/item/delete', async (c) => {
    const body = await bodyOf(c)
    if (!isItemAddress(body)) return c.json({ error: 'expected {list, raw}' }, 400)
    if (body.occurrence !== undefined && !workstreamDayReference(body.raw)) return rows.change(c, body)
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const result = DayDocument.deleteItem(day.content, body.list, body.raw)
    if (result.kind === 'missing') {
      const removed = options.workstreams ? await workstreamDayRemoval(options.workstreams, day.ymd, body.raw) : null
      if (removed) return c.json({ at: removed.at, view: await options.view(day.ymd) })
      return c.json({ error: 'no such item — the day changed under the view' }, 404)
    }
    if (options.workstreams)
      await updateWorkstreamDay(
        { store: options.workstreams, timeDir: options.timeDir },
        {
          day: day.ymd,
          raw: body.raw,
          action: 'remove',
          at: result.at,
        },
      )
    await writeTextFile(day.file, result.content)
    return c.json({ at: result.at, view: await options.view(day.ymd) })
  })

  // Undo of a delete: the item goes back at the place the delete reported.
  app.post('/:ymd/item/restore', async (c) => {
    const body = await bodyOf(c)
    if (!isItemAddress(body) || typeof body.at !== 'number' || !Number.isInteger(body.at) || body.at < 0) {
      return c.json({ error: 'expected {list, raw, at}' }, 400)
    }
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const result = DayDocument.restoreItem(day.content, body.list, body.raw, body.at)
    if (result.kind === 'missing') return c.json({ error: 'no such list — the day changed under the view' }, 404)
    if (options.workstreams)
      await updateWorkstreamDay(
        { store: options.workstreams, timeDir: options.timeDir },
        {
          day: day.ymd,
          raw: body.raw,
          action: 'restore',
        },
      )
    const content = orderPlanList(result.kind === 'written' ? result.content : day.content, body.list)
    if (content !== day.content) await writeTextFile(day.file, content)
    return c.json(await options.view(day.ymd))
  })

  app.route('/', rows.routes)
  app.route('/', createItemCategoryRoutes())
  app.route('/', createDictationRoutes(options.timeDir, undefined, options.dictation))
  app.route('/', createPlanningRoutes(options))
  const organizer = createDayOrganizer(options)
  app.route('/', organizer.routes)
  app.route('/', createEditingRoutes(options, organizer))
  app.route('/', createReminderActionRoutes(options))
  return app
}
