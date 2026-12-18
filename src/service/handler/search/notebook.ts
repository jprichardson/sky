import * as path from 'node:path'
import type Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { messageHref } from '../explorer/conversation.ts'
import { meetingHref } from '../explorer/meeting.ts'
import { explorerHref } from '../explorer/mod.ts'
import { docDate, docTitle } from '../home/docMeta.ts'
import { isPathWithinRoot, isPathWithinRoots } from '../markdown-preview/request.ts'
import { placeHref } from '../places/types.ts'
import {
  SEARCH_KINDS,
  type SearchFilter,
  type SearchKind,
  type SearchResponse,
  type SearchResult,
  type SearchScoring,
} from './types.ts'

export interface Entry {
  doc: Document
  result: SearchResult
  absolute: string
  names: string[]
  metadata: string
  body: string
  normalizedBody: string
}

const cache = new WeakMap<MarkdownStore, { version: number; base: string; entries: Entry[] }>()

/** A document's entry and what it was built from. */
interface Built {
  absolute: string
  base: string
  fallback: SearchKind
  markdown: string
  yaml: Document['yaml']
  /** Undefined when the document lies outside the searched folder */
  entry?: Entry
  /** The href when no place claims the document: its day, meeting page or Explorer */
  ownHref?: string
  day?: boolean
}

/**
 * Entries kept per document object. The store parses a new Document only for a file that changed and
 * keeps every other object, so a rebuild after one change builds that file's entry alone instead of all
 * of them. Measured 2026-11-26 on a large notebook: about 1.5 s per full rebuild, paid by the first search
 * after any change, which a voice call makes with every turn it saves.
 */
const builtByDoc = new WeakMap<Document, Built>()
const primaryKinds = new Set(['person', 'org', 'place', 'day'])
const entityKinds = new Set(['person', 'org', 'place', 'project', 'goal', 'decision', 'idea', 'streak', 'tracking'])

function strings(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : []
  return Array.isArray(value) ? value.flatMap(strings) : []
}

export function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s_–—-]+/g, ' ')
    .trim()
}

