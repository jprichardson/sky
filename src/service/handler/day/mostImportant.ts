import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { createMostImportantAI } from '#lib/mostImportant/ai.ts'
import { saveMostImportant } from '#lib/mostImportant/store.ts'
import {
  MAX_MI_QUESTIONS,
  MostImportantError,
  type MIDraft,
  type MIDraftInput,
  type MostImportantAI,
} from '#lib/mostImportant/types.ts'
import { hash } from '#lib/outbox/files.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { touch } from '../../activity.ts'
import isDay from './isDay.ts'
import type { ItemRoutesOptions } from './itemContext.ts'
import {
  MostImportantSessions,
  type MIDraftSnapshot,
  type MIJobEvent,
  type MIJobHandle,
} from './mostImportantSession.ts'

const singleLine = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((value) => !/[\r\n]/.test(value))
const suggestion = z.object({ summary: singleLine, reason: z.string().max(4000) })
const suggestions = z.object({
  previous: z.array(suggestion).max(100).default([]),
  feedback: z.string().max(12000).optional(),
  append: z.boolean().optional(),
})
const interview = z.object({
  statement: z.string().trim().min(1).max(12000),
  answers: z.array(z.object({ question: z.string().max(4000), answer: z.string().max(16000) })).max(MAX_MI_QUESTIONS),
  autoDraft: z.boolean().optional(),
})
const draft = z.object({
  summary: singleLine,
  dueBy: z.string().trim().max(160),
  body: z.string().trim().min(1).max(100000),
})
const synthesis = interview.extend({ previous: draft.optional(), feedback: z.string().max(12000).optional() })
const save = z.object({ draft, requestId: z.uuid() })
const activity = z.object({ id: z.uuid(), active: z.boolean() })
const looseDraft = z.object({
  summary: z.string().max(2000),
  dueBy: z.string().max(160),
  body: z.string().max(100000),
})
const draftSnapshot = z.object({
  step: z.enum(['choose', 'write', 'interview', 'review']),
  suggestions: z.array(suggestion).max(100),
  visible: z.number().int().min(0).max(100),
  context: z.string().max(12000),
  statement: z.string().max(12000),
  answers: z.array(z.object({ question: z.string().max(4000), answer: z.string().max(16000) })).max(MAX_MI_QUESTIONS),
  question: z.string().max(4000).nullable(),
  answer: z.string().max(16000),
  draft: looseDraft.nullable(),
  feedback: z.string().max(12000),
  direction: z.string().max(12000),
  saveRequest: z.object({ id: z.string().max(128), payload: z.string().max(120000) }).optional(),
})
const stateSync = z.object({
  draft: draftSnapshot,
  baseRevision: z.number().int().min(0).optional(),
  cancelSuggest: z.boolean().optional(),
})
const MI_ACTIVITY_HOLD_MS = 120_000

