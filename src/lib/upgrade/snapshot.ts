import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { missing, readJson, shouldSyncWrites, writeJson } from '#lib/jobs/files.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import type { Range } from './discovery.ts'
import { gitText } from './git.ts'
import { fingerprint, hashFile, location, NotebookChanged, notebookPaths, scan, type Edit } from './notebook.ts'
import type { Rehearsal } from './plan.ts'
import { checkpoint, digest, type Installation } from './state.ts'
import { dependencies, inspectBuild, stageDependencies, type Dependency } from './switch.ts'

export interface Snapshot {
  id: string
  range: Range
  previous: string | null
  edits: Edit[]
  destinations: string[]
  /** A null fingerprint means only the app was switched. A reviewed migration can also have zero edits. */
  after: string | null
  deps: Dependency[]
}

export function snapshotDir(install: Installation, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid upgrade snapshot identifier.')
  return path.join(install.state, 'snapshots', id)
}

export const latestFile = (install: Installation) => path.join(install.state, 'latest.json')
export const latest = async (install: Installation) =>
  (await readJson<{ id: string | null }>(latestFile(install)))?.id ?? null

async function saveCopy(source: string, dest: string, hash: string) {
  await copyFile(source, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  if (shouldSyncWrites()) {
    const handle = await open(dest, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
  if ((await hashFile(dest)) !== hash)
    throw new Error('The recovery copy does not match its source. Run sky upgrade:plan again.')
}

export async function snapshot(
  install: Installation,
  verified: Rehearsal,
  beforePublish?: () => Promise<void>,
  signal?: AbortSignal,
) {
  const { candidate, range } = verified
  const plan = verified.migration?.plan
  const edits = plan?.edits ?? []
  const { code, notebook } = install
  const id = randomUUID()
  // A cancelled reservation contains only disposable copies. Let rehearsal cleanup
  // remove it until the final preconditions pass and we publish it as a recovery point.
  const dir = path.join(verified.scratch, 'snapshot')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (
    (await lstat(dir)).dev !== (await lstat(code)).dev ||
    (edits.length && (await lstat(dir)).dev !== (await lstat(notebook)).dev)
  ) {
    throw new Error('Atomic recovery requires the checkout, upgrade state and affected notebook on the same volume.')
  }
  if (
    (await checkpoint(install)) !== range.lastMigratedHead ||
    (plan && fingerprint(await scan(notebook, undefined, signal)) !== plan.before)
  ) {
    throw new NotebookChanged()
  }
  await inspectBuild(code, range.buildHead, range.target)
  await gitText(code, 'cat-file', '-e', range.buildHead + '^{commit}')
  for (const [i, edit] of edits.entries()) {
    signal?.throwIfAborted()
    const source = await location(notebook, edit.from)
    if (edit.from !== edit.to && (await hashFile(await location(notebook, edit.to))) !== null)
      throw new Error(`${edit.to} already exists.`)
    await saveCopy(source, path.join(dir, `before-${i}`), edit.before)
    await saveCopy(await location(candidate.notebook, edit.to), path.join(dir, `after-${i}`), edit.after)
  }
  const deps = await stageDependencies(code, candidate.code, dir, range)
  const destinations = plan?.assessment.changes.filter((rule) => rule.kind === 'move').map((rule) => rule.to) ?? []
  const data: Snapshot = {
    id,
    range,
    previous: await latest(install),
    edits,
    destinations,
    after: plan?.after ?? null,
    deps,
  }
  await writeJson(path.join(dir, 'snapshot.json'), { data, hash: digest(JSON.stringify(data)) })
  const destination = snapshotDir(install, id)
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
  await beforePublish?.()
  await rename(dir, destination)
  return readSnapshot(install, id)
}

export async function readSnapshot(install: Installation, id: string) {
  const dir = snapshotDir(install, id)
  const saved = await readJson<{ data: Snapshot; hash: string }>(path.join(dir, 'snapshot.json'))
  if (!saved || saved.data.id !== id || saved.hash !== digest(JSON.stringify(saved.data)))
    throw new Error('The recovery record is missing or damaged.')
  for (const [i, edit] of saved.data.edits.entries()) {
    if (
      (await hashFile(path.join(dir, `before-${i}`))) !== edit.before ||
      (await hashFile(path.join(dir, `after-${i}`))) !== edit.after
    ) {
      throw new Error(`The recovery copy for ${edit.from} is missing or damaged.`)
    }
  }
  return saved.data
}

async function fileState(install: Installation, record: Snapshot, i: number) {
  const dir = snapshotDir(install, record.id)
  const edit = record.edits[i]
  const source = await location(install.notebook, edit.from)
  const dest = await location(install.notebook, edit.to)
  const original = path.join(dir, `held-${i}`)
  const retired = path.join(dir, `retired-${i}`)
  const src = await hashFile(source)
  const dst = dest === source ? src : await hashFile(dest)
  const before = src === edit.before && (dest === source || dst === null)
  const after = dst === edit.after && (dest === source || src === null)
  // An absent file counts as an interrupted move only if we can prove we took possession of it.
  const midway = !src && !dst && (await hashFile(original)) === edit.before
  return { edit, source, dest, original, retired, before, after, midway }
}

export async function preflightRestore(install: Installation, record: Snapshot, interrupted: boolean) {
  const { range } = record
  const { head } = await inspectBuild(install.code, range.target, range.buildHead)
  const verified = await checkpoint(install)
  const expected = record.after === null ? range.lastMigratedHead : range.target
  if (
    (!interrupted && (head !== range.target || (await gitText(install.code, 'status', '--porcelain')))) ||
    (verified !== expected && !(interrupted && verified === range.lastMigratedHead))
  ) {
    throw new Error('The checkout or notebook checkpoint changed. Review the current installation before restoring.')
  }
  await dependencies(install.code, snapshotDir(install, record.id), record.deps, false, true)
  const conflicts: string[] = []
  if (record.destinations.length) {
    // New records must not be stranded in a collection the old reader cannot see.
    const migrated = new Set(record.edits.map((edit) => edit.to))
    for (const name of await notebookPaths(install.notebook)) {
      if (!migrated.has(name) && record.destinations.some((dest) => name.startsWith(dest + '/'))) conflicts.push(name)
    }
  }
  for (const i of record.edits.keys()) {
    const { before, after, midway, edit } = await fileState(install, record, i)
    if (!after && !(interrupted && (before || midway))) conflicts.push(edit.to)
  }
  if (conflicts.length)
    throw new Error(`Preserve subsequent edits first. Rollback conflicts with ${conflicts.join(', ')}.`)
}

async function publish(saved: string, dest: string, mode: number, hash: string) {
  await mkdir(path.dirname(dest), { recursive: true })
  const temp = path.join(path.dirname(saved), randomUUID() + '.tmp')
  await saveCopy(saved, temp, hash)
  await chmod(temp, mode)
  // Exclusive publication. A sync tool creating the destination wins and we stop.
  try {
    await link(temp, dest)
  } finally {
    await unlink(temp)
  }
}

/** Files leave the live tree only by moving intact into the private recovery directory. */
export async function changeFile(install: Installation, record: Snapshot, i: number, forward: boolean) {
  const dir = snapshotDir(install, record.id)
  const { edit, source, dest, original, retired, before, after, midway } = await fileState(install, record, i)
  if (forward ? after : before) return
  if (!midway) {
    if (forward ? !before : !after) throw new Error(`${edit.from} changed. Preserve the edit before continuing.`)
    const held = forward ? original : retired
    const current = forward ? source : dest
    if ((await hashFile(held)) !== null) throw new Error('An unexpected recovery file is present.')
    await rename(current, held)
    if ((await hashFile(held)) !== (forward ? edit.before : edit.after)) {
      // An editor won the last race. Return its bytes without replacing a new destination.
      await link(held, current)
      throw new Error(`${edit.from} was edited during migration. Its contents were preserved.`)
    }
  }
  const file = await location(install.notebook, forward ? edit.to : edit.from)
  await publish(
    path.join(dir, `${forward ? 'after' : 'before'}-${i}`),
    file,
    edit.mode,
    forward ? edit.after : edit.before,
  )
}

export async function retireManifest(install: Installation, record: Snapshot) {
  const file = path.join(skyLocalDir(install.home), 'sky.commands.json')
  await rename(file, path.join(snapshotDir(install, record.id), `commands-${randomUUID()}.json`)).catch(
    (error: unknown) => {
      if (!missing(error)) throw error
    },
  )
}
