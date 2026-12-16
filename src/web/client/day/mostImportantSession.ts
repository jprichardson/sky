import type {
  MIDraftSnapshot,
  MIJobAction,
  MIOtherDayActivity,
  MISessionView,
  MIStep,
} from '../../../service/handler/day/mostImportantSession.ts'
import type { MIWorking } from './dayMostImportantProgress.tsx'

export type DraftState = MIDraftSnapshot

export interface StoredDraft {
  draft: DraftState
  revision: number | null
}

export interface MIInlineStatus {
  tone: 'running' | 'ready' | 'error'
  title: string
  detail: string
  actionLabel: string
  /** When set, the action navigates to another day that owns the active creation. */
  href?: string
  dismissible: boolean
}

const STEPS: readonly MIStep[] = ['choose', 'write', 'interview', 'review']
const CHANNEL_NAME = 'sky-mi-session'

export const emptyDraft = (): DraftState => ({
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
})

export const storageKey = (day: string) => `sky-mi-draft:${day}`

export function hasLocalDraft(draft: DraftState): boolean {
  if (draft.step === 'review') return Boolean(draft.draft)
  if (draft.step === 'interview') return Boolean(draft.statement.trim() || draft.question || draft.answers.length)
  if (draft.step === 'write') return Boolean(draft.statement.trim() || draft.suggestions.length)
  return draft.suggestions.length > 0 || Boolean(draft.direction.trim())
}

export function restoreStoredDraft(day: string): StoredDraft {
  try {
    const raw = JSON.parse(sessionStorage.getItem(storageKey(day)) ?? 'null') as
      | (Partial<DraftState> & { _serverRevision?: unknown })
      | null
    if (raw && typeof raw.step === 'string' && STEPS.includes(raw.step as MIStep) && Array.isArray(raw.answers)) {
      const revision = typeof raw._serverRevision === 'number' && raw._serverRevision >= 0 ? raw._serverRevision : null
      const { _serverRevision: _, ...rest } = raw
      return { draft: { ...emptyDraft(), ...rest }, revision }
    }
  } catch {
    /* A new or unavailable browser store starts with an empty draft. */
  }
  return { draft: emptyDraft(), revision: null }
}

export function saveStoredDraft(day: string, draft: DraftState, revision: number | null): void {
  try {
    if (!hasLocalDraft(draft) && draft.step === 'choose' && !draft.context && !draft.direction) {
      sessionStorage.removeItem(storageKey(day))
      return
    }
    const payload = revision !== null ? { ...draft, _serverRevision: revision } : draft
    sessionStorage.setItem(storageKey(day), JSON.stringify(payload))
  } catch {
    /* The open draft remains usable. */
  }
}

export function clearStoredDraft(day: string): void {
  try {
    sessionStorage.removeItem(storageKey(day))
  } catch {
    /* Nothing to clear. */
  }
}

export type ReconcileResult =
  | { kind: 'keep'; revision: number | null }
  | {
      kind: 'update'
      draft: DraftState
      busy: MIWorking | null
      attachedJobId: string | null
      runningSubject?: string
      error: string
      readyToDraft: boolean
      revision: number
      bodyChanged: boolean
    }
  | { kind: 'saved'; revision: number }
  | { kind: 'cleared'; revision: number }

export function reconcileServerSession(
  local: {
    draft: DraftState
    revision: number | null
    busy: MIWorking | null
    attachedJobId: string | null
    error: string
    readyToDraft: boolean
  },
  remote: MISessionView,
  now: number,
): ReconcileResult {
  const localOwnsStream = local.busy !== null && local.attachedJobId === null
  if (localOwnsStream) {
    return {
      kind: 'keep',
      revision: remote.revision > 0 ? Math.max(remote.revision, local.revision ?? 0) : local.revision,
    }
  }

  const staleRevision = local.revision !== null && remote.revision > 0 && remote.revision < local.revision

  if (remote.running) {
    if (staleRevision) {
      return { kind: 'keep', revision: local.revision }
    }
    const draft = remote.draft ?? local.draft
    const sameJob = local.attachedJobId === remote.running.id && local.busy?.action === remote.running.action
    return {
      kind: 'update',
      draft,
      busy: {
        action: remote.running.action,
        started: sameJob && local.busy ? local.busy.started : now - remote.running.elapsedMs,
        progress: remote.running.progress,
      },
      attachedJobId: remote.running.id,
      runningSubject: remote.running.subject,
      error: '',
      readyToDraft: false,
      revision: remote.revision,
      bodyChanged: draft.draft?.body !== local.draft.draft?.body,
    }
  }

  // An attached poller still accepts a lower revision with `running: null` so it can recover after a service restart.
  if (staleRevision && local.attachedJobId === null) {
    return { kind: 'keep', revision: local.revision }
  }

  if (remote.cleared) {
    if (local.attachedJobId !== null && local.busy?.action === 'save') {
      return { kind: 'saved', revision: remote.revision }
    }
    if (
      local.attachedJobId !== null ||
      (local.revision !== null &&
        (remote.revision > local.revision || (remote.revision === local.revision && hasLocalDraft(local.draft))))
    ) {
      return { kind: remote.saved ? 'saved' : 'cleared', revision: remote.revision }
    }
    return { kind: 'keep', revision: local.revision }
  }

  if (remote.revision === 0 && !remote.active) {
    return { kind: 'keep', revision: local.revision }
  }

  if (remote.active) {
    const shouldAdoptDraft =
      remote.draft !== null &&
      (local.attachedJobId !== null || local.revision === null || remote.revision > local.revision)
    const draft = shouldAdoptDraft && remote.draft ? remote.draft : local.draft
    const shouldAdoptError = local.attachedJobId !== null || local.revision === null || remote.revision > local.revision
    return {
      kind: 'update',
      draft,
      busy: null,
      attachedJobId: null,
      runningSubject: undefined,
      error: shouldAdoptError ? (remote.error ?? '') : local.error,
      readyToDraft: shouldAdoptError ? remote.readyToDraft : local.readyToDraft,
      revision: remote.revision > 0 ? remote.revision : (local.revision ?? 0),
      bodyChanged: shouldAdoptDraft && draft.draft?.body !== local.draft.draft?.body,
    }
  }

  if (local.attachedJobId !== null) {
    return {
      kind: 'update',
      draft: local.draft,
      busy: null,
      attachedJobId: null,
      runningSubject: undefined,
      error: '',
      readyToDraft: false,
      revision: remote.revision,
      bodyChanged: false,
    }
  }

  return { kind: 'keep', revision: local.revision }
}

