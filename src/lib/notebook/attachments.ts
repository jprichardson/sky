/**
 * Copying files into the notebook's day attachments (`attachments/YYYY/MM/DD/`).
 *
 * A capture that carries a file — a Slack upload, a document read in chat —
 * parks a copy here and records its filename in the capturing document's
 * `attachments:` frontmatter, so the reference survives whatever happens to
 * the original. Copies dedupe by content: the same file arriving twice keeps
 * one copy and one name; a different file wanting the same name gets `_2`.
 */

import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, existsSync } from 'node:fs'
import { copyFile, link, mkdir, open, unlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { type Attachment, isRelativeAttachmentPath } from '#shared/models/Markdown/Document/attachment.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

/** The date a captured file's name starts with, when that is a real date. */
function dateInName(name: string): PlainDate | undefined {
  const ymd = /^\d{4}-\d{2}-\d{2}/.exec(name)?.[0]
  if (!ymd) return undefined
  try {
    return new PlainDate(ymd)
  } catch {
    return undefined
  }
}

/**
 * Fallback when no source document is known. Check the day in the notebook
 * path, then the date in the filename. Keep a relative reference's subfolders
 * and also check the older flat layout.
 */
export function dayAttachmentCandidates(
  filePath: string,
  attachmentsRoot: string,
  relativeReference?: string,
): string[] {
  const name = path.basename(filePath)
  const time = parseTimePath(filePath)
  const days = [time?.kind === 'day' ? time.date : undefined, dateInName(name)]
  const names = relativeReference && isRelativeAttachmentPath(relativeReference) ? [relativeReference, name] : [name]
  return [
    ...new Set(
      days.flatMap((day) => (day ? names.map((file) => path.join(attachmentsRoot, dayAttachmentsDir(day), file)) : [])),
    ),
  ]
}

/** Keep untrusted attachment names within their chosen folder. */
export function safeAttachmentName(name: string): string {
  const base = name.replaceAll('\\', '/').split('/').pop()?.trim() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f:]/g, '-').replace(/^\.+/, '')
  return cleaned.length > 0 ? cleaned : 'file'
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

async function matchesFile(filePath: string, hash: string): Promise<boolean> {
  try {
    const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!(await file.stat()).isFile()) return false
      const digest = createHash('sha256')
      for await (const chunk of file.createReadStream({ autoClose: false })) digest.update(chunk)
      return digest.digest('hex') === hash
    } finally {
      await file.close()
    }
  } catch (error) {
    if (['ENOENT', 'ELOOP', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

async function publishTemporaryDedup(
  temporary: string,
  attachDir: string,
  desiredFileName: string,
  options: { unique?: boolean; hash?: string } = {},
): Promise<string> {
  const ext = path.extname(desiredFileName)
  const stem = desiredFileName.slice(0, -ext.length || undefined)
  let sourceHash = options.hash
  for (let counter = 1; ; counter++) {
    const targetName = counter === 1 ? desiredFileName : `${stem}_${counter}${ext}`
    const targetPath = path.join(attachDir, targetName)
    try {
      // Publish complete bytes atomically; concurrent captures must never overwrite a namesake.
      await link(temporary, targetPath)
      return targetName
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (options.unique) continue
      sourceHash ??= await sha256File(temporary)
      if (await matchesFile(targetPath, sourceHash)) return targetName
    }
  }
}

/**
 * Copy a file into `attachDir` under `desiredFileName`, deduplicating by SHA256.
 * - Destination exists with the same hash → no copy, the existing name is reused.
 * - Destination exists with a different hash → `_2`, `_3`, … until a free or
 *   matching name is found.
 * With `unique`, always allocate a separate copy so its owner can rename or remove it.
 * Returns the final filename (not the full path), or undefined when the source
 * does not exist.
 */
export async function copyFileDedup(
  sourcePath: string,
  attachDir: string,
  desiredFileName: string,
  options: { unique?: boolean } = {},
): Promise<string | undefined> {
  if (!existsSync(sourcePath)) return undefined

  const temporary = path.join(attachDir, `.attachment-${randomUUID()}.tmp`)
  try {
    await copyFile(sourcePath, temporary, constants.COPYFILE_EXCL)
    return await publishTemporaryDedup(temporary, attachDir, desiredFileName, options)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

export interface WriteBytesToDayAttachmentsInput {
  data: Uint8Array
  /** The attachments root (DIR_DAY_ATTACHMENTS); the day's directory is created beneath it */
  attachmentsRoot: string
  day: PlainDate
  /** The name the copy should carry, e.g. `2026-08-28_Chat_Atlas-Chart.png` */
  fileName: string
  /** Allocate a separate copy rather than deduplicating against an existing file with matching bytes. */
  unique?: boolean
}

/**
 * Write raw bytes into a day's attachments directory with atomic publication and
 * SHA-256 deduplication matching `copyToDayAttachments`.
 */
export async function writeBytesToDayAttachments(
  input: WriteBytesToDayAttachmentsInput,
): Promise<{ attachment: Attachment; path: string }> {
  const attachDir = path.join(input.attachmentsRoot, dayAttachmentsDir(input.day))
  await mkdir(attachDir, { recursive: true })
  const temporary = path.join(attachDir, `.attachment-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, input.data, { flag: 'wx', mode: 0o600 })
    const hash = input.unique ? undefined : createHash('sha256').update(input.data).digest('hex')
    const file = await publishTemporaryDedup(temporary, attachDir, input.fileName, { unique: input.unique, hash })
    return { attachment: { file }, path: path.join(attachDir, file) }
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

export interface CopyToDayAttachmentsInput {
  sourcePath: string
  /** The attachments root (DIR_DAY_ATTACHMENTS); the day's directory is created beneath it */
  attachmentsRoot: string
  day: PlainDate
  /** The name the copy should carry, e.g. `2026-08-28_Chat_Atlas-MSA.pdf` */
  fileName: string
  /** A capture that will rename its images must own its copies rather than share another note's files. */
  unique?: boolean
}

/**
 * Copy one file into a day's attachments directory. A source already sitting
 * in that directory is referenced as it is, unless `unique` requests an owned copy.
 * Returns the attachment reference plus the copy's absolute path, or
 * undefined when the source does not exist.
 */
export async function copyToDayAttachments(
  input: CopyToDayAttachmentsInput,
): Promise<{ attachment: Attachment; path: string } | undefined> {
  const attachDir = path.join(input.attachmentsRoot, dayAttachmentsDir(input.day))
  const source = path.resolve(input.sourcePath)

  if (!input.unique && path.dirname(source) === path.resolve(attachDir)) {
    if (!existsSync(source)) return undefined
    return { attachment: { file: path.basename(source) }, path: source }
  }

  await mkdir(attachDir, { recursive: true })
  const file = await copyFileDedup(source, attachDir, input.fileName, { unique: input.unique })
  if (!file) return undefined
  return { attachment: { file }, path: path.join(attachDir, file) }
}
