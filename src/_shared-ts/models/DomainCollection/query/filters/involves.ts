/**
 * Person involvement filter predicate.
 */

import type { Document } from '#shared/models/Markdown/mod.ts'
import { normalizeName } from '#shared/models/Store/normalize.ts'

/**
 * Resolves a name to all known names for a person.
 * e.g., "JW" → ["James Robert Wheeler", "JW", "Jim Wheeler"]
 */
export type NameResolver = (name: string) => string[]

/** A query runs the same few names over every document, so each pattern is built once. */
const patterns = new Map<string, RegExp>()
const PATTERNS_MAX = 512

/** One string can hold several people: "Ann, Bob & Carol", "Ann / Bob". */
const NAME_SEPARATORS = /[,;]|\s[&/]\s/

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The name as whole words: "Ann" is in "Ann Bell", never in "Planning".
 * Unicode classes (including combining marks `\p{M}`) rather than `\b`, which
 * splits accented names and reads the underscores in file references as letters.
 */
function wholeWords(name: string): RegExp {
  let pattern = patterns.get(name)
  if (!pattern) {
    if (patterns.size >= PATTERNS_MAX) patterns.clear()
    pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{M}\\p{N}])`, 'u')
    patterns.set(name, pattern)
  }
  return pattern
}

/** The names a document records, one person per entry, and its links to other files. */
function entriesIn(doc: Document): { names: string[]; links: string[] } {
  const names: string[] = []
  const links: string[] = []
  for (const field of ['who', 'from', 'to', 'name']) {
    const value = doc.yaml[field]
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'string') names.push(...item.split(NAME_SEPARATORS))
    }
  }
  for (const ref of doc.rel) {
    if (typeof ref !== 'string') continue
    if (ref.includes('/')) links.push(ref)
    else names.push(...ref.split(NAME_SEPARATORS))
  }
  return { names: names.map(normalizeName).filter(Boolean), links: links.map(normalizeName) }
}

/**
 * Check if a person is involved in the document.
 * Checks: who, from, to, rel, name fields.
 *
 * When a NameResolver is provided, the input name is expanded to all known
 * aliases for the person (via PeopleStore), so "AJ" matches docs with
 * from: "Alice Johnson".
 *
 * Names match as whole words, so asking for "Ann" finds every Ann. A one-word
 * name that only the profile lists must be the whole entry: asking for "Ann Bell",
 * also listed as "Ann", finds "Ann" but not "Ann Park".
 *
 * @example matchesInvolves(doc, "Alice Smith")
 * @example matchesInvolves(doc, "AJ", resolveNames)
 */
export function matchesInvolves(doc: Document, name: string, resolveNames?: NameResolver): boolean {
  if (!name) return false
  const asked = normalizeName(name)
  const spellings = new Set((resolveNames ? resolveNames(name) : [name]).map(normalizeName).filter(Boolean))
  if (spellings.size === 0) return false

  const { names, links } = entriesIn(doc)
  for (const spelling of spellings) {
    const pattern = wholeWords(spelling)
    const wholeEntryOnly = spelling !== asked && !spelling.includes(' ')
    if (names.some((entry) => (wholeEntryOnly ? entry === spelling : pattern.test(entry)))) return true
    if (links.some((link) => pattern.test(link))) return true
  }
  return false
}
