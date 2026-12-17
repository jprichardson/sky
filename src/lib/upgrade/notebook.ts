import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { missing } from '#lib/jobs/files.ts'
import { isAgentPath } from '#shared/config/roots.ts'
import { digest } from './state.ts'

export interface NotebookFile {
  name: string
  hash: string
  mode: number
}

export interface Edit {
  from: string
  to: string
  before: string
  after: string
  mode: number
}

/** Only raised before the first live operation. Manual approval always belongs to one plan. */
export class NotebookChanged extends Error {
  constructor() {
    super('The notebook changed during review. Run sky upgrade:plan again.')
  }
}

export function relativeName(name: string) {
  if (!name || /[\x00-\x1f\\:]/.test(name) || name.split('/').some((part) => !part || part.startsWith('.'))) {
    throw new Error('Only visible relative notebook paths can be migrated.')
  }
  if (isAgentPath(name)) throw new Error('Upgrade each agent notebook from its own Sky installation.')
  return name
}

/** Check each parent, including dangling symlinks. Never follow a notebook link into another tree. */
export async function location(root: string, name: string) {
  let current = root
  const parts = relativeName(name).split('/')
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part)
    const entry = await lstat(current).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
    if (!entry) break
    if (i < parts.length - 1 ? !entry.isDirectory() : !entry.isFile()) {
      throw new Error(`Unexpected file, directory or link at ${name}. Review the path before upgrading.`)
    }
  }
  return path.join(root, name)
}

export async function hashFile(file: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      if ((await handle.stat()).size <= 1024 * 1024) hash.update(await handle.readFile())
      else for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
    } finally {
      await handle.close()
    }
    return hash.digest('hex')
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

export const fingerprint = (files: NotebookFile[]) => digest(JSON.stringify(files))

/** Rehearse only this notebook. A guest can be running a different build and migration history. */
export async function notebookPaths(root: string, copyTo?: string, signal?: AbortSignal) {
  const names: string[] = []
  async function visit(relative: string) {
    signal?.throwIfAborted()
    if (copyTo) await mkdir(path.join(copyTo, relative), { recursive: true, mode: 0o700 })
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || (!relative && isAgentPath(entry.name))) continue
      const name = relativeName(path.join(relative, entry.name))
      if (entry.isDirectory()) await visit(name)
      else if (entry.isFile()) names.push(name)
      else throw new Error(`Review the link or special file at ${name} before upgrading.`)
    }
  }
  await visit('')
  return names.sort()
}

export async function scan(root: string, copyTo?: string, signal?: AbortSignal): Promise<NotebookFile[]> {
  const names = await notebookPaths(root, copyTo, signal)
  const files: NotebookFile[] = []
  // Order is part of a plan's fingerprint. Finish every in-flight copy before the caller
  // can tear down the worktree, including when another file disappears or a check cancels.
  for (let offset = 0; offset < names.length; offset += 8) {
    signal?.throwIfAborted()
    const batch = await Promise.allSettled(
      names.slice(offset, offset + 8).map(async (name) => {
        const file = path.join(root, name)
        const info = await lstat(file)
        if (!info.isFile()) throw new Error(`${name} changed during inspection. Try again.`)
        const saved = copyTo ? path.join(copyTo, name) : file
        if (copyTo) await copyFile(file, saved, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        const hash = await hashFile(saved)
        const after = await lstat(file)
        if (!hash || info.ino !== after.ino || info.dev !== after.dev || info.ctimeMs !== after.ctimeMs)
          throw new Error(`${name} changed during inspection. Try again.`)
        return { name, hash, mode: info.mode & 0o777 }
      }),
    )
    for (const item of batch) {
      if (item.status === 'rejected') throw item.reason
      files.push(item.value)
    }
  }
  return files
}

export async function markdown(file: string) {
  const bytes = await readFile(file)
  const text = bytes.toString('utf8')
  if (!bytes.equals(Buffer.from(text)))
    throw new Error(`${path.basename(file)} is not UTF-8. Review it before upgrading.`)
  return text
}

/** Only names from the public source vocabulary and aggregate counts reach the model.
 * Record names, custom headings, field values and notebook bodies stay on the machine. */
export async function profile(root: string, files: NotebookFile[], vocabulary: Set<string>, signal?: AbortSignal) {
  const folders = new Map<string, number>()
  const keys = new Map<string, number>()
  const headings = new Map<string, number>()
  const count = (map: Map<string, number>, key: string) => {
    if (vocabulary.has(key)) map.set(key, 1 + (map.get(key) ?? 0))
  }
  let documents = 0
  for (const { name } of files) {
    signal?.throwIfAborted()
    const parts = name.split('/').slice(0, -1)
    for (const part of new Set(parts)) count(folders, part)
    if (!/\.md$/i.test(name)) continue
    documents++
    const text = await markdown(path.join(root, name))
    const header = /^\uFEFF?---\r?\n([\s\S]*?)^(?:---|\.\.\.)\s*$/m.exec(text)
    if (header?.index === 0) {
      for (const match of header[1].matchAll(/^([a-zA-Z][\w-]*):/gm)) count(keys, match[1])
    }
    for (const match of text.matchAll(/^#{1,6} +([a-zA-Z][\w -]{0,79})[ \t]*\r?$/gm)) count(headings, match[1].trim())
  }
  return {
    files: files.length,
    documents,
    folders: Object.fromEntries(folders),
    keys: Object.fromEntries(keys),
    headings: Object.fromEntries(headings),
  }
}