function kindOf(file: string, fallback: SearchKind): SearchKind {
  if (fallback !== 'note') return fallback
  if (path.basename(file) === 'day.md' && parseTimePath(file)?.kind === 'day') return 'day'
  for (const [pattern, kind] of [
    [/\/ai-chats\//, 'chat'],
    [/\/(?:actions\/)?meetings\/|\/(?:[^/]*_)?meeting_/, 'meeting'],
    [/\/(?:actions\/)?videos\/|\/(?:[^/]*_)?video_/, 'video'],
    [/\/(?:actions\/)?messages\/|\/(?:email|slack|message)_/i, 'message'],
    // A day's entries live in its journal/ folder; older notebooks name them journal_<part>.md.
    [/\/journals?\/|\/journal_/, 'journal'],
  ] as const)
    if (pattern.test(file)) return kind
  return fallback
}

function properties(doc: Document): SearchResult['properties'] {
  const labels = [
    ['role', 'Role'],
    ['org', 'Organization'],
    ['organization', 'Organization'],
    ['email', 'Email'],
    ['where', 'Place'],
    ['who', 'People'],
    ['from', 'From'],
    ['status', 'Status'],
    ['rel', 'Links'],
    ['tags', 'Tags'],
  ] as const
  return labels
    .flatMap(([key, label]) => {
      const value = (key === 'rel' ? [...doc.rel] : strings(doc.yaml[key])).join(', ')
      return value ? [{ label, value }] : []
    })
    .slice(0, 7)
}

function buildEntry(doc: Document, absolute: string, base: string, fallback: SearchKind): Built {
  const built: Built = { absolute, base, fallback, markdown: doc.markdown, yaml: doc.yaml }
  if (!isPathWithinRoot(absolute, base)) return built
  const relativePath = path.relative(base, absolute)
  const kind = kindOf(relativePath, fallback)
  // A hand-edited date that does not parse leaves the record undated rather than breaking the whole index.
  let date: string | undefined
  try {
    date = parseTimePath(relativePath)?.start.toString() ?? docDate(doc, absolute)?.ymd
  } catch {
    date = undefined
  }
  const names = [...strings(doc.yaml['name']), ...strings(doc.yaml['aliases']), ...strings(doc.yaml['alt'])]
  const title =
    kind === 'day' && date
      ? `${new PlainDate(date).dayLong} · ${date}`
      : entityKinds.has(kind)
        ? (names[0] ?? docTitle(doc, absolute))
        : docTitle(doc, absolute)
  const props = properties(doc)
  const subtitle = [
    ...strings(doc.yaml['role']),
    ...strings(doc.yaml['org']),
    ...strings(doc.yaml['where']),
    ...strings(doc.yaml['who']),
    ...strings(doc.yaml['summary']),
  ]
    .filter((value) => value !== title)
    .join(' · ')
    .slice(0, 240)
  const body = doc.markdown
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*```[^\n]*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s*)?)/gm, '')
    .replace(/[*`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  built.day = kind === 'day' && date !== undefined
  built.ownHref = built.day
    ? `/${date}`
    : (meetingHref(relativePath) ?? messageHref(relativePath) ?? explorerHref(relativePath))
  built.entry = {
    doc,
    absolute,
    result: {
      relativePath,
      href: built.ownHref,
      title,
      kind,
      date,
      subtitle: subtitle || undefined,
      properties: props,
    },
    names: [...new Set([title, ...names].map(normalize))],
    metadata: normalize(`${relativePath} ${date ?? ''} ${JSON.stringify(doc.yaml)}`),
    body,
    normalizedBody: normalize(doc.markdown),
  }
  return built
}

/**
 * Build the index once, ahead of the first search: the service calls this when its store is ready, so the
 * first lookup after a restart (a voice call's, say) does not pay the full build. `base` is resolved the
 * same way searchAllNotebook resolves it, so both share one cache. Returns how many records it holds.
 */
export function warmSearchIndex(store: MarkdownStore, base: string): number {
  return entriesOf(store, path.resolve(base)).length
}

export function entriesOf(store: MarkdownStore, base: string): Entry[] {
  const saved = cache.get(store)
  if (saved?.version === store.version && saved.base === base) return saved.entries
  const sources = [
    [store.people.getAll(), 'person'],
    [store.orgs.getAll(), 'org'],
    [store.places.getAll(), 'place'],
    [store.projects.getAll(), 'project'],
    [store.projects.getDocuments(), 'note'],
    [store.goals.getAll(), 'goal'],
    [store.decisions.getAll(), 'decision'],
    [store.ideas.getAll(), 'idea'],
    [store.streaks.getAll(), 'streak'],
    [store.tracking.getAll(), 'tracking'],
    [store.time.getAll(), 'note'],
    [store.library.getAll(), 'library'],
    [store.ai.getAll(), 'note'],
  ] as const
  // A place opens on its page, by the ref no other record claims
  const placeRefs = new Map(
    store.places
      .getEntries()
      .filter((entry) => store.places.findByPlacePath(entry.placePath)?.path === entry.path)
      .map((entry) => [entry.path, entry.placePath]),
  )
  const seen = new Set<string>()
  const entries: Entry[] = []
  for (const [source, fallback] of sources) {
    for (const { doc, path: absolute } of source.getAllItems()) {
      if (seen.has(absolute)) continue
      let built = builtByDoc.get(doc)
      if (
        !built ||
        built.absolute !== absolute ||
        built.base !== base ||
        built.fallback !== fallback ||
        built.markdown !== doc.markdown ||
        built.yaml !== doc.yaml
      ) {
        built = buildEntry(doc, absolute, base, fallback)
        builtByDoc.set(doc, built)
      }
      const entry = built.entry
      if (!entry) continue
      seen.add(absolute)
      const place = built.day ? undefined : placeRefs.get(absolute)
      const href = place ? placeHref(place) : built.ownHref!
      entries.push(href === entry.result.href ? entry : { ...entry, result: { ...entry.result, href } })
    }
  }
  cache.set(store, { version: store.version, base, entries })
  return entries
}

/** Relative days use notebook time, never the browser's timezone. */
export function searchDate(query: string, today: PlainDate): PlainDate | undefined {
  const q = query.trim().toLowerCase()
  if (q === 'today') return today
  if (q === 'yesterday') return today.addDays(-1)
  if (q === 'tomorrow') return today.addDays(1)
  const weekday = /^(?:(last|next) )?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/.exec(q)
  if (weekday) {
    const target =
      ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].indexOf(weekday[2]!) + 1
    let delta = (target - today.dayOfWeek + 7) % 7
    if (weekday[1] === 'next') delta ||= 7
    else if (delta > 0 || weekday[1] === 'last') delta -= 7
    return today.addDays(delta)
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q)) return undefined
  try {
    return new PlainDate(q)
  } catch {
    return undefined
  }
}