export function createMostImportantRoutes(options: ItemRoutesOptions & { ai?: MostImportantAI }): Hono {
  const app = new Hono()
  const ai = options.ai ?? createMostImportantAI()
  const sessions = new MostImportantSessions(options.stateDir)
  const released = new Map<string, ReturnType<typeof setTimeout>>()
  const activeLeases = new Map<string, Set<string>>()
  const markReleased = (key: string) => {
    clearTimeout(released.get(key))
    const timer = setTimeout(() => released.delete(key), MI_ACTIVITY_HOLD_MS)
    timer.unref()
    released.set(key, timer)
  }
  const trackLease = (ymd: string, key: string) => {
    let keys = activeLeases.get(ymd)
    if (!keys) {
      keys = new Set()
      activeLeases.set(ymd, keys)
    }
    keys.add(key)
  }
  const untrackLease = (ymd: string, key: string) => {
    const keys = activeLeases.get(ymd)
    if (!keys) return
    keys.delete(key)
    if (keys.size === 0) activeLeases.delete(ymd)
  }
  const releaseDayLeases = (ymd: string) => {
    const keys = activeLeases.get(ymd)
    if (!keys) return
    for (const key of keys) {
      markReleased(key)
      touch(key, 'creating a most important', 0)
    }
    activeLeases.delete(ymd)
  }

  const startDraftJob = (ymd: string, date: PlainDate, input: MIDraftInput): MIJobHandle<{ draft: MIDraft }> => {
    const isRefine = Boolean(input.previous)
    const subject = input.previous?.summary.trim() || input.statement.trim()
    return sessions.runJob(ymd, {
      action: isRefine ? 'refine' : 'draft',
      subject,
      dedupeKey: JSON.stringify({
        statement: input.statement,
        answers: input.answers,
        previous: input.previous ?? null,
        feedback: input.feedback ?? '',
      }),
      beforeStart: (current): MIDraftSnapshot =>
        input.previous
          ? {
              ...current,
              step: 'review',
              statement: input.statement,
              answers: input.answers,
              draft: input.previous,
              feedback: input.feedback ?? current.feedback,
            }
          : {
              ...current,
              step: 'interview',
              statement: input.statement,
              answers: input.answers,
              question: null,
              answer: '',
            },
      execute: async (progress) => ({ draft: await ai.draft(date, input, progress) }),
      onSuccess: (session, result) => sessions.applyDraft(session, result.draft),
    })
  }

  app.use('/:ymd/mi/*', bodyLimit({ maxSize: 256_000 }))
  app.use('/:ymd/mi/*', async (c, next) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ error: 'Open the day from the Sky app.' }, 403)
    if (c.req.method === 'GET') {
      await next()
      return
    }
    if (c.req.method !== 'POST' || !c.req.header('Content-Type')?.startsWith('application/json'))
      return c.json({ error: 'Expected a JSON request.' }, 400)
    await next()
  })
  app.onError((error, c) => c.json({ error: error.message }, error instanceof MostImportantError ? error.status : 500))

  app.get('/:ymd/mi/session', async (c) => {
    const ymd = c.req.param('ymd')
    if (!isDay(ymd)) return c.json({ error: 'Choose a valid day.' }, 400)
    c.header('Cache-Control', 'no-store')
    return c.json(await sessions.snapshot(ymd))
  })

  app.post('/:ymd/mi/:action', async (c) => {
    const ymd = c.req.param('ymd')
    if (!isDay(ymd)) return c.json({ error: 'Choose a valid day.' }, 400)
    const date = new PlainDate(ymd)
    const body: unknown = await c.req.json().catch(() => null)
    const action = c.req.param('action')
    if (action === 'activity') {
      const input = activity.safeParse(body)
      if (!input.success) return c.json({ error: 'Invalid creation session.' }, 400)
      // Renewed while the composer is open, including time spent answering and reviewing.
      // A lost tab expires instead of preventing every future service reload.
      // Once a creation session releases, ignore stale renewals for that ID that arrive out of order.
      const key = `most-important:${ymd}:${input.data.id}`
      if (!input.data.active) {
        markReleased(key)
        untrackLease(ymd, key)
        touch(key, 'creating a most important', 0)
        return c.json({ active: false })
      }
      if (released.has(key)) return c.json({ active: false })
      trackLease(ymd, key)
      touch(key, 'creating a most important', MI_ACTIVITY_HOLD_MS)
      return c.json({ active: true })
    }
    if (action === 'state') {
      const input = stateSync.safeParse(body)
      if (!input.success) return c.json({ error: 'Invalid creation draft.' }, 400)
      return c.json(
        await sessions.syncDraft(ymd, input.data.draft, {
          baseRevision: input.data.baseRevision,
          cancelSuggest: input.data.cancelSuggest,
        }),
      )
    }
    if (action === 'discard') {
      releaseDayLeases(ymd)
      return c.json(await sessions.discard(ymd))
    }
    if (action !== 'save' && (await hasDaySummary(path.join(options.timeDir, dayFile(date)))))
      return c.json(
        {
          error:
            'This day has a saved summary. Your draft is still available; choose another day or remove the summary.',
        },
        409,
      )
    const respond = async <T extends object>(start: (isDisconnected: () => boolean) => MIJobHandle<T>) => {
      if (!c.req.header('Accept')?.includes('text/event-stream')) {
        const job = start(() => false)
        return c.json(await job.promise)
      }
      let disconnected = false
      const job = start(() => disconnected)
      const buffered: MIJobEvent[] = []
      let flush: ((event: MIJobEvent) => void) | null = null
      const unsubscribe = job.subscribe((event) => {
        if (flush) flush(event)
        else buffered.push(event)
      })
      return streamSSE(c, async (stream) => {
        let chain = Promise.resolve()
        const finished = Promise.withResolvers<void>()
        const send = (event: string, data: unknown) => {
          if (disconnected) return
          const json = JSON.stringify(data)
          chain = chain.then(() =>
            stream.writeSSE({ event, data: json }).catch(() => {
              disconnected = true
              finished.resolve()
            }),
          )
        }
        const handleEvent = (event: MIJobEvent) => {
          send(event.event, event.data)
          if (event.event === 'result' || event.event === 'error') finished.resolve()
        }
        stream.onAbort(() => {
          disconnected = true
          finished.resolve()
        })
        send('started', {})
        for (const event of buffered) handleEvent(event)
        buffered.length = 0
        flush = handleEvent
        // A quiet model is still working. A heartbeat lets the client detect a lost connection.
        const heartbeat = setInterval(() => send('heartbeat', {}), 10_000)
        try {
          await finished.promise
        } finally {
          clearInterval(heartbeat)
          unsubscribe()
          await chain
        }
      })
    }
    switch (action) {
      case 'suggest': {
        const input = suggestions.safeParse(body)
        if (!input.success) return c.json({ error: 'The suggestion request is invalid.' }, 400)
        return respond(() =>
          sessions.runJob(ymd, {
            action: 'suggest',
            dedupeKey: JSON.stringify({
              previous: input.data.previous.map((item) => item.summary),
              feedback: input.data.feedback ?? '',
              append: Boolean(input.data.append),
            }),
            beforeStart: (current) => ({
              ...current,
              step: 'choose',
              suggestions: input.data.previous.length ? input.data.previous : current.suggestions,
              direction: input.data.feedback ?? current.direction,
            }),
            execute: (progress) => ai.suggest(date, input.data, progress),
            onSuccess: (session, result) => sessions.applySuggestions(session, result, input.data),
          }),
        )
      }
      case 'question': {
        const input = interview.safeParse(body)
        if (!input.success) return c.json({ error: 'The interview is invalid.' }, 400)
        return respond((isDisconnected) =>
          sessions.runJob(ymd, {
            action: 'question',
            subject: input.data.statement,
            beforeStart: (current) => ({
              ...current,
              step: 'interview',
              statement: input.data.statement,
              answers: input.data.answers,
              question: null,
              answer: '',
            }),
            execute: async (progress) => ({
              question:
                input.data.answers.length >= MAX_MI_QUESTIONS ? null : await ai.question(date, input.data, progress),
            }),
            onSuccess: (session, result) => {
              sessions.applyQuestion(session, result.question)
              if (input.data.autoDraft && result.question === null && isDisconnected()) {
                startDraftJob(ymd, date, { statement: input.data.statement, answers: input.data.answers })
              }
            },
          }),
        )
      }
      case 'draft': {
        const input = synthesis.safeParse(body)
        if (!input.success) return c.json({ error: 'The draft request is invalid.' }, 400)
        return respond(() => startDraftJob(ymd, date, input.data))
      }
      case 'save': {
        const input = save.safeParse(body)
        if (!input.success) return c.json({ error: 'Give the task a title and description, then try again.' }, 400)
        return respond(() =>
          sessions.runJob(ymd, {
            action: 'save',
            subject: input.data.draft.summary,
            dedupeKey: input.data.requestId,
            beforeStart: (current) => ({
              ...current,
              step: 'review',
              draft: input.data.draft,
              saveRequest: { id: input.data.requestId, payload: JSON.stringify(input.data.draft) },
            }),
            execute: async (progress) => {
              progress({ stage: 'thinking' })
              const enrichment = await ai.enrich?.(input.data.draft)
              progress({ stage: 'saving' })
              const saved = await saveMostImportant(
                {
                  timeDir: options.timeDir,
                  stateDir: options.stateDir ?? path.join(tmpdir(), `sky-day-${hash(options.timeDir)}`),
                  dayStateDir: options.workstreams?.stateDir,
                  write: options.writePlanning,
                },
                date,
                input.data.draft,
                input.data.requestId,
                enrichment,
              )
              return { saved, view: await options.view(ymd) }
            },
            onSuccess: (session) => {
              sessions.applySaved(session)
              releaseDayLeases(ymd)
            },
          }),
        )
      }
      default:
        return c.json({ error: 'Unknown task action.' }, 404)
    }
  })
  return app
}
