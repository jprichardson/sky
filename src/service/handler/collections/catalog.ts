import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import SRT from '#commands/all/audio/transcript/lib/SRT/mod.ts'
import ZoomVTT from '#commands/all/audio/transcript/lib/ZoomVTT/mod.ts'
import { attachmentDestination } from '#lib/notebook/attachmentPaths.ts'
import { isRelativeAttachmentPath } from '#shared/models/Markdown/Document/attachment.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { kindOf } from '../attachments/keep.ts'
import { isPathWithinRoots } from '../markdown-preview/request.ts'
import { type Entry, entriesOf, normalize } from '../search/notebook.ts'
import { queryRunner } from './query.ts'
import {
  type Filter,
  type Item,
  type ManualRule,
  type Matches,
  type Rule,
  type Suggestion,
  kindLabel,
} from './types.ts'

export const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')
export class CollectionError extends Error {}
type Facet = 'series' | 'tag' | 'kind' | 'project'
export const facets: Facet[] = ['series', 'tag', 'kind', 'project']
export interface Source {
  item: Item
  entry: Entry
  values: Record<Facet, string[]>
  files: { name: string; text: string; data: Buffer; normalized: string }[]
  revision: string
}
function strings(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.flatMap(strings) : typeof raw === 'string' && raw.trim() ? [raw.trim()] : []
}
const unique = (arr: string[]) => [...new Set(arr)]
const contains = (s: string, q: string) => s.toLowerCase().includes(q.toLowerCase())

// Resolve only files actually attached to this document, never a sibling by a caller-supplied path.
export async function resolveFile(data: string, id: string, name: string) {
  if (!isRelativeAttachmentPath(name)) throw new CollectionError('Invalid attachment name.')
  const root = attachmentDestination(id, data).dir
  const file = path.join(root, name)
  if ((await realpath(file)) !== path.join(await realpath(data), path.relative(data, file)))
    throw new CollectionError('Attachment is a symbolic link.')
  const info = await stat(file)
  if (!info.isFile()) throw new CollectionError('Attachment is unavailable.')
  return { file, info }
}

