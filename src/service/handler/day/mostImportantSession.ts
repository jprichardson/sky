import { unlink } from 'node:fs/promises'
import * as path from 'node:path'
import type { MIAnswer, MIDraft, MIProgress, MISuggestion, MISuggestions } from '#lib/mostImportant/types.ts'
import { atomicWrite, missing, readOptional } from '#lib/outbox/files.ts'
import { hold } from '../../activity.ts'

export type MIStep = 'choose' | 'write' | 'interview' | 'review'
export type MIJobAction = 'suggest' | 'question' | 'draft' | 'refine' | 'save'

export interface MIDraftSnapshot {
  step: MIStep
  suggestions: MISuggestion[]
  visible: number
  context: string
  statement: string
  answers: MIAnswer[]
  question: string | null
  answer: string
  draft: MIDraft | null
  feedback: string
  direction: string
  saveRequest?: { id: string; payload: string }
}

export interface MISessionRunningView {
  id: string
  action: MIJobAction
  elapsedMs: number
  progress: MIProgress | null
  subject?: string
}

export interface MIOtherDayActivity {
  ymd: string
  running: boolean
  subject?: string
}

export interface MISessionView {
  /** Monotonic per-day counter for draft/job transitions; 0 means no recorded MI session yet. */
  revision: number
  /** True when a job is running or a draft, suggestions, or error exist for this day. */
  active: boolean
  /** True after a session for this day was explicitly saved or discarded. */
  cleared: boolean
  /** Set when `cleared` came from a completed save, so other tabs refresh the day immediately. */
  saved: boolean
  running: MISessionRunningView | null
  draft: MIDraftSnapshot | null
  error: string | null
  /** True after `question` answered null and before a draft has been generated. */
  readyToDraft: boolean
  /** Other days that currently have an in-flight MI request. */
  otherActive: MIOtherDayActivity[]
}

export type MIJobEvent =
  | { event: 'progress'; data: MIProgress }
  | { event: 'result'; data: unknown }
  | { event: 'error'; data: { error: string } }

export interface MIJobHandle<T = unknown> {
  readonly id: string
  readonly action: MIJobAction
  readonly promise: Promise<T>
  subscribe(listener: (event: MIJobEvent) => void): () => void
  listenerCount(): number
}

interface InternalJob<T = unknown> {
  id: string
  action: MIJobAction
  startedAt: number
  progress: MIProgress | null
  subject?: string
  dedupeKey?: string
  done: boolean
  failed: boolean
  result?: T
  errorMessage?: string
  listeners: Set<(event: MIJobEvent) => void>
  promise: Promise<T>
  handle: MIJobHandle<T>
}

interface DayMISession {
  revision: number
  cleared: boolean
  saved: boolean
  draft: MIDraftSnapshot | null
  running: InternalJob | null
  error: string | null
  readyToDraft: boolean
}

interface PersistedMISession {
  draft: MIDraftSnapshot | null
  error: string | null
  readyToDraft: boolean
  running?: { action: MIJobAction; subject?: string } | null
}

const INTERRUPTED_MESSAGE: Record<MIJobAction, string> = {
  suggest: 'Sky restarted while finding suggestions. Try again.',
  question: 'Sky restarted before finishing that question. Try again.',
  draft: 'Sky restarted while writing your draft. Try again.',
  refine: 'Sky restarted while refining your draft. Try again.',
  save: 'Sky restarted before confirming the save. Check the day or try adding again.',
}

export function emptyDraftSnapshot(): MIDraftSnapshot {
  return {
    step: 'choose',
    suggestions: [],
    visible: 3,
    context: '',
    statement: '',
    answers: [],
    question: null,
    answer: '',
    draft: null,
    feedback: '',
    direction: '',
  }
}

export function hasDraftContent(draft: MIDraftSnapshot | null): boolean {
  if (!draft) return false
  if (draft.step === 'review') return Boolean(draft.draft)
  if (draft.step === 'interview') return Boolean(draft.statement.trim() || draft.question || draft.answers.length)
  if (draft.step === 'write') return Boolean(draft.statement.trim() || draft.suggestions.length)
  return draft.suggestions.length > 0 || Boolean(draft.direction.trim())
}

