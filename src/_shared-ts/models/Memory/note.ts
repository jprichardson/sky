import { createHash } from 'node:crypto'
import * as path from 'node:path'
import { isMap, parseDocument, stringify } from 'yaml'
import { z } from 'zod'

export const MEMORY_KINDS = ['preference', 'glossary', 'thread', 'observation', 'lesson'] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]

export const MEMORY_PURPOSES = [
  'answer',
  'voice',
  'research',
  'draft',
  'daily-summary',
  'weekly-summary',
  'planning',
  'decision',
] as const

/** Purposes are alternatives. All other conditions must hold together. Never silently drop an unknown condition. */
const reference = z.string().trim().min(1)
export const memoryScope = z
  .strictObject({
    purposes: z.array(z.enum(MEMORY_PURPOSES)).min(1).optional(),
    project: reference.optional(),
    recipient: reference.optional(),
    task: reference.optional(),
  })
  .refine((scope) => Object.values(scope).some((value) => value !== undefined), 'Empty memory scope')

export const memoryMetadata = z.strictObject({
  basis: z.enum(['stated', 'inferred', 'unknown']).optional(),
  delivery: z.enum(['core', 'relevant']).optional(),
  scope: memoryScope.optional(),
  through: z.iso.date().optional(),
  pinned: z.boolean().optional(),
})
export type MemoryMetadata = z.infer<typeof memoryMetadata>
export type MemoryScope = z.infer<typeof memoryScope>

export interface MemoryEntry extends MemoryMetadata {
  path: string
  /** Exact basename without .md, including the original case. */
  slug: string
  kind?: MemoryKind
  summary: string
  body: string
  created?: string
  updated?: string
  lastConfirmed?: string
  source?: string
  freshness?: string
  /** Legacy counter. Never reconstruct evidence or infer authorship from it. */
  uses: number
  locked?: boolean
}

export interface StoredMemory extends MemoryEntry {
  revision: string
  basis: NonNullable<MemoryMetadata['basis']>
  delivery: NonNullable<MemoryMetadata['delivery']>
}

/** Old kebab-case slugs and new timestamped names are opaque to every correction. */
export const memoryId = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
export const memoryRevision = (content: string): string => createHash('sha256').update(content).digest('hex')

// Notebook hours can exceed 23. Validate the day separately, without converting to a wall-clock instant.
export const memoryTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} \d{2}:[0-5]\d(?::[0-5]\d)?$/)
  .refine((value) => z.iso.date().safeParse(value.slice(0, 10)).success)

export function newMemoryNote(header: Record<string, unknown>, body: string): string {
  return '---\n' + stringify(header, { lineWidth: 0 }) + '---\n\n' + body + '\n'
}

/** The Markdown reader uses YAML 1.2, where unquoted dates remain strings. */
export function yamlDate(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 10) : undefined
}

const fields = memoryMetadata.extend({ locked: z.boolean().optional() }).strip()

/** Existing prompt builders cannot enforce scopes or label inferences yet. Keep those notes inspectable only. */
export function availableToLegacyReaders(entry: MemoryMetadata): boolean {
  return !entry.scope && !entry.through && entry.basis !== 'inferred'
}

export function availableMemoryDocument(yaml: Record<string, unknown>): boolean {
  const result = fields.safeParse(yaml)
  return result.success && availableToLegacyReaders(result.data)
}

/**
 * Read and edit the same snapshot. Retain the YAML nodes for comments, unknown fields and quoted strings.
 * A confirmation preserves the exact body, including blank lines and the original line endings.
 */
export function parseMemoryNote(file: string, content: string) {
  const match = /^(\uFEFF?---[ \t]*\r?\n)((?:[^\n]*\n)*?)(---[ \t]*(?:\r?\n|$))/.exec(content)
  if (!match && /^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(content)) throw new Error('Unclosed memory frontmatter.')
  const doc = parseDocument(match?.[2] ?? '')
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) throw new Error('Invalid memory frontmatter.')
  const yaml: Record<string, unknown> = doc.toJS() ?? {}
  const metadata = fields.safeParse(yaml)
  if (!metadata.success) throw new Error('Invalid memory field: ' + metadata.error.issues[0].path.join('.'))
  const rawBody = content.slice(match?.[0].length ?? 0)
  const body = rawBody.trim()
  const kind = MEMORY_KINDS.find((kind) => kind === yaml.kind)
  const created = yamlDate(yaml.created)
  const updated = yamlDate(yaml.updated)
  const lastConfirmed = yamlDate(yaml.lastConfirmed)
  const entry: StoredMemory = {
    path: file,
    slug: path.basename(file, '.md'),
    revision: memoryRevision(content),
    kind,
    summary: String(yaml.summary ?? '').trim() || body.split(/\r?\n/, 1)[0],
    body,
    created,
    updated,
    lastConfirmed,
    freshness: lastConfirmed ?? updated ?? created,
    source: String(yaml.source ?? '').trim() || undefined,
    uses: Number(yaml.uses ?? 0) || 0,
    ...metadata.data,
    basis: metadata.data.basis ?? 'unknown',
    delivery: metadata.data.delivery ?? 'relevant',
  }

  function render(changes: Record<string, unknown>, replacement?: string): string {
    for (const [key, value] of Object.entries(changes)) {
      if (value !== undefined) doc.set(key, value)
    }
    const newline = match?.[1].includes('\r') ? '\r\n' : '\n'
    const header = doc.toString({ lineWidth: 0 }).trimEnd().replace(/\r?\n/g, newline)
    const opening = match?.[1] ?? '---' + newline
    const closing = match?.[3] ?? '---' + newline
    if (replacement === undefined) return opening + header + newline + closing + rawBody
    return opening + header + newline + '---' + newline + newline + replacement.replaceAll('\n', newline) + newline
  }
  return { entry, render }
}
