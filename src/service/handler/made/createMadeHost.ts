import { randomUUID } from 'node:crypto'
import { constants, copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { type MadeAttempts, madeAttempts } from '#lib/made/attempts.ts'
import { type DayNote, entriesOfNote } from '#lib/made/dayNotes.ts'
import { firstPagePng } from '#lib/made/firstPage.ts'
import { mergeMade } from '#lib/made/list.ts'
import { aboutOf, attemptView, type MadeReportView, viewOf } from '#lib/made/report.ts'
import { madeDir, MadeStore } from '#lib/made/store.ts'
import type { MadeEntry } from '#lib/made/types.ts'
import { safeAttachmentName } from '#lib/notebook/attachments.ts'
import { runCommand } from '#lib/sys/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { dayAttachmentsDir, fetchNow, isActionPath, parseTimePath } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { defaultTrashDir, moveFile, trashFile } from '../attachments/keep.ts'
import { chatSourceLinks } from '../chat/sourceLinks.ts'
import { madeContentType, type MadeRoutesOptions } from './mod.ts'

export interface MadeHostConfig {
  DIR_BASE: string
  DIR_TIME: string
  DIR_STATE: string
  DIR_STATE_AI_CHATS: string
  DIR_DAY_ATTACHMENTS: string
  DIR_USER_DATA: string
}

export interface MadeHostOptions {
  attempts?: MadeAttempts
  /** The notebook's current day, `YYYY-MM-DD` */
  today?: () => Promise<string>
  home?: string
  /** Show a file in the Finder */
  reveal?: (file: string) => Promise<boolean>
  /** A picture of a PDF's first page, as a PNG on disk */
  firstPage?: (pdf: string) => Promise<string | null>
  /** Where a deleted thing's files go: the Mac's Trash by default */
  trashDir?: string
  /** Where "Copy to the Desktop" puts its copy */
  desktopDir?: string
  /** Monotonic millisecond clock for cache and undo expiry (defaults to `performance.now`) */
  now?: () => number
}

/** What one delete did, kept for a while so it can be undone. */
interface Removal {
  /** Records set aside */
  records: string[]
  /** Things and notes hidden from the list */
  hidden: string[]
  /** Files and folders moved to the Trash, in the order they went */
  moves: Array<{ from: string; to: string }>
  expires: number
}

/** How long a delete can be undone from the page. After that, what moved is still in the Trash. */
const UNDO_KEPT_MS = 10 * 60_000

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

/** Copy a file into a folder under its own name, or under `-2`, `-3`… while that name is taken. Returns the copy's path. */
async function copyInto(file: string, dir: string): Promise<string> {
  const { name, ext } = path.parse(file)
  for (let suffix = 1; ; suffix++) {
    const target = path.join(dir, `${name}${suffix === 1 ? '' : `-${suffix}`}${ext}`)
    try {
      await copyFile(file, target, constants.COPYFILE_EXCL)
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/** The folders an image run leaves beside an image, named after it: its working files. */
async function workingFolders(image: string): Promise<string[]> {
  const { dir, name } = path.parse(image)
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${name}.edit-`))
      .map((entry) => path.join(dir, entry.name))
  } catch {
    return []
  }
}

/** What the notebook itself says, read once per change to it. */
interface NotebookFacts {
  version: number
  /** The made things the day notes tell of */
  entries: MadeEntry[]
  /** The newest saved chat that worked on each outside file, by the file's address */
  chatOfUrl: Map<string, string>
}

const LINKED = /\]\((https?:\/\/[^)\s]+)\)/

function readNotebook(store: MarkdownStore, baseDir: string): NotebookFacts {
  const entries: MadeEntry[] = []
  const chatOfUrl = new Map<string, string>()
  for (const file of store.time.paths) {
    const image = isActionPath('image', file)
    const google = !image && isActionPath('googleDoc', file)
    const chat = !image && !google && isActionPath('chat', file)
    if (!image && !google && !chat) continue
    const doc = store.time.findByPath(file)
    if (!doc) continue
    const rel = path.relative(baseDir, file)
    if (chat) {
      for (const entry of doc.rel) {
        const url = LINKED.exec(entry)?.[1]
        // Paths run year, week, day: the later chat sorts after.
        if (url && rel > (chatOfUrl.get(url) ?? '')) chatOfUrl.set(url, rel)
      }
      continue
    }
    const placed = parseTimePath(file)
    if (placed?.kind !== 'day') continue
    const note: DayNote = {
      kind: image ? 'image' : 'googleDoc',
      rel,
      day: placed.date.ymd,
      created: doc.yaml.created,
      markdown: doc.markdown,
    }
    entries.push(...entriesOfNote(note))
  }
  return { version: store.version, entries, chatOfUrl }
}

const REPORT_KEPT_MS = 1500

/**
 * The page's view of what Sky has made: its own records under state, joined with the notes makers
 * have left in the days, checked against what is still on disk.
 */
export function createMadeHost(
  config: MadeHostConfig,
  notebook: () => MarkdownStore | null,
  options: MadeHostOptions = {},
): MadeRoutesOptions {
  const store = new MadeStore(madeDir(config.DIR_STATE))
  const attempts = options.attempts ?? madeAttempts
  const sourceLinks = chatSourceLinks(path.join(config.DIR_STATE_AI_CHATS, 'source-links'))
  const home = options.home ?? os.homedir()
  const today =
    options.today ??
    (async () => {
      try {
        return (await fetchNow({ timeDir: config.DIR_TIME })).plainDateTime.date
      } catch {
        // A notebook with no started day still has a today.
        return PlainDate.today().ymd
      }
    })
  const reveal =
    options.reveal ??
    (async (file: string) => process.platform === 'darwin' && (await runCommand('open', ['-R', file])).success)

  const firstPage =
    options.firstPage ?? ((pdf: string) => firstPagePng(pdf, path.join(madeDir(config.DIR_STATE), 'previews')))
  const trashDir = options.trashDir ?? defaultTrashDir(config.DIR_USER_DATA)
  const desktopDir = options.desktopDir ?? path.join(home, 'Desktop')
  const now = options.now ?? (() => performance.now())
  const removals = new Map<string, Removal>()

  let facts: NotebookFacts | null = null
  const notebookFacts = (): NotebookFacts => {
    const current = notebook()
    if (!current) return { version: -1, entries: [], chatOfUrl: new Map() }
    if (facts?.version !== current.version) facts = readNotebook(current, config.DIR_BASE)
    return facts
  }

  /** The merged list, with each thing's files, for the routes that look one thing up. */
  let merged: MadeEntry[] = []
  const entryOf = async (id: string): Promise<MadeEntry | undefined> => {
    const find = () => merged.find((entry) => entry.id === id)
    if (find()) return find()
    await report()
    return find()
  }

  const isFile = async (file: string) => {
    try {
      return (await stat(file)).isFile()
    } catch {
      return false
    }
  }

  // Several rows and tabs ask at once; one reading answers them all.
  let kept: { at: number; report: Promise<MadeReportView> } | null = null
  const report = (): Promise<MadeReportView> => {
    const at = now()
    if (kept && at - kept.at < REPORT_KEPT_MS) return kept.report
    const next = build()
    kept = { at, report: next }
    next.catch(() => {
      if (kept?.report === next) kept = null
    })
    return next
  }

  const build = async (): Promise<MadeReportView> => {
    const fromNotebook = notebookFacts()
    // What the person took off the list stays off it, though its day note is still in the notebook.
    const hidden = await store.hidden()
    const fromNotes = fromNotebook.entries.filter(
      (entry) => !hidden.has(entry.id) && !(entry.note && hidden.has(`note:${entry.note}`)),
    )
    const entries = mergeMade(await store.list(), fromNotes)
    // A picture tidied off the Desktop may still be with its day, where a chat keeps its own copy.
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.kind !== 'image' || !entry.paths) return
        const withDay = path.join(
          config.DIR_DAY_ATTACHMENTS,
          dayAttachmentsDir(new PlainDate(entry.created.slice(0, 10))),
        )
        entry.paths = await Promise.all(
          entry.paths.map(async (file) => {
            if (await isFile(file)) return file
            const copy = path.join(withDay, safeAttachmentName(path.basename(file)))
            return (await isFile(copy)) ? copy : file
          }),
        )
      }),
    )
    merged = entries

    const files = [...new Set(entries.flatMap((entry) => entry.paths ?? []))]
    const present = new Set(
      (await Promise.all(files.map(async (file) => ((await isFile(file)) ? file : '')))).filter(Boolean),
    )
    const threads = [...new Set(entries.flatMap((entry) => entry.thread ?? []))]
    const saved = new Map(
      await Promise.all(
        threads.map(async (thread) => [thread, await sourceLinks.get(thread).catch(() => null)] as const),
      ),
    )
    // A saved chat that has been deleted since is not linked to.
    const chats = new Set([
      ...[...saved.values()].flatMap((chat) => chat ?? []),
      ...entries.flatMap((entry) => (!entry.thread && entry.url ? (fromNotebook.chatOfUrl.get(entry.url) ?? []) : [])),
    ])
    const filed = new Set(
      (
        await Promise.all(
          [...chats].map(async (chat) => ((await isFile(path.join(config.DIR_BASE, chat))) ? chat : '')),
        )
      ).filter(Boolean),
    )
    const current = notebook()
    const view = {
      today: await today(),
      home,
      attachmentsRoot: config.DIR_DAY_ATTACHMENTS,
      present: (file: string) => present.has(file),
      showable: (file: string) => madeContentType(file) !== undefined,
      savedChat: (thread: string) => saved.get(thread) ?? null,
      chatFiled: (chat: string) => filed.has(chat),
      chatOfUrl: (url: string) => fromNotebook.chatOfUrl.get(url) ?? null,
      aboutChat: (chat: string) => {
        const doc = current?.time.findByPath(path.join(config.DIR_BASE, chat))
        return doc ? aboutOf(doc.rel) : []
      },
    }
    return {
      items: entries.map((entry) => viewOf(entry, view)),
      making: attempts.list('making').map(attemptView),
      stopped: attempts.list('stopped').map(attemptView),
    }
  }

  return {
    report,
    async file(id, index) {
      const file = (await entryOf(id))?.paths?.[index]
      return file && madeContentType(file) && (await isFile(file)) ? file : null
    },
    async ofCall(call) {
      const find = () =>
        merged.find((entry) => [entry, ...(entry.history ?? [])].some((made) => made.call === call))?.id
      if (find()) return find()!
      // The thing may have been made since the last reading: read again, afresh.
      kept = null
      await report()
      return find() ?? null
    },
    async preview(id) {
      const pdf = (await entryOf(id))?.paths?.find((file) => path.extname(file).toLowerCase() === '.pdf')
      return pdf && (await isFile(pdf)) ? firstPage(pdf) : null
    },
    async reveal(id) {
      const entry = await entryOf(id)
      for (const file of entry?.paths ?? []) {
        if (await isFile(file)) return reveal(file)
      }
      return false
    },
    dismiss: (id) => attempts.dismiss(id),
    async copy(id) {
      const files: string[] = []
      for (const file of (await entryOf(id))?.paths ?? []) if (await isFile(file)) files.push(file)
      if (files.length === 0) return null
      await mkdir(desktopDir, { recursive: true })
      const copied: string[] = []
      for (const file of files) copied.push(path.basename(await copyInto(file, desktopDir)))
      return copied
    },
    async remove(id) {
      const entry = await entryOf(id)
      if (!entry) return null
      // A thing is every time it was made: the latest and what came before it go together.
      const makes = [entry, ...(entry.history ?? [])]
      const files = [...new Set(makes.flatMap((make) => make.paths ?? []))]
      const moves: Removal['moves'] = []
      try {
        for (const file of files) {
          if (!(await isFile(file))) continue
          if (entry.kind === 'image') {
            for (const folder of await workingFolders(file)) {
              moves.push({ from: folder, to: await trashFile(folder, trashDir) })
            }
          }
          moves.push({ from: file, to: await trashFile(file, trashDir) })
        }
      } catch (error) {
        for (const move of moves.toReversed()) await moveFile(move.to, move.from).catch(() => {})
        throw new Error(
          `Sky could not move “${entry.title}” to the Trash: ${(error as Error).message}. Nothing was changed.`,
          { cause: error },
        )
      }
      const records: string[] = []
      const hide: string[] = []
      for (const make of makes) {
        if (await store.remove(make.id)) {
          records.push(make.id)
          // The day note a record stood for would list the thing again.
          if (make.note) hide.push(`note:${make.note}`)
        } else {
          hide.push(make.id)
        }
      }
      await store.hide(hide)
      kept = null
      const at = now()
      for (const [token, removal] of removals) if (removal.expires < at) removals.delete(token)
      const undo = randomUUID()
      removals.set(undo, { records, hidden: hide, moves, expires: at + UNDO_KEPT_MS })
      return { undo, trashed: moves.length }
    },
    async undo(token) {
      const removal = removals.get(token)
      if (!removal || removal.expires < now()) return 'nothing'
      removals.delete(token)
      let whole = true
      for (const move of removal.moves.toReversed()) {
        // Something else in the file's old place is left alone: the file stays in the Trash.
        if ((await exists(move.to)) && !(await exists(move.from))) await moveFile(move.to, move.from)
        else whole = false
      }
      for (const record of removal.records) if (!(await store.restore(record))) whole = false
      await store.unhide(removal.hidden)
      kept = null
      return whole ? 'ok' : 'partly'
    },
  }
}
