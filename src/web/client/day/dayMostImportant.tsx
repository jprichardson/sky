import './dayMostImportant.css'
import { Button, Drawer, Modal, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { MIAnswer, MIDraft, MIProgress, MISuggestion, MISuggestions } from '#lib/mostImportant/types.ts'
import { frames } from '../chat/turnStream.ts'
import { mountEditor, type EditorHandle } from '../editor/wysiwyg/mod.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import type { DayData } from './day.tsx'
import { MIActivity, MISuggestionSkeletons, type MIAction, type MIWorking } from './dayMostImportantProgress.tsx'
import { DictationInput } from './DictationInput.tsx'
import { stopDayMicrophone } from './entryDictation.ts'
import { EntryMicrophone } from './EntryMicrophone.tsx'
import { holdMostImportantActivity } from './mostImportantActivity.ts'
import { type DictationField, useEntryDictation } from './useEntryDictation.ts'

interface DraftState {
  step: 'choose' | 'write' | 'interview' | 'review'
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

const empty = (): DraftState => ({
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
const storageKey = (day: string) => `sky-mi-draft:${day}`
function restore(day: string): DraftState {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey(day)) ?? 'null') as DraftState | null
    if (saved && ['choose', 'write', 'interview', 'review'].includes(saved.step) && Array.isArray(saved.answers))
      return { ...empty(), ...saved }
  } catch {
    /* A new or unavailable browser store starts with an empty draft. */
  }
  return empty()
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

/** The date key owns its draft; day polling never replaces interview answers or editor nodes. */
export function DayMostImportant({
  day,
  onSaved,
  children,
}: {
  day: DayData
  onSaved: (view: DayData) => void
  children: (entry: ReactNode) => ReactNode
}) {
  const ymd = day.day.ymd
  const mobile = useMediaQuery('(max-width: 900px)')
  const [opened, setOpened] = useState(false)
  const readOnly = day.record.summarized || Boolean(day.saved)
  const dictation = useEntryDictation(ymd, opened && !readOnly)
  const [state, setState] = useState(() => restore(ymd))
  const [busy, setBusy] = useState<MIWorking | null>(null)
  const [error, setError] = useState('')
  const [editorVersion, setEditorVersion] = useState(0)
  const [deadlineOpen, setDeadlineOpen] = useState(false)
  const [refinementOpen, setRefinementOpen] = useState(Boolean(state.feedback))
  const editor = useRef<EditorHandle | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const deadline = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const snapshot = useRef(state)
  snapshot.current = state
  const change = (patch: Partial<DraftState>) => setState((current) => ({ ...current, ...patch }))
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
      setState((current) =>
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
    if (!opened) return
    return holdMostImportantActivity(ymd)
  }, [opened, ymd])
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey(ymd), JSON.stringify(state))
    } catch {
      /* The open draft remains usable. */
    }
  }, [state, ymd])
  useEffect(
    () => () => {
      sequence.current += 1
    },
    [],
  )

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
      if (frame.event === 'error') throw new Error(String(frame.data.error))
      if (frame.event === 'result') return frame.data as T
      if (frame.event === 'progress' && current()) {
        const progress = frame.data as unknown as MIProgress
        setBusy((working) => (working ? { ...working, progress: { ...working.progress, ...progress } } : null))
      }
    }
    throw new Error('The connection ended before Sky finished. Your work is kept here; try again.')
  }
  async function run(kind: MIAction, action: (current: () => boolean) => Promise<void>) {
    const id = ++sequence.current
    setBusy({ action: kind, started: performance.now(), progress: null })
    setError('')
    try {
      await action(() => sequence.current === id)
    } catch (failure) {
      if (sequence.current === id) setError(failure instanceof Error ? failure.message : 'Try again.')
    } finally {
      if (sequence.current === id) setBusy(null)
    }
  }
  function suggest(more = false) {
    if (more && state.visible < state.suggestions.length) {
      change({ visible: state.suggestions.length })
      return
    }
    void run('suggest', async (current) => {
      const previous = state.suggestions
      const result = await request<MISuggestions>('suggest', { previous, feedback: state.direction }, current)
      if (!current()) return
      const combined = more ? [...previous, ...result.suggestions] : result.suggestions
      change({ suggestions: combined, visible: more ? combined.length : 3, context: result.contextSummary })
      if (more && !result.suggestions.length)
        setError('No different suggestions yet. Add some direction or write your own.')
    })
  }
  function own() {
    sequence.current += 1
    setBusy(null)
    setError('')
    change({ step: 'write' })
  }
  async function advance(statement: string, answers: MIAnswer[], finish = false) {
    change({ step: 'interview', statement, answers, answer: '', question: null })
    await run(finish ? 'draft' : 'question', async (current) => {
      const input = { statement, answers }
      const result = finish
        ? { question: null }
        : await request<{ question: string | null }>('question', input, current)
      if (!current()) return
      if (result.question) {
        change({ question: result.question })
        return
      }
      setBusy({ action: 'draft', started: performance.now(), progress: null })
      const written = await request<{ draft: MIDraft }>('draft', input, current)
      if (!current()) return
      change({ step: 'review', draft: written.draft, feedback: '' })
      setEditorVersion((version) => version + 1)
    })
  }
  function answer(finish = false) {
    const answers =
      state.question && state.answer.trim()
        ? [...state.answers, { question: state.question, answer: state.answer.trim() }]
        : state.answers
    void advance(state.statement, answers, finish)
  }
  function currentDraft(): MIDraft {
    const draft = snapshot.current.draft!
    return { ...draft, body: editor.current?.content() ?? draft.body }
  }
  function refine() {
    const previous = currentDraft()
    change({ draft: previous })
    void run('refine', async (current) => {
      const result = await request<{ draft: MIDraft }>(
        'draft',
        {
          statement: state.statement,
          answers: state.answers,
          previous,
          feedback: state.feedback,
        },
        current,
      )
      if (!current()) return
      change({ draft: result.draft, feedback: '', saveRequest: undefined })
      setEditorVersion((version) => version + 1)
      setRefinementOpen(false)
    })
  }
  function save() {
    const draft = currentDraft()
    const payload = JSON.stringify(draft)
    const requestId = state.saveRequest?.payload === payload ? state.saveRequest.id : crypto.randomUUID()
    change({ draft, saveRequest: { id: requestId, payload } })
    void run('save', async (current) => {
      const result = await request<{ view: DayData }>('save', { draft, requestId }, current)
      if (!current()) return
      setState(empty())
      setDeadlineOpen(false)
      setRefinementOpen(false)
      setOpened(false)
      onSaved(result.view)
    })
  }
  function open() {
    stopDayMicrophone()
    setOpened(true)
    if (state.step === 'choose' && !state.suggestions.length && !state.context && !busy) suggest()
  }
  function close() {
    dictation.keepText()
    setOpened(false)
  }
  const quickField = {
    choose: task,
    write: task,
    interview: state.question ? reply : null,
    review: state.draft && (refinementOpen ? feedback : summary),
  }[state.step]
  const hasTask = day.record.mostImportant.length > 0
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
                setState((current) => ({ ...current, draft: { ...current.draft!, body: content } }))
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
            onClick={() => {
              setState(empty())
              setDeadlineOpen(false)
              setRefinementOpen(false)
              setError('')
              setOpened(false)
            }}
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
      {children(
        !readOnly && (
          <div className="sky-entry-launch sky-mi-launch">
            <Button
              variant="secondary"
              className={hasTask ? 'sky-mi-add-another' : 'sky-plan-add sky-mi-invitation'}
              leftSection={!hasTask && <span aria-hidden="true">＋</span>}
              onClick={open}
            >
              {state.step !== 'choose' ? 'Continue draft' : hasTask ? 'Add another' : "What's most important?"}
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
        ),
      )}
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
