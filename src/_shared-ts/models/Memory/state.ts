/**
 * Private learning records. Only an active note belongs under the notebook's ai/memory/.
 * The host supplies the active notebook's DIR_STATE, or an isolated replay root. No work runs on open.
 */
import * as path from 'node:path'
import { z } from 'zod'
import { walk } from '#shared/fs/mod.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { publishMemoryFile, readMemoryFile } from './files.ts'
import { MEMORY_KINDS, memoryId, memoryRevision, memoryScope, memoryTime, type StoredMemory } from './note.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const label = z.string().trim().min(1)
const citation = z
  .strictObject({
    chat: label,
    turn: z.number().int().nonnegative(),
    when: memoryTime,
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    digest,
    turnDigest: digest,
  })
  .refine((source) => source.end > source.start)

const interpretation = z
  .strictObject({
    /** Stable note ID or the caller's grouping key for a tentative claim. */
    claim: memoryId,
    /** A reference to an existing claim must identify the exact revision considered. */
    revision: digest.optional(),
    proposal: z
      .strictObject({
        kind: z.enum(MEMORY_KINDS),
        summary: label,
        body: label,
        scope: memoryScope.optional(),
        through: z.iso.date().optional(),
      })
      .optional(),
    signal: z.enum(['request', 'instruction', 'correction', 'choice', 'praise', 'friction', 'edit']),
    relation: z.enum(['supports', 'narrows', 'contradicts']),
    model: label,
    policyVersion: label,
  })
  .refine((item) => !!item.revision || !!item.proposal, 'A candidate needs a proposed claim.')

const observation = z.strictObject({
  schema: z.literal(1),
  source: citation,
  interpretation,
})

export type MemoryObservation = z.infer<typeof observation>
export type MemoryCitation = z.infer<typeof citation>
export type MemoryInterpretation = z.infer<typeof interpretation>

export interface TeachingSpan {
  /** Identity and zero-based turn in the owning transcript, even when observed from a branch. */
  chat: string
  turn: number
  /** UTF-16 offsets in the entire original turn, end exclusive. */
  start: number
  end: number
}

/** Resolve against the original user message only. An unavailable or changed source never supplies a quote. */
export function resolveMemoryCitation(
  source: MemoryCitation,
  chat: string,
  turns: readonly ConversationMessage[],
): string | undefined {
  if (source.chat !== chat) return
  const message = turns[source.turn]
  if (message?.role !== 'user' || message.when !== source.when || memoryRevision(message.content) !== source.turnDigest)
    return
  const text = message.content.slice(source.start, source.end)
  return memoryRevision(text) === source.digest ? text : undefined
}

function cite(span: TeachingSpan, turns: readonly ConversationMessage[]): MemoryCitation {
  const message = turns[span.turn]
  if (message?.role !== 'user' || !message.when) throw new Error('Memory evidence requires a dated user turn.')
  const text = message.content.slice(span.start, span.end)
  if (!text.trim() || span.end > message.content.length) throw new Error('Invalid memory evidence span.')
  return citation.parse({
    ...span,
    when: message.when,
    digest: memoryRevision(text),
    turnDigest: memoryRevision(message.content),
  })
}

// A resume, another window or a different model can see the same event. Its key excludes the interpretation.
function eventKey({ chat, turn, start, end, digest }: MemoryCitation): string {
  return memoryRevision(JSON.stringify([chat, turn, start, end, digest]))
}

/** Immutable records use deterministic keys so even concurrent retries agree on the first complete result. */
async function insert(file: string, content: string): Promise<boolean> {
  try {
    await publishMemoryFile(file, content, 'create')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return false
  }
}

export class MemoryState {
  readonly dir: string

  constructor(stateDir: string) {
    this.dir = path.join(stateDir, 'ai', 'memory')
  }

  private evidencePath(record: MemoryObservation): string {
    const claim = memoryRevision(record.interpretation.claim)
    return path.join(this.dir, 'evidence', claim, eventKey(record.source) + '.json')
  }

  private async readObservation(file: string): Promise<MemoryObservation> {
    const record = observation.parse(JSON.parse((await readMemoryFile(file)) ?? 'null'))
    if (file !== this.evidencePath(record)) throw new Error('Memory evidence does not match its storage key.')
    return record
  }

  async record(span: TeachingSpan, turns: readonly ConversationMessage[], proposal: MemoryInterpretation) {
    const record = observation.parse({ schema: 1, source: cite(span, turns), interpretation: proposal })
    const file = this.evidencePath(record)
    const added = await insert(file, JSON.stringify(record) + '\n')
    return { added, record: added ? record : await this.readObservation(file) }
  }

  /** Read one claim or enumerate all candidates and active-note observations for evaluation. */
  async observations(claim?: string): Promise<MemoryObservation[]> {
    const dir = path.join(this.dir, 'evidence', claim === undefined ? '' : memoryRevision(claim))
    const records: MemoryObservation[] = []
    for await (const file of walk(dir, { includeDirs: false, exts: ['.json'] })) {
      records.push(await this.readObservation(file.path))
    }
    return records
  }

  private historyPath(slug: string, revision: string): string {
    return path.join(this.dir, 'history', memoryRevision(memoryId.parse(slug)), digest.parse(revision) + '.txt')
  }

  /** Stage an exact, recoverable Markdown revision before a future retirement. Never changes the active note. */
  async preserve(entry: StoredMemory): Promise<void> {
    const raw = await readMemoryFile(entry.path)
    if (raw === null || memoryRevision(raw) !== entry.revision) throw new Error('Memory changed before archival.')
    const file = this.historyPath(entry.slug, entry.revision)
    if (!(await insert(file, raw)) && (await this.revision(entry.slug, entry.revision)) !== raw) {
      throw new Error('Could not verify archived memory.')
    }
  }

  async revision(slug: string, revision: string): Promise<string | null> {
    const raw = await readMemoryFile(this.historyPath(slug, revision))
    if (raw !== null && memoryRevision(raw) !== revision) throw new Error('Damaged memory revision.')
    return raw
  }
}
