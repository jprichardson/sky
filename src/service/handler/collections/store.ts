import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile, lstat } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { imageCreationStamp } from '#lib/notebook/imageName.ts'
import { slugify } from '#lib/string/mod.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { defaultTrashDir, trashFile } from '../attachments/keep.ts'
import { CollectionError, createCatalog, hash, members, type Catalog, type Source } from './catalog.ts'
import { prepareQuery } from './query.ts'
import { fieldNames } from './types.ts'
import type { Access, Definition, Grant, Recipient, Review, Saved, Selection, Summary } from './types.ts'

const text = z.string().trim().min(1).max(500)
const id = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[^./\\\0]+$/)
const paths = z.array(z.string().min(1).max(4096)).max(100000)
const rule = z.union([
  z.tuple([z.enum(fieldNames), text]),
  z.tuple([z.literal('query'), text, z.string().trim().min(1).max(4096)]),
])
export const filterSchema = z.strictObject({
  rules: z
    .array(rule)
    .max(50)
    .refine((items) => items.filter(([k]) => k === 'query').length <= 6),
  join: z.enum(['all', 'any']),
  include: paths,
  exclude: paths,
})
const definition = filterSchema.extend({
  name: text.max(90).regex(/^[^\r\n]+$/),
  description: z.string().trim().max(500),
})
export const saveSchema = definition.extend({ id: id.optional(), revision: z.string().optional() })
const mode = z.enum(['snapshot', 'review', 'live'])
export const selection = z.strictObject({ ids: z.array(id).min(1).max(200), mode, recordings: z.boolean() })
export const recipient = z.union([
  z.strictObject({ agent: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) }),
  z.strictObject({ name: text.max(100), email: z.email().max(254).toLowerCase() }),
])
export const shareSchema = selection.extend({ revision: text, recipient })
const grantSchema = z.strictObject({
  id,
  invite: z.string().optional(),
  collection: id,
  mode,
  recordings: z.boolean(),
  scope: text,
  approved: paths,
  skipped: paths,
  name: text,
  agent: z.string().optional(),
  email: z.string().optional(),
})
const permissions = z.object({ grants: z.array(grantSchema), agents: z.array(z.string()) })
export type State = { collections: Saved[]; grants: Grant[]; agents: string[]; problems: string[] }
export type Setup = {
  base: string
  roots: string[]
  data: string
  store: MarkdownStore | null
  scoreFor?: (name: string) => number
  trashDir?: string
}
export function must<T>(
  value: T | null | undefined | false,
  message = 'This collection changed. Refresh the page and try again.',
): T {
  if (!value) throw new CollectionError(message)
  return value
}

export function visible(rows: Source[], grant: Grant) {
  if (grant.mode === 'live') return rows
  const approved = new Set(grant.approved)
  return rows.filter((s) => approved.has(s.item.id))
}
export async function projected(state: State, all: Catalog, filter: (g: Grant) => boolean) {
  const sources = new Map<string, { source: Source; play: boolean }>()
  for (const c of state.collections) {
    const grants = state.grants.filter((g) => filter(g) && g.collection === c.id && g.scope === c.revision)
    if (!grants.length) continue
    const rows = await members(all, c)
    for (const g of grants)
      for (const source of visible(rows, g)) {
        const id = source.item.id
        sources.set(id, { source, play: g.recordings || !!sources.get(id)?.play })
      }
  }
  return [...sources.values()]
}
async function readSelection(state: State, all: Catalog, input: Selection) {
  const selected = [...new Set(input.ids)].map((id) => must(state.collections.find((c) => c.id === id)))
  const rows = await Promise.all(selected.map((c) => members(all, c)))
  const revision = hash(
    JSON.stringify([
      input.mode,
      input.recordings,
      selected.map((c) => [c.id, c.revision]),
      rows.map((group) => group.map((s) => s.revision)),
    ]),
  )
  return { revision, selected, rows }
}
export async function review(state: State, all: Catalog, input: Selection): Promise<Review> {
  const { revision, rows, selected } = await readSelection(state, all, input)
  const groups = selected.map((c, i) => ({ name: c.name, count: rows[i].length }))
  return { revision, groups, items: [...new Set(rows.flat())].map((s) => s.item) }
}

