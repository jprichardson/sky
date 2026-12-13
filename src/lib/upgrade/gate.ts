import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { readdir, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isProcessAlive, missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'

interface Participant {
  pid: number
  kind: 'command' | 'worker' | 'service' | 'service-work'
  supervised?: boolean
}
export interface Pause {
  id: string
  owner: number
  service: boolean
  test: string | null
}
interface Boot {
  id: string
  pid: number
  head: string
  error?: boolean
}

export const pausePath = (root: string) => path.join(root, 'maintenance.json')
const bootPath = (root: string) => path.join(root, 'boot.json')
const admission = (root: string) => path.join(root, 'admission')
export const paused = (root: string) => existsSync(pausePath(root))
export const readPause = (root: string) => readJson<Pause>(pausePath(root))
const busyMessage =
  'Sky is upgrading. Your changes have not been applied. Try again after sky upgrade:status reports completion.'

/** The same short lock covers admission and closing the gate. A worker that loses the race
 * cannot import its task, even when the service that started it has already exited. */
export async function participate(root: string, kind: Participant['kind'], supervised = false) {
  const file = path.join(root, 'active', `${process.pid}-${randomUUID()}.json`)
  await withProcessLock(admission(root), async () => {
    const pause = await readPause(root)
    if (pause && !(kind === 'service' && supervised && pause.service && pause.test && isProcessAlive(pause.owner)))
      throw new Error(busyMessage)
    await writeJson(file, { pid: process.pid, kind, supervised } satisfies Participant)
  })
  const leave = () => {
    process.off('exit', leave)
    try {
      unlinkSync(file)
    } catch {
      /* A dead process is also reclaimed by participants. */
    }
  }
  process.once('exit', leave)
  return leave
}

export async function participants(root: string) {
  const dir = path.join(root, 'active')
  const names = await readdir(dir).catch((error: unknown) => {
    if (missing(error)) return []
    throw error
  })
  const list: Participant[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const file = path.join(dir, name)
    const entry = await readJson<Participant>(file)
    if (!entry) continue
    if (isProcessAlive(entry.pid)) list.push(entry)
    else
      await unlink(file).catch((error: unknown) => {
        if (!missing(error)) throw error
      })
  }
  return list
}

export async function closeGate(root: string, automatic = false) {
  return withProcessLock(admission(root), async () => {
    if (paused(root)) throw new Error('An upgrade is already in progress. Check sky upgrade:status.')
    const active = await participants(root)
    if (active.some((p) => p.kind === 'service' && !p.supervised))
      throw new Error('Stop the manually started Sky service before upgrading.')
    if (automatic && active.some((p) => p.kind !== 'service')) throw new Busy()
    const pause: Pause = {
      id: randomUUID(),
      owner: process.pid,
      service: active.some((p) => p.kind === 'service'),
      test: null,
    }
    await writeJson(pausePath(root), pause)
    return pause
  })
}

export class Busy extends Error {
  constructor() {
    super('Waiting for active Sky assignments to finish.')
  }
}

export async function drain(root: string, timeoutMs = 120_000, signal?: AbortSignal) {
  const start = performance.now()
  while ((await participants(root)).length) {
    if (performance.now() - start >= timeoutMs) throw new Busy()
    await delay(200, undefined, { signal })
  }
}

export async function freeze(root: string, pause: Pause) {
  await withProcessLock(admission(root), async () => {
    await writeJson(pausePath(root), { ...pause, owner: process.pid, test: null })
  })
  await drain(root)
}

export async function openGate(root: string, pause: Pause) {
  await withProcessLock(admission(root), async () => {
    if ((await readPause(root))?.id !== pause.id) throw new Error('Upgrade ownership changed. Inspect recovery state.')
    await unlink(pausePath(root))
  })
}

export async function serviceReady(root: string, head: string, error = false) {
  const pause = await readPause(root)
  if (pause?.test) await writeJson(bootPath(root), { id: pause.id, pid: process.pid, head, error } satisfies Boot)
}

/** Start only a previously running service. It binds and reads the real notebook while requests
 * are still refused. The supervisor's next process reports its own Git revision after listening. */
export async function checkService(root: string, pause: Pause, head: string, timeoutMs = 180_000) {
  if (!pause.service) return
  // A notebook-only upgrade and its rollback ask for the very same Git revision.
  // A prior failed boot cannot answer a new request for that revision.
  await unlink(bootPath(root)).catch((error: unknown) => {
    if (!missing(error)) throw error
  })
  await writeJson(pausePath(root), { ...pause, owner: process.pid, test: head })
  const start = performance.now()
  while (performance.now() - start < timeoutMs) {
    const boot = await readJson<Boot>(bootPath(root))
    if (boot?.id === pause.id && boot.head === head) {
      if (boot.error) throw new Error('The new Sky service could not start.')
      if (isProcessAlive(boot.pid)) return
    }
    await delay(200)
  }
  throw new Error('Timed out waiting for the Sky service to verify this build.')
}
