import * as path from 'node:path'
import type { MadeDraft, MadeKind, MadePart, MadeRun, MadeSource } from './types.ts'

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields => (value !== null && typeof value === 'object' ? (value as Fields) : {})
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '') : []

/** A long instruction as a title: its whitespace collapsed, cut at a word with an ellipsis. */
export function headline(input: string, max = 80): string {
  const flat = input.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${cut.slice(0, space > max / 2 ? space : max).trimEnd()}…`
}

/** A file's name as a title: no extension, and the dashes a slug carries read as spaces. */
export function fileTitle(file: string): string {
  const stem = path.basename(file, path.extname(file))
  return stem.replace(/[-_]+/g, ' ').trim() || stem
}

/** A Google file's kind, from what the tool called it or from its address. */
export function googleKind(kind: unknown, url?: string): MadeKind {
  if (kind === 'doc') return 'document'
  if (kind === 'sheet') return 'spreadsheet'
  if (kind === 'slides') return 'slides'
  if (url?.includes('/document/')) return 'document'
  if (url?.includes('/spreadsheets/')) return 'spreadsheet'
  if (url?.includes('/presentation/')) return 'slides'
  return 'file'
}

function pdfTitle(input: Fields, pdfPath: string): string {
  return text(input.title) || fileTitle(pdfPath || text(input.file))
}

/**
 * A tool whose whole job is to make one thing shows on the page while it runs. A Google mission
 * does not: only its result says whether it made a file or merely read one.
 */
export function attemptOf(run: Pick<MadeRun, 'tool' | 'input'>): { kind: MadeKind; title: string } | null {
  const input = fields(run.input)
  if (run.tool === 'markdown_pdf') {
    if (input.draft === true || !text(input.file)) return null
    return { kind: 'pdf', title: pdfTitle(input, '') }
  }
  if (run.tool === 'ai_image') {
    const prompt = text(input.prompt)
    return prompt ? { kind: 'image', title: headline(prompt) } : null
  }
  if (run.tool === 'notion_new' || run.tool === 'notion_table_new') {
    const title = text(input.title)
    return title ? { kind: 'page', title } : null
  }
  if (run.tool === 'ai_podcast') {
    const title = text(input.title)
    return title ? { kind: 'podcast', title } : null
  }
  return null
}

/** The parts a recording says it has: each with a name and the second it starts at. */
function partsOf(value: unknown): MadePart[] {
  if (!Array.isArray(value)) return []
  return value.map(fields).flatMap((part) => {
    const title = text(part.title)
    return title && typeof part.start === 'number' && part.start >= 0 ? [{ title, start: part.start }] : []
  })
}

/** What a finished run made, from its own result. A run that made nothing gives none. */
export function madeBy(run: Pick<MadeRun, 'tool' | 'input' | 'output'>): MadeDraft[] {
  const input = fields(run.input)
  const output = fields(run.output)
  if (output.success === false) return []

  if (run.tool === 'markdown_pdf') {
    const pdfPath = text(output.pdfPath)
    // A draft is the model checking its own pages: nothing the person asked to keep.
    if (!pdfPath || output.draft === true || input.draft === true) return []
    return [{ kind: 'pdf', title: pdfTitle(input, pdfPath), action: 'created', paths: [pdfPath] }]
  }

  if (run.tool === 'ai_image') {
    // The image's own file is the thing: a chat keeps it with the day, in the day's Sky Made folder.
    // The copy a chat shows in its reply stands in only where the result names no file of its own.
    const shown = (value: unknown) =>
      Array.isArray(value) ? value.map((entry) => text(fields(entry).path)).filter(Boolean) : []
    const images = texts(output.images)
    const drawings = texts(output.svgs)
    const paths = [
      ...new Set([
        ...(images.length > 0 ? images : shown(output.imageArtifacts)),
        ...(drawings.length > 0 ? drawings : shown(output.drawingArtifacts)),
      ]),
    ]
    if (paths.length === 0) return []
    const prompt = text(input.prompt)
    const refs = text(input.refs)
      .split(',')
      .map((ref) => path.basename(ref.trim()))
      .filter(Boolean)
    return [
      {
        kind: 'image',
        title: prompt ? headline(prompt) : fileTitle(paths[0]!),
        action: 'created',
        paths,
        ...(text(output.artifact) ? { note: text(output.artifact) } : {}),
        ...(refs.length > 0 ? { from: refs.map((label) => ({ label })) } : {}),
        ...(paths.length > 1 ? { detail: `${paths.length} images` } : {}),
      },
    ]
  }

  if (run.tool === 'ai_podcast') {
    const file = text(output.path)
    if (!file) return []
    const seconds = typeof output.seconds === 'number' && output.seconds > 0 ? output.seconds : undefined
    const parts = partsOf(output.parts)
    return [
      {
        kind: 'podcast',
        title: text(output.title) || text(input.title) || fileTitle(file),
        action: 'created',
        paths: [file],
        ...(seconds ? { seconds } : {}),
        // One part is the whole episode: there is nothing to jump between.
        ...(parts.length > 1 ? { parts } : {}),
      },
    ]
  }

  if (run.tool === 'google_agent') {
    const files = Array.isArray(output.files) ? output.files.map(fields) : []
    const read: MadeSource[] = files
      .filter((file) => file.action === 'read' && text(file.title))
      .map((file) => ({ label: text(file.title), ...(text(file.url) ? { url: text(file.url) } : {}) }))
    return files
      .filter((file) => (file.action === 'created' || file.action === 'updated') && text(file.title))
      .map((file) => {
        const url = text(file.url) || undefined
        return {
          kind: googleKind(file.kind, url),
          title: text(file.title),
          action: file.action as 'created' | 'updated',
          ...(url ? { url } : {}),
          ...(text(output.artifact) ? { note: text(output.artifact) } : {}),
          ...(read.length > 0 ? { from: read } : {}),
        }
      })
  }

  if (run.tool === 'notion_new' || run.tool === 'notion_table_new' || run.tool === 'notion_edit') {
    const files = Array.isArray(output.files) ? output.files.map(fields) : []
    const first = files[0] ?? {}
    const url = text(first.url) || text(output.url)
    const title = text(first.title) || text(input.title)
    if (!url || !title) return []
    return [
      {
        kind: 'page',
        title,
        action: run.tool === 'notion_edit' ? 'updated' : 'created',
        url,
        ...(run.tool === 'notion_table_new' ? { detail: 'table' } : {}),
      },
    ]
  }

  return []
}
