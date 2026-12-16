import './dayMostImportant.css'
import { Button, Drawer, Loader, Modal, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { MIAnswer, MIDraft, MIProgress, MISuggestions } from '#lib/mostImportant/types.ts'
import type { MIOtherDayActivity, MISessionView } from '../../../service/handler/day/mostImportantSession.ts'
import { frames } from '../chat/turnStream.ts'
import { mountEditor, type EditorHandle } from '../editor/wysiwyg/mod.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { MI_SERVICE_ACTIVITY_EVENT } from '../shell/serviceStatus.tsx'
import type { DayData } from './day.tsx'
import { MIActivity, MISuggestionSkeletons, type MIAction, type MIWorking } from './dayMostImportantProgress.tsx'
import { DictationInput } from './DictationInput.tsx'
import { stopDayMicrophone } from './entryDictation.ts'
import { EntryMicrophone } from './EntryMicrophone.tsx'
import {
  broadcastMostImportantChange,
  clearStoredDraft,
  describeMostImportantStatus,
  emptyDraft,
  reconcileServerSession,
  restoreStoredDraft,
  saveStoredDraft,
  subscribeMostImportantChanges,
  type DraftState,
  type StoredDraft,
} from './mostImportantSession.ts'
import { type DictationField, useEntryDictation } from './useEntryDictation.ts'

const STATE_SYNC_DEBOUNCE_MS = 400
const ATTACHED_POLL_MS = 1000
const REMOTE_DIALOG_POLL_MS = 3000

function DismissIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

function BodyEditor({
  body,
  disabled,
  handle,
  onChange,
}: {
  key?: number
  body: string
  disabled: boolean
  handle: { current: EditorHandle | null }
  onChange: (body: string) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const initial = useRef(body)
  const notify = useRef(onChange)
  notify.current = onChange
  useEffect(() => {
    if (!root.current) return
    const editor = mountEditor(
      root.current,
      {
        apiPath: '',
        content: initial.current,
        version: 0,
        local: true,
        hideFrontmatter: true,
        resolveImage: () => '',
      },
      { onStatus: () => {}, onConflict: () => {}, onChange: (content) => notify.current(content) },
    )
    root.current.setAttribute('aria-label', 'Task document')
    root.current.setAttribute('role', 'textbox')
    root.current.setAttribute('aria-multiline', 'true')
    handle.current = editor
    return () => {
      handle.current = null
      editor.destroy()
    }
  }, [handle])
  useEffect(() => {
    root.current?.setAttribute('contenteditable', String(!disabled))
  }, [disabled])
  return <div ref={root} className="sky-doc-body sky-wysiwyg sky-mi-document" />
}

export interface MostImportantSlot {
  action: ReactNode
  body: ReactNode
}

/** The date key owns its draft; day polling never replaces interview answers or editor nodes. */
export function DayMostImportant({
  day,
  onSaved,
  children,
}: {
  day: DayData
  onSaved: (view: DayData) => void
  children: (slot: MostImportantSlot) => ReactNode
}) {
  const ymd = day.day.ymd
  const mobile = useMediaQuery('(max-width: 900px)')
  const restored = useRef<StoredDraft | null>(null)
  if (restored.current === null) restored.current = restoreStoredDraft(ymd)
  const [opened, setOpened] = useState(false)
  const readOnly = day.record.summarized || Boolean(day.saved)
  const dictation = useEntryDictation(ymd, opened && !readOnly)
  const [state, setState] = useState<DraftState>(() => restored.current!.draft)
  const [busy, setBusy] = useState<MIWorking | null>(null)
  const [attachedJobId, setAttachedJobId] = useState<string | null>(null)
  const [runningSubject, setRunningSubject] = useState<string | undefined>(undefined)
  const [error, setError] = useState('')
  const [readyToDraft, setReadyToDraft] = useState(false)
  const [otherActive, setOtherActive] = useState<MIOtherDayActivity[]>([])
  const [editorVersion, setEditorVersion] = useState(0)
  const [deadlineOpen, setDeadlineOpen] = useState(false)
  const [refinementOpen, setRefinementOpen] = useState(Boolean(state.feedback))
  const editor = useRef<EditorHandle | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const deadline = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const pullSeq = useRef(0)
  const alive = useRef(true)
  const snapshot = useRef(state)
  const busyRef = useRef(busy)
  const attachedRef = useRef(attachedJobId)
  const errorRef = useRef(error)
  const readyToDraftRef = useRef(readyToDraft)
  const serverRevision = useRef<number | null>(restored.current!.revision)
  const localEditSeq = useRef(0)
  const needsSync = useRef(false)
  const syncTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved

  const setBusyState = useCallback((next: MIWorking | null) => {
    busyRef.current = next
    setBusy(next)
  }, [])

  const setAttachedState = useCallback((next: string | null) => {
    attachedRef.current = next
    setAttachedJobId(next)
  }, [])

  const setErrorState = useCallback((next: string) => {
    errorRef.current = next
    setError(next)
  }, [])

  const setReadyToDraftState = useCallback((next: boolean) => {
    readyToDraftRef.current = next
    setReadyToDraft(next)
  }, [])

  const noteServerRevision = useCallback(
    (revision: number) => {
      if (revision <= 0) return
      if (serverRevision.current !== null && revision <= serverRevision.current) return
      serverRevision.current = revision
      saveStoredDraft(ymd, snapshot.current, revision)
    },
    [ymd],
  )

  const flushStateSync = useCallback(
    async (draftToSync: DraftState, options: { keepalive?: boolean; cancelSuggest?: boolean } = {}): Promise<void> => {
      clearTimeout(syncTimer.current)
      syncTimer.current = undefined
      needsSync.current = false
      try {
        const response = await fetch(`/day/${ymd}/mi/state`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            draft: draftToSync,
            ...(serverRevision.current !== null ? { baseRevision: serverRevision.current } : {}),
            ...(options.cancelSuggest ? { cancelSuggest: true } : {}),
          }),
          keepalive: options.keepalive,
        })
        if (!response.ok || !alive.current) return
        const updated = (await response.json()) as MISessionView
        noteServerRevision(updated.revision)
        broadcastMostImportantChange(ymd)
      } catch {
        /* Local session storage still holds the draft until the service answers. */
      }
    },
    [noteServerRevision, ymd],
  )

  const scheduleSync = useCallback(
    (nextDraft: DraftState) => {
      needsSync.current = true
      clearTimeout(syncTimer.current)
      if (busyRef.current) return
      syncTimer.current = setTimeout(() => {
        void flushStateSync(snapshot.current)
      }, STATE_SYNC_DEBOUNCE_MS)
      // Keep the parameter referenced so callers pass the latest draft explicitly when flushing.
      void nextDraft
    },
    [flushStateSync],
  )

  const updateLocal = (updater: (current: DraftState) => DraftState) => {
    localEditSeq.current += 1
    const next = updater(snapshot.current)
    snapshot.current = next
    setState(next)
    scheduleSync(next)
  }
  const change = (patch: Partial<DraftState>) => updateLocal((current) => ({ ...current, ...patch }))
  const applyRemoteState = (updater: (current: DraftState) => DraftState) => {
    localEditSeq.current += 1
    const next = updater(snapshot.current)
    snapshot.current = next
    setState(next)
  }

  const refreshDayAfterBackgroundSave = useCallback(async () => {
    try {
      const response = await fetch(`/day/${ymd}`, { cache: 'no-store' })
      if (!response.ok || !alive.current) return
      const view = (await response.json()) as DayData
      if (alive.current) onSavedRef.current(view)
    } catch {
      /* Day polling or notebook change notifications will still pick up the saved file. */
    }
  }, [ymd])

  const refreshRevision = useCallback(
    async (expectedSequence: number) => {
      const pullAtStart = pullSeq.current
      try {
        const response = await fetch(`/day/${ymd}/mi/session`, { cache: 'no-store' })
        if (!response.ok || !alive.current) return
        const remote = (await response.json()) as MISessionView
        if (
          !alive.current ||
          sequence.current !== expectedSequence ||
          pullSeq.current !== pullAtStart ||
          remote.running !== null
        ) {
          return
        }
        noteServerRevision(remote.revision)
      } catch {
        /* Revision will catch up on the next sync. */
      }
    },
    [noteServerRevision, ymd],
  )

  const pullSession = useCallback(async (): Promise<MISessionView | null> => {
    if (readOnly) return null
    const pullId = ++pullSeq.current
    const editSeqAtStart = localEditSeq.current
    const sequenceAtStart = sequence.current
    try {
      const response = await fetch(`/day/${ymd}/mi/session`, { cache: 'no-store' })
      if (!response.ok || !alive.current) return null
      const remote = (await response.json()) as MISessionView
      if (!alive.current) return null
      if (pullSeq.current !== pullId) return remote
      setOtherActive(remote.otherActive ?? [])
      if (localEditSeq.current !== editSeqAtStart || sequence.current !== sequenceAtStart) return remote
      const outcome = reconcileServerSession(
        {
          draft: snapshot.current,
          revision: serverRevision.current,
          busy: busyRef.current,
          attachedJobId: attachedRef.current,
          error: errorRef.current,
          readyToDraft: readyToDraftRef.current,
        },
        remote,
        performance.now(),
      )
      if (outcome.kind === 'keep') {
        if (outcome.revision !== null) noteServerRevision(outcome.revision)
        return remote
      }
      if (outcome.kind === 'saved' || outcome.kind === 'cleared') {
        clearTimeout(syncTimer.current)
        syncTimer.current = undefined
        needsSync.current = false
        serverRevision.current = outcome.revision
        const fresh = emptyDraft()
        snapshot.current = fresh
        setState(fresh)
        setBusyState(null)
        setAttachedState(null)
        setRunningSubject(undefined)
        setErrorState('')
        setReadyToDraftState(false)
        setDeadlineOpen(false)
        setRefinementOpen(false)
        clearStoredDraft(ymd)
        setOpened(false)
        if (outcome.kind === 'saved') {
          void refreshDayAfterBackgroundSave()
        }
        return remote
      }
      serverRevision.current = outcome.revision
      snapshot.current = outcome.draft
      setState(outcome.draft)
      setBusyState(outcome.busy)
      setAttachedState(outcome.attachedJobId)
      setRunningSubject(outcome.runningSubject)
      setErrorState(outcome.error)
      setReadyToDraftState(outcome.readyToDraft)
      if (outcome.bodyChanged) setEditorVersion((version) => version + 1)
      return remote
    } catch {
      return null
    }
  }, [
    noteServerRevision,
    readOnly,
    refreshDayAfterBackgroundSave,
    setAttachedState,
    setBusyState,
    setErrorState,
    setReadyToDraftState,
    ymd,
  ])

  const textField = (
    key: 'statement' | 'answer' | 'direction' | 'feedback',
    name: string,
    limit: number,
  ): DictationField => ({
    name,
    limit,
    text: state[key],
    setText: (text) => change({ [key]: text }),
  })
  const task = textField('statement', 'most important task', 12000)
  const reply = textField('answer', 'answer', 16000)
  const direction = textField('direction', 'suggestion direction', 12000)
  const feedback = textField('feedback', 'refinement', 12000)
  const summary: DictationField = {
    name: 'task title',
    limit: 2000,
    text: state.draft?.summary ?? '',
    setText: (text) =>
      updateLocal((current) =>
        current.draft ? { ...current, draft: { ...current.draft, summary: text.replace(/[\r\n]+/g, ' ') } } : current,
      ),
  }
  const locked = Boolean(busy) || readOnly || dictation.active
  const stepTitle = {
    choose: 'Choose a task',
    write: 'Write your own',
    interview: 'Interview',
    review: summary.text.trim() || 'Review draft',
  }[state.step]
  useDialogTitle(
    opened ? `sky · ${ymd} · Most important · ${dictation.active ? `Dictating ${dictation.field}` : stepTitle}` : null,
  )
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [state.step, editorVersion])
  useEffect(() => {
    if (deadlineOpen) deadline.current?.focus()
  }, [deadlineOpen])
  useEffect(() => {
    saveStoredDraft(ymd, state, serverRevision.current)
  }, [state, ymd])
  useEffect(() => {
    alive.current = true
    void pullSession()
    const onWake = () => {
      if (document.visibilityState === 'visible') void pullSession()
    }
    const onPageHide = () => {
      if (needsSync.current && !busyRef.current) void flushStateSync(snapshot.current, { keepalive: true })
    }
    const onServiceActivity = () => {
      if (document.visibilityState === 'visible') void pullSession()
    }
    const unsubscribe = subscribeMostImportantChanges(ymd, () => {
      void pullSession()
    })
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener(MI_SERVICE_ACTIVITY_EVENT, onServiceActivity)
    return () => {
      alive.current = false
      sequence.current += 1
      clearTimeout(syncTimer.current)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener(MI_SERVICE_ACTIVITY_EVENT, onServiceActivity)
      unsubscribe()
    }
  }, [flushStateSync, pullSession, ymd])
  useEffect(() => {
    if (readOnly) return
    if (!attachedJobId && otherActive.length === 0) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const delay = attachedJobId ? ATTACHED_POLL_MS : REMOTE_DIALOG_POLL_MS
    const step = async () => {
      if (cancelled) return
      if (document.visibilityState === 'visible') await pullSession()
      if (!cancelled) timer = setTimeout(() => void step(), delay)
    }
    timer = setTimeout(() => void step(), delay)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [attachedJobId, otherActive.length, pullSession, readOnly])

  async function request<T>(action: string, data: unknown, current: () => boolean): Promise<T> {
    const response = await fetch(`/day/${ymd}/mi/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(data),
    })
    if (!response.ok || !response.headers.get('Content-Type')?.includes('text/event-stream')) {
      const result = (await response.json()) as T & { error?: string }
      if (!response.ok) throw new Error(result.error || 'Sky could not finish that step. Your draft is still here.')
      return result
    }
    for await (const frame of frames(response, 35_000)) {
      if (frame.event === 'started') broadcastMostImportantChange(ymd)
      if (frame.event === 'error') throw new Error(String(frame.data.error))
      if (frame.event === 'result') return frame.data as T
      if (frame.event === 'progress' && current()) {
        const progress = frame.data as unknown as MIProgress
        const working = busyRef.current
        if (working) setBusyState({ ...working, progress: { ...working.progress, ...progress } })
      }
    }
    throw new Error('The connection ended before Sky finished. Your work is kept here; try again.')
  }
  async function run(kind: MIAction, action: (current: () => boolean) => Promise<void>, subject?: string) {
    const id = ++sequence.current
    localEditSeq.current += 1
    clearTimeout(syncTimer.current)
    syncTimer.current = undefined
    needsSync.current = false
    setAttachedState(null)
    setRunningSubject(subject)
    setReadyToDraftState(false)
    setBusyState({ action: kind, started: performance.now(), progress: null })
    setErrorState('')
    try {
      await action(() => sequence.current === id)
    } catch (failure) {
      if (sequence.current === id) setErrorState(failure instanceof Error ? failure.message : 'Try again.')
    } finally {
      if (sequence.current === id) {
        localEditSeq.current += 1
        setBusyState(null)
        setRunningSubject(undefined)
        broadcastMostImportantChange(ymd)
      }
    }
  }
  function suggest(more = false) {
    const currentDraftState = snapshot.current
    if (more && currentDraftState.visible < currentDraftState.suggestions.length) {
      change({ visible: currentDraftState.suggestions.length })
      return
    }
    void run('suggest', async (current) => {
      const expectedSequence = sequence.current
      const previous = currentDraftState.suggestions
      const result = await request<MISuggestions>(
        'suggest',
        { previous, feedback: currentDraftState.direction, append: more },
        current,
      )
      if (!current()) return
      const combined = more ? [...previous, ...result.suggestions] : result.suggestions
      applyRemoteState((draft) => ({
        ...draft,
        suggestions: combined,
        visible: more ? combined.length : 3,
        context: result.contextSummary,
      }))
      if (more && !result.suggestions.length)
        setErrorState('No different suggestions yet. Add some direction or write your own.')
      void refreshRevision(expectedSequence)
    })
  }
  function own() {
    sequence.current += 1
    setAttachedState(null)
    setRunningSubject(undefined)
    setBusyState(null)
    setErrorState('')
    setReadyToDraftState(false)
    const next: DraftState = { ...snapshot.current, step: 'write' }
    localEditSeq.current += 1
    snapshot.current = next
    setState(next)
    void flushStateSync(next, { cancelSuggest: true })
  }
  async function advance(statement: string, answers: MIAnswer[], finish = false) {
    localEditSeq.current += 1
    const next: DraftState = { ...snapshot.current, step: 'interview', statement, answers, answer: '', question: null }
    snapshot.current = next
    setState(next)
    await run(
      finish ? 'draft' : 'question',
      async (current) => {
        const expectedSequence = sequence.current
        const input = { statement, answers }
        const result = finish
          ? { question: null }
          : await request<{ question: string | null }>('question', { ...input, autoDraft: true }, current)
        if (!current()) return
        if (result.question) {
          applyRemoteState((draft) => ({ ...draft, question: result.question }))
          void refreshRevision(expectedSequence)
          return
        }
        setBusyState({ action: 'draft', started: performance.now(), progress: null })
        const written = await request<{ draft: MIDraft }>('draft', input, current)
        if (!current()) return
        applyRemoteState((draft) => ({ ...draft, step: 'review', draft: written.draft, feedback: '' }))
        setEditorVersion((version) => version + 1)
        void refreshRevision(expectedSequence)
      },
      statement,
    )
  }
  function answer(finish = false) {
    const current = snapshot.current
    const answers =
      current.question && current.answer.trim()
        ? [...current.answers, { question: current.question, answer: current.answer.trim() }]
        : current.answers
    void advance(current.statement, answers, finish)
  }
  function currentDraft(): MIDraft {
    const draft = snapshot.current.draft!
    return { ...draft, body: editor.current?.content() ?? draft.body }
  }
  function refine() {
    const previous = currentDraft()
    const currentDraftState = snapshot.current
    applyRemoteState((draft) => ({ ...draft, draft: previous }))
    void run(
      'refine',
      async (current) => {
        const expectedSequence = sequence.current
        const result = await request<{ draft: MIDraft }>(
          'draft',
          {
            statement: currentDraftState.statement,
            answers: currentDraftState.answers,
            previous,
            feedback: currentDraftState.feedback,
          },
          current,
        )
        if (!current()) return
        applyRemoteState((draft) => ({ ...draft, draft: result.draft, feedback: '', saveRequest: undefined }))
        setEditorVersion((version) => version + 1)
        setRefinementOpen(false)
        void refreshRevision(expectedSequence)
      },
      previous.summary,
    )
  }
  function save() {
    const draft = currentDraft()
    const payload = JSON.stringify(draft)
    const requestId =
      snapshot.current.saveRequest?.payload === payload ? snapshot.current.saveRequest.id : crypto.randomUUID()
    applyRemoteState((current) => ({ ...current, draft, saveRequest: { id: requestId, payload } }))
    void run(
      'save',
      async (current) => {
        const result = await request<{ view: DayData }>('save', { draft, requestId }, current)
        if (!current()) return
        localEditSeq.current += 1
        const fresh = emptyDraft()
        snapshot.current = fresh
        setState(fresh)
        setReadyToDraftState(false)
        setDeadlineOpen(false)
        setRefinementOpen(false)
        setOpened(false)
        clearStoredDraft(ymd)
        serverRevision.current = null
        onSaved(result.view)
      },
      draft.summary,
    )
  }
  async function discard() {
    const discardSeq = ++sequence.current
    clearTimeout(syncTimer.current)
    syncTimer.current = undefined
    needsSync.current = false
    const fresh = emptyDraft()
    localEditSeq.current += 1
    snapshot.current = fresh
    setState(fresh)
    setBusyState(null)
    setAttachedState(null)
    setRunningSubject(undefined)
    setReadyToDraftState(false)
    setDeadlineOpen(false)
    setRefinementOpen(false)
    setErrorState('')
    setOpened(false)
    clearStoredDraft(ymd)
    try {
      const response = await fetch(`/day/${ymd}/mi/discard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (response.ok && alive.current && sequence.current === discardSeq) {
        const updated = (await response.json()) as MISessionView
        serverRevision.current = updated.revision > 0 ? updated.revision : null
      }
    } catch {
      /* The local draft is already cleared. */
    }
    broadcastMostImportantChange(ymd)
  }
  function open() {
    stopDayMicrophone()
    setOpened(true)
    const current = snapshot.current
    if (current.step === 'interview' && !current.question && readyToDraftRef.current && !busyRef.current) {
      void advance(current.statement, current.answers, true)
      return
    }
    if (
      current.step === 'choose' &&
      !current.suggestions.length &&
      !current.context &&
      !busyRef.current &&
      !errorRef.current
    )
      suggest()
  }
  function close() {
    dictation.keepText()
    const current = snapshot.current
    const withEditor =
      current.step === 'review' && current.draft && editor.current
        ? { ...current, draft: { ...current.draft, body: editor.current.content() } }
        : current
    const next =
      withEditor.step === 'write' && !withEditor.statement.trim() && !busyRef.current
        ? { ...withEditor, step: 'choose' as const }
        : withEditor
    if (next !== current) {
      localEditSeq.current += 1
      snapshot.current = next
      setState(next)
      needsSync.current = true
    }
    if (needsSync.current && !busyRef.current) void flushStateSync(next, { keepalive: true })
    setOpened(false)
  }
  const quickField = {
    choose: task,
    write: task,
    interview: state.question ? reply : null,
    review: state.draft && (refinementOpen ? feedback : summary),
  }[state.step]
  const hasTask = day.record.mostImportant.length > 0
  const status = describeMostImportantStatus({
    state,
    busy,
    runningSubject,
    error,
    readyToDraft,
    otherActive,
  })
  const launch = (
    <div className="sky-entry-launch sky-mi-launch">
      <Button
        variant="secondary"
        className={hasTask ? 'sky-mi-add-another' : 'sky-plan-add sky-mi-invitation'}
        leftSection={!hasTask && <span aria-hidden="true">＋</span>}
        onClick={open}
      >
        {hasTask ? 'Add another' : "What's most important?"}
      </Button>
      {!opened && quickField && (
        <EntryMicrophone
          subject={quickField.name}
          phase="idle"
          hasText={!!quickField.text.trim()}
          disabled={quickField.text.length >= quickField.limit || (Boolean(busy) && busy?.action !== 'suggest')}
          onClick={() => {
            if (state.step === 'choose') own()
            setOpened(true)
            dictation.toggle(quickField)
          }}
        />
      )}
    </div>
  )
  const inProgress = status && (
    <div
      className="sky-mi-in-progress"
      data-tone={status.tone}
      data-has-task={hasTask ? '' : undefined}
      role={status.tone === 'error' ? 'alert' : 'status'}
    >
      <span className="sky-mi-in-progress-mark" aria-hidden="true">
        {status.tone === 'running' ? <Loader size={16} /> : <span className="sky-mi-in-progress-dot" />}
      </span>
      <div className="sky-mi-in-progress-copy">
        <strong>{status.title}</strong>
        <span>{status.detail}</span>
      </div>
      <div className="sky-mi-in-progress-actions">
        {status.href ? (
          <Button
            component="a"
            href={status.href}
            variant="primary-quiet"
            size="compact-sm"
            className="sky-mi-in-progress-open"
          >
            {status.actionLabel}
          </Button>
        ) : (
          <Button variant="primary-quiet" size="compact-sm" className="sky-mi-in-progress-open" onClick={open}>
            {status.actionLabel}
          </Button>
        )}
        {!status.href && !opened && !busy && quickField && status.tone !== 'error' && state.step !== 'choose' && (
          <EntryMicrophone
            subject={quickField.name}
            phase="idle"
            hasText={!!quickField.text.trim()}
            disabled={quickField.text.length >= quickField.limit}
            onClick={() => {
              setOpened(true)
              dictation.toggle(quickField)
            }}
          />
        )}
        {status.dismissible && (
          <button
            type="button"
            className="sky-x sky-mi-dismiss"
            aria-label={state.suggestions.length > 0 ? 'Dismiss suggestions' : 'Dismiss'}
            title="Dismiss"
            onClick={() => void discard()}
          >
            <DismissIcon />
          </button>
        )}
      </div>
    </div>
  )
  const slot: MostImportantSlot = readOnly
    ? { action: null, body: null }
    : status?.href
      ? {
          action: hasTask ? launch : null,
          body: hasTask ? (
            inProgress
          ) : (
            <>
              {inProgress}
              {launch}
            </>
          ),
        }
      : status
        ? { action: null, body: inProgress }
        : { action: hasTask ? launch : null, body: hasTask ? null : launch }

  const body = (
    <div className="sky-mi-composer">
      <div ref={scroll} className="sky-mi-scroll">
        <p className="sky-mi-date">{day.day.dateLabel}</p>
        {busy && <MIActivity work={busy} />}
        {state.step === 'choose' && (
          <>
            {!busy && <p className="sky-mi-intro">What matters most today?</p>}
            {busy && !state.suggestions.length && <MISuggestionSkeletons />}
            <div className="sky-mi-suggestions" aria-busy={Boolean(busy)}>
              {state.suggestions.slice(0, state.visible).map((item, index) => (
                <button
                  key={item.summary}
                  type="button"
                  className={`sky-mi-suggestion${index === 0 ? ' sky-mi-recommended' : ''}`}
                  title={`${item.summary}\n${item.reason}`}
                  disabled={locked}
                  onClick={() => void advance(item.summary, [])}
                >
                  <span className="sky-mi-option-number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span className="sky-mi-suggestion-copy">
                    {index === 0 && <span className="sky-mi-recommendation">Sky recommends</span>}
                    <strong>{item.summary}</strong>
                    <span className="sky-mi-reason">{item.reason}</span>
                  </span>
                  <span className="sky-mi-option-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
              ))}
            </div>
            {!busy && !state.suggestions.length && (
              <p className="sky-mi-context">Start with something you want to accomplish. Sky will help develop it.</p>
            )}
            {state.context && (
              <details className="sky-mi-background">
                <summary>What informed these choices</summary>
                <p className="sky-mi-context">{state.context}</p>
              </details>
            )}
            <details
              className="sky-mi-direction"
              onToggle={(event) => {
                if (!event.currentTarget.open && dictation.field === direction.name) dictation.keepText()
              }}
            >
              <summary>Give Sky some direction</summary>
              <DictationInput
                dictation={dictation}
                field={direction}
                label="Direction for suggestions"
                minRows={2}
                disabled={Boolean(busy) || readOnly}
                placeholder="What should Sky focus on?"
              />
              <Button
                disabled={locked || !direction.text.trim() || direction.text.length > direction.limit}
                onClick={() => suggest()}
              >
                Rethink suggestions
              </Button>
            </details>
          </>
        )}
        {state.step === 'write' && (
          <form
            id="sky-mi-own-task"
            onSubmit={(event) => {
              event.preventDefault()
              if (!locked && task.text.trim() && task.text.length <= task.limit) void advance(task.text.trim(), [])
            }}
          >
            <DictationInput
              dictation={dictation}
              field={task}
              label="Your most important task"
              autoFocus
              minRows={3}
              placeholder="What do you want to accomplish?"
              disabled={Boolean(busy) || readOnly}
            />
          </form>
        )}
        {state.step === 'interview' && (
          <>
            <div className="sky-mi-task-context">
              <span>Working on</span>
              <p>{state.statement}</p>
            </div>
            {state.question && (
              <section className="sky-mi-question">
                <span className="sky-mi-question-number">Question {state.answers.length + 1}</span>
                <h2 id="sky-mi-question">{state.question}</h2>
                <DictationInput
                  dictation={dictation}
                  field={reply}
                  aria-label="Answer Sky"
                  aria-describedby="sky-mi-question"
                  placeholder="Your answer…"
                  autoFocus
                  minRows={3}
                  disabled={Boolean(busy) || readOnly}
                />
              </section>
            )}
            {state.answers.length > 0 && (
              <details className="sky-mi-answers">
                <summary>Your answers</summary>
                {state.answers.map((item, index) => (
                  <div key={index}>
                    <strong>{item.question}</strong>
                    <p>{item.answer}</p>
                  </div>
                ))}
              </details>
            )}
          </>
        )}
        {state.step === 'review' && state.draft && (
          <div className="sky-mi-review">
            <DictationInput
              dictation={dictation}
              field={summary}
              aria-label="Most important"
              className="sky-mi-title"
              variant="unstyled"
              minRows={1}
              disabled={Boolean(busy) || readOnly}
            />
            {(state.draft.dueBy || deadlineOpen) && (
              <TextInput
                ref={deadline}
                label="Due by (optional)"
                onFocus={() => setDeadlineOpen(true)}
                value={state.draft.dueBy}
                maxLength={160}
                disabled={Boolean(busy) || readOnly}
                onChange={(event) => change({ draft: { ...state.draft!, dueBy: event.currentTarget.value } })}
              />
            )}
            <BodyEditor
              key={editorVersion}
              body={state.draft.body}
              disabled={Boolean(busy) || readOnly}
              handle={editor}
              onChange={(content) =>
                updateLocal((current) => ({ ...current, draft: { ...current.draft!, body: content } }))
              }
            />
            <div className="sky-mi-refinement">
              <div className="sky-mi-review-tools">
                <Button
                  variant="secondary"
                  aria-expanded={refinementOpen}
                  aria-controls="sky-mi-refine-fields"
                  disabled={locked}
                  onClick={() => setRefinementOpen((value) => !value)}
                >
                  Refine with Sky
                </Button>
                {!state.draft.dueBy && !deadlineOpen && (
                  <Button
                    variant="secondary"
                    disabled={Boolean(busy) || readOnly}
                    onClick={() => setDeadlineOpen(true)}
                  >
                    Add a deadline
                  </Button>
                )}
              </div>
              {refinementOpen && (
                <div id="sky-mi-refine-fields" className="sky-mi-refine-fields">
                  <DictationInput
                    dictation={dictation}
                    field={feedback}
                    aria-label="Refine with Sky"
                    placeholder="What should change?"
                    autoFocus
                    minRows={2}
                    disabled={Boolean(busy) || readOnly}
                  />
                  <Button
                    variant="secondary"
                    loading={busy?.action === 'refine'}
                    disabled={
                      locked ||
                      !feedback.text.trim() ||
                      feedback.text.length > feedback.limit ||
                      summary.text.length > summary.limit
                    }
                    onClick={refine}
                  >
                    Refine draft
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
        {error && (
          <div role="alert" className="sky-mi-error">
            {error}
            <p>
              Your work is kept here. Try again, or check <a href="/settings/ai/models">AI settings</a> if Sky is
              unavailable.
            </p>
          </div>
        )}
        {readOnly && (
          <p role="alert" className="sky-mi-error">
            This day has a saved summary. Remove its summary to save this draft. Your draft is kept here.
          </p>
        )}
      </div>
      <footer className="sky-dialog-footer sky-mi-footer">
        {state.step !== 'choose' && state.step !== 'write' && (
          <Button
            className="sky-mi-discard"
            variant="secondary"
            disabled={Boolean(busy)}
            onClick={() => void discard()}
          >
            Discard draft
          </Button>
        )}
        <div className="sky-mi-actions">
          {state.step === 'choose' && (
            <>
              {state.suggestions.length > 0 && (
                <Button
                  disabled={locked || state.suggestions.length >= 100 || direction.text.length > direction.limit}
                  loading={busy?.action === 'suggest'}
                  onClick={() => suggest(true)}
                >
                  More suggestions
                </Button>
              )}
              {!busy && !state.suggestions.length && (
                <Button disabled={locked || direction.text.length > direction.limit} onClick={() => suggest()}>
                  Try suggestions again
                </Button>
              )}
              <Button variant="primary" disabled={readOnly || dictation.active} onClick={own}>
                Write your own
              </Button>
            </>
          )}
          {state.step === 'write' && (
            <>
              <Button disabled={Boolean(busy) || dictation.active} onClick={() => change({ step: 'choose' })}>
                Back
              </Button>
              <Button
                type="submit"
                form="sky-mi-own-task"
                variant="primary"
                disabled={locked || !task.text.trim() || task.text.length > task.limit}
                loading={Boolean(busy)}
              >
                Continue
              </Button>
            </>
          )}
          {state.step === 'interview' && (
            <>
              <Button disabled={locked || reply.text.length > reply.limit} onClick={() => answer(true)}>
                Draft now
              </Button>
              <Button
                variant="primary"
                loading={Boolean(busy)}
                disabled={locked || reply.text.length > reply.limit || Boolean(state.question && !state.answer.trim())}
                onClick={() => answer()}
              >
                Continue
              </Button>
            </>
          )}
          {state.step === 'review' && state.draft && (
            <>
              <Button disabled={Boolean(busy)} onClick={close}>
                Keep for later
              </Button>
              <Button
                variant="primary"
                loading={busy?.action === 'save'}
                disabled={
                  locked || !summary.text.trim() || summary.text.length > summary.limit || !state.draft.body.trim()
                }
                onClick={save}
              >
                Add to day
              </Button>
            </>
          )}
        </div>
      </footer>
    </div>
  )
  return (
    <>
      {children(slot)}
      {mobile ? (
        <Drawer
          opened={opened}
          onClose={close}
          title="Most important"
          closeButtonProps={{ 'aria-label': 'Close' }}
          position="bottom"
          size="92%"
          className="sky-mi-sheet"
          padding={0}
          classNames={{ content: 'sky-mi-dialog', body: 'sky-mi-dialog-body' }}
        >
          {body}
        </Drawer>
      ) : (
        <Modal
          opened={opened}
          onClose={close}
          title="Most important"
          closeButtonProps={{ 'aria-label': 'Close' }}
          centered
          size={680}
          className="sky-mi-modal"
          padding={0}
          classNames={{ content: 'sky-mi-dialog', body: 'sky-mi-dialog-body' }}
        >
          {body}
        </Modal>
      )}
    </>
  )
}
