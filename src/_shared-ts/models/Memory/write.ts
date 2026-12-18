/**
 * The write half of the memory store: applying distiller ops to ai/memory/.
 *
 * The save-time distiller (lib/notebook/enrich/distillMemories.ts) reads the
 * finished conversation against the current memory index and returns ops;
 * this module is the only thing that turns them into files. The dir is the
 * one notebook space with a standing write license, so the discipline lives
 * here instead of an approval prompt: ops are capped per save and new files
 * capped tighter, `locked` memories are never rewritten or deleted, a
 * missing target is skipped rather than invented, and every op — applied or
 * skipped — returns an outcome the host renders (the 🧠 lines) and the
 * transcript's context log records.
 */

import { mkdir, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { missing } from '#lib/jobs/files.ts'
import { withMarkdownWrite } from '#lib/nbfs/withMarkdownWrite.ts'
import slugify from '#lib/string/slugify.ts'
import { publishMemoryFile, readMemoryFile, withMemoryLock } from './files.ts'
import { loadMemories } from './mod.ts'
import {
  memoryId,
  memoryMetadata,
  memoryRevision,
  memoryTime,
  newMemoryNote,
  parseMemoryNote,
  type StoredMemory,
} from './note.ts'
import type { MemoryOp, MemoryOpOutcome } from './ops.ts'

export { memoryRevision } from './note.ts'
export type { MemoryOp, MemoryOpOutcome } from './ops.ts'

/**
 * Runaway backstop: a distillation asking for more than this many ops is a
 * model failure, not a rich conversation — the memory store must stay small
 * by design, and the excess is skipped visibly rather than applied.
 */
export const MAX_OPS_PER_SAVE = 8

/**
 * New files per save. The op cap bounds runaway output; this bounds the
 * store's growth, which the op cap never did — a rich chat asking for eight
 * creates was inside the cap and still wrong (docs/2026-08-29-distiller-
 * harvested-its-own-answers.md). Confirms, updates, and deletes are not
 * counted. Duplicate creates leave the existing memory alone.
 */
export const MAX_CREATES_PER_SAVE = 3

// -----------------------------------------------------------------------------
// Serialization
// -----------------------------------------------------------------------------

/** Kebab-case a model-proposed slug; empty result means the op is unusable. */
export function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
}

/** A body must be plain prose — leading frontmatter fences would corrupt the file. */
function cleanBody(raw: string): string {
  return raw
    .replace(/\r/g, '')
    .trim()
    .replace(/^-{3,}\s*\n?/, '')
    .trim()
}

// -----------------------------------------------------------------------------
// Applying
// -----------------------------------------------------------------------------

export function memoryRevisions(entries: StoredMemory[]): Record<string, string> {
  return Object.fromEntries(entries.map((entry) => [entry.slug, entry.revision]))
}

export interface ApplyMemoryOpsInput {
  memoryDir: string
  ops: MemoryOp[]
  /** Notebook time of the teaching turn or filing, including extended hours. */
  when: string
  /** Teaching chat's notebook path or host-owned live-chat reference, recorded as source: */
  source: string
  /** Every existing target must match the snapshot taken before planning, including background work. */
  expectedRevisions: Readonly<Record<string, string>>
  /** A host can supply its own Trash, including an isolated destination for tests. */
  trashDir?: string
  signal?: AbortSignal
  /** Op ceiling override — the consolidator legitimately batches more than a save's cap */
  maxOps?: number
  /** New-file ceiling override; the consolidator never creates, so it leaves this alone */
  maxCreates?: number
}

/** Per-save allowances applyOne draws down as it writes. */
interface ApplyBudget {
  /** New files still allowed this save */
  creates: number
}

/**
 * Apply ops sequentially against the store. Never throws: an op that cannot
 * apply — locked target, missing target, invalid slug, IO failure, over the
 * per-save cap — returns a skipped outcome instead, so one bad op never
 * costs the rest or the save itself.
 */
