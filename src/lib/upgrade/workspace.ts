import { mkdtemp, readdir, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { isProcessAlive, readJson, writeJson } from '#lib/jobs/files.ts'
import { git } from './git.ts'
import { ensurePrivateState, type Installation } from './state.ts'

const marker = 'rehearsal.json'

export async function temporary<T>(install: Installation, run: (dir: string) => Promise<T>) {
  await ensurePrivateState(install)
  const scratch = await mkdtemp(path.join(install.state, 'rehearsal-'))
  try {
    await writeJson(path.join(scratch, marker), { pid: process.pid, scratch })
    return await run(scratch)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** A hard exit can leave the private notebook copy, install and registered worktree.
 * Only reclaim explicitly marked attempts with a dead owner. Recovery snapshots and
 * the user's other Git worktrees are never candidates for cleanup. */
export async function reclaim(install: Installation) {
  for (const entry of await readdir(install.state, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^rehearsal-[a-zA-Z0-9_-]+$/.test(entry.name)) continue
    const scratch = path.join(install.state, entry.name)
    const record = await readJson<{ pid: number; scratch: string }>(path.join(scratch, marker)).catch(() => null)
    if (
      !record ||
      record.scratch !== scratch ||
      !Number.isSafeInteger(record.pid) ||
      record.pid < 1 ||
      isProcessAlive(record.pid)
    )
      continue
    const candidate = path.join(scratch, 'candidate')
    const trees = await git(install.code, ['worktree', 'list', '--porcelain', '-z'])
    if (!trees.success) continue
    if (trees.stdout.split('\0').includes(`worktree ${candidate}`)) {
      const removed = await git(install.code, ['worktree', 'remove', '--force', candidate], 120_000)
      if (!removed.success) continue
    }
    await rm(scratch, { recursive: true, force: true })
  }
}
