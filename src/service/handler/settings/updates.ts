import { Hono } from 'hono'
import { validRunUrl } from '#lib/upgrade/ci.ts'
import { readPlan } from '#lib/upgrade/plan.ts'
import type { Assessment } from '#lib/upgrade/review.ts'
import { setPolicy, validPolicy, type Installation, type UpdatePolicy } from '#lib/upgrade/state.ts'
import { dismiss, history, status, type UpdateEvent } from '#lib/upgrade/status.ts'

export interface UpdateSettings {
  headless: boolean
  policy: UpdatePolicy
  buildHead: string | null
  checkpoint: string | null
  event: UpdateEvent | null
  notice: UpdateEvent | null
  recent: UpdateEvent[]
}

export interface PlanSummary {
  summary: string
  changes: Assessment['changes']
  files: number
  target: string
}

function sanitizeEvent(event: UpdateEvent): UpdateEvent {
  const gate = event.gate === 'autonomous-ready' || event.gate === 'personal-ready' ? event.gate : undefined
  const runUrl = validRunUrl(event.runUrl)
  if (gate === event.gate && runUrl === event.runUrl) return event
  const clean: UpdateEvent = {
    id: event.id,
    at: event.at,
    phase: event.phase,
    message: event.message,
  }
  if (event.target !== undefined) clean.target = event.target
  if (event.plan !== undefined) clean.plan = event.plan
  if (gate) clean.gate = gate
  if (runUrl) clean.runUrl = runUrl
  return clean
}

export function createUpdateRoutes(install: Installation, headless: boolean) {
  const app = new Hono()
  const read = async (): Promise<UpdateSettings> => {
    const state = await status(install)
    return {
      headless,
      policy: state.policy,
      buildHead: state.buildHead,
      checkpoint: state.lastMigratedHead,
      event: state.event ? sanitizeEvent(state.event) : null,
      notice: state.notice ? sanitizeEvent(state.notice) : null,
      recent: (await history(install)).slice(0, 10).map(sanitizeEvent),
    }
  }
  app.onError((error, c) => c.json({ message: error.message }, 500))
  app.get('/', async (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(await read())
  })
  app.get('/plan/:id', async (c) => {
    c.header('Cache-Control', 'no-store')
    const plan = await readPlan(install, c.req.param('id')).catch(() => null)
    if (!plan) return c.json({ message: 'This plan is unavailable. Run sky upgrade:plan to review a fresh copy.' }, 404)
    return c.json({
      summary: plan.assessment.summary,
      changes: plan.assessment.changes,
      files: plan.edits.length,
      target: plan.range.target,
    } satisfies PlanSummary)
  })
  app.put('/', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (
      typeof body?.automatic !== 'boolean' ||
      typeof body.migrate !== 'boolean' ||
      !c.req.header('Content-Type')?.startsWith('application/json')
    ) {
      return c.json({ message: 'Choose whether Sky may automatically update the app and change notebook files.' }, 400)
    }
    if (!validPolicy(body.previous)) return c.json({ message: 'Reopen About Sky to load the current settings.' }, 409)
    const mode = body.previous.mode === 'off' ? (headless ? 'autonomous' : 'personal') : body.previous.mode
    const changed = await setPolicy(
      install,
      {
        mode: body.automatic ? mode : 'off',
        migrate: body.migrate,
      },
      body.previous,
    )
    if (!changed) {
      return c.json(
        { message: 'Update settings changed on another device. Reopen About Sky before changing them.' },
        409,
      )
    }
    return c.json(await read())
  })
  app.post('/dismiss/:id', async (c) => {
    await dismiss(install, c.req.param('id'))
    return c.json(await read())
  })
  return app
}