/**
 * Per-day state for Most Important creation, persisted to `stateDir` when provided.
 *
 * Keeps in-flight AI/save jobs decoupled from individual HTTP/SSE connections and persists
 * drafts/suggestions across service restarts so closing the dialog, navigating away, reloading,
 * restarting Sky, or viewing Today in another tab can pick up right from the Most Important section.
 */
export class MostImportantSessions {
  private readonly sessions = new Map<string, DayMISession>()
  private readonly loaded = new Set<string>()
  private readonly persistChains = new Map<string, Promise<void>>()

  constructor(private readonly stateDir?: string) {}

  private filePath(ymd: string): string | null {
    return this.stateDir ? path.join(this.stateDir, 'most-important-sessions', `${ymd}.json`) : null
  }

  private ensure(ymd: string): DayMISession {
    let session = this.sessions.get(ymd)
    if (!session) {
      session = {
        revision: 0,
        cleared: false,
        saved: false,
        draft: null,
        running: null,
        error: null,
        readyToDraft: false,
      }
      this.sessions.set(ymd, session)
    }
    return session
  }

  /** Hydrate any persisted session for `ymd` once after startup before reading or mutating it. */
  async ensureLoaded(ymd: string): Promise<void> {
    if (this.loaded.has(ymd)) return
    this.loaded.add(ymd)
    const file = this.filePath(ymd)
    if (!file) return
    try {
      const raw = await readOptional(file)
      if (!raw) return
      const saved = JSON.parse(raw) as PersistedMISession
      const session = this.ensure(ymd)
      if (session.revision > 0 || session.running) return
      const draft = saved.draft && hasDraftContent(saved.draft) ? { ...emptyDraftSnapshot(), ...saved.draft } : null
      const interrupted = saved.running ? INTERRUPTED_MESSAGE[saved.running.action] : null
      const error = saved.error ?? interrupted
      const readyToDraft = Boolean(
        saved.readyToDraft || (saved.running?.action === 'draft' && draft?.step === 'interview'),
      )
      if (!draft && !error && !readyToDraft) return
      session.draft = draft
      session.error = error
      session.readyToDraft = readyToDraft
      session.cleared = false
      session.saved = false
      session.revision = 1
      if (interrupted) this.persist(ymd, session)
    } catch {
      /* Corrupt or unreadable persisted state falls back cleanly to an empty session. */
    }
  }

  private persist(ymd: string, session: DayMISession): void {
    const file = this.filePath(ymd)
    if (!file) return
    const draft = hasDraftContent(session.draft) ? session.draft : null
    const running = session.running ? { action: session.running.action, subject: session.running.subject } : null
    const keep = Boolean(draft || session.error || session.readyToDraft || running)
    const payload: PersistedMISession | null = keep
      ? { draft, error: session.error, readyToDraft: session.readyToDraft, running }
      : null
    const prev = this.persistChains.get(ymd) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(async () => {
        if (payload) {
          await atomicWrite(file, JSON.stringify(payload, null, 2))
        } else {
          await unlink(file).catch((error: unknown) => {
            if (!missing(error)) throw error
          })
        }
      })
      .catch(() => {})
    this.persistChains.set(ymd, next)
  }

  /** Wait for pending disk writes for `ymd` to settle (used by tests verifying persistence). */
  async flush(ymd: string): Promise<void> {
    await (this.persistChains.get(ymd) ?? Promise.resolve())
  }

  private otherActiveDays(excludeYmd: string): MIOtherDayActivity[] {
    const active: MIOtherDayActivity[] = []
    for (const [ymd, session] of this.sessions) {
      if (ymd === excludeYmd) continue
      if (!session.running) continue
      const subject =
        session.running.subject?.trim() ||
        session.draft?.draft?.summary.trim() ||
        session.draft?.statement.trim() ||
        undefined
      active.push({ ymd, running: true, ...(subject ? { subject } : {}) })
    }
    return active.sort((a, b) => b.ymd.localeCompare(a.ymd))
  }