function runningDetail(work: MIWorking): string {
  const stage = work.progress?.stage
  if (stage === 'context') return 'Reading your recent days and plans…'
  const byAction: Record<MIJobAction, { work: string; write: string }> = {
    suggest: { work: 'Finding what matters most…', write: 'Writing your shortlist…' },
    question: { work: 'Thinking through this task…', write: 'Preparing a question…' },
    draft: { work: 'Shaping a clear task…', write: 'Writing your draft…' },
    refine: { work: 'Working through your changes…', write: 'Writing the revised draft…' },
    save: { work: 'Preparing your task…', write: 'Adding to the day…' },
  }
  const labels = byAction[work.action]
  return stage === 'writing' || stage === 'saving' ? labels.write : labels.work
}

function runningTitle(work: MIWorking, state: DraftState, subject?: string): string {
  if (work.action === 'suggest') return "Finding what's most important"
  const fallback: Record<Exclude<MIJobAction, 'suggest'>, string> = {
    question: 'Working on your task',
    draft: 'Drafting your task',
    refine: 'Refining your draft',
    save: 'Saving your task',
  }
  const candidate =
    work.action === 'refine' || work.action === 'save'
      ? subject?.trim() || state.draft?.summary.trim() || state.statement.trim()
      : subject?.trim() || state.statement.trim() || state.draft?.summary.trim()
  return candidate || fallback[work.action]
}

export function describeMostImportantStatus(input: {
  state: DraftState
  busy: MIWorking | null
  runningSubject?: string
  error: string
  readyToDraft: boolean
  otherActive?: MIOtherDayActivity[]
}): MIInlineStatus | null {
  const { state, busy, runningSubject, error, readyToDraft, otherActive } = input
  if (busy) {
    return {
      tone: 'running',
      title: runningTitle(busy, state, runningSubject),
      detail: runningDetail(busy),
      actionLabel: 'Open',
      dismissible: false,
    }
  }
  if (error) {
    return {
      tone: 'error',
      title: state.draft?.summary.trim() || state.statement.trim() || 'Most important request',
      detail: error,
      actionLabel: state.step === 'choose' ? 'Open' : 'Continue draft',
      dismissible: state.step === 'choose' && state.suggestions.length === 0,
    }
  }
  if (state.step === 'review' && state.draft) {
    return {
      tone: 'ready',
      title: state.draft.summary.trim() || 'Untitled draft',
      detail: 'Draft ready to review',
      actionLabel: 'Continue draft',
      dismissible: false,
    }
  }
  if (state.step === 'interview') {
    return {
      tone: 'ready',
      title: state.statement.trim() || 'Most important draft',
      detail: state.question || (readyToDraft ? 'Ready to draft' : 'Interview in progress'),
      actionLabel: 'Continue draft',
      dismissible: false,
    }
  }
  if (state.step === 'write' && state.statement.trim()) {
    return {
      tone: 'ready',
      title: state.statement.trim(),
      detail: 'Draft in progress',
      actionLabel: 'Continue draft',
      dismissible: false,
    }
  }
  if (state.suggestions.length > 0) {
    const shown = Math.min(Math.max(state.visible, 1), state.suggestions.length)
    return {
      tone: 'ready',
      title: shown === 1 ? '1 suggestion ready' : `${shown} suggestions ready`,
      detail: `Recommended: ${state.suggestions[0].summary}`,
      actionLabel: 'View suggestions',
      dismissible: true,
    }
  }
  const elsewhere = otherActive?.[0]
  if (elsewhere) {
    return {
      tone: 'running',
      title: elsewhere.subject || 'Creating a most important',
      detail: `In progress on ${elsewhere.ymd}`,
      actionLabel: `Go to ${elsewhere.ymd}`,
      href: `/${elsewhere.ymd}`,
      dismissible: false,
    }
  }
  return null
}

const TAB_ID = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : 'tab'

/** Notify other same-origin tabs that a day's MI creation session changed. */
export function broadcastMostImportantChange(ymd: string, sender: string = TAB_ID): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME)
    channel.postMessage({ ymd, sender })
    channel.close()
  } catch {
    /* Cross-tab signaling is optional; server polling still converges. */
  }
}

export function subscribeMostImportantChanges(
  ymd: string,
  onChange: () => void,
  receiver: string = TAB_ID,
): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME)
    const listener = (event: MessageEvent<{ ymd?: string; sender?: string }>) => {
      if (event.data?.ymd !== ymd) return
      if (event.data?.sender && event.data.sender === receiver) return
      onChange()
    }
    channel.addEventListener('message', listener)
    return () => {
      channel.removeEventListener('message', listener)
      channel.close()
    }
  } catch {
    return () => {}
  }
}
