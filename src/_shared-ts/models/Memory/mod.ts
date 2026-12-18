/**
 * The AI-maintained memory store — ai/memory/ in the notebook.
 *
 * A memory is one markdown file holding one distilled fact the AI carries
 * across chat sessions: how to answer (preference), what the user's
 * shorthand means (glossary), an informal open loop (thread), a stable fact
 * about the user's own setup that no notebook document records
 * (observation), or what answering/retrieval strategy works for this user
 * (lesson). The notebook proper remains the long-term record and always
 * wins on conflict — a memory is the residue no capture flow (decisions,
 * ideas, notes) would take, never a substitute for one. And it holds what
 * the USER taught, never what the assistant concluded: the assistant's
 * analysis is already saved with the chat.
 *
 * Read side (this module): memories load straight from disk — the dir is
 * a handful of small files, and prompt assembly must not depend on the
 * service being up. Preference memories render into a standing
 * system-prompt block frozen at session start; every memory ALSO rides
 * the chat context universe as a normal scored document (entity type
 * 'memory', fetched via the service like goals), where the s4 scorer
 * surfaces on-topic ones and sheds the rest. Write side: the save-time
 * distiller (lib/notebook/enrich/distillMemories.ts → ./write.ts) and the
 * weekly consolidator (./consolidate.ts, `sky ai:memory:consolidate`).
 * Design notes and the first-week post-mortem: ./docs/.
 */

import { readTextFile, walk } from '#shared/fs/mod.ts'
import { estimateTokens } from '#shared/models/AI/ContextAssembler/mod.ts'
import {
  availableToLegacyReaders,
  parseMemoryNote,
  type MemoryEntry,
  type MemoryKind,
  type StoredMemory,
} from './note.ts'

export {
  MEMORY_KINDS,
  MEMORY_PURPOSES,
  memoryId,
  memoryMetadata,
  memoryRevision,
  memoryScope,
  yamlDate,
  availableMemoryDocument,
  availableToLegacyReaders,
  type MemoryEntry,
  type MemoryKind,
  type MemoryMetadata,
  type MemoryScope,
  type StoredMemory,
} from './note.ts'

/** Path fragment identifying memory files — mirrors entityTypes' detection. */
export const MEMORY_PATH_SEGMENT = '/ai/memory/'

export const MEMORY_BLOCK = {
  /**
   * Token ceiling of the standing preference block. The block rides the
   * system prompt of every chat turn, so it must stay a note card, not a
   * second context: freshest preferences first, and the cap cuts the tail.
   */
  maxTokens: 2000,
} as const

/**
 * Load every memory in the dir, freshest first (undated last, slug
 * tiebreak). A missing dir is an empty store — the feature predates the
 * first memory on any given machine. An unreadable file is skipped with a
 * warning: one corrupt memory must not cost the session the rest.
 */
export async function loadMemories(memoryDir: string): Promise<StoredMemory[]> {
  const entries: StoredMemory[] = []
  for await (const file of walk(memoryDir, { includeDirs: false, exts: ['.md'] })) {
    try {
      entries.push(parseMemoryNote(file.path, await readTextFile(file.path)).entry)
    } catch (err) {
      console.warn(`[memory] skipping unreadable memory ${file.path}: ${(err as Error).message}`)
    }
  }
  entries.sort((a, b) => {
    if (a.freshness !== b.freshness) return (b.freshness ?? '') < (a.freshness ?? '') ? -1 : 1
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0
  })
  return entries
}

/**
 * The standing system-prompt block: preference memories only, one bullet
 * each, freshest first up to the token cap. Empty string when there are
 * none — hosts wrap the block in a conditional prompt section. Rendered
 * once at session start and never mid-session: the system prompt must stay
 * byte-identical across turns to keep its prompt-cache breakpoint.
 */
export function renderPreferenceBlock(memories: MemoryEntry[]): string {
  return renderKindBlock(memories, ['preference'])
}

/**
 * The query-producer block: glossary and lesson memories — what the user's
 * shorthand means and which retrieval strategies work in this notebook.
 * Injected into ai:context:sel / ai:context:evolve so first-turn queries
 * already search canonical terms instead of waiting for the model to
 * decode the alias after retrieval has missed.
 */
export function renderVocabularyBlock(memories: MemoryEntry[]): string {
  return renderKindBlock(memories, ['glossary', 'lesson'])
}

/** One bullet per memory of the given kinds, freshest first up to the token cap. */
function renderKindBlock(memories: MemoryEntry[], kinds: readonly MemoryKind[]): string {
  const lines: string[] = []
  let tokens = 0
  for (const m of memories) {
    if (!m.kind || !kinds.includes(m.kind) || !availableToLegacyReaders(m)) continue
    const text = m.body.replace(/\s*\n\s*/g, ' ').trim()
    if (!text) continue
    const line = `- ${text}`
    const cost = estimateTokens(line)
    if (tokens + cost > MEMORY_BLOCK.maxTokens) break
    tokens += cost
    lines.push(line)
  }
  return lines.join('\n')
}