function score(entry: Entry, query: string, terms: string[]): number {
  if (!terms.length) return 1
  const entity = entityKinds.has(entry.result.kind)
  if (entry.names.includes(query)) return entity ? 120 : 90
  if (entry.names.some((name) => terms.every((term) => name.includes(term)))) return entity ? 100 : 80
  if (terms.every((term) => entry.metadata.includes(term) || entry.names.some((name) => name.includes(term)))) return 40
  return terms.every((term) => entry.normalizedBody.includes(term) || entry.metadata.includes(term)) ? 10 : 0
}

function interaction(result: SearchResult, scoring?: SearchScoring): number {
  const scores =
    result.kind === 'person' ? scoring?.personScores : result.kind === 'org' ? scoring?.orgScores : undefined
  if (!scores) return 0
  for (const [name, value] of scores) if (name.toLowerCase() === result.title.toLowerCase()) return value.score
  return 0
}

function snippet(entry: Entry, terms: string[]): string | undefined {
  const lower = entry.body.toLowerCase()
  const positions = terms.map((term) => lower.indexOf(term)).filter((at) => at >= 0)
  const start = positions.length ? Math.max(0, Math.min(...positions) - 70) : 0
  const text = entry.body.slice(start, start + 200)
  return text ? `${start ? '…' : ''}${text}${start + 200 < entry.body.length ? '…' : ''}` : undefined
}

export function validSearchFilter(value: string): SearchFilter {
  return value === 'more' || SEARCH_KINDS.includes(value as SearchKind) ? (value as SearchFilter) : 'all'
}

export function searchAllNotebook(
  store: MarkdownStore,
  base: string,
  query: string,
  options: {
    today: PlainDate
    roots?: string[]
    kind?: SearchFilter
    sort?: string
    offset?: number
    limit?: number
    scoring?: SearchScoring
  },
): SearchResponse {
  const normalized = normalize(query)
  const terms = normalized.split(' ').filter(Boolean)
  const date = searchDate(query, options.today)
  const entries = entriesOf(store, path.resolve(base)).filter(
    (entry) => !options.roots || isPathWithinRoots(entry.absolute, options.roots),
  )
  const hits = entries
    .map((entry) => ({
      entry,
      score: date
        ? Number(entry.result.date === date.ymd) * (entry.result.kind === 'day' ? 200 : 100)
        : score(entry, normalized, terms),
      interaction: interaction(entry.result, options.scoring),
    }))
    .filter((hit) => hit.score > 0)
    .sort(
      (a, b) =>
        (options.sort === 'newest' || !terms.length
          ? (b.entry.result.date ?? '').localeCompare(a.entry.result.date ?? '')
          : 0) ||
        b.score - a.score ||
        b.interaction - a.interaction ||
        (b.entry.result.date ?? '').localeCompare(a.entry.result.date ?? '') ||
        a.entry.result.title.localeCompare(b.entry.result.title) ||
        a.entry.absolute.localeCompare(b.entry.absolute),
    )
  const resultOf = (entry: Entry): SearchResult => ({ ...entry.result, snippet: snippet(entry, date ? [] : terms) })
  const dayEntry = date ? hits.find((hit) => hit.entry.result.kind === 'day')?.entry : undefined
  const day: SearchResult | undefined = date
    ? dayEntry
      ? resultOf(dayEntry)
      : {
          relativePath: '',
          href: `/${date.ymd}`,
          title: `${date.dayLong} · ${date.ymd}`,
          kind: 'day',
          date: date.ymd,
          subtitle: 'Open this day',
          properties: [],
        }
    : undefined
  const kind = options.kind ?? 'all'
  if (day) {
    const count = hits.filter((hit) => hit.entry.result.kind !== 'day').length
    day.subtitle = count ? `${count} ${count === 1 ? 'record' : 'records'} on this day` : 'Open this day'
  }
  const filtered = hits.filter(
    ({ entry }) =>
      kind === 'all' || (kind === 'more' ? !primaryKinds.has(entry.result.kind) : entry.result.kind === kind),
  )
  const offset = options.offset ?? 0
  const results = filtered.slice(offset, offset + (options.limit ?? 20)).map(({ entry }) => resultOf(entry))
  return {
    query,
    results,
    total: filtered.length,
    offset,
    today: options.today.ymd,
    day,
    dayItems: date
      ? hits
          .filter((hit) => hit.entry.result.kind !== 'day')
          .slice(0, 3)
          .map(({ entry }) => resultOf(entry))
      : [],
  }
}