export class CollectionStore {
  private readonly definitions: string
  private readonly grantsFile: string
  readonly catalog: ReturnType<typeof createCatalog>
  readonly status = new Map<string, string>()
  constructor(readonly options: Setup) {
    this.definitions = path.join(options.base, 'collections')
    this.grantsFile = path.join(options.data, 'state', 'collections', hash(path.resolve(options.base)), 'access.json')
    this.catalog = createCatalog(options.store, options.base, options.roots, options.data, options.scoreFor)
  }
  async read(): Promise<State> {
    const access = permissions.parse((await readJson(this.grantsFile)) ?? { grants: [], agents: [] })
    const problems: string[] = []
    const collections: Saved[] = []
    const dir = this.definitions
    try {
      must((await lstat(dir)).isDirectory(), 'Collections must be a regular notebook folder.')
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue
        try {
          const raw = await readFile(path.join(dir, entry.name), 'utf8')
          const doc = Document.fromMarkdown(raw)
          const value = definition.parse({ ...doc.yaml, description: doc.markdown.trim() })
          for (const rule of value.rules) if (rule[0] === 'query') await prepareQuery(rule[2])
          collections.push({ ...value, id: id.parse(entry.name.slice(0, -3)), revision: hash(raw) })
        } catch {
          problems.push(
            'Could not read ' +
              entry.name +
              '. Check its collection fields and reload. Sharing from this file is paused.',
          )
        }
      }
    } catch (err) {
      if (!missing(err)) throw err
    }
    return { ...access, collections: collections.sort((a, b) => a.name.localeCompare(b.name)), problems }
  }
  async overview() {
    const state = await this.read()
    if (!state.collections.length) return { collections: [] as Summary[], problems: state.problems }
    const all = await this.catalog()
    const collections: Summary[] = await Promise.all(
      state.collections.map(async (c) => {
        const rows = await members(all, c)
        const access: Access[] = state.grants
          .filter((g) => g.collection === c.id)
          .map((g) => {
            const { scope, approved, skipped, ...rest } = g
            const paused = scope !== c.revision
            const known = new Set([...approved, ...skipped])
            return {
              ...rest,
              paused,
              count: paused ? 0 : visible(rows, g).length,
              pending:
                !paused && g.mode === 'review' ? rows.filter((s) => !known.has(s.item.id)).map((s) => s.item) : [],
              status: g.agent ? this.status.get(g.agent) : undefined,
            }
          })
        return { ...c, count: rows.length, access }
      }),
    )
    return { collections, problems: state.problems }
  }
  private writeAccess(state: State) {
    return writeJson(this.grantsFile, { grants: state.grants, agents: state.agents })
  }
  private lock<T>(action: (state: State) => Promise<T>) {
    return withProcessLock(this.grantsFile + '.lock', async () => action(await this.read()))
  }
  async save(input: Definition & { id?: string; revision?: string }) {
    return this.lock(async (state) => {
      const { id, revision, description, ...config } = saveSchema.parse(input)
      must(config.rules.length || config.include.length, 'Choose a filter or add a document.')
      must(
        !state.collections.some((c) => c.id !== id && c.name.toLowerCase() === config.name.toLowerCase()),
        'A collection with this name already exists. Choose a different name.',
      )
      const all = await this.catalog()
      for (const rule of config.rules) if (rule[0] === 'query') await all.query(rule[2])
      const old = id ? must(state.collections.find((c) => c.id === id && c.revision === revision)) : undefined
      const known = new Set([...all.sources.map((s) => s.item.id), ...(old?.include ?? []), ...(old?.exclude ?? [])])
      must(
        [...config.include, ...config.exclude].every((v) => known.has(v)),
        'A selected document is no longer available. Review the list and try again.',
      )
      const raw = new Document(config, description).toMarkdown()
      if (old) {
        const file = path.join(this.definitions, old.id + '.md')
        const temp = file + '.' + randomUUID() + '.tmp'
        try {
          await writeFile(temp, raw, { flag: 'wx', mode: 0o600 })
          must(hash(await readFile(file)) === old.revision)
          await rename(temp, file)
        } finally {
          await unlink(temp).catch((err) => {
            if (!missing(err)) throw err
          })
        }
        const grants = state.grants.filter((g) => g.collection === id && g.scope === old.revision)
        for (const grant of grants) grant.scope = hash(raw)
        if (grants.length) await this.writeAccess(state)
        return { id: old.id }
      }
      await mkdir(this.definitions, { recursive: true })
      const stem =
        imageCreationStamp() + '_' + (slugify(config.name, { preserveCase: true }).slice(0, 95) || 'Collection')
      const taken = new Set((await readdir(this.definitions)).map((f) => f.toLowerCase()))
      for (let n = 1; ; n++) {
        const key = stem + (n === 1 ? '' : '-' + n)
        if (taken.has(key.toLowerCase() + '.md')) continue
        try {
          await writeFile(path.join(this.definitions, key + '.md'), raw, { flag: 'wx', mode: 0o600 })
          return { id: key }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
    })
  }
  async remove(id: string, revision: string) {
    await this.lock(async (state) => {
      const row = must(state.collections.find((c) => c.id === id && c.revision === revision))
      state.grants = state.grants.filter((g) => g.collection !== row.id)
      await this.writeAccess(state)
      await trashFile(
        path.join(this.definitions, row.id + '.md'),
        this.options.trashDir ?? defaultTrashDir(this.options.data),
      )
    })
  }
  async share(input: Selection & { revision: string }, who: Recipient, name: string) {
    return this.lock(async (state) => {
      const { selected, rows, revision } = await readSelection(state, await this.catalog(true), input)
      must(revision === input.revision, 'The shared list changed. Review the current documents before sharing.')
      const ids: string[] = []
      const invite =
        'email' in who
          ? (state.grants.find((g) => g.email === who.email)?.invite ?? randomBytes(24).toString('hex'))
          : undefined
      for (const [i, c] of selected.entries()) {
        const prior = state.grants.find(
          (g) => g.collection === c.id && ('agent' in who ? g.agent === who.agent : g.email === who.email),
        )
        // A public invitation address must not reveal the name of the notebook file.
        const id = prior?.id ?? randomBytes(24).toString('hex')
        const grant: Grant = {
          id,
          invite,
          collection: c.id,
          name,
          ...who,
          scope: c.revision,
          approved: rows[i].map((s) => s.item.id),
          skipped: [],
          mode: input.mode,
          recordings: input.recordings,
        }
        if (prior) Object.assign(prior, grant)
        else state.grants.push(grant)
        ids.push(id)
      }
      if ('agent' in who && !state.agents.includes(who.agent)) state.agents.push(who.agent)
      await this.writeAccess(state)
      return { ids }
    })
  }
  async access(input: {
    id: string
    action: 'revoke' | 'allow' | 'skip' | 'change'
    document?: string
    mode?: Grant['mode']
    recordings?: boolean
  }) {
    return this.lock(async (state) => {
      const g = must(
        state.grants.find((g) => g.id === input.id),
        'This share has already been removed.',
      )
      if (input.action === 'revoke') state.grants = state.grants.filter((grant) => g !== grant)
      else {
        const c = must(
          state.collections.find((c) => c.id === g.collection && c.revision === g.scope),
          'This collection changed outside Sky. Review and share it again.',
        )
        const rows = await members(await this.catalog(), c)
        if (input.action === 'change') {
          if (input.mode && input.mode !== g.mode) {
            g.approved = visible(rows, g).map((s) => s.item.id)
            g.mode = input.mode
          }
          if (input.recordings !== undefined) g.recordings = input.recordings
        } else {
          const match = must(
            rows.find((s) => s.item.id === input.document),
            'This document is no longer in the collection.',
          )
          must(
            g.mode === 'review' && !g.skipped.includes(match.item.id) && !g.approved.includes(match.item.id),
            'This addition has already been reviewed.',
          )
          const list = input.action === 'allow' ? g.approved : g.skipped
          list.push(match.item.id)
        }
      }
      await this.writeAccess(state)
    })
  }
  async retired(key: string) {
    await this.lock(async (state) => {
      if (state.grants.some((g) => g.agent === key)) return
      state.agents = state.agents.filter((agent) => agent !== key)
      await this.writeAccess(state)
    })
  }
}
