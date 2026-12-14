import * as path from 'node:path'
import * as stringSimilarity from 'string-similarity'
import { DIR_DECISIONS, DIR_ORGS, DIR_PEOPLE, DIR_PEOPLE_OLD, DIR_PLACES, DIR_PROJECTS } from '#config'
import {
  matchPlace,
  placeChoiceForRef,
  placeChoices,
  type PlaceChoice,
  type PlaceMatch,
  type PlaceMention,
} from '#lib/places/catalog.ts'
import { walkToArray } from '#shared/fs/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import type PersonDocument from '#shared/models/Person/mod.ts'
import { altNames } from '#shared/models/Store/OrgStore/mod.ts'
import type PlaceStore from '#shared/models/Store/PlaceStore/mod.ts'

export type EntityKind = 'person' | 'org' | 'project' | 'place'

export type EntityCandidate = {
  /** The string written into rel: — spaced person/org name, or projects/<Name> */
  ref: string
  kind: EntityKind
  /** Lowercased, separator-normalized matching form */
  norm: string
  /** The other names the same person or organization answers to, normalized; `ref` is always written */
  aliases?: string[]
  /** projects only: status bucket the project dir lives under (open, completed, ...) */
  projectStatus?: string
  /** person exists only under people-old — matched reluctantly */
  archivedPerson?: boolean
  label?: string
}

export type EntityIndex = {
  candidates: EntityCandidate[]
  /** MarkdownStore.canResolve — the single authority on whether a ref is live */
  canResolve: (raw: string) => boolean
  places?: { store: PlaceStore; choices: PlaceChoice[] }
  /** Retain the store's person/org precedence for bare legacy names. */
  placeRef?: (raw: string) => string | undefined
}

export type ResolveOptions = {
  index: EntityIndex
  /** Interaction scores keyed by normalized entity name; absent = no prior */
  scores?: Map<string, number>
  /** Project status buckets eligible for resolution; absent = all */
  projectStatuses?: string[]
  /**
   * Normalized names on the records the text was read alongside — a saved
   * chat's context documents' who/from/to. They settle an ambiguous mention
   * before the scores do: a score is a prior over everyone the user deals
   * with, these records say who this conversation was about.
   */
  contextNames?: Set<string>
}

// Conservative bars: a wrong entity pollutes person/project pages, an abstain
// costs one hand edit. Archived people demand a visibly better string match.
const FUZZY_MIN = 0.82
const FUZZY_MIN_ARCHIVED = 0.9
const FUZZY_MARGIN = 0.04
const SCORE_DOMINANCE = 3

export function normalizeEntityName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\-_]+/g, ' ')
    .trim()
}

/**
 * Enumerate person and organization candidates from their profiles' names: each
 * one writes the first name its file lists and answers to every name it lists,
 * so a renamed profile is written under its new name, whatever its file is called.
 */
export function candidatesFromProfiles(
  profiles: Array<{ kind: 'person' | 'org'; names: string[]; archived?: boolean }>,
): EntityCandidate[] {
  const byNorm = new Map<string, EntityCandidate>()
  for (const profile of profiles) {
    const names = profile.names.map((name) => name.trim()).filter(Boolean)
    if (!names.length) continue
    const norm = normalizeEntityName(names[0])
    const aliases = [...new Set(names.slice(1).map(normalizeEntityName))].filter((alias) => alias && alias !== norm)
    const candidate: EntityCandidate = {
      ref: names[0],
      kind: profile.kind,
      norm,
      ...(aliases.length ? { aliases } : {}),
      ...(profile.archived ? { archivedPerson: true } : {}),
    }
    const key = `${profile.kind}:${norm}`
    const existing = byNorm.get(key)
    // A person in both people/ and people-old/ counts as current
    if (existing) {
      if (existing.archivedPerson && !candidate.archivedPerson) byNorm.set(key, candidate)
      continue
    }
    byNorm.set(key, candidate)
  }
  return Array.from(byNorm.values())
}

