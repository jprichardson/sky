/**
 * read_file — the chat tool that brings a local document into the conversation.
 *
 * The model names a path; the tool loads it (PDFs and images as bytes, Office,
 * Apple, spreadsheet and text formats as text — see lib/documents), copies it
 * into the day's notebook attachments unless it is already a notebook
 * Markdown record, which the host records in `rel:` instead. It hands the
 * content to the model as the tool result. Full chat hosts transcribe images,
 * while the private browser reader and explicit original reads keep native file parts. From
 * then on its recorded findings and source reference remain available;
 * native payloads are reopened when a later question needs more detail.
 *
 * Built in like the web tools rather than a @AIChatTool command: its output
 * is the document itself, which has no meaning outside a model turn.
 */

import { Buffer } from 'node:buffer'
import { realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { jsonSchema, type Tool, tool, type UserContent } from 'ai'
import {
  fetchSlackImage,
  isSlackFileUrl,
  parseSlackImageTarget,
  type SlackImageTarget,
} from '#commands/all/slack/read/lib/slackImages.ts'
import { IMAGE_EXTENSIONS, loadDocument, type LoadedDocument, PDF_EXTENSIONS } from '#lib/documents/loadDocument.ts'
import { copyToDayAttachments, safeAttachmentName, writeBytesToDayAttachments } from '#lib/notebook/attachments.ts'
import { slugify } from '#lib/string/mod.ts'
import {
  type AttachmentRead,
  documentAttachmentReads,
  type ReadFileInput,
} from '#shared/models/Chat/attachmentReads.ts'
import type { Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { imageReadError, type ImageReader, type ImageReading } from './imageReader.ts'
import { type FileLookupFailure, pathInside, resolveReadFile } from './resolveReadFile.ts'

export { resolveFilePath } from './resolveReadFile.ts'
export type { ReadFileInput } from '#shared/models/Chat/attachmentReads.ts'

/** What toModelOutput returns — the SDK exports the hook's type but not its result's. */
export type ToolResultOutput = Awaited<ReturnType<NonNullable<Tool['toModelOutput']>>>

export const READ_FILE_TOOL = 'read_file'

/**
 * PDFs and images travel base64-encoded inside the request, which also
 * carries the whole conversation and context — Anthropic caps a request at
 * 32 MB. The provider adapter separately checks the whole serialized request.
 */
export const MAX_FILE_BYTES = 20 * 1024 * 1024

/** Text past this is cut: a document is read into context, not instead of it. */
export const MAX_TEXT_CHARS = 200_000

export interface FileToolsOptions {
  /** The chat's notebook day — the copy lands in this day's attachments */
  today: PlainDate
  /** The attachments root (DIR_DAY_ATTACHMENTS) */
  attachmentsRoot: string
  /** Where a relative path resolves from — the user's shell directory */
  cwd: string
  /** A private browser task may read its downloads only, never profiles, logs, or provider state. */
  allowedRoot?: string
  /** Fires once per read with the copy's attachment ref — the host carries it into the transcript */
  onAttachments: (files: Attachment[]) => void
  /** Full chat hosts record reads of existing notebook Markdown without importing another copy. */
  notebook?: {
    dir: string
    attachmentReads?: () => Promise<AttachmentRead[]>
    onRead: (paths: string[], attachments?: AttachmentRead[]) => void
  }
}

export type ReadChatFileInput =
  | ReadFileInput
  | {
      path?: string
      document?: string
      slackFile?: string
      workspace?: string
    }

export type ReadFileOutput =
  | ({
      success: true
      /** The source, resolved */
      path: string
      kind: LoadedDocument['kind']
      mediaType?: string
      bytes: number
      reading?: ImageReading
      /** Text documents: characters handed to the model, after any cut */
      chars?: number
      /** Text documents: characters in the whole document, when it was cut */
      totalChars?: number
      attachmentReads?: AttachmentRead[]
      sourceDocument?: string
      slack?: {
        fileId?: string
        name: string
        title?: string
        link?: string
        workspace: string
        preview?: boolean
      }
    } & ReadFileLocation)
  | FileLookupFailure

type ReadFileLocation =
  | { source: 'attachment'; attachment: string; attachmentPath: string; notebookPath?: never }
  | { source: 'notebook'; notebookPath: string; attachment?: never; attachmentPath?: never }

export type ReadFileSuccess = Extract<ReadFileOutput, { success: true }>

/**
 * What execute loaded, kept for toModelOutput by tool call id — the raw
 * output stays small JSON (it is logged and token-estimated as such) while
 * the document itself is built into the model-facing result. Bounded: a
 * session reads a handful of files, and a miss re-reads the copy.
 */
const loaded = new Map<string, LoadedDocument>()
const MAX_REMEMBERED = 8

function remember(toolCallId: string, document: LoadedDocument): void {
  loaded.set(toolCallId, document)
  while (loaded.size > MAX_REMEMBERED) {
    const oldest = loaded.keys().next().value
    if (oldest === undefined) break
    loaded.delete(oldest)
  }
}

/** `<day>_Chat_<slugged stem><ext>` — the same shape Slack and email captures use. */
export function attachmentFileName(day: PlainDate, filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  const stem = path.basename(filePath, path.extname(filePath))
  const slug = slugify(stem, { preserveCase: true, suggestedLength: 60 }) || 'file'
  return `${day.ymd}_Chat_${slug}${ext}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Cut text documents to the budget, reporting the whole length. */
function fitText(document: LoadedDocument): { document: LoadedDocument; totalChars?: number } {
  if (document.kind !== 'text' || document.text.length <= MAX_TEXT_CHARS) return { document }
  return { document: { kind: 'text', text: document.text.slice(0, MAX_TEXT_CHARS) }, totalChars: document.text.length }
}

/** The lines above the content: where it came from, where the copy lives, what it is. */
function describe(output: ReadFileSuccess): string {
  const lines = [`File: ${output.path}`]
  if (output.slack) {
    const idPart = output.slack.fileId ? ` (${output.slack.fileId})` : ''
    const linkPart = output.slack.link ? ` — ${output.slack.link}` : ''
    const previewPart = output.slack.preview ? ' [Slack raster preview]' : ''
    lines.push(`Slack file: ${output.slack.name}${idPart}${linkPart}${previewPart}`)
  }
  if (output.sourceDocument) lines.push(`Source note: ${output.sourceDocument}`)
  if (output.source === 'notebook') {
    lines.push(`Notebook record: ${output.notebookPath} (recorded for this chat's rel)`)
  } else {
    lines.push(
      `Saved copy: ${output.attachmentPath}`,
      `Attachment: ${output.attachment} (copied into the day's notebook attachments and recorded on this chat)`,
    )
  }
  for (const read of output.attachmentReads ?? [])
    lines.push(`${read.name} — read_file ${JSON.stringify(read.read_file)}`)
  if (output.kind === 'text') {
    const size = `${(output.chars ?? 0).toLocaleString('en-US')} characters`
    lines.push(
      output.totalChars !== undefined
        ? `Type: text, cut to the first ${size} of ${output.totalChars.toLocaleString('en-US')}`
        : `Type: text, ${size}`,
    )
  } else {
    lines.push(`Type: ${output.kind === 'pdf' ? 'PDF' : 'image'}, ${formatBytes(output.bytes)} — attached below`)
  }
  return lines.join('\n')
}

/** The document as the model receives it: text inline, PDFs and images as file parts. */
export function toModelContent(output: ReadFileSuccess, document: LoadedDocument): ToolResultOutput {
  const header = describe(output)
  if (document.kind === 'text') {
    return { type: 'content', value: [{ type: 'text', text: `${header}\n\n${document.text}` }] }
  }
  return {
    type: 'content',
    value: [
      { type: 'text', text: header },
      {
        type: 'file',
        mediaType: document.mediaType,
        filename: output.attachment ?? path.basename(output.path),
        data: { type: 'data', data: Buffer.from(document.data).toString('base64') },
        providerOptions: { sky: { sourcePath: output.path, attachmentPath: output.attachmentPath ?? output.path } },
      },
    ],
  }
}

/** A browser upload joins the user's message, with the same reading and text budget as read_file. */
export function toUserContent(output: ReadFileSuccess, document: LoadedDocument): Exclude<UserContent, string> {
  const header = describe(output)
  if (document.kind === 'text') return [{ type: 'text', text: `${header}\n\n${document.text}` }]
  const data = Buffer.from(document.data).toString('base64')
  const providerOptions = { sky: { sourcePath: output.path, attachmentPath: output.attachmentPath ?? output.path } }
  // Images ride as file parts too; the SDK's `image` part is deprecated.
  return [
    { type: 'text', text: header },
    {
      type: 'file',
      data,
      mediaType: document.mediaType,
      filename: output.attachment ?? path.basename(output.path),
      providerOptions,
    },
  ]
}

async function notebookRecord(file: string, options: FileToolsOptions) {
  if (!options.notebook || options.allowedRoot) return undefined
  try {
    const [root, source, attachments] = await Promise.all([
      realpath(options.notebook.dir),
      realpath(file),
      realpath(options.attachmentsRoot).catch(() => undefined),
    ])
    const relative = pathInside(root, source)
    if (!relative || path.extname(source).toLowerCase() !== '.md' || (attachments && pathInside(attachments, source)))
      return undefined
    return { path: source, relative, onRead: options.notebook.onRead }
  } catch {
    return undefined
  }
}

async function readSlackImageFile(
  target: SlackImageTarget,
  options: FileToolsOptions,
  images?: { reader?: ImageReader; only?: boolean; question?: string; signal?: AbortSignal },
): Promise<{ output: ReadFileOutput; document?: LoadedDocument }> {
  const fail = (error: string) => ({ output: { success: false, error } as ReadFileOutput })
  let fetched
  try {
    fetched = await fetchSlackImage(target, { maxBytes: MAX_FILE_BYTES, signal: images?.signal })
  } catch (error) {
    images?.signal?.throwIfAborted()
    return fail(error instanceof Error ? error.message : `Could not read Slack image "${target.label}".`)
  }
  const document: LoadedDocument = { kind: 'image', data: fetched.data, mediaType: fetched.mediaType }
  const saved = await writeBytesToDayAttachments({
    data: fetched.data,
    attachmentsRoot: options.attachmentsRoot,
    day: options.today,
    fileName: attachmentFileName(options.today, safeAttachmentName(fetched.name)),
  })
  options.onAttachments([saved.attachment])
  const output: ReadFileSuccess = {
    success: true,
    path: saved.path,
    source: 'attachment',
    attachment: saved.attachment.file,
    attachmentPath: saved.path,
    kind: 'image',
    mediaType: fetched.mediaType,
    bytes: fetched.data.byteLength,
    slack: {
      ...(fetched.fileId ? { fileId: fetched.fileId } : {}),
      name: fetched.name,
      ...(fetched.title ? { title: fetched.title } : {}),
      ...(fetched.link ? { link: fetched.link } : {}),
      workspace: fetched.workspace,
      ...(fetched.preview ? { preview: true } : {}),
    },
  }
  if (images?.reader && !options.allowedRoot) {
    try {
      output.reading = await images.reader.read(document, images.signal, images.question)
    } catch (error) {
      images.signal?.throwIfAborted()
      return fail(imageReadError(fetched.name, saved.path, error))
    }
  }
  return { output, document }
}

/** Load and record the source; only imported files need a copy in attachments. */
export async function readFile(
  input: ReadChatFileInput,
  options: FileToolsOptions,
  images?: { reader?: ImageReader; only?: boolean; question?: string; signal?: AbortSignal },
): Promise<{ output: ReadFileOutput; document?: LoadedDocument }> {
  images?.signal?.throwIfAborted()
  const fail = (error: string) => ({ output: { success: false, error } as ReadFileOutput })
  const slackFile = 'slackFile' in input ? input.slackFile?.trim() : undefined
  const workspace = 'workspace' in input ? input.workspace?.trim() : undefined
  const rawPath = input.path?.trim()
  if (!slackFile && !rawPath) {
    return fail('Provide a file path or a Slack image reference (slackFile).')
  }

  const slackInput = Boolean(slackFile) || (input.document === undefined && Boolean(rawPath && isSlackFileUrl(rawPath)))
  if (slackInput) {
    if (options.allowedRoot) {
      return fail('This browser task can read only its downloaded files.')
    }
    const target = parseSlackImageTarget({ slackFile, path: rawPath, workspace })
    if (!target) {
      return fail('Pass a Slack file ID (F…), a Slack file link, or a files.slack.com URL in slackFile.')
    }
    return readSlackImageFile(target, options, images)
  }

  const found = await resolveReadFile({ path: rawPath!, document: input.document }, options)
  if ('error' in found) return { output: found }
  const { file: resolved, info } = found
  if (info.isDirectory()) return fail(`${resolved} is a directory — name a file`)
  if (images?.only && !IMAGE_EXTENSIONS.has(path.extname(resolved).toLowerCase()))
    return fail(`"${resolved}" is not a supported image. Use a PNG, JPEG, GIF or WebP, or read_file for a document.`)

  const notebook = await notebookRecord(resolved, options)
  const source = notebook?.path ?? resolved
  const ext = path.extname(source).toLowerCase()
  if ((PDF_EXTENSIONS.has(ext) || IMAGE_EXTENSIONS.has(ext)) && info.size > MAX_FILE_BYTES) {
    return fail(
      `${path.basename(resolved)} is ${formatBytes(info.size)}; the largest PDF or image read_file can pass to the model is ${formatBytes(MAX_FILE_BYTES)}`,
    )
  }

  const result = await loadDocument(source)
  if (!result.success) return fail(result.error)
  const { document, totalChars } = fitText(result.document)

  let location: ReadFileLocation
  let attachmentReads: AttachmentRead[] = []
  if (notebook) {
    if (document.kind === 'text')
      attachmentReads = documentAttachmentReads(notebook.relative, Document.fromMarkdown(document.text))
    notebook.onRead([notebook.relative], attachmentReads)
    location = { source: 'notebook', notebookPath: notebook.relative }
  } else {
    const copied = await copyToDayAttachments({
      sourcePath: resolved,
      attachmentsRoot: options.attachmentsRoot,
      day: options.today,
      fileName: attachmentFileName(options.today, resolved),
    })
    if (!copied) return fail(`No such file: ${resolved}`)
    options.onAttachments([copied.attachment])
    location = { source: 'attachment', attachment: copied.attachment.file, attachmentPath: copied.path }
  }

  const output: ReadFileSuccess = {
    success: true,
    path: source,
    ...location,
    kind: document.kind,
    bytes: info.size,
    ...(found.sourceDocument ? { sourceDocument: found.sourceDocument } : {}),
    ...(attachmentReads.length ? { attachmentReads } : {}),
  }
  if (document.kind === 'text') {
    output.chars = document.text.length
    if (totalChars !== undefined) output.totalChars = totalChars
  } else {
    output.mediaType = document.mediaType
  }
  if (document.kind === 'image' && images?.reader && !options.allowedRoot) {
    try {
      output.reading = await images.reader.read(document, images.signal, images.question)
    } catch (error) {
      images.signal?.throwIfAborted()
      return fail(imageReadError(source, output.attachmentPath ?? source, error))
    }
  }
  return { output, document }
}

/** The document behind a successful read: what execute loaded, else the copy re-read. */
async function documentFor(toolCallId: string, output: ReadFileSuccess): Promise<LoadedDocument | undefined> {
  const kept = loaded.get(toolCallId)
  if (kept) return kept
  const reread = await loadDocument(output.attachmentPath ?? output.path)
  return reread.success ? fitText(reread.document).document : undefined
}

export function createFileTools(options: FileToolsOptions, reader?: ImageReader): Record<string, unknown> {
  const notebookReads = options.notebook && !options.allowedRoot
  return {
    [READ_FILE_TOOL]: tool({
      description: [
        'Read a local file by path: PDF, image (png, jpg, gif, webp), Word/Pages, PowerPoint/Keynote, Excel/Numbers, CSV, markdown, or plain text.',
        reader
          ? 'Returns images as a transcription and description, PDFs attached, and other documents as text. For related screenshots, pass their inputs together to read_image.'
          : 'Returns PDFs and images attached and the rest as text.',
        notebookReads
          ? "Existing notebook Markdown records are read from their original paths and linked in this chat's rel; other files are copied into today's notebook attachments and recorded on this chat."
          : "Files are copied into today's notebook attachments and recorded on this chat.",
        ...(notebookReads
          ? [
              'Use the read_file input on a notebook attachment to open it directly. A filename alone matches attachments in this chat. If several match, choose by source and date.',
            ]
          : []),
        'Record task-relevant findings before reading the next document. Earlier binary contents become file references; reopen the saved copy when details are needed. Inspect large files one at a time. Call it whenever the user points at a file on disk to read, summarize, review, or discuss.',
      ].join(' '),
      inputSchema: jsonSchema<ReadFileInput>({
        type: 'object',
        properties: {
          ...(notebookReads
            ? {
                document: {
                  type: 'string' as const,
                  description:
                    'Source document path from the attachment’s read_file input. Pass path exactly as recorded on that document.',
                },
              }
            : {}),
          path: {
            type: 'string',
            description:
              "Absolute path, ~/path, a path relative to the user's shell directory, or a filename from a note's attachments: list",
          },
        },
        required: ['path'],
      }),
      execute: async (input: ReadFileInput, execution): Promise<ReadFileOutput> => {
        const { output, document } = await readFile(input, options, { reader, signal: execution.abortSignal })
        if (document && output.success && !output.reading) remember(execution.toolCallId, document)
        return output
      },
      toModelOutput: async ({ toolCallId, output }) => {
        if (!output.success || output.reading) return { type: 'json', value: output }
        const document = await documentFor(toolCallId, output)
        if (!document) {
          return {
            type: 'json',
            value: { ...output, error: `The file at ${output.attachmentPath ?? output.path} could not be read back` },
          }
        }
        return toModelContent(output, document)
      },
    }),
  }
}
