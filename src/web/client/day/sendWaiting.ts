/**
 * Sends the changes kept while the Mac was out of reach, once it answers again.
 *
 * Each goes through the same route the page uses when it is connected, in the order it was made,
 * so the Mac stays the only writer and applies its own checks. The Mac finds a row by its words and
 * a fingerprint of that one row: a tick lands though the rest of the day changed, and is refused
 * only when that row changed or the day has its summary. A refused change is kept, marked with why,
 * for the person to see (WaitingProblems.tsx). Nothing is ever dropped unsent.
 */

import {
  ACK_HEADER,
  API_HEADER,
  API_VERSION,
  BUILD_HEADER,
  QUEUE_HEADER,
  REQUEST_HEADER,
  clientBuild,
} from '../../protocol.ts'
import { canKeepChanges, supported, waiting, type Waiting, type WaitingChange } from '../offline/waiting.ts'
import type { DayData, DayItem } from './day.tsx'
import { dayFrom } from './dayState.ts'
import { listOf, rowOf } from './waitingDay.ts'

export interface Sending {
  waiting: Pick<Waiting, 'snapshot' | 'settle'>
  /** POST to one of the day's routes, as the page does */
  post(path: string, body: unknown, change: WaitingChange): Promise<Response>
  /** The day as the Mac has it now; null when the Mac does not answer */
  read(ymd: string): Promise<DayData | null>
  /** Hand a day the Mac just answered with to the page showing it */
  show(view: DayData): void
}

/** The Mac's refusals: the request was understood and will not be done as asked. */
const REFUSED = new Set([400, 404, 409, 422])

type Answer = { ok: boolean; data: { view?: DayData; error?: string; review?: boolean } & Partial<DayData> }

/** The Mac's answer, or `away` when it did not give one worth acting on: no connection, or a server in trouble. */
async function ask(to: Sending, change: WaitingChange, path: string, body: unknown): Promise<Answer | 'away'> {
  let response: Response
  try {
    response = await to.post(path, body, change)
  } catch {
    return 'away'
  }
  if (!response.ok && !REFUSED.has(response.status)) return 'away'
  const data = (await response.json().catch(() => null)) as Answer['data'] | null
  if (!data || typeof data !== 'object' || (data.error !== undefined && typeof data.error !== 'string')) return 'away'
  const view = dayIn(data)
  if (
    response.ok &&
    (!view?.record || response.headers.get(ACK_HEADER) !== change.id || view.day?.ymd !== change.ymd)
  ) {
    return 'away'
  }
  return { ok: response.ok, data }
}

/** The day inside an answer: some routes answer with the day itself, others carry it as `view`. */
const dayIn = (data: Answer['data']): DayData | null => data.view ?? (data.record ? (data as DayData) : null)

const planRows = (day: DayData): DayItem[] => [
  ...day.record.mostImportant,
  ...day.record.commitments,
  ...day.record.todos,
  ...day.record.reminders,
]

async function refuse(to: Sending, change: WaitingChange, day: DayData | null, message?: string): Promise<void> {
  const why = day?.record.summarized ? 'summarized' : change.op === 'add' ? 'refused' : 'changed'
  await to.waiting.settle(change.id, { ...change, problem: { why, ...(message ? { message } : {}) } }, change)
}

/** Sends one change. False means the Mac stopped answering and the rest must wait. */
async function sendOne(to: Sending, change: WaitingChange): Promise<boolean> {
  if (change.op === 'add') {
    // The id is the request id: the Mac answers a repeat of a request it remembers without adding twice.
    const answer = await ask(to, change, `/day/${change.ymd}/item/add`, { ...change.input, requestId: change.id })
    if (answer === 'away') return false
    const day = dayIn(answer.data)
    if (!answer.ok) {
      await refuse(to, change, day, answer.data.error)
      return true
    }
    if (day) to.show(day)
    // Ticked before it could be sent: the tick goes next, to the row the Mac just made.
    const matches =
      change.done && day
        ? planRows(day).filter(
            (row) =>
              row.list === listOf(change.input) &&
              row.text === change.input.text &&
              row.time === (change.input.time ?? null),
          )
        : []
    const open = matches.filter((row) => !row.done)
    if (open.length === 1)
      await to.waiting.settle(
        change.id,
        {
          id: change.id,
          ymd: change.ymd,
          op: 'tick',
          done: true,
          row: rowOf(open[0]),
        },
        change,
      )
    else if (change.done && (open.length > 1 || !matches.length)) {
      await refuse(
        to,
        change,
        day,
        'The addition was confirmed but its completion could not be matched. Check this day.',
      )
    } else await to.waiting.settle(change.id, undefined, change)
    return true
  }
  const { list, raw, occurrence, revision } = change.row
  const address = { list, raw, ...(occurrence === undefined ? {} : { occurrence }), ...(revision ? { revision } : {}) }
  const answer =
    change.op === 'tick'
      ? await ask(to, change, `/day/${change.ymd}/item`, { ...address, done: change.done })
      : await ask(to, change, `/day/${change.ymd}/item/delete`, address)
  if (answer === 'away') return false
  if (answer.ok) {
    const day = dayIn(answer.data)
    if (day) to.show(day)
    await to.waiting.settle(change.id, undefined, change)
    return true
  }
  if (answer.data.review) {
    await to.waiting.settle(change.id, { ...change, problem: { why: 'refused', message: answer.data.error } }, change)
    return true
  }
  const day = dayIn(answer.data) ?? (await to.read(change.ymd))
  if (!day) return false
  await refuse(to, change, day, answer.data.error)
  return true
}

