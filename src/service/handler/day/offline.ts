import { createHash } from 'node:crypto'
import * as path from 'node:path'
import type { Context, Next } from 'hono'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import {
  ACK_HEADER,
  API_HEADER,
  API_VERSION,
  BUILD_HEADER,
  QUEUE_HEADER,
  REQUEST_HEADER,
  SUPPORTED_QUEUES,
} from '../../../web/protocol.ts'
import isDay from './isDay.ts'
import { bodyOf, type ItemRoutesOptions } from './itemContext.ts'

interface Receipt {
  hash: string
  applied: boolean
  build: string | null
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')

/** Runs inside the existing day write lock. Save intent before an operation can have side effects.
 * A crash between the write and confirmation is ambiguous. Never execute it twice to find out. */
export async function offlineRequest(
  c: Context,
  options: ItemRoutesOptions,
  stateDir: string,
  ymd: string,
  next: Next,
) {
  const version = c.req.header(QUEUE_HEADER)
  const key = c.req.header(REQUEST_HEADER)
  const match = /\/item(?:\/(add|delete))?$/.exec(c.req.path)
  const unversioned = version === undefined && key === undefined && c.req.header(API_HEADER) === undefined
  const legacyAdd = unversioned && match?.[1] === 'add' && options.stateDir
  if (!legacyAdd && unversioned) return next()
  const refuse = (error: string) => {
    c.res = c.json({ error, review: true }, 409)
  }
  if (
    !match ||
    !isDay(ymd) ||
    (!legacyAdd &&
      (c.req.header(API_HEADER) !== String(API_VERSION) || !SUPPORTED_QUEUES.some((n) => version === String(n))))
  ) {
    return refuse('This Sky version cannot read that saved change. Keep it for review.')
  }
  const body = await bodyOf(c)
  const id = legacyAdd ? body?.requestId : key
  const operation = match[1] ?? 'tick'
  if (
    !body ||
    typeof id !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(id) ||
    (operation === 'add' && body.requestId !== id)
  ) {
    if (legacyAdd) return next()
    return refuse('This saved change has no matching request ID. Review it before trying again.')
  }
  const file = path.join(stateDir, 'receipts', hash(options.markdownBaseDir), `${operation}-${id}.json`)
  const fingerprint = hash(
    JSON.stringify([ymd, operation, Object.entries(body).sort(([a], [b]) => a.localeCompare(b))]),
  )
  const previous = await readJson<Receipt>(file)
  if (previous) {
    if (previous.hash !== fingerprint)
      return refuse('That request ID was used for a different change. Review this item.')
    if (!previous.applied)
      return refuse('Sky stopped before confirming this change. Check the day before trying it again.')
    c.res = c.json({
      view: await options.view(ymd),
      ...(operation === 'add' ? { undo: id } : {}),
      message: 'Already received',
    })
  } else {
    const build = c.req.header(BUILD_HEADER)
    const intent: Receipt = {
      hash: fingerprint,
      applied: false,
      build: build && /^[a-f0-9]{64}$/.test(build) ? build : null,
    }
    await writeJson(file, intent)
    await next()
    if (!c.res.ok) return
    await writeJson(file, { ...intent, applied: true })
  }
  c.header(ACK_HEADER, id)
}
