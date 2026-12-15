import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { isProcessAlive, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { CIError, validRunUrl, type CIGate } from './ci.ts'
import { readPause } from './gate.ts'
import { revision } from './git.ts'
import { rescueFile } from './safety.ts'
import { checkpoint, ensurePrivateState, nowMs, policy, type Installation } from './state.ts'
import { journal } from './transaction.ts'
import { reclaim } from './workspace.ts'

export type Phase =
  | 'checking'
  | 'planning'
  | 'rehearsing'
  | 'draining'
  | 'applying'
  | 'verifying'
  | 'restoring'
  | 'current'
  | 'prepared'
  | 'updated'
  | 'restored'
  | 'deferred'
  | 'blocked'
  | 'failed'

export interface UpdateEventMeta {
  gate?: CIGate
  runUrl?: string
}

export interface UpdateEvent {
  id: string
  at: number
  phase: Phase
  message: string
  target?: string
  plan?: string
  gate?: CIGate
  runUrl?: string
}

export type Report = (
  phase: Phase,
  message: string,
  target?: string,
  plan?: string,
  meta?: UpdateEventMeta,
) => Promise<void>
const current = (install: Installation) => path.join(install.state, 'status.json')
const historyFile = (install: Installation) => path.join(install.state, 'history.json')
const noticeFile = (install: Installation) => path.join(install.state, 'notice.json')
export const history = async (install: Installation) => (await readJson<UpdateEvent[]>(historyFile(install))) ?? []
export const notice = (install: Installation) => readJson<UpdateEvent>(noticeFile(install))
const latestEvent = (install: Installation) => readJson<UpdateEvent>(current(install))

/** Dismissing a notice or starting a retry doesn't resolve a failure. Read local results without running Git. */
export async function updateProblem(install: Installation) {
  const isResult = (event: UpdateEvent) => ['failed', 'blocked', 'current', 'updated', 'restored'].includes(event.phase)
  const latest = await latestEvent(install)
  const result =
    latest && isResult(latest) ? latest : ((await history(install)).find(isResult) ?? (await notice(install)))
  return result?.phase === 'failed' || result?.phase === 'blocked' ? result : null
}

export async function status(install: Installation) {
  const pause = await readPause(install.root)
  const transaction = await journal(install.root)
  const event = await latestEvent(install)
  const recovery = pause && !isProcessAlive(pause.owner) ? rescueFile(install.root) : null
  return {
    policy: await policy(install),
    buildHead: (await revision(install.code, 'HEAD').catch(() => null))?.sha ?? null,
    lastMigratedHead: await checkpoint(install),
    event,
    notice: await notice(install),
    paused: !!pause,
    recovery,
    operation: transaction?.step ?? null,
  }
}

export async function dismiss(install: Installation, id: string) {
  await withProcessLock(path.join(install.state, 'notice-lock'), async () => {
    if ((await notice(install))?.id === id) await writeJson(noticeFile(install), null)
  })
}

export async function report(
  install: Installation,
  phase: Phase,
  message: string,
  target?: string,
  plan?: string,
  meta?: UpdateEventMeta,
) {
  const gate = meta?.gate
  const runUrl = validRunUrl(meta?.runUrl)
  const event: UpdateEvent = {
    id: randomUUID(),
    at: nowMs(),
    phase,
    message,
    target,
    plan,
    ...(gate ? { gate } : {}),
    ...(runUrl ? { runUrl } : {}),
  }
  await writeJson(current(install), event)
  if (!['current', 'updated', 'prepared', 'restored', 'deferred', 'blocked', 'failed'].includes(phase)) return
  const entries = await history(install)
  const recent = entries[0]
  if (
    recent &&
    recent.phase === phase &&
    recent.message === message &&
    recent.target === target &&
    recent.plan === plan &&
    recent.gate === gate &&
    recent.runUrl === runUrl
  )
    return
  await writeJson(historyFile(install), [event, ...entries].slice(0, 100))
  if (['updated', 'restored', 'blocked', 'failed'].includes(phase)) {
    await withProcessLock(path.join(install.state, 'notice-lock'), () => writeJson(noticeFile(install), event))
  }
}

export async function exclusive<T>(install: Installation, run: (tell: Report) => Promise<T>) {
  await ensurePrivateState(install)
  return withProcessLock(path.join(install.root, 'upgrade-lock'), async () => {
    let build: string | undefined
    let reviewed: string | undefined
    let activeGate: CIGate | undefined
    let activeRunUrl: string | undefined
    const tell: Report = (phase, message, target, plan, meta) => {
      if (phase !== 'failed' && phase !== 'deferred') {
        build = target
        reviewed = plan
        activeGate = meta?.gate
        activeRunUrl = validRunUrl(meta?.runUrl)
      }
      return report(install, phase, message, target ?? build, plan ?? reviewed, meta)
    }
    try {
      if (!(await readPause(install.root))) await reclaim(install)
      return await run(tell)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Upgrade failed. Run sky upgrade:status for details.'
      const meta =
        error instanceof CIError
          ? { gate: error.gate, runUrl: error.runUrl }
          : activeGate || activeRunUrl
            ? { gate: activeGate, runUrl: activeRunUrl }
            : undefined
      const errorTarget = error instanceof CIError ? error.target : undefined
      await tell('failed', message, errorTarget, undefined, meta)
      throw error
    }
  })
}