export async function applyMemoryOps(input: ApplyMemoryOpsInput): Promise<MemoryOpOutcome[]> {
  try {
    return await withMemoryLock(input.memoryDir, () => applyUnlockedMemoryOps(input))
  } catch (error) {
    return input.ops.map((op) => ({
      op: op.op,
      summary: opGist(op),
      outcome: 'skipped',
      reason: error instanceof Error ? error.message : String(error),
    }))
  }
}

async function applyUnlockedMemoryOps(input: ApplyMemoryOpsInput): Promise<MemoryOpOutcome[]> {
  const outcomes: MemoryOpOutcome[] = []
  const cap = input.maxOps ?? MAX_OPS_PER_SAVE
  const budget: ApplyBudget = { creates: input.maxCreates ?? MAX_CREATES_PER_SAVE }
  for (const [i, op] of input.ops.entries()) {
    if (i >= cap) {
      outcomes.push({ op: op.op, summary: opGist(op), outcome: 'skipped', reason: 'per-save op cap' })
      continue
    }
    try {
      input.signal?.throwIfAborted()
      if (op.op === 'update') {
        // An edit to either side invalidates the proposed wording, even if we could still write the survivor.
        for (const source of input.ops) {
          if (source.op !== 'delete' || source.mergedInto !== op.slug) continue
          const file = path.join(input.memoryDir, memoryId.parse(source.slug) + '.md')
          const current = await readMemoryFile(file)
          if (current === null || memoryRevision(current) !== input.expectedRevisions[source.slug]) {
            throw new Error('Merge source changed since it was read: ' + source.slug)
          }
        }
      }
      if (op.op === 'delete' && op.mergedInto) {
        const survivor = outcomes.find((item) => item.op === 'update' && item.slug === op.mergedInto && item.revision)
        const current = survivor && (await readMemoryFile(path.join(input.memoryDir, op.mergedInto + '.md')))
        if (!current || memoryRevision(current) !== survivor?.revision) {
          outcomes.push({
            op: op.op,
            slug: op.slug,
            summary: op.slug,
            outcome: 'skipped',
            reason: 'merge target was not saved or changed',
          })
          continue
        }
      }
      outcomes.push(await applyOne(op, input, budget))
    } catch (err) {
      outcomes.push({ op: op.op, summary: opGist(op), outcome: 'skipped', reason: (err as Error).message })
    }
  }
  return outcomes
}

/** Best short description of an op, for outcomes that never reached a file. */
function opGist(op: MemoryOp): string {
  if (op.op === 'propose') return op.gist
  if (op.op === 'create') return op.summary
  return op.slug
}

async function applyOne(op: MemoryOp, input: ApplyMemoryOpsInput, budget: ApplyBudget): Promise<MemoryOpOutcome> {
  // Proposals are surfaced, never written — capture flows own the notebook.
  if (op.op === 'propose') {
    return { op: 'propose', summary: `${op.gist} → ${op.flow}`, outcome: 'applied' }
  }

  if (!memoryTime.safeParse(input.when).success) throw new Error('Expected the notebook date and time of the memory.')
  const [today, time] = input.when.split(' ')
  if (op.op === 'create') {
    const prefix = today + '_' + time.replaceAll(':', '').padEnd(6, '0')
    return createMemory(op, input, budget, today, prefix)
  }

  const slug = op.slug
  const skip = (reason: string): MemoryOpOutcome => ({ op: op.op, slug, summary: slug, outcome: 'skipped', reason })
  if (!memoryId.safeParse(slug).success) return skip('invalid slug')
  const file = path.join(input.memoryDir, slug + '.md')
  try {
    return await withMarkdownWrite(file, async (): Promise<MemoryOpOutcome> => {
      const raw = await readMemoryFile(file)
      if (raw === null) return skip('no such memory')
      const { entry, render } = parseMemoryNote(file, raw)
      if (entry.locked) return skip('locked')
      if (input.expectedRevisions[slug] !== entry.revision) {
        return skip('Memory changed since it was read. Search memories again before updating it.')
      }
      input.signal?.throwIfAborted()
      const result = { op: op.op, slug, kind: entry.kind, summary: entry.summary || slug, outcome: 'applied' as const }
      switch (op.op) {
        case 'confirm': {
          const uses = entry.uses + 1
          await publishMemoryFile(file, render({ lastConfirmed: today, uses }), { expected: raw })
          return { ...result, uses }
        }
        case 'update': {
          const body = cleanBody(op.body)
          if (!body) return skip('empty body')
          const summary = op.summary?.trim() || result.summary
          const content = render(
            {
              updated: today,
              kind: op.kind,
              summary,
              source: input.source,
              lastConfirmed: today,
              ...memoryMetadata.parse(op.metadata ?? {}),
            },
            body,
          )
          await publishMemoryFile(file, content, { expected: raw })
          return { ...result, kind: op.kind ?? entry.kind, summary, revision: memoryRevision(content) }
        }
        case 'delete': {
          const { defaultTrashDir, trashFile } = await import('#service/handler/attachments/keep.ts')
          const trash = input.trashDir ?? defaultTrashDir((await import('#config')).DIR_USER_DATA)
          if ((await readMemoryFile(file)) !== raw) return skip('Memory changed before removal.')
          await trashFile(file, trash)
          return { ...result, summary: result.summary + ' — ' + op.reason }
        }
      }
    })
  } catch (error) {
    if (missing(error)) return skip('no such memory')
    throw error
  }
}

