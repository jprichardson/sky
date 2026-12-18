// Chat logs also use these types in the editor, independently of the notebook writer.
import type { MemoryKind, MemoryMetadata } from './note.ts'

export type MemoryOp =
  /** A new claim. The proposed slug is only a duplicate hint, never a target for replacement. */
  | { op: 'create'; kind: MemoryKind; slug?: string; summary: string; body: string; metadata?: MemoryMetadata }
  /** The conversation re-taught or relied on this memory: bump lastConfirmed and uses */
  | { op: 'confirm'; slug: string }
  /** The conversation refined or corrected this memory: rewrite its content */
  | { op: 'update'; slug: string; kind?: MemoryKind; summary?: string; body: string; metadata?: MemoryMetadata }
  /** The conversation invalidated this memory */
  | { op: 'delete'; slug: string; reason: string; mergedInto?: string }
  /**
   * Notebook-worthy content: surfaced to the user, never written anywhere.
   * Only the consolidator emits this today (an observation confirmed often
   * enough to graduate). The distiller stopped proposing on 2026-08-29: a
   * proposal printed once at chat exit had no consumer — see docs/.
   */
  | { op: 'propose'; flow: string; gist: string }

/** One op's fate, for the host's 🧠 line and the transcript's context log. */
export interface MemoryOpOutcome {
  op: MemoryOp['op']
  slug?: string
  kind?: MemoryKind
  /** One-line human gist of what happened */
  summary: string
  outcome: 'applied' | 'skipped'
  /** Why a skipped op was skipped */
  reason?: string
  /** An identical claim is a successful retry for explicit remember requests. */
  unchanged?: true
  /** Exact content to verify on read-back after creation or correction. */
  revision?: string
  /** confirm only: the new distinct-session count */
  uses?: number
}
