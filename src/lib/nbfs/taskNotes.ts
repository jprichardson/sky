import { mkdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { atomicWrite, hash, notebookFile } from '#lib/outbox/files.ts'
import slugify from '#lib/string/slugify.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { Instant, instantNow, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { ItemEditError, planSections, type PlanBlock } from './listBlocks.ts'
import { moveItemMarkdown } from './moveItemMarkdown.ts'

export interface DayState {
  DIR_BASE: string
  DIR_STATE: string
}

export interface TaskNotes {
  notes?: string
  sourceChat?: string
}

export type NewTask = string | ({ title: string } & TaskNotes)

interface TaskRecord {
  version: 1
  id: string
  origin: string
  format: 'markdown'
  sources: { kind: 'chat'; href: string }[]
  definitions?: string
}

const chatRoute = /^\/chat\/source\/[\w.!~*'%-]+$/
const itemId = /^\d{4}-\d{2}-\d{2}_\d{6}_[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/
const marker = /^ +<!-- sky-item: (.+) --> *$/

export function dayStateDir(config: DayState) {
  return path.join(config.DIR_STATE, 'day', hash(config.DIR_BASE).slice(0, 16))
}

export function isTaskList(title: string) {
  return /^(?:Most Important|Reminders|(?:.+ )?(?:Todos|Commitments|Incomplete))$/i.test(title)
}

/** Only the standalone footer written by the old chat host is a source. */
function legacyTaskNotes(markdown: string): TaskNotes {
  const footer = /(?:^|\n\n)\[Source chat\]\(([^)\n]+)\)$/.exec(markdown)
  return footer && chatRoute.test(footer[1])
    ? { notes: markdown.slice(0, footer.index), sourceChat: footer[1] }
    : { notes: markdown }
}

/** Only consume an indented continuation. A lazy paragraph could be unrelated prose. */
export function inlineTaskNotes(row: PlanBlock) {
  const [head, ...lines] = row.block.split(/\r?\n/)
  if (!lines.some((line) => line.trim())) return
  const prefix = head.match(/^ *[-*+] +/)?.[0]
  if (!prefix || !row.raw) return null
  const indent = ' '.repeat(prefix.length)
  if (lines.some((line) => line.trim() && !line.startsWith(indent))) return null
  if (lines.length === 1 && marker.test(lines[0])) return
  const body = lines
    .map((line) => line.slice(indent.length))
    .join('\n')
    .replace(/^\n+|\n+$/g, '')
  if (body.includes('<!-- sky-item:') || !body.trim()) return null
  return { head, indent, ...legacyTaskNotes(body) }
}

async function allocateItem(config: DayState, title: string) {
  const stamp = Instant.from(instantNow())
    .toZonedDateTimeISO(ZonedDateTime.now().timezone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'second' })
    .replace('T', '_')
    .replaceAll(':', '')
  const label = title.replace(/<!--.*?-->|\]\([^)]*\)|https?:\/\/\S+/g, ' ')
  const slug =
    slugify(label, { preserveCase: true, suggestedWords: 5 })
      .slice(0, 50)
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'Task'
  const parent = path.join(dayStateDir(config), 'items')
  await mkdir(parent, { recursive: true })
  for (let n = 1; ; n++) {
    const id = `${stamp}_${slug}${n === 1 ? '' : '-' + n}`
    const dir = path.join(parent, id)
    try {
      await mkdir(dir, { mode: 0o700 })
      return { id, dir }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/** Capture only the file-level definitions used by this note so they survive a move or a later edit. */
function noteDefinitions(notes: string, content: string) {
  const labels = Document.extractReferenceLabels(notes)
  if (!labels.length) return undefined
  const links = Document.fromMarkdown(content).links
  const definitions: string[] = []
  for (const label of new Set(labels)) {
    const link = links.get(label.trim().toLowerCase())
    if (link)
      definitions.push(`[${label}]: <${link.href}>${link.title ? ` "${link.title.replaceAll('"', '&quot;')}"` : ''}`)
  }
  return definitions.join('\n') || undefined
}

async function readItem(config: DayState, id: string) {
  if (id.length > 100 || !itemId.test(id)) throw new Error('Invalid task reference.')
  const read = async (file: string) =>
    readFile(await notebookFile(config.DIR_STATE, path.join(dayStateDir(config), 'items', id, file)), 'utf8')
  const [json, notes] = await Promise.all([read('item.json'), read('notes.md')])
  const record: TaskRecord = JSON.parse(json)
  if (
    record.id !== id ||
    record.version !== 1 ||
    record.format !== 'markdown' ||
    !record.sources.every((s) => s.kind === 'chat' && chatRoute.test(s.href)) ||
    path.isAbsolute(record.origin) ||
    record.origin.split(path.sep).includes('..')
  )
    throw new Error('Invalid task state.')
  return { record, notes }
}

/** Publish the reference only after both parts of the note can be read back intact. */
export async function saveTaskNotes(config: DayState, file: string, content: string, title: string, input: TaskNotes) {
  const { notes = '', sourceChat } = input
  if (!notes && !sourceChat) return undefined
  if (sourceChat && !chatRoute.test(sourceChat)) throw new Error('Invalid source chat link.')
  const { id, dir } = await allocateItem(config, title)
  const record: TaskRecord = {
    version: 1,
    id,
    origin: path.relative(config.DIR_BASE, file),
    format: 'markdown',
    sources: sourceChat ? [{ kind: 'chat', href: sourceChat }] : [],
    definitions: noteDefinitions(notes, content),
  }
  await atomicWrite(path.join(dir, 'notes.md'), notes)
  await atomicWrite(path.join(dir, 'item.json'), JSON.stringify(record, null, 2) + '\n')
  const saved = await readItem(config, id)
  if (saved.notes !== notes || JSON.stringify(saved.record) !== JSON.stringify(record))
    throw new Error(`Could not verify notes for "${title}". The task file was left unchanged.`)
  return `<!-- sky-item: ${id} -->`
}

/** Return an unindented item, as read by the Markdown list model, for a new task or template occurrence. */
export async function newTaskItem(config: DayState, file: string, content: string, item: NewTask) {
  const input = typeof item === 'string' ? { title: item } : item
  const [title, ...continuation] = input.title.split(/\r?\n/)
  const notes = [continuation.join('\n').trim(), input.notes?.trim()].filter(Boolean).join('\n\n')
  const ref = await saveTaskNotes(config, file, content, title, { notes, sourceChat: input.sourceChat })
  return ref ? `${title}\n${ref}` : title
}

async function resolveNotes(config: DayState, file: string, id: string) {
  const { record, notes } = await readItem(config, id)
  const from = path.resolve(config.DIR_BASE, record.origin)
  const body =
    record.definitions || from !== file ? moveItemMarkdown(notes, record.definitions ?? '', from, file) : notes
  return { body, sources: record.sources }
}

/** Save a new note for the reviewed row. Copies and Undo may still refer to the previous note. */
export async function appendTaskOutcome(
  config: DayState,
  file: string,
  content: string,
  row: PlanBlock,
  outcome: string,
) {
  const [head, second] = row.block.split(/\r?\n/)
  const inline = inlineTaskNotes(row)
  if (inline === null)
    throw new ItemEditError('The task has mixed or unindented notes. Check its day file before adding an outcome.')
  let { notes, sourceChat } = inline ?? {}
  const match = second && marker.exec(second)
  if (match) {
    try {
      const existing = await resolveNotes(config, file, match[1])
      notes = existing.body
      sourceChat = existing.sources[0]?.href
    } catch {
      throw new ItemEditError(
        'The original task notes are unavailable. Restore the day state before adding an outcome.',
      )
    }
  }
  const ref = await saveTaskNotes(config, file, content, row.raw, {
    notes: [notes, 'Outcome: ' + outcome].filter(Boolean).join('\n\n'),
    sourceChat,
  })
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const indent = ' '.repeat(head.match(/^ *[-*+][ \t]+/)?.[0].length ?? 2)
  return content.slice(0, row.from) + head + eol + indent + ref + content.slice(row.to)
}

async function displayNotes(config: DayState, file: string, id: string) {
  try {
    const { body, sources } = await resolveNotes(config, file, id)
    return [body, ...sources.map((s) => `[Source chat](${s.href})`)].filter(Boolean).join('\n\n')
  } catch {
    return 'Task notes unavailable. Restore this task’s day state from backup and reload.'
  }
}

/** Read projection only. Edits, revisions and Undo always operate on the original task blocks. */
export async function expandTaskNotes(config: DayState, file: string, content: string) {
  if (!content.includes('<!-- sky-item:')) return content
  const rows = planSections(content)
    .filter(({ title }) => isTaskList(title) || /^\d{4}-\d{2}-\d{2}$/.test(title))
    .flatMap((section) => section.rows)
  const changes = await Promise.all(
    rows.map(async (row) => {
      const [head, second] = row.block.split(/\r?\n/)
      const match = second && marker.exec(second)
      if (!match) return
      const body = await displayNotes(config, file, match[1])
      const indent = second.slice(0, second.indexOf('<'))
      const eol = row.block.includes('\r\n') ? '\r\n' : '\n'
      const from = row.from + head.length + eol.length
      return {
        from,
        to: from + second.length,
        text:
          eol +
          body
            .split(/\r?\n/)
            .map((line) => indent + line)
            .join(eol),
      }
    }),
  )
  let result = content
  for (const change of changes.reverse()) {
    if (change) result = result.slice(0, change.from) + change.text + result.slice(change.to)
  }
  return result
}