async function createMemory(
  op: Extract<MemoryOp, { op: 'create' }>,
  input: ApplyMemoryOpsInput,
  budget: ApplyBudget,
  today: string,
  prefix: string,
): Promise<MemoryOpOutcome> {
  const summary = op.summary.trim()
  const skip = (reason: string, slug?: string): MemoryOpOutcome => ({
    op: 'create',
    slug,
    summary,
    outcome: 'skipped',
    reason,
  })
  const body = cleanBody(op.body)
  if (!body) return skip('empty body')
  if (!summary) return skip('empty summary')
  const hint = op.slug === undefined ? sanitizeSlug(summary) : sanitizeSlug(op.slug)
  if (op.slug !== undefined && !hint) return skip('invalid slug')
  const metadata = memoryMetadata.parse(op.metadata ?? {})

  // Repeat matching under the writer lock. A retry can arrive before the first receipt is returned.
  const entries = await loadMemories(input.memoryDir)
  const same = entries.find(
    (entry) =>
      entry.kind === op.kind &&
      entry.body === body &&
      entry.through === metadata.through &&
      JSON.stringify(entry.scope) === JSON.stringify(metadata.scope),
  )
  if (same) return { ...skip('already remembered', same.slug), unchanged: true, revision: same.revision }
  const conflict = entries.find(
    (entry) => entry.slug === op.slug || entry.slug === hint || entry.summary.toLowerCase() === summary.toLowerCase(),
  )
  if (conflict)
    return skip(
      conflict.locked ? 'locked' : 'Memory already exists. Search memories before correcting it.',
      conflict.slug,
    )
  // Even an unreadable or linked legacy file cannot be silently replaced or shadowed.
  if (hint && (await readMemoryFile(path.join(input.memoryDir, hint + '.md'))) !== null)
    return skip('existing memory', hint)
  if (budget.creates <= 0) return skip('per-save create cap')

  const title =
    slugify(summary, { preserveCase: true, suggestedWords: 7 })
      .slice(0, 90)
      .replace(/^-+|-+$/g, '') || op.kind
  const base = prefix + '_' + title
  const content = newMemoryNote(
    {
      created: today,
      updated: today,
      kind: op.kind,
      summary,
      source: input.source,
      lastConfirmed: today,
      uses: 0,
      basis: 'unknown',
      delivery: 'relevant',
      ...metadata,
    },
    body,
  )
  await mkdir(input.memoryDir, { recursive: true })
  const taken = new Set((await readdir(input.memoryDir)).map((name) => name.toLowerCase()))
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : base + '-' + i
    if (taken.has(slug.toLowerCase() + '.md')) continue
    input.signal?.throwIfAborted()
    try {
      await publishMemoryFile(path.join(input.memoryDir, slug + '.md'), content, 'create')
      budget.creates--
      return { op: 'create', slug, summary, kind: op.kind, outcome: 'applied', revision: memoryRevision(content) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}