export interface Catalog {
  sources: Source[]
  query: ReturnType<typeof queryRunner>
}
export function createCatalog(
  store: MarkdownStore | null,
  base: string,
  roots: string[],
  data: string,
  scoreFor?: (name: string) => number,
) {
  let version = -1,
    refreshed = -Infinity,
    loading: Promise<Catalog> | undefined
  // The search index reuses unchanged entries. Avoid re-parsing and hashing those on every sync.
  let plain = new WeakMap<Entry, Source>()
  let projectNames = ''
  const versions = new WeakMap<Entry, string>()
  const cache = new Map<string, { key: string; file: Source['files'][number]; revision: string }>()
  async function build(entries: Entry[]) {
    const projects = new Set(
      entries
        .filter((e) => e.result.kind === 'project')
        .flatMap((e) => [e.result.title, ...strings(e.doc.yaml['name'])]),
    )
    const names = JSON.stringify([...projects].sort())
    if (names !== projectNames) {
      projectNames = names
      plain = new WeakMap()
    }
    const reusable = plain
    const used = new Set<string>()
    const result: Source[] = []
    async function source(entry: Entry) {
      const cached = reusable.get(entry)
      if (cached) {
        result.push(cached)
        return
      }
      const { doc, result: r } = entry
      const { relativePath: id, kind, title, date, href } = r
      const item: Item = { id, kind, title, date, href, transcripts: [], recordings: [], missing: [] }
      const files: Source['files'] = []
      const revisions: string[] = []
      const y = doc.yaml
      const series = [...strings(y['series']), ...strings(y['meetingSeries']), ...strings(y['meeting_series'])]
      if (kind === 'meeting' && !series.length) {
        // A participant can attend unrelated meetings. Only the meeting title groups unlabelled calls.
        const heading = title.split(/(?:\s+[·—|–-]|:)\s+/)[0].trim()
        if (heading) series.push(heading)
      }
      const project = [
        ...strings(y['project']),
        ...strings(y['projects']),
        ...[...doc.rel].flatMap((v) => {
          if (projects.has(v)) return [v]
          const ref = /^projects\/(?:open\/|closed\/)?([^/]+)(?:\/|$)/.exec(v)?.[1]
          return ref ? [ref] : []
        }),
      ]
      if (kind === 'project') project.push(title)
      if (id.startsWith('projects/')) {
        const parts = id.split('/')
        if (parts.length > 3) project.push(parts[2])
      }
      const values = {
        kind: [kind],
        project: unique(project),
        tag: unique(
          strings(y['tags']).flatMap((v) =>
            v
              .split(';')
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ),
        series: kind === 'meeting' ? unique(series) : [],
      }
      const attachments = unique(doc.attachments.map((a) => a.file))
      for (const name of attachments) {
        const transcript = (kind === 'meeting' || kind === 'video') && /\.(txt|vtt|srt)$/i.test(name)
        if (!transcript && !['video', 'audio'].includes(kindOf(name))) continue
        try {
          const { file, info } = await resolveFile(data, id, name)
          const key = [info.ino, info.mtimeMs, info.ctimeMs, info.size].join('-')
          if (!transcript) {
            revisions.push(name, key)
            item.recordings.push(name)
            continue
          }
          if (info.size > 16 * 1024 * 1024) throw new CollectionError('Transcript too large.')
          used.add(file)
          let saved = cache.get(file)
          if (saved?.key !== key) {
            const data = await readFile(file)
            const text = data.toString('utf8')
            saved = { key, revision: hash(data), file: { name, text, data, normalized: normalize(text) } }
            cache.set(file, saved)
          }
          revisions.push(name, saved.revision)
          files.push(saved.file)
          item.transcripts.push(name)
        } catch {
          item.missing.push(name)
        }
      }
      // Search strips Markdown links and punctuation. A delivery must still see link-only edits.
      let version = versions.get(entry)
      if (!version) {
        version = hash(JSON.stringify([id, doc.yaml, doc.markdown]))
        versions.set(entry, version)
      }
      const row = {
        item,
        entry,
        values,
        files,
        revision: revisions.length ? hash(JSON.stringify([version, revisions])) : version,
      }
      if (!attachments.length) reusable.set(entry, row)
      result.push(row)
    }
    let next = 0
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        while (next < entries.length) await source(entries[next++])
      }),
    )
    for (const file of cache.keys()) if (!used.has(file)) cache.delete(file)
    return result.sort(
      (a, b) =>
        (b.item.date ?? '').localeCompare(a.item.date ?? '') ||
        a.item.title.localeCompare(b.item.title) ||
        a.item.id.localeCompare(b.item.id),
    )
  }
  return async (force = false) => {
    if (!store) throw new CollectionError('Notebook search is still loading. Try again shortly.')
    if (force || !loading || store.version !== version || performance.now() - refreshed > 30000) {
      version = store.version
      refreshed = performance.now()
      const entries = entriesOf(store, path.resolve(base)).filter(
        (e) => isPathWithinRoots(e.absolute, roots) && !/^agents\/|^collections\//i.test(e.result.relativePath),
      )
      loading = build(entries)
        .then((sources) => {
          const transcripts = new Map<string, string[]>()
          for (const row of sources)
            if (row.files.length)
              transcripts.set(
                row.entry.absolute,
                row.files.map((f) => f.normalized),
              )
          return { sources, query: queryRunner(store, { transcripts, scoreFor }) }
        })
        .catch((e) => {
          loading = undefined
          throw e
        })
    }
    return loading
  }
}

