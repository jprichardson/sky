import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { isRelEntry } from '#shared/models/Markdown/Document/relationships.ts'
import { location, relativeName, type Edit, type NotebookFile } from './notebook.ts'
import type { Proposal } from './review.ts'
import { digest } from './state.ts'

const under = (name: string, prefix: string) => !prefix || name === prefix || name.startsWith(prefix + '/')
const folded = (name: string) => name.normalize('NFC').toLowerCase()
const anchor = (name: string) =>
  folded(name)
    .trim()
    .replace(/[\s-]+/g, '-')
const codeKey = /^[a-zA-Z][\w-]*$/

function validate(rule: Proposal) {
  if (rule.from === rule.to) throw new Error('A migration must change the original name.')
  if (rule.within) relativeName(rule.within)
  if (rule.kind === 'move') {
    relativeName(rule.from)
    relativeName(rule.to)
    if (rule.within || under(folded(rule.to), folded(rule.from)) || under(folded(rule.from), folded(rule.to))) {
      throw new Error('Review overlapping or case-only moves before upgrading.')
    }
  } else {
    const allowed = rule.kind === 'key' ? codeKey : /^[a-zA-Z][\w -]{0,79}$/
    if (![rule.from, rule.to].every((value) => allowed.test(value)))
      throw new Error('Unsupported structural rename. Review the change manually.')
    if (rule.kind === 'key' && ['__proto__', 'constructor', 'prototype'].includes(rule.to))
      throw new Error('Invalid field name.')
  }
}

function validateRules(rules: Proposal[]) {
  for (const [i, rule] of rules.entries()) {
    validate(rule)
    for (const other of rules.slice(0, i)) {
      if (rule.kind !== other.kind) continue
      if (rule.kind === 'move') {
        const overlaps = (a: string, b: string) => under(folded(a), folded(b)) || under(folded(b), folded(a))
        if ([other.from, other.to].some((value) => overlaps(rule.from, value) || overlaps(rule.to, value)))
          throw new Error('Overlapping moves require a single direct destination for each original path.')
      } else if (
        (under(rule.within, other.within) || under(other.within, rule.within)) &&
        [other.from, other.to].some((value) => rule.from === value || rule.to === value)
      ) {
        throw new Error('Overlapping field or heading changes need a single direct rename.')
      }
    }
  }
}

function destinations(files: NotebookFile[], rules: Proposal[]) {
  const names = new Map<string, string>()
  const present = new Set(files.map((file) => folded(file.name)))
  const used = new Set<string>()
  const moves = rules.filter((rule) => rule.kind === 'move')
  const headings = rules.filter((rule) => rule.kind === 'heading')
  const affected = new Set<string>()
  for (const rule of moves) {
    if ([...present].some((name) => under(name, folded(rule.to))))
      throw new Error(`${rule.to} already contains records. Review the destination before merging collections.`)
    for (let part = folded(rule.from); part !== '.'; part = path.posix.dirname(part)) affected.add(part)
  }
  for (const { name } of files) {
    const matches = moves.filter((rule) => under(name, rule.from))
    if (matches.length > 1) throw new Error(`Ambiguous move of ${name}.`)
    const rule = matches[0]
    const next = rule ? rule.to + name.slice(rule.from.length) : name
    if (rule && (present.has(folded(next)) || path.extname(next) !== path.extname(name))) {
      throw new Error(`Cannot move ${name} to ${next}. Check for a collision or a changed file type.`)
    }
    if (used.has(folded(next))) throw new Error(`Two records would share ${next}. Resolve the collision first.`)
    names.set(name, next)
    used.add(folded(next))
  }
  return { names, moves, headings, affected }
}

type Destinations = ReturnType<typeof destinations>

