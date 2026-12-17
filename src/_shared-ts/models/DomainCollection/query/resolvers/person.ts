import type { Document } from '#shared/models/Markdown/mod.ts'
import { orgsFromYaml } from '#shared/models/Person/document/mod.ts'
import { normalizeName } from '#shared/models/Store/normalize.ts'
import { matchesContains, matchesExact } from '../filters/mod.ts'
import {
  type ActivityFilter,
  type EntitySpec,
  type ResolverContext,
  type TagFilter,
  type TextFilter,
  docBase,
  getField,
  getOptionalStringField,
  matchesActivityFilter,
  matchesTagFilter,
  matchesTextFilter,
  perRow,
} from './shared.ts'

export interface PersonFilter extends TagFilter, TextFilter, ActivityFilter {
  name?: string
  nameContains?: string
  org?: string
  orgContains?: string
  currentOrg?: string
  pastOrg?: string
  anyOrg?: string
  titleContains?: string
  /** A place by name or reference: people located there or anywhere inside it */
  locatedIn?: string
}

function hasOrg(names: string[], org: string): boolean {
  const key = normalizeName(org)
  return names.some((name) => normalizeName(name) === key)
}

export function matchesPersonFilter(doc: Document, filter: PersonFilter, ctx?: ResolverContext): boolean {
  if (filter.locatedIn && !ctx?.isLocatedIn(doc.yaml['location'], filter.locatedIn)) return false
  if (filter.name && !matchesExact(doc, 'name', filter.name)) return false
  if (filter.nameContains && !matchesContains(doc, 'name', filter.nameContains)) return false
  if (filter.org && !matchesExact(doc, 'org', filter.org)) return false
  if (filter.orgContains && !matchesContains(doc, 'org', filter.orgContains)) return false
  if (filter.currentOrg != null || filter.pastOrg != null || filter.anyOrg != null) {
    const { current, past } = orgsFromYaml(doc.yaml)
    const primary = getOptionalStringField(doc, 'org')
    if (primary?.trim()) current.push(primary)
    if (filter.currentOrg != null && !hasOrg(current, filter.currentOrg)) return false
    if (filter.pastOrg != null && !hasOrg(past, filter.pastOrg)) return false
    if (filter.anyOrg != null && !hasOrg(current, filter.anyOrg) && !hasOrg(past, filter.anyOrg)) return false
  }
  if (filter.titleContains && !matchesContains(doc, 'title', filter.titleContains)) return false
  if (!matchesTagFilter(doc, filter)) return false
  if (!matchesTextFilter(doc, filter)) return false
  if (!matchesActivityFilter(doc, filter)) return false
  return true
}

export function docToPerson(doc: Document, path: string) {
  // Person files carry aliases in the name: list itself (index 0 preferred,
  // index 1 legal) — there is no names: key. Read straight from YAML rather
  // than through a set type, so a malformed list item is filtered instead of
  // reaching the schema's [String!]! as a null that nulls the whole response.
  const nameRaw = getField(doc, 'name')
  const names = Array.isArray(nameRaw)
    ? nameRaw.filter((n): n is string => typeof n === 'string' && n.trim() !== '')
    : typeof nameRaw === 'string' && nameRaw.trim() !== ''
      ? [nameRaw]
      : []
  const met = getField(doc, 'met')

  return {
    // A list-name profile's name is its preferred entry, matching
    // PersonDocument.name — getStringField would blank every list-name row.
    name: names[0] ?? '',
    names,
    org: getOptionalStringField(doc, 'org'),
    orgs: orgsFromYaml(doc.yaml),
    title: getOptionalStringField(doc, 'title'),
    location: getOptionalStringField(doc, 'location'),
    met: met != null ? String(met) : null,
    ...docBase(doc, path),
  }
}

export default {
  type: 'person',
  // Most active contacts first, so a limit cuts the people you're least in touch with
  rank: (entries, ctx) =>
    entries
      .map((entry) => ({ entry, score: ctx.scoreOfPerson(entry.doc) }))
      .sort((a, b) => b.score - a.score)
      .map(({ entry }) => entry),
  matches: (doc, filter, _path, ctx) => matchesPersonFilter(doc, filter, ctx),
  mapper: () => perRow(docToPerson),
} satisfies EntitySpec<PersonFilter, ReturnType<typeof docToPerson>>
