import { randomUUID } from 'node:crypto'
import { link, mkdir, open, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { withMarkdownWrite } from '#lib/nbfs/withMarkdownWrite.ts'
import { atomicWrite } from '#lib/outbox/files.ts'
import { readTextFile } from '#shared/fs/mod.ts'

export interface MarkdownContentSnapshot {
  content: string
  version: number
}

export class MarkdownSaveConflictError extends Error {
  readonly currentContent: string
  readonly currentVersion: number

  constructor(snapshot: MarkdownContentSnapshot) {
    super('Markdown file changed on disk')
    this.name = 'MarkdownSaveConflictError'
    this.currentContent = snapshot.content
    this.currentVersion = snapshot.version
  }
}

export async function readMarkdownContent(filePath: string): Promise<MarkdownContentSnapshot> {
  const content = await readTextFile(filePath)
  const version = computeMarkdownVersion(content)
  return { content, version }
}

/** Publish a complete new document with an exclusive name. */
export async function createMarkdownContent(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx')
  try {
    await handle.writeFile(content)
    await handle.close()
    await link(temporary, filePath)
  } finally {
    await handle.close()
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

export async function saveMarkdownContent(
  filePath: string,
  content: string,
  expectedVersion?: number,
  force = false,
): Promise<MarkdownContentSnapshot> {
  return withMarkdownWrite(filePath, async () => {
    const current = await readMarkdownContent(filePath)
    if (!force && expectedVersion != null && current.version !== expectedVersion) {
      throw new MarkdownSaveConflictError(current)
    }
    await atomicWrite(filePath, content)
    return await readMarkdownContent(filePath)
  })
}

function computeMarkdownVersion(content: string): number {
  let hash = 2166136261
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }

  return hash >>> 0
}
