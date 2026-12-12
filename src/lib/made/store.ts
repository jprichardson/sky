import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { imageCreationStamp } from '#lib/notebook/imageName.ts'
import { slugify } from '#lib/string/mod.ts'
import type { MadeRecord } from './types.ts'

const Source = z.object({ label: z.string(), url: z.string().optional() })

const StoredRecord = z.object({
  schema: z.literal(1),
  id: z.string(),
  kind: z.enum(['document', 'spreadsheet', 'slides', 'pdf', 'image', 'podcast', 'page', 'file']),
  title: z.string(),
  action: z.enum(['created', 'updated']),
  created: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
  at: z.number(),
  ask: z.string().optional(),
  thread: z.string().optional(),
  call: z.string().optional(),
  paths: z.array(z.string()).optional(),
  url: z.string().optional(),
  note: z.string().optional(),
  from: z.array(Source).optional(),
  detail: z.string().optional(),
  seconds: z.number().optional(),
  parts: z.array(z.object({ title: z.string(), start: z.number() })).optional(),
  tool: z.string(),
})

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Where a record taken off the list waits, so it can be put back. */
const REMOVED = 'removed'
/** What the person took off the list that no record stands for. */
const HIDDEN = 'hidden.json'

const HiddenList = z.object({ hidden: z.array(z.string()) })

/** An id is a file name and nothing more: it never reaches outside the records' folder. */
const plainName = (id: string): boolean => id !== '' && id !== '.' && id !== '..' && path.basename(id) === id

/** Where the records are kept under Sky's state: the chat writes them there and the page reads them. */
export function madeDir(stateDir: string): string {
  return path.join(stateDir, 'made')
}

/** `Atlas-Board-One-Pager`: the title as the readable half of a record's name. */
export function madeSlug(title: string): string {
  return (
    slugify(title, { preserveCase: true, suggestedWords: 7 })
      .slice(0, 90)
      .replace(/^-+|-+$/g, '') || 'Made'
  )
}

/**
 * The records of what Sky has made, one JSON file each under Sky's state: `<dir>/<id>.json`.
 * The chat service writes them as tools finish; the page reads them. Records are added, never
 * rewritten, so a reader needs no lock.
 */
export class MadeStore {
  private cached = new Map<string, MadeRecord>()

  constructor(
    readonly dir: string,
    /** `YYYY-MM-DD_HHMMSS` in the Mac's own time: the first half of a record's name */
    private readonly stamp: () => string = imageCreationStamp,
  ) {}

  /**
   * Keep a new record under a name no other record has, whatever the letters' case: the folder can
   * be copied to a disk that tells `Atlas` from `atlas` or to one that does not. The name is claimed
   * by creating the file, so two makes in one second each get their own.
   */
  async add(input: Omit<MadeRecord, 'schema' | 'id'>): Promise<MadeRecord> {
    await mkdir(this.dir, { recursive: true })
    const taken = new Set((await readdir(this.dir)).map((name) => name.toLowerCase()))
    const base = `${this.stamp()}_${madeSlug(input.title)}`
    for (let suffix = 1; ; suffix++) {
      const id = suffix === 1 ? base : `${base}-${suffix}`
      if (taken.has(`${id}.json`.toLowerCase())) continue
      const record: MadeRecord = { schema: 1, id, ...input }
      try {
        await writeFile(path.join(this.dir, `${id}.json`), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' })
        this.cached.delete(`${id}.json`)
        return record
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  }

  /** Every record, in no promised order. A file that is not a record is passed over. */
  async list(): Promise<MadeRecord[]> {
    let names: string[]
    try {
      // Linux can give consecutive additions the same directory mtime. Records are immutable,
      // so check the names and reuse only records we have already read in full.
      names = (await readdir(this.dir)).filter((name) => name.endsWith('.json') && name !== HIDDEN)
    } catch (error) {
      if (missing(error)) {
        this.cached.clear()
        return []
      }
      throw error
    }
    const records = new Map<string, MadeRecord>()
    for (const name of names) {
      const cached = this.cached.get(name)
      if (cached) {
        records.set(name, cached)
        continue
      }
      try {
        const parsed = StoredRecord.safeParse(JSON.parse(await readFile(path.join(this.dir, name), 'utf8')))
        if (parsed.success && `${parsed.data.id}.json` === name) records.set(name, parsed.data)
      } catch {
        // A half-written or foreign file is not a record.
      }
    }
    this.cached = records
    return [...records.values()]
  }

  /**
   * Take a record off the list. Its file is set aside under `removed/`, not destroyed, so
   * `restore` can put it back. False when there is no such record.
   */
  async remove(id: string): Promise<boolean> {
    return this.shift(id, this.dir, path.join(this.dir, REMOVED))
  }

  /** Put a removed record back on the list. False when it was not set aside, or its name is taken again. */
  async restore(id: string): Promise<boolean> {
    return this.shift(id, path.join(this.dir, REMOVED), this.dir)
  }

  private async shift(id: string, from: string, to: string): Promise<boolean> {
    if (!plainName(id)) return false
    const name = `${id}.json`
    try {
      await mkdir(to, { recursive: true })
      // A rename would replace a record of the same name without a word.
      if ((await readdir(to)).some((taken) => taken.toLowerCase() === name.toLowerCase())) return false
      await rename(path.join(from, name), path.join(to, name))
    } catch (error) {
      if (missing(error)) return false
      throw error
    }
    this.cached.delete(name)
    return true
  }

  /**
   * What the person took off the list that no record stands for: a thing known only from a day
   * note, by its id, or a whole note (`note:<path>`) whose record was removed. The notes stay in
   * the notebook; the page stops listing what they tell of.
   */
  async hidden(): Promise<Set<string>> {
    try {
      const parsed = HiddenList.safeParse(JSON.parse(await readFile(path.join(this.dir, HIDDEN), 'utf8')))
      return new Set(parsed.success ? parsed.data.hidden : [])
    } catch {
      return new Set()
    }
  }

  async hide(keys: string[]): Promise<void> {
    if (keys.length === 0) return
    await this.writeHidden(new Set([...(await this.hidden()), ...keys]))
  }

  async unhide(keys: string[]): Promise<void> {
    if (keys.length === 0) return
    const hidden = await this.hidden()
    for (const key of keys) hidden.delete(key)
    await this.writeHidden(hidden)
  }

  private async writeHidden(hidden: Set<string>): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeFile(path.join(this.dir, HIDDEN), `${JSON.stringify({ hidden: [...hidden].sort() }, null, 2)}\n`)
  }
}