  async snapshot(ymd: string): Promise<MISessionView> {
    await this.ensureLoaded(ymd)
    return this.snapshotSync(ymd)
  }

  snapshotSync(ymd: string): MISessionView {
    const otherActive = this.otherActiveDays(ymd)
    const session = this.sessions.get(ymd)
    if (!session) {
      return {
        revision: 0,
        active: false,
        cleared: false,
        saved: false,
        running: null,
        draft: null,
        error: null,
        readyToDraft: false,
        otherActive,
      }
    }
    const running = session.running
      ? {
          id: session.running.id,
          action: session.running.action,
          elapsedMs: Math.max(0, Math.round(performance.now() - session.running.startedAt)),
          progress: session.running.progress ? { ...session.running.progress } : null,
          ...(session.running.subject ? { subject: session.running.subject } : {}),
        }
      : null
    const draft = hasDraftContent(session.draft) || running || session.readyToDraft ? session.draft : null
    const active = Boolean(running || draft || session.error || session.readyToDraft)
    return {
      revision: session.revision,
      active,
      cleared: session.cleared && !active,
      saved: session.saved && session.cleared && !active,
      running,
      draft,
      error: session.error,
      readyToDraft: session.readyToDraft,
      otherActive,
    }
  }

  /** Sync client-side draft edits when no conflicting job is running and the client is current. */
  async syncDraft(
    ymd: string,
    draft: MIDraftSnapshot,
    options: { baseRevision?: number; cancelSuggest?: boolean } = {},
  ): Promise<MISessionView> {
    await this.ensureLoaded(ymd)
    const session = this.ensure(ymd)
    if (options.cancelSuggest && session.running?.action === 'suggest') {
      session.running = null
      session.error = null
    }
    if (session.running) return this.snapshotSync(ymd)
    if (
      options.baseRevision !== undefined &&
      session.revision > 0 &&
      options.baseRevision < session.revision &&
      (hasDraftContent(session.draft) || session.error || session.readyToDraft || session.cleared)
    ) {
      return this.snapshotSync(ymd)
    }
    const keep = hasDraftContent(draft)
    session.draft = keep ? draft : null
    session.cleared = !keep && session.revision > 0
    session.saved = false
    if (draft.step !== 'interview') session.readyToDraft = false
    if (draft.step === 'write') session.error = null
    session.revision += 1
    this.persist(ymd, session)
    return this.snapshotSync(ymd)
  }

  /** Discard the current draft and detach any running job so its late completion does not restore it. */
  async discard(ymd: string): Promise<MISessionView> {
    await this.ensureLoaded(ymd)
    const session = this.ensure(ymd)
    session.running = null
    session.draft = null
    session.error = null
    session.readyToDraft = false
    session.cleared = true
    session.saved = false
    session.revision += 1
    this.persist(ymd, session)
    return this.snapshotSync(ymd)
  }