/** Sends every waiting change in the order it was made, and stops, to try again later, when the Mac stops answering. */
export async function sendWaiting(to: Sending): Promise<void> {
  for (;;) {
    const change = to.waiting.snapshot().find((kept) => !kept.problem)
    if (!change || !supported(change) || !(await sendOne(to, change))) return
    // Each change must leave the head of the list, by being sent, refused or turned into its tick.
    if (to.waiting.snapshot().find((kept) => !kept.problem) === change) return
  }
}

/** The pages that take a day the Mac answered a sent change with; the day's hook lists itself here. */
export const showsDay = new Set<(view: DayData) => void>()

/**
 * Runs `send` one pass at a time in this context and across contexts that share `lock`.
 * Triggers that arrive while waiting for the lock share the upcoming pass; triggers that
 * arrive after a pass has started coalesce into one follow-up pass once it finishes.
 */
export function createSendQueue(
  send: () => Promise<void>,
  lock: <T>(work: () => Promise<T>) => Promise<T> = (work) => work(),
): () => Promise<void> {
  let current: Promise<void> | null = null
  let queued: Promise<void> | null = null
  let started = false

  const start = (): Promise<void> => {
    started = false
    const run = lock(async () => {
      started = true
      try {
        await send()
      } catch {
        // A transient network or storage error leaves the queue on disk for the next trigger.
      }
    })
      .catch(() => {})
      .finally(() => {
        if (current === run) current = null
      })
    current = run
    return run
  }

  return () => {
    if (!current) return queued ?? start()
    if (!started) return current
    queued ??= current.then(() => {
      queued = null
      return start()
    })
    return queued
  }
}

const runWaitingSend = createSendQueue(
  async () => {
    await waiting.load()
    if (!waiting.snapshot().some((item) => !item.problem)) return
    const check = await fetch('/service/compatibility', { cache: 'no-store', signal: AbortSignal.timeout(10000) })
    if (!check.ok) return
    const server = (await check.json()) as { api: number; queue: number[] }
    if (!Array.isArray(server.queue)) return
    await sendWaiting({
      waiting,
      // A request the Mac never answers would hold every later one back.
      post: (path, body, change) => {
        const version = change.version ?? 1
        if (server.api !== API_VERSION || !server.queue.includes(version))
          return Promise.resolve(
            Response.json(
              { review: true, error: 'This device’s saved change needs a compatible version of Sky.' },
              { status: 409 },
            ),
          )
        return fetch(path, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [API_HEADER]: String(API_VERSION),
            [BUILD_HEADER]: change.build ?? clientBuild(),
            [QUEUE_HEADER]: String(version),
            [REQUEST_HEADER]: change.id,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20000),
        })
      },
      read: async (ymd) => {
        try {
          const response = await fetch(`/day/${ymd}`, { cache: 'no-store' })
          const day = response.ok ? await dayFrom(response) : null
          // The worker's saved copy is not the Mac's word on what the day holds now.
          return day && !day.saved ? day : null
        } catch {
          return null
        }
      },
      show: (view) => {
        for (const show of showsDay) show(view)
      },
    })
  },
  // Wait for an in-flight sender (e.g. a closing tab or stale compatibility check) rather than dropping the trigger.
  (work) =>
    typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('sky-waiting-send', work) : work(),
)

/** Sends what is waiting on this device. One send runs at a time, in this tab and across this site's tabs. */
export function sendWaitingNow(): Promise<void> {
  if (!canKeepChanges()) return Promise.resolve()
  return runWaitingSend()
}
