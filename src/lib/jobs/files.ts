import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readlink, rename, symlink, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'

export const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Production writes always fsync; tests skip fsync by default unless `{ sync: true }` is explicitly passed. */
export function shouldSyncWrites(override?: boolean): boolean {
  if (override !== undefined) return override
  if (process.env.SKY_TEST_NO_FSYNC === '1') return false
  return process.env.NODE_ENV !== 'test'
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

/** Atomic: the file is whole or unchanged. `space` pretty-prints a file meant to be read, with a final newline. */
export async function writeJson(
  file: string,
  value: unknown,
  space?: number,
  options?: { sync?: boolean },
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(value, null, space) + (space ? '\n' : ''), 'utf8')
    if (shouldSyncWrites(options?.sync)) await handle.sync()
    await handle.close()
    await rename(temporary, file)
  } finally {
    await handle.close()
    await unlink(temporary).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
  }
}

/**
 * Callers name locks beside their records. Keep PID symlinks out of both portable trees.
 * The full path distinguishes two notebooks or data roots with the same relative filenames.
 * Explicit local paths (including the upgrade gate and temporary test stores) stay in place.
 */
export async function localLockPath(key: string): Promise<string> {
  const absolute = path.resolve(key)
  const inside = (root: string) => {
    const relative = path.relative(root, absolute)
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  // Standalone recovery has to open its local locks even if the installed config cannot load.
  if (inside(DIR_SKY_LOCAL)) return key
  const { DIR_USER_DATA, DIR_BASE } = await import('#config')
  if (!inside(DIR_USER_DATA) && !inside(DIR_BASE)) return key
  return path.join(DIR_SKY_LOCAL, 'locks', createHash('sha256').update(absolute).digest('hex'))
}

/** Short cross-process transactions keyed by the logical lock directory. */
export async function withProcessLock<T>(key: string, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await localLockPath(key)
  return withProcessLockAt(dir, () => run(dir))
}

/** Use the launcher's resolved directory even when the worker has its own storage overrides. */
export async function withProcessLockAt<T>(dir: string, run: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const token = `${process.pid}:${randomUUID()}`
  let file = path.join(dir, 'owner')
  const readOwner = async (entry: string): Promise<string | null> =>
    readlink(entry).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
  for (let attempt = 0; attempt < 400; attempt++) {
    try {
      // The owner appears atomically, even if the process dies immediately afterwards.
      await symlink(token, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const owner = await readOwner(file)
      if (!owner) continue
      if (!/^\d+:[a-f0-9-]+$/.test(owner)) throw new Error('Invalid process lock owner.')
      const successor = path.join(dir, createHash('sha256').update(owner).digest('hex'))
      const retired = `${successor}.retired`
      if ((await readOwner(retired)) === owner || !isProcessAlive(Number(owner.split(':')[0]))) {
        // Never unlink a stale lock: two reapers could delete a new owner's lock.
        // Its immutable token instead selects one shared successor for all contenders.
        // Re-read after the death probe: the old owner may have released before exiting.
        if ((await readOwner(file)) !== owner) continue
        await symlink(owner, retired).catch((problem: unknown) => {
          if ((problem as NodeJS.ErrnoException).code !== 'EEXIST') throw problem
        })
        file = successor
        continue
      }
      await delay(25)
      continue
    }
    try {
      return await run()
    } finally {
      await unlink(file)
    }
  }
  throw new Error('Background job state is busy. Try again in a moment.')
}
