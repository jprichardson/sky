import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { missing, withProcessLockAt } from '#lib/jobs/files.ts'
import { memoryRevision } from './note.ts'

/** Keep process locks off the synced volumes, including for isolated replays. */
export function withMemoryLock<T>(directory: string, run: () => Promise<T>): Promise<T> {
  const key = memoryRevision(path.resolve(directory))
  return withProcessLockAt(path.join(tmpdir(), 'sky-memory-writes', key), run)
}

export async function readMemoryFile(file: string): Promise<string | null> {
  try {
    const stat = await lstat(file)
    if (!stat.isFile()) throw new Error('Memory must be a regular file, not a link or directory.')
    return await readFile(file, 'utf8')
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

/** Publish a complete file. A fresh name must be claimed exclusively, even on a case-insensitive disk. */
export async function publishMemoryFile(
  file: string,
  content: string,
  mode: 'create' | { expected: string },
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = file + '.' + randomUUID() + '.tmp'
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    if (mode === 'create') await link(temporary, file)
    else {
      // A text editor outside Sky can save while the new file is being staged.
      if ((await readMemoryFile(file)) !== mode.expected) throw new Error('Memory changed before replacement.')
      await rename(temporary, file)
    }
  } finally {
    await handle.close()
    await unlink(temporary).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
  }
}
