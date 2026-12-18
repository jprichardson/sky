import type { Document } from '#shared/models/Markdown/mod.ts'
import { matchesContains, matchesExact, matchesTagContains } from '../filters/mod.ts'
import {
  type DatedFilter,
  type EntitySpec,
  type InvolvesFilter,
  type MappedDay,
  type NameResolver,
  type TagFilter,
  type TextFilter,
  docBase,
  getDateForDocument,
  getOptionalStringField,
  getStringField,
  matchesDatedFilter,
  matchesInvolvesFilter,
  matchesTagFilter,
  matchesTextFilter,
  getWhenField,
  perRow,
} from './shared.ts'

export interface MeetingFilter extends DatedFilter, TagFilter, TextFilter, InvolvesFilter {
  year?: number
  month?: number
  whoContains?: string
  whoNotContains?: string
  series?: string
  summaryContains?: string
  medium?: string
  /** Meeting-only: the other entities express exclusion through the selector, not the filter. */
  tagsNotContains?: string
}

// Series are often only recorded in older headings, hierarchical tags or filenames.
// Use complete words so a call is never inferred from an attendee or a passage in the transcript.
function seriesWords(value: string) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function matchesSeries(doc: Document, path: string | undefined, series: string) {
  const label = seriesWords(series)
  if (!label) return false
  const variants = [label, label.endsWith('y') ? label.slice(0, -1) + 'ies' : label + 's']
  if (label.endsWith('ies')) variants.push(label.slice(0, -3) + 'y')
  else if (label.endsWith('s') && !label.endsWith('ss') && label.length > 3) variants.push(label.slice(0, -1))
  const file = path?.split('/').at(-1)?.replace(/\.md$/i, '')
  const names = ['series', 'meetingSeries', 'meeting_series', 'title', 'summary', 'context'].flatMap(
    (key) => doc.yaml[key],
  )
  return [...names, ...doc.tags, file].some((name) => {
    if (typeof name !== 'string') return false
    const words = ' ' + seriesWords(name) + ' '
    return variants.some((v) => words.includes(' ' + v + ' '))
  })
}

export function matchesMeetingFilter(
  doc: Document,
  filter: MeetingFilter,
  path?: string,
  resolveNames?: NameResolver,
  transcripts?: readonly string[],
): boolean {
  if (!matchesDatedFilter(doc, filter, path)) return false
  if (filter.year !== undefined && !matchesExact(doc, 'year', filter.year)) return false
  if (filter.month !== undefined && !matchesExact(doc, 'month', filter.month)) return false
  if (filter.whoContains && !matchesContains(doc, 'who', filter.whoContains)) return false
  if (filter.whoNotContains && matchesContains(doc, 'who', filter.whoNotContains)) return false
  if (filter.series && !matchesSeries(doc, path, filter.series)) return false
  if (filter.summaryContains && !matchesContains(doc, 'summary', filter.summaryContains)) return false
  if (filter.medium && !matchesExact(doc, 'medium', filter.medium)) return false
  if (filter.tagsNotContains && matchesTagContains(doc, filter.tagsNotContains)) return false
  if (!matchesTagFilter(doc, filter)) return false
  if (!matchesTextFilter(doc, filter, transcripts)) return false
  if (!matchesInvolvesFilter(doc, filter, resolveNames)) return false
  return true
}

export function docToMeeting(doc: Document, path: string, day: MappedDay | null = null) {
  return {
    who: getStringField(doc, 'who'),
    when: getWhenField(doc),
    medium: getStringField(doc, 'medium'),
    context: getOptionalStringField(doc, 'context'),
    summary: getOptionalStringField(doc, 'summary'),
    where: getOptionalStringField(doc, 'where'),
    date: getDateForDocument(doc, path) ?? '',
    day,
    ...docBase(doc, path),
  }
}

export default {
  type: 'meeting',
  sortByDate: true,
  matches: (doc, filter, path, ctx) =>
    matchesMeetingFilter(doc, filter, path, ctx.resolveNames, ctx.transcripts?.get(path)),
  mapper: (ctx) => perRow((doc, path) => docToMeeting(doc, path, ctx.dayFor(doc, path))),
} satisfies EntitySpec<MeetingFilter, ReturnType<typeof docToMeeting>>