  /**
   * Launch an AI/save step under the `'creating a most important'` restart hold, decoupled from the
   * caller's HTTP stream so disconnecting never loses the work or its outcome.
   */
  runJob<T>(
    ymd: string,
    options: {
      action: MIJobAction
      subject?: string
      dedupeKey?: string
      beforeStart?: (draft: MIDraftSnapshot) => MIDraftSnapshot
      execute: (progress: (update: MIProgress) => void) => Promise<T>
      onSuccess: (session: DayMISession, result: T, job: MIJobHandle<T>) => void
      onError?: (session: DayMISession, message: string) => void
    },
  ): MIJobHandle<T> {
    this.loaded.add(ymd)
    const session = this.ensure(ymd)
    if (
      options.dedupeKey &&
      session.running &&
      !session.running.done &&
      session.running.action === options.action &&
      session.running.dedupeKey === options.dedupeKey
    ) {
      return session.running.handle as MIJobHandle<T>
    }

    const baseDraft = session.draft ?? emptyDraftSnapshot()
    if (options.beforeStart) session.draft = options.beforeStart(baseDraft)
    else if (!session.draft) session.draft = baseDraft

    const id = crypto.randomUUID()
    const listeners = new Set<(event: MIJobEvent) => void>()
    const emit = (event: MIJobEvent) => {
      for (const listener of Array.from(listeners)) listener(event)
    }

    const release = hold('creating a most important')
    const job: InternalJob<T> = {
      id,
      action: options.action,
      startedAt: performance.now(),
      progress: null,
      subject: options.subject,
      dedupeKey: options.dedupeKey,
      done: false,
      failed: false,
      listeners,
      promise: Promise.resolve(undefined as T),
      handle: null as unknown as MIJobHandle<T>,
    }

    const handle: MIJobHandle<T> = {
      id,
      action: options.action,
      get promise() {
        return job.promise
      },
      subscribe(listener) {
        if (job.done) {
          if (job.failed)
            listener({ event: 'error', data: { error: job.errorMessage ?? 'Sky could not finish that step.' } })
          else listener({ event: 'result', data: job.result })
          return () => {}
        }
        if (job.progress) listener({ event: 'progress', data: { ...job.progress } })
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      listenerCount: () => listeners.size,
    }
    job.handle = handle

    session.running = job as InternalJob
    session.error = null
    session.cleared = false
    session.saved = false
    if (options.action !== 'save') session.readyToDraft = false
    session.revision += 1
    this.persist(ymd, session)

    const report = (update: MIProgress) => {
      job.progress = { ...job.progress, ...update }
      emit({ event: 'progress', data: update })
    }

    job.promise = (async () => {
      await Promise.resolve()
      try {
        const result = await options.execute(report)
        job.done = true
        job.result = result
        const current = session.running?.id === id
        if (current) {
          session.running = null
          options.onSuccess(session, result, handle)
          session.revision += 1
          this.persist(ymd, session)
        }
        emit({ event: 'result', data: result })
        return result
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Sky could not finish that step.'
        job.done = true
        job.failed = true
        job.errorMessage = message
        const current = session.running?.id === id
        if (current) {
          session.running = null
          session.error = message
          options.onError?.(session, message)
          session.revision += 1
          this.persist(ymd, session)
        }
        emit({ event: 'error', data: { error: message } })
        throw error
      } finally {
        listeners.clear()
        release()
      }
    })()

    // Background completions (e.g. after a caller disconnected or failed) are observed via session state.
    job.promise.catch(() => {})
    return handle
  }

  /** Apply suggestion results onto the day's draft snapshot. */
  applySuggestions(
    session: DayMISession,
    result: MISuggestions,
    input: { previous: MISuggestion[]; feedback?: string; append?: boolean },
  ): void {
    const draft = session.draft ?? emptyDraftSnapshot()
    const combined = input.append ? [...input.previous, ...result.suggestions] : result.suggestions
    session.draft = {
      ...draft,
      step: 'choose',
      suggestions: combined,
      visible: input.append ? combined.length : 3,
      context: result.contextSummary,
      direction: input.feedback ?? draft.direction,
    }
    session.error = null
  }

  /** Apply a clarifying-question result onto the day's draft snapshot. */
  applyQuestion(session: DayMISession, question: string | null): void {
    const draft = session.draft ?? emptyDraftSnapshot()
    session.draft = {
      ...draft,
      step: 'interview',
      question,
      answer: '',
    }
    session.readyToDraft = question === null
    session.error = null
  }

  /** Apply a drafted or refined MI onto the day's draft snapshot. */
  applyDraft(session: DayMISession, written: MIDraft): void {
    const draft = session.draft ?? emptyDraftSnapshot()
    session.draft = {
      ...draft,
      step: 'review',
      draft: written,
      feedback: '',
      saveRequest: undefined,
    }
    session.readyToDraft = false
    session.error = null
  }

  /** Clear the day's draft after a successful save to the notebook. */
  applySaved(session: DayMISession): void {
    session.draft = null
    session.readyToDraft = false
    session.error = null
    session.cleared = true
    session.saved = true
  }
}