function predicate([key, value]: ManualRule) {
  if (key === 'date') return (s: Source) => !!s.item.date && s.item.date >= value
  if (key === 'until') return (s: Source) => !!s.item.date && s.item.date <= value
  if (key !== 'text') return (s: Source) => s.values[key].includes(value)
  const terms = normalize(value).split(' ').filter(Boolean)
  return (s: Source) =>
    terms.length > 0 &&
    terms.every(
      (t) =>
        s.entry.metadata.includes(t) ||
        s.entry.normalizedBody.includes(t) ||
        s.entry.names.some((n) => n.includes(t)) ||
        s.files.some((f) => f.normalized.includes(t)),
    )
}
async function ruleMatch(catalog: Catalog, filter: Filter) {
  let highlight: string | undefined
  const tests: Array<(s: Source) => boolean> = []
  for (const rule of filter.rules) {
    if (rule[0] === 'query') {
      const result = await catalog.query(rule[2])
      // GraphQL can see more of the notebook than the owner can share. Only test paths
      // already in this catalog, never open paths returned by the query.
      tests.push((s) => result.paths.has(s.entry.absolute))
      highlight ??= result.highlight
    } else {
      tests.push(predicate(rule))
      if (rule[0] === 'text') highlight ??= rule[1]
    }
  }
  const test = (s: Source) =>
    tests.length > 0 && (filter.join === 'all' ? tests.every((test) => test(s)) : tests.some((test) => test(s)))
  return { test, highlight }
}
export async function members(catalog: Catalog, filter: Filter) {
  const all = catalog.sources
  const { test } = await ruleMatch(catalog, filter),
    included = new Set(filter.include),
    excluded = new Set(filter.exclude)
  return all.filter((s) => !excluded.has(s.item.id) && (included.has(s.item.id) || test(s)))
}
const spoken = new WeakMap<Source['files'][number], string>()
function dialogue(file: Source['files'][number]) {
  const cached = spoken.get(file)
  if (cached !== undefined) return cached
  const { text } = file
  const captions = ZoomVTT.isVtt(text) ? ZoomVTT.parse(text) : SRT.isSrt(text) ? SRT.parse(text) : undefined
  const words = (captions?.toTurnText({ timestamps: false }) || text).replace(/\s+/g, ' ')
  spoken.set(file, words)
  return words
}
function excerpt(s: Source, q: string) {
  const parts = q.trim().toLowerCase().split(/\s+/)
  const full = q && !contains(s.entry.body, q) && s.files.find((f) => f.normalized.includes(normalize(q)))
  const phrase = !full && parts.find((t) => t && contains(s.entry.body, t))
  const found = full || (!phrase && q && s.files.find((f) => parts.some((t) => f.normalized.includes(t))))
  const text = found ? dialogue(found) : s.entry.body || s.entry.result.subtitle || ''
  const term = (q && contains(text, q) && q) || phrase || parts.find((t) => contains(text, t)) || ''
  const start = Math.max(0, text.toLowerCase().indexOf(term) - 45)
  return (
    (found ? 'Transcript · ' : '') +
    (start ? '…' : '') +
    text.slice(start, start + 188) +
    (text.length > start + 188 ? '…' : '')
  )
}
function frequencies(rows: Source[], field: Facet) {
  const map = new Map<string, number>()
  for (const row of rows) for (const v of row.values[field]) if (v.length <= 500) map.set(v, (map.get(v) ?? 0) + 1)
  return map
}
const facetsByCatalog = new WeakMap<Source[], Map<Facet, [string, number][]>>()
function histogram(rows: Source[], field: Facet) {
  let catalog = facetsByCatalog.get(rows)
  if (!catalog) {
    catalog = new Map()
    facetsByCatalog.set(rows, catalog)
  }
  let values = catalog.get(field)
  if (!values) {
    values = [...frequencies(rows, field)].sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
    catalog.set(field, values)
  }
  return values
}
export async function matches(
  catalog: Catalog,
  filter: Filter,
  q: string,
  limit: number,
  field?: Facet,
  browse = false,
): Promise<Matches> {
  const all = catalog.sources
  const rules: Rule[] = q ? [...filter.rules, ['text', q]] : filter.rules
  const draft = { ...filter, rules }
  const { test: match, highlight } = await ruleMatch(catalog, draft)
  const pinned = new Set(filter.include),
    excluded = new Set(filter.exclude)
  const hits = browse && !rules.length ? all : all.filter(match)
  const rows = browse
    ? hits
    : [...all.filter((s) => pinned.has(s.item.id)), ...hits.filter((s) => !pinned.has(s.item.id))]
  const count = rows.filter((s) => !excluded.has(s.item.id)).length
  const values = field ? histogram(all, field) : []
  const options: Suggestion[] = []
  if (!browse && !field && rules.length) {
    const key = normalize(q)
    const selected = (k: Facet, v: string) => filter.rules.some(([f, t]) => k === f && v === t)
    const eligible =
      filter.rules.length && filter.join === 'all'
        ? q
          ? all.filter((await ruleMatch(catalog, filter)).test)
          : hits
        : all
    const candidates = facets
      .flatMap((k, i) => {
        const freq = frequencies(hits, k)
        const possible = eligible === all ? undefined : frequencies(eligible, k)
        return histogram(all, k)
          .filter(([v]) => !selected(k, v) && (!possible || possible.has(v)))
          .map(([v]) => {
            const n = freq.get(v) ?? 0
            const label = normalize(k === 'kind' ? kindLabel(v) : v)
            const direct = !!key && label.includes(key)
            const rank = direct ? (label === key ? 3 : label.startsWith(key) ? 2 : 1) : 0
            return { k, v, n, direct, rank, i }
          })
          .filter((c) => c.direct || (c.n > 0 && c.n < hits.length && filter.join === 'all'))
      })
      .sort((a, b) => b.rank - a.rank || b.n - a.n || a.i - b.i)
    for (const { k, v, direct } of candidates) {
      if (options.length === 3) break
      if (key && !direct && options.some((o) => o.rule[0] === k)) continue
      const rule: Rule = [k, v]
      const next = [...(direct ? filter.rules : rules), rule]
      const size = (await members(catalog, { ...filter, rules: next })).length
      if (size) options.push({ rule, rules: next, count: size })
    }
  }
  const paths = new Set(filter.include.length ? all.map((s) => s.item.id) : [])
  return {
    count,
    total: rows.length,
    highlight: q || highlight,
    rows: rows.slice(0, limit).map((s) => ({ ...s.item, text: excerpt(s, q || highlight || '') })),
    options,
    facets: values,
    missing: filter.include.filter((id) => !paths.has(id)),
  }
}
