import { unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { isProcessAlive, missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { recheck } from './discovery.ts'
import { checkService, closeGate, drain, freeze, openGate, readPause, type Pause } from './gate.ts'
import { fingerprint, scan } from './notebook.ts'
import { watchUpgrade } from './safety.ts'
import {
  changeFile,
  latest,
  latestFile,
  preflightRestore,
  readSnapshot,
  retireManifest,
  snapshotDir,
  type Snapshot,
} from './snapshot.ts'
import { recordCheckpoint, type Installation } from './state.ts'
import { dependencies, switchBuild } from './switch.ts'

interface Journal {
  install: Installation
  id: string
  pause: Pause
  step: 'prepared' | 'files' | 'dependencies' | 'checkout' | 'verification' | 'restoring' | 'restored' | 'committed'
  index?: number
}

const journalFile = (root: string) => path.join(root, 'transaction.json')
export const journal = (root: string) => readJson<Journal>(journalFile(root))

async function progress(install: Installation, record: Snapshot, pause: Pause, step: Journal['step'], index?: number) {
  const entry: Journal = { install, id: record.id, pause, step, index }
  await writeJson(journalFile(install.root), entry)
  await writeJson(path.join(snapshotDir(install, record.id), 'operations', `${step}-${index ?? 0}.json`), entry)
}

async function finish(root: string, pause: Pause) {
  await unlink(journalFile(root)).catch((error: unknown) => {
    if (!missing(error)) throw error
  })
  await openGate(root, pause)
}

/** Restore in reverse order. Each operation checks its own disk state, so replay after
 * a crash in either direction is safe. Leave the pause in place on ambiguous evidence. */
async function restore(install: Installation, record: Snapshot, pause: Pause, interrupted: boolean) {
  await preflightRestore(install, record, interrupted)
  const { code, root } = install
  const { range } = record
  await progress(install, record, pause, 'restoring')
  await switchBuild(code, range.target, range.buildHead)
  await dependencies(code, snapshotDir(install, record.id), record.deps, false)
  await retireManifest(install, record)
  for (const i of [...record.edits.keys()].reverse()) {
    await progress(install, record, pause, 'restoring', i)
    await changeFile(install, record, i, false)
  }
  await checkService(root, pause, range.buildHead)
  if (record.after !== null) await recordCheckpoint(install, range.lastMigratedHead)
  await writeJson(latestFile(install), { id: record.previous })
  // A supervisor must not reinstall a failed or deliberately reverted build a minute later.
  await writeJson(path.join(install.state, 'restored.json'), { target: range.target })
  await progress(install, record, pause, 'restored')
  await finish(root, pause)
}

export async function rollback(install: Installation, execute: boolean) {
  const id = await latest(install)
  if (!id) throw new Error('There is no completed Sky upgrade to roll back for this notebook.')
  const record = await readSnapshot(install, id)
  await preflightRestore(install, record, false)
  if (execute) {
    const pause = await closeGate(install.root)
    try {
      await watchUpgrade(install.root, pause)
      await drain(install.root)
      await restore(install, record, pause, false)
    } catch (error) {
      if (!(await journal(install.root))) await openGate(install.root, pause)
      throw error
    }
  }
  return { id, restored: execute, range: record.range, files: record.edits.map((edit) => edit.to) }
}

export async function applySnapshot(
  install: Installation,
  record: Snapshot,
  pause: Pause,
  verify: () => Promise<void>,
) {
  const { code, root } = install
  const { range } = record
  await progress(install, record, pause, 'prepared')
  for (const i of record.edits.keys()) {
    await progress(install, record, pause, 'files', i)
    await changeFile(install, record, i, true)
  }
  await progress(install, record, pause, 'dependencies')
  await dependencies(code, snapshotDir(install, record.id), record.deps, true)
  await progress(install, record, pause, 'checkout')
  await switchBuild(code, range.buildHead, range.target)
  await retireManifest(install, record)
  await progress(install, record, pause, 'verification')
  await verify()
  await checkService(root, pause, range.target)
  if (record.after !== null && pause.service && fingerprint(await scan(install.notebook)) !== record.after)
    throw new Error('The notebook changed while the new service was starting.')
  // Sky's pause cannot prevent an external Git client from moving HEAD while
  // the candidate is starting. Only checkpoint the checkout we just verified.
  await recheck(install, { ...range, buildHead: range.target })
  if (record.after !== null) await recordCheckpoint(install, range.target)
  await writeJson(latestFile(install), { id: record.id })
  await writeJson(path.join(install.state, 'restored.json'), null)
  await progress(install, record, pause, 'committed')
  await finish(root, pause)
}

/** This path is also bundled outside the checkout. It imports neither the CLI nor application dependencies. */
export async function reconcile(root: string, own = false) {
  return withProcessLock(path.join(root, 'recovery-lock'), async () => {
    const pause = await readPause(root)
    if (!pause) return false
    if (isProcessAlive(pause.owner) && !(own && pause.owner === process.pid))
      throw new Error('The upgrade is still running.')
    const log = await journal(root)
    if (log && (log.pause.id !== pause.id || log.install.root !== root))
      throw new Error('Upgrade recovery ownership does not match.')
    if (!log || log.step === 'committed' || log.step === 'restored') {
      await finish(root, pause)
      return log?.step ?? 'reopened'
    }
    await freeze(root, pause)
    const record = await readSnapshot(log.install, log.id)
    await restore(log.install, record, pause, true)
    return 'restored' as const
  })
}