/** Resolve against the original tree once. Preserve the same target even if both ends moved. */
function linkTarget(raw: string, file: string, next: string, paths: Destinations, wiki = false): string {
  if (!raw || /^(?:[a-zA-Z][\w+.-]*:|\/\/)/.test(raw)) return raw
  const part = raw.split(/[?#]/)[0]
  const { names, moves, headings, affected } = paths
  let value: string
  let fragment = ''
  try {
    value = decodeURIComponent(part)
    if (headings.length && raw.includes('#')) fragment = anchor(decodeURIComponent(raw.slice(raw.indexOf('#') + 1)))
  } catch {
    throw new Error(`Review the malformed link in ${file}.`)
  }
  const absolute = value.startsWith('/')
  const root = absolute || wiki
  const target = value
    ? path.posix.normalize(root ? value.replace(/^\//, '') : path.posix.join(path.dirname(file), value))
    : file
  const short = !names.has(target) && names.has(target + '.md')
  const original = short ? target + '.md' : target
  // Editors disagree about generated anchors. A rename must not silently orphan
  // links from other documents (including references and same-page fragments).
  if (
    fragment &&
    headings.some((rule) => under(folded(original), folded(rule.within)) && anchor(rule.from) === fragment)
  )
    throw new Error(`Review the heading link in ${file} before renaming the referenced section.`)
  if (!value || !moves.length) return raw
  const actual = names.get(original)
  if (!actual) {
    const lookup = folded(target.replace(/\/$/, ''))
    if (
      (!root && path.dirname(file) !== path.dirname(next)) ||
      affected.has(lookup) ||
      moves.some((rule) => under(lookup, folded(rule.from)))
    ) {
      throw new Error(`Review an unresolved link in ${file} before moving it.`)
    }
    return raw
  }
  const destination = short ? actual.slice(0, -3) : actual
  if (target === destination && (root || path.dirname(file) === path.dirname(next))) return raw
  const changed = root ? (absolute ? '/' : '') + destination : path.posix.relative(path.dirname(next), destination)
  const prefix = value.startsWith('./') && !changed.startsWith('.') ? './' : ''
  return prefix + changed.split('/').map(encodeURIComponent).join('/') + raw.slice(part.length)
}

function rewriteRelationships(
  header: string,
  fields: Record<string, unknown>,
  file: string,
  next: string,
  paths: Destinations,
) {
  if (!fields.rel) return header
  const replace = (value: unknown) =>
    typeof value !== 'string'
      ? value
      : value
          .split(';')
          .map((part) => {
            const raw = part.trim()
            const changed = linkTarget(raw, file, next, paths, !raw.startsWith('./') && !raw.startsWith('../'))
            return changed === raw ? part : part.replace(raw, () => decodeURIComponent(changed))
          })
          .join(';')
  const rel = Array.isArray(fields.rel)
    ? fields.rel.map((entry) =>
        isRelEntry(entry) && typeof entry !== 'string' ? { ...entry, ref: replace(entry.ref) } : replace(entry),
      )
    : replace(fields.rel)
  if (isDeepStrictEqual(fields.rel, rel)) return header
  const yaml = header.replace(/(?:---|\.\.\.)\s*$/, '')
  const node = parseDocument(yaml).get('rel', true)
  for (const entry of (isSeq(node) ? [...node.items] : [node]).reverse()) {
    const item = isMap(entry) ? entry.get('ref', true) : entry
    if (!isScalar(item) || !item.range || typeof item.value !== 'string') continue
    const [start, end] = item.range
    const original = header.slice(start, end)
    const value = replace(item.value)
    if (typeof value !== 'string' || value === item.value) continue
    if (!original.includes(item.value)) throw new Error(`Review the relationship formatting in ${file}.`)
    header = header.slice(0, start) + original.replace(item.value, () => value) + header.slice(end)
  }
  fields.rel = rel
  return header
}

function rewrite(
  text: string,
  file: string,
  next: string,
  paths: Destinations,
  rules: Proposal[],
  applied: Set<Proposal>,
) {
  const doc = Document.fromMarkdown(text)
  const fields = structuredClone(doc.yaml)
  let header = text.slice(0, text.length - doc.markdown.length)
  const checkLinks = paths.moves.length || paths.headings.length
  if (checkLinks) header = rewriteRelationships(header, fields, file, next, paths)
  for (const rule of rules.filter((rule) => rule.kind === 'key')) {
    if (!Object.hasOwn(fields, rule.from)) continue
    if (Object.hasOwn(fields, rule.to)) throw new Error(`${file} already contains the field ${rule.to}.`)
    const key = new RegExp(`^${rule.from}(?=:([ \\t]|$))`, 'gm')
    if ([...header.matchAll(key)].length !== 1) throw new Error(`Cannot unambiguously rename ${rule.from} in ${file}.`)
    header = header.replace(key, rule.to)
    fields[rule.to] = fields[rule.from]
    delete fields[rule.from]
    applied.add(rule)
  }
  const headings = rules.filter((rule) => rule.kind === 'heading')
  const seen = new Set<string>()
  const renamed = new Set<string>()
  let fence = ''
  const body = doc.markdown
    .split('\n')
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|\x7e{3,})/.exec(line)?.[1]
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
        return line
      }
      if (marker) {
        fence = marker
        return line
      }
      if (/^(?: {4}|\t)/.test(line)) return line
      const heading = /^( {0,3}#{1,6} +)(.*?)([ \t]*\r?)$/.exec(line)
      if (heading) {
        const match = headings.filter((rule) => rule.from === heading[2])
        const label = match[0]?.to ?? heading[2]
        const key = anchor(label)
        if (match.length > 1 || (seen.has(key) && (match.length || renamed.has(key)))) {
          throw new Error(`Ambiguous heading ${label} in ${file}.`)
        }
        seen.add(key)
        if (match.length) {
          applied.add(match[0])
          renamed.add(key)
          return heading[1] + label + heading[3]
        }
      }
      if (!checkLinks) return line
      return line.replace(
        /`+[^`]*`+|(\]\(\s*|^ {0,3}\[[^\]]+\]:\s*)(?:<([^>]+)>|((?:[^\s()<>]|\([^()]*\))+))|\[\[([^\]|]+)(?=[|\]])/g,
        (original: string, prefix: string, quoted: string, href: string, wiki: string) => {
          if (quoted) return prefix + '<' + linkTarget(quoted, file, next, paths) + '>'
          if (prefix) return prefix + linkTarget(href, file, next, paths)
          if (wiki) return '[[' + linkTarget(wiki, file, next, paths, true)
          return original
        },
      )
    })
    .join('\n')
  const result = header + body
  if (result !== text || file !== next) {
    const after = Document.fromMarkdown(result)
    if (doc.yamlError || after.yamlError || !isDeepStrictEqual(fields, after.yaml) || after.markdown !== body) {
      throw new Error(`Cannot verify the Markdown and fields in ${file}. Review it before upgrading.`)
    }
  }
  return result
}

/** This runs only in disposable staging. The model never receives a live path or executes code. */
export async function transform(
  copy: string,
  files: NotebookFile[],
  rules: Proposal[],
  signal?: AbortSignal,
): Promise<Edit[]> {
  validateRules(rules)
  if (!rules.length) return []
  const paths = destinations(files, rules)
  const edits: Edit[] = []
  const applied = new Set<Proposal>()
  for (const { name: from, hash: before, mode } of files) {
    signal?.throwIfAborted()
    const to = paths.names.get(from)!
    const matches = rules.filter((rule) => under(from, rule.within))
    const source = path.join(copy, from)
    let after = before
    if (/\.md$/i.test(from) && (paths.moves.length || paths.headings.length || matches.length)) {
      const bytes = await readFile(source)
      const text = bytes.toString('utf8')
      if (!bytes.equals(Buffer.from(text))) throw new Error(`${from} is not UTF-8.`)
      const changed = rewrite(text, from, to, paths, matches, applied)
      if (changed !== text) {
        after = digest(changed)
        await writeFile(source, changed)
      }
    }
    if (from !== to) {
      const dest = await location(copy, to)
      await mkdir(path.dirname(dest), { recursive: true })
      await rename(source, dest)
      applied.add(matches.find((rule) => rule.kind === 'move' && under(from, rule.from))!)
    }
    if (from !== to || before !== after) edits.push({ from, to, before, after, mode })
  }
  for (const rule of rules) {
    if (!applied.has(rule))
      throw new Error(`No verified match for ${rule.from}. Review the migration before continuing.`)
  }
  return edits
}