/**
 * Enumerate entity candidates from file paths (relative to the notebook base).
 * Pure so conventions are testable; `buildEntityIndex` validates every ref
 * through MarkdownStore.canResolve afterwards, so a wrongly-derived candidate
 * is dropped rather than ever written. The notebook's index takes only its
 * projects from here; people and organizations come from their names.
 */
export function candidatesFromPaths(relPaths: string[]): EntityCandidate[] {
  const byNorm = new Map<string, EntityCandidate>()

  const add = (candidate: EntityCandidate) => {
    const key = `${candidate.kind}:${candidate.norm}`
    const existing = byNorm.get(key)
    // A person in both people/ and people-old/ counts as current
    if (existing) {
      if (existing.archivedPerson && !candidate.archivedPerson) byNorm.set(key, candidate)
      return
    }
    byNorm.set(key, candidate)
  }

  for (const relPath of relPaths) {
    const parts = relPath.split('/')
    const family = parts[0]
    const stem = parts[parts.length - 1].replace(/\.md$/, '')

    if ((family === 'people' || family === 'people-old' || family === 'orgs') && relPath.endsWith('.md')) {
      if (!stem || stem.startsWith('_') || stem.startsWith('.')) continue
      const spaced = stem.replace(/-/g, ' ')
      add({
        ref: spaced,
        kind: family === 'orgs' ? 'org' : 'person',
        norm: normalizeEntityName(stem),
        ...(family === 'people-old' ? { archivedPerson: true } : {}),
      })
      continue
    }

    if (family === 'projects' && parts.length >= 3) {
      // projects/<status>/<name>/... with an optional year level: projects/<status>/<yyyy>/<name>/...
      const status = parts[1]
      if (status.endsWith('.md') || status.startsWith('_')) continue
      const nameIdx = /^\d{4}$/.test(parts[2]) ? 3 : 2
      const name = parts[nameIdx]?.replace(/\.md$/, '')
      if (!name || name.startsWith('_')) continue
      add({
        ref: `projects/${name}`,
        kind: 'project',
        norm: normalizeEntityName(name),
        projectStatus: status,
      })
    }
  }

  return Array.from(byNorm.values())
}

/** Build the candidate roster + resolution oracle over the entity dirs (time/ excluded — fast). */
export async function buildEntityIndex(): Promise<EntityIndex> {
  const store = await MarkdownStore.build({
    peopleDirs: [DIR_PEOPLE, DIR_PEOPLE_OLD],
    orgDirs: [DIR_ORGS],
    projectsDir: DIR_PROJECTS,
    decisionsDir: DIR_DECISIONS,
    placesDir: DIR_PLACES,
    timeDirs: [],
  })
  const canResolve = (raw: string) => store.canResolve(raw)

  // People and organizations write the first name their file lists and answer
  // to every name it lists; keep only candidates whose written form resolves.
  const profiles = [
    ...store.people
      .getAll()
      .toArray()
      .map(({ doc, path: file }) => {
        const person = doc as PersonDocument
        return {
          kind: 'person' as const,
          names: [...person.names, ...(person.alt ? [person.alt] : [])],
          archived: file.startsWith(`${DIR_PEOPLE_OLD}${path.sep}`),
        }
      }),
    ...store.orgs
      .getAll()
      .toArray()
      .map(({ doc }) => ({ kind: 'org' as const, names: [doc.name, ...altNames(doc)] })),
  ]
  const candidates = candidatesFromProfiles(profiles).filter((candidate) => canResolve(candidate.ref))

  // Projects are named by their folders
  const projectPaths = (await walkToArray(DIR_PROJECTS, { exts: ['.md'] })).map((entry) =>
    path.join('projects', path.relative(DIR_PROJECTS, entry.path)),
  )
  for (const candidate of candidatesFromPaths(projectPaths)) {
    if (canResolve(candidate.ref)) candidates.push(candidate)
  }

  const choices = placeChoices(store.places)
  for (const choice of choices)
    candidates.push({
      ref: choice.ref,
      kind: 'place',
      norm: normalizeEntityName(choice.name),
      label: `${choice.name} · ${choice.hint}`,
    })
  const placeRef = (raw: string) => {
    const resolved = store.resolve(raw)
    if (resolved.type === 'place')
      return store.places.getEntries().find((entry) => entry.path === resolved.path)?.placePath
    if (resolved.type !== 'unresolved') return undefined
    return placeChoiceForRef(raw, choices)?.ref ?? matchPlace({ name: raw }, choices).ref
  }
  return { candidates, canResolve, places: { store: store.places, choices }, placeRef }
}

