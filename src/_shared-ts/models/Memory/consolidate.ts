/**
 * The consolidation policy — the "prunes and maintains" half of the memory
 * store, as a pure plan over the loaded entries. Deliberately deterministic:
 * expiry, promotion, and budget reporting are policy over frontmatter and
 * usage counts, inspectable line by line, with the one AI step (duplicate
 * merging) proposing groups to this module. The plan speaks the same MemoryOp
 * vocabulary the distiller does, so applyMemoryOps enforces the identical
 * guards (locked files, missing targets) for both writers.
 *
 * Kind half-lives: threads are open loops and expire in days; observations
 * are staged captures — repeatedly confirmed ones get PROPOSED for the
 * notebook (never auto-written), unconfirmed stale ones die; the durable
 * kinds (preference, glossary, lesson) persist until both stale and
 * unshipped. Expiry moves notes to Trash.
 */

import type { MemoryMerge } from '#lib/notebook/enrich/dedupeMemories.ts'
import { estimateTokens } from '#shared/models/AI/ContextAssembler/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { availableToLegacyReaders, type MemoryEntry } from './mod.ts'
import type { MemoryUsage } from './usage.ts'
import type { MemoryOp } from './write.ts'

export const CONSOLIDATE_POLICY = {
  /** Threads older than this expire — an open loop either closed or went stale. */
  threadMaxAgeDays: 14,
  /** Unpromoted observations older than this expire. */
  observationMaxAgeDays: 45,
  /** Confirmations at which an observation is proposed for real notebook capture. */
  observationPromoteUses: 3,
  /** Durable kinds (preference/glossary/lesson) expire only past this AND unshipped. */
  durableMaxAgeDays: 180,
  /** Diagnostic only. A prompt budget cannot authorize removing a memory. */
  storeMaxTokens: 15_000,
  /** Estimated frontmatter overhead per file, on top of summary + body. */
  fileOverheadTokens: 30,
} as const

export interface ConsolidationPlan {
  ops: MemoryOp[]
  /** Spared-for-a-reason lines the host reports (locked, undated, no telemetry) */
  notes: string[]
  /** Estimated store size before the plan applies */
  storeTokens: number
}

export interface PlanInput {
  entries: MemoryEntry[]
  /** Per-slug ship counts from gatherMemoryUsage */
  usage: ReadonlyMap<string, MemoryUsage>
  /**
   * False when no chat logs were scanned — "never shipped" is then unknown,
   * and the durable-kind expiry (which keys on it) is skipped entirely.
   */
  usageAvailable: boolean
  today: PlainDate
  merges?: MemoryMerge[]
}

function entryTokens(m: MemoryEntry): number {
  return estimateTokens(m.body) + estimateTokens(m.summary) + CONSOLIDATE_POLICY.fileOverheadTokens
}

/** True when the entry's freshness is strictly before today − maxAgeDays. */
function olderThan(m: MemoryEntry, today: PlainDate, maxAgeDays: number): boolean {
  if (!m.freshness) return false
  try {
    return PlainDate.compare(PlainDate.from(m.freshness), today.addDays(-maxAgeDays)) < 0
  } catch {
    return false
  }
}

// The current duplicate finder only sees kind, title and prose. It cannot reconcile different scopes or origins.
export function canMergeMemory(entry: MemoryEntry): boolean {
  return (
    !!entry.kind &&
    !entry.locked &&
    !entry.pinned &&
    entry.delivery !== 'core' &&
    entry.basis !== 'stated' &&
    availableToLegacyReaders(entry)
  )
}

export function planConsolidation(input: PlanInput): ConsolidationPlan {
  const { entries, usage, usageAvailable, today } = input
  const ops: MemoryOp[] = []
  const notes: string[] = []
  const merging = new Set<string>()
  const eligible = new Map(entries.filter(canMergeMemory).map((entry) => [entry.slug, entry.kind]))
  for (const merge of input.merges ?? []) {
    const group = [merge.keep, ...merge.absorb]
    if (
      !merge.absorb.length ||
      new Set(group).size !== group.length ||
      group.some((id) => !eligible.has(id) || eligible.get(id) !== eligible.get(merge.keep) || merging.has(id))
    ) {
      notes.push(merge.keep + ': skipped an overlapping or ineligible merge')
      continue
    }
    for (const id of group) merging.add(id)
    ops.push({ op: 'update', slug: merge.keep, summary: merge.summary, body: merge.body })
    for (const slug of merge.absorb) {
      ops.push({ op: 'delete', slug, mergedInto: merge.keep, reason: 'merged into ' + merge.keep })
    }
  }

  const expire = (m: MemoryEntry, reason: string) => {
    ops.push({ op: 'delete', slug: m.slug, reason })
  }

  for (const m of entries) {
    // Do not apply expiry calculated from pre-merge content to either side of a merge.
    if (m.locked || m.pinned || merging.has(m.slug)) continue
    if (m.through) {
      if (today.ymd > m.through) expire(m, 'ended after ' + m.through)
      continue
    }
    if (!availableToLegacyReaders(m) || m.delivery === 'core') continue
    if (!m.kind) {
      notes.push(`${m.slug}: unknown kind — left alone`)
      continue
    }
    if (!m.freshness) {
      notes.push(`${m.slug}: no dates — expiry cannot age it`)
      continue
    }

    switch (m.kind) {
      case 'thread':
        if (olderThan(m, today, CONSOLIDATE_POLICY.threadMaxAgeDays)) {
          expire(m, `expired thread (stale since ${m.freshness})`)
        }
        break
      case 'observation':
        if (m.uses >= CONSOLIDATE_POLICY.observationPromoteUses) {
          // Confirmed enough to graduate: surfaced for a real capture flow,
          // never auto-written — the file stays until captured or deleted.
          ops.push({ op: 'propose', flow: 'notebook capture', gist: m.summary })
        } else if (olderThan(m, today, CONSOLIDATE_POLICY.observationMaxAgeDays)) {
          expire(m, `stale observation, never promoted (since ${m.freshness})`)
        }
        break
      default:
        // preference / glossary / lesson — durable until stale AND unshipped.
        if (
          m.basis !== 'stated' &&
          usageAvailable &&
          olderThan(m, today, CONSOLIDATE_POLICY.durableMaxAgeDays) &&
          (usage.get(m.slug)?.ships ?? 0) === 0
        ) {
          expire(m, `stale and unshipped (since ${m.freshness})`)
        }
        break
    }
  }

  const storeTokens = entries.reduce((sum, m) => sum + entryTokens(m), 0)
  if (storeTokens > CONSOLIDATE_POLICY.storeMaxTokens) {
    notes.push('Memory exceeds the suggested token budget. All unexpired notes are retained.')
  }
  return { ops, notes, storeTokens }
}
