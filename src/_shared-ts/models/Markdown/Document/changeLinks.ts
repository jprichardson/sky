import { isMap, isSeq, parseDocument } from 'yaml'
import { isRelEntry, refOf, type RelEntry } from './relationships.ts'

/** Change rel alone, retaining other properties, comments and the exact markdown body. */
export function changeLinks(
  content: string,
  add: RelEntry[],
  remove: string[],
  identity: (value: string) => string = (v) => v,
): string {
  const match = /^(\uFEFF?---[ \t]*\r?\n)((?:[^\n]*\n)*?)(---[ \t]*(?:\r?\n|$))/.exec(content)
  if (!match && /^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(content))
    throw new Error('Close the document’s YAML frontmatter before changing links.')
  const yaml = parseDocument(match?.[2] ?? '')
  if (yaml.errors.length > 0 || (yaml.contents && !isMap(yaml.contents)))
    throw new Error('Fix the document’s YAML before changing links.')
  const raw = yaml.get('rel')
  const value =
    raw && typeof raw === 'object' && 'toJSON' in raw && typeof raw.toJSON === 'function' ? raw.toJSON() : raw
  if (value != null && typeof value !== 'string' && (!Array.isArray(value) || !value.every(isRelEntry)))
    throw new Error('The rel field must contain names or file references.')
  const existing: RelEntry[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value
          .split(value.includes(';') ? ';' : ',')
          .map((v) => v.trim())
          .filter(Boolean)
      : []
  const removed = new Set(remove.map(identity))
  const next = existing.filter((v) => !removed.has(identity(refOf(v))))
  const seen = new Set(next.map((v) => identity(refOf(v))))
  for (const link of add) {
    const key = identity(refOf(link))
    if (!seen.has(key)) {
      next.push(link)
      seen.add(key)
    } else if (typeof link !== 'string' && link.reason) {
      const at = next.findIndex((v) => identity(refOf(v)) === key)
      const prior = next[at]!
      if (typeof prior === 'string' || !prior.reason) next[at] = { ...link, ref: refOf(prior) }
    }
  }
  if (JSON.stringify(existing) === JSON.stringify(next)) return content
  if (isSeq(raw)) {
    // Reuse untouched nodes so that comments and quoted spellings survive an edit.
    raw.flow = next.length === 0
    const nodes = new Map(existing.map((entry, index) => [entry, raw.items[index]]))
    raw.items = next.map((entry) => nodes.get(entry) ?? yaml.createNode(entry))
  } else yaml.set('rel', next)
  const newline = match?.[1].includes('\r') ? '\r\n' : '\n'
  const frontmatter = yaml.toString({ lineWidth: 0 }).trimEnd().replace(/\r?\n/g, newline)
  return match
    ? `${match[1]}${frontmatter}${newline}${match[3]}${content.slice(match[0].length)}`
    : `---${newline}${frontmatter}${newline}---${newline}${newline}${content}`
}