export function placeRefInIndex(raw: string, index: EntityIndex): string | undefined {
  if (index.placeRef) return index.placeRef(raw)
  if (index.candidates.some((candidate) => candidate.kind !== 'place' && candidate.norm === normalizeEntityName(raw)))
    return undefined
  const choices = index.places?.choices ?? []
  return placeChoiceForRef(raw, choices)?.ref ?? matchPlace({ name: raw }, choices).ref
}

/**
 * Resolve one extracted mention to a canonical entity ref, or abstain.
 * Ladder: exact normalized match → unique first-name match → fuzzy with
 * uniqueness margin. Among several matches, the one the context names wins;
 * otherwise interaction scores break near-ties, and without a dominant score
 * an ambiguous mention abstains rather than guesses.
 */
export function resolveMention(name: string, kind: EntityKind, opts: ResolveOptions): string | undefined {
  if (kind === 'place') return matchPlace({ name }, opts.index.places?.choices ?? []).ref
  const target = normalizeEntityName(name)
  if (!target) return undefined

  const pool = opts.index.candidates.filter(
    (c) =>
      c.kind === kind &&
      (c.kind !== 'project' || !opts.projectStatuses || opts.projectStatuses.includes(c.projectStatus ?? '')),
  )
  if (pool.length === 0) return undefined

  const exact = pool.filter((c) => spellings(c).includes(target))
  if (exact.length > 0) return disambiguate(exact, opts)?.ref

  // Single-token mention ("michael") against first names, people only
  if (kind === 'person' && !target.includes(' ')) {
    const firstName = pool.filter((c) => spellings(c).some((norm) => norm.split(' ')[0] === target))
    if (firstName.length > 0) return disambiguate(firstName, opts)?.ref
  }

  // Partial project names ("Atlas" → projects/Atlas-Rollout): every
  // mention token present in the candidate name, unique winner only
  if (kind === 'project') {
    const targetTokens = target.split(' ')
    const subset = pool.filter((c) => {
      const candidateTokens = new Set(c.norm.split(' '))
      return targetTokens.every((t) => candidateTokens.has(t))
    })
    if (subset.length > 0) return disambiguate(subset, opts)?.ref
  }

  const rated = pool
    .map((c) => ({
      c,
      rating: Math.max(...spellings(c).map((norm) => stringSimilarity.compareTwoStrings(target, norm))),
    }))
    .sort((a, b) => b.rating - a.rating)
  const best = rated[0]
  const bar = best.c.archivedPerson ? FUZZY_MIN_ARCHIVED : FUZZY_MIN
  if (best.rating < bar) return undefined
  const contenders = rated.filter((r) => r.rating >= best.rating - FUZZY_MARGIN)
  return disambiguate(
    contenders.map((r) => r.c),
    opts,
  )?.ref
}

export type SubjectLists = { people: string[]; orgs: string[]; projects: string[]; places?: PlaceMention[] }

/** A name or a text as its words: runs of letters and digits, lowercased, punctuation dropped. */
function wordsOf(value: string): string[] {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

/**
 * A company written under its formal name ("Acme Global", "Acme Holdings,
 * Inc.") while its profile carries the everyday one ("Acme"). Trailing words
 * come off until the rest spells a profile's name, and that profile counts
 * only when the text also writes the shorter name by itself, not followed by
 * the rest of the formal one. That use is the evidence that both name one
 * company; leading words alone are not ("Acme Bank" is no "Acme").
 *
 * Fuzzy matching rates such a pair far below its bar, so an extraction that
 * copied only the formal name cost the link: the company never reached
 * selection (2026-12-14).
 */
function resolveShortForm(name: string, textWords: string[], opts: ResolveOptions): string | undefined {
  const mention = wordsOf(name)
  const orgs = opts.index.candidates.filter((c) => c.kind === 'org')
  for (let length = mention.length - 1; length >= 1; length--) {
    const short = mention.slice(0, length)
    const named = orgs.filter((c) => spellings(c).some((spelling) => wordsOf(spelling).join(' ') === short.join(' ')))
    if (named.length === 0) continue
    const usedAlone = textWords.some(
      (_, at) => short.every((word, i) => textWords[at + i] === word) && textWords[at + length] !== mention[length],
    )
    if (usedAlone) return disambiguate(named, opts)?.ref
  }
  return undefined
}

/**
 * Resolve extracted subjects to canonical refs, deduped by normalized form.
 * A project's short name is often extracted as an org ("Beacon") — when org
 * resolution fails, the same mention retries as a project, and last as the
 * shorter name the text itself uses for that company.
 */
export function resolveSubjects(
  subjects: SubjectLists,
  index: EntityIndex,
  scores: Map<string, number> | undefined,
  opts: {
    projectStatuses?: string[]
    contextNames?: Set<string>
    /** The text the subjects were extracted from, its summary included. Absent, a formal company name gets no retry. */
    text?: string
  } = {},
): { refs: string[]; dropped: number; unresolvedPlaces: PlaceMatch[] } {
  const attempts: [string, EntityKind][] = [
    ...subjects.people.map((n): [string, EntityKind] => [n, 'person']),
    ...subjects.orgs.map((n): [string, EntityKind] => [n, 'org']),
    ...subjects.projects.map((n): [string, EntityKind] => [n, 'project']),
  ]
  const refs: string[] = []
  let dropped = 0
  const unresolvedPlaces: PlaceMatch[] = []
  const textWords = wordsOf(opts.text ?? '')
  for (const [name, kind] of attempts) {
    const base = { index, scores, projectStatuses: opts.projectStatuses, contextNames: opts.contextNames }
    const ref =
      resolveMention(name, kind, base) ??
      (kind === 'org' ? (resolveMention(name, 'project', base) ?? resolveShortForm(name, textWords, base)) : undefined)
    if (!ref) {
      dropped++
      continue
    }
    if (!refs.some((r) => normalizeEntityName(r) === normalizeEntityName(ref))) refs.push(ref)
  }
  for (const mention of subjects.places ?? []) {
    const match = matchPlace(mention, index.places?.choices ?? [])
    if (match.ref) {
      if (!refs.includes(match.ref)) refs.push(match.ref)
    } else {
      dropped++
      unresolvedPlaces.push(match)
    }
  }
  return { refs, dropped, unresolvedPlaces }
}

/** A candidate answers to its written name and every other name it lists */
function spellings(candidate: EntityCandidate): string[] {
  return [candidate.norm, ...(candidate.aliases ?? [])]
}

/**
 * Unique candidate wins. Among several, the only one the context names wins;
 * remaining ties resolve only under a dominant interaction score.
 */
function disambiguate(
  candidates: EntityCandidate[],
  opts: Pick<ResolveOptions, 'scores' | 'contextNames'>,
): EntityCandidate | undefined {
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0]
  const { scores, contextNames } = opts
  const named = contextNames ? candidates.filter((c) => spellings(c).some((s) => contextNames.has(s))) : []
  if (named.length === 1) return named[0]
  if (!scores) return undefined
  const ranked = candidates.map((c) => ({ c, score: scores.get(c.norm) ?? 0 })).sort((a, b) => b.score - a.score)
  const [top, second] = ranked
  if (top.score > 0 && top.score >= SCORE_DOMINANCE * Math.max(second.score, Number.EPSILON)) return top.c
  return undefined
}
