import { Button, Select, Textarea } from '@mantine/core'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { addressLabel } from '#lib/messaging/email.ts'
import {
  currentDraftVersion,
  supportsReviewedSend,
  type WritingDraft,
  type WritingDraftView,
} from '#lib/writingVoice/draftTypes.ts'
import { MAX_WRITING_CHARS } from '#lib/writingVoice/types.ts'
import { MarkdownField } from '../editor/markdownEditor.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { BeeperReceipt } from './BeeperReceipt.tsx'
import { DraftHeading } from './DraftHeading.tsx'
import { writerLabel } from './writerLabel.ts'
import { writingDraftDiffHtml } from './writingDraftDiff.ts'
import { WritingVoiceQuestions } from './writingVoice.tsx'
import './writingDraft.css'

type Edit = { revision: number; text: string; explanation: string }
const editKey = (draftId: string) => `sky-writing-edit:${draftId}`

function savedEdit(key: string): Edit | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Edit | null
    return value &&
      Number.isSafeInteger(value.revision) &&
      typeof value.text === 'string' &&
      typeof value.explanation === 'string'
      ? value
      : null
  } catch {
    return null
  }
}

const icons = {
  edit: 'm15 5 4 4 M4 20l4.5-1L21 6.5a1.5 1.5 0 0 0 0-2L19.5 3a1.5 1.5 0 0 0-2 0L5 15.5Z',
  discuss: 'M21 12a9 9 0 0 1-9 9 10 10 0 0 1-4-.9L3 21l1-5a9 9 0 1 1 17-4Z M8 10h8m-8 4h5',
  copy: 'M11 9h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2',
  undo: 'm8 4-5 5 5 5 M3 9h12a5.5 5.5 0 0 1 0 11h-5',
  accept: 'm5 12 4 4L19 6',
}

function DraftIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  )
}

export function WritingDraftEditor<T extends WritingDraft>({
  anchor,
  unsaved = false,
  failedEdit,
  mutate,
  onEditingChange,
  draft,
  disabled = false,
  onChange,
  onAsk,
  sendControls,
}: {
  anchor?: string
  /** No record exists yet. The first action saves one, and its id may differ from the one shown. */
  unsaved?: boolean
  failedEdit?: WritingDraftView['failedEdit']
  mutate: (body: unknown, signal?: AbortSignal) => Promise<T>
  onEditingChange?: (editing: boolean) => void
  draft: T
  disabled?: boolean
  onChange: (draft: T) => void
  onAsk?: (draft: T) => void
  sendControls?: (disabled: boolean) => ReactNode
}) {
  const current = currentDraftVersion(draft)
  const key = editKey(draft.id)
  const [retry, setRetry] = useState<AbortController | null>(null)
  const [edit, setEdit] = useState<Edit | null>(() => savedEdit(key))
  useEffect(() => {
    onEditingChange?.(edit !== null)
    return () => onEditingChange?.(false)
  }, [edit !== null, onEditingChange])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [history, setHistory] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const html = useMemo(() => renderStatic(current.text), [current.text])
  const version = draft.versions.find((v) => v.version === selected) ?? current
  const versionHtml = useMemo(() => renderStatic(version.text), [version.text])
  const comparisonHtml = useMemo(
    () => (history && version.text !== current.text ? writingDraftDiffHtml(current.text, version.text) : ''),
    [history, current.text, version.text],
  )
  const historyId = `${anchor ?? `writing-draft-${draft.id}`}-history`
  // Sky is still working on an edit: no lesson yet, no failure, and no question waiting for the owner.
  const learning = draft.versions.some(
    (v) =>
      v.accepted &&
      v.learnFrom &&
      !v.learningDone &&
      !v.folded &&
      !v.lesson &&
      !v.learningError &&
      !(v.question && !v.answer),
  )
  const learningError = draft.versions.find((v) => v.learningError)?.learningError
  // The editor reads its text once per mount: an edit that arrives from another frame or tab remounts it.
  const written = useRef(edit?.text)
  const [editorKey, setEditorKey] = useState(0)
  const remember = (value: Edit | null) => {
    written.current = value?.text
    setEdit(value)
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value))
      else localStorage.removeItem(key)
      window.dispatchEvent(new CustomEvent('sky-writing-edit', { detail: key }))
    } catch {
      setError('This browser could not keep your unsaved edit. Keep this page open until it is saved.')
    }
  }
  useEffect(() => {
    const sync = (event: Event) => {
      const changed = event instanceof StorageEvent ? event.key : (event as CustomEvent<string>).detail
      if (changed !== key) return
      const next = savedEdit(key)
      if (next?.text !== written.current) {
        written.current = next?.text
        setEditorKey((value) => value + 1)
      }
      setEdit(next)
    }
    window.addEventListener('storage', sync)
    window.addEventListener('sky-writing-edit', sync)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('sky-writing-edit', sync)
    }
  }, [key])
  useEffect(() => {
    if (!edit) return
    const leaving = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', leaving)
    return () => window.removeEventListener('beforeunload', leaving)
  }, [edit !== null])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  const act = async (body: unknown, saved = false, signal?: AbortSignal) => {
    if (busy || disabled) return
    setBusy(true)
    setError('')
    try {
      const next = await mutate(body, signal)
      onChange(next)
      if (saved) remember(null)
      return next
    } catch (problem) {
      setError(signal?.aborted ? 'Retry canceled.' : (problem as Error).message)
      return undefined
    } finally {
      setBusy(false)
    }
  }
  const ask = async () => {
    const next = unsaved ? await act({ action: 'adopt' }) : draft
    if (next) onAsk?.(next)
  }
  const save = (revision: number) =>
    void act({ action: 'edit', revision, text: edit!.text, explanation: edit!.explanation }, true)
  const tooLong = !!edit && edit.text.length > MAX_WRITING_CHARS
  // The editor can end the text with a newline; the edit keeps the ending its version had.
  const ending = edit ? (draft.versions.find((v) => v.version === edit.revision) ?? current).text.match(/\n*$/)![0] : ''

  const withDelivery = !!sendControls && supportsReviewedSend(draft)
  const versionLabel = (
    <span className="sky-writing-draft-version">
      Version {draft.revision}
      {current.author === 'you' ? ' · Your edit' : current.accepted ? ' · Accepted' : ''}
    </span>
  )
  const versions = (
    <>
      {draft.revision > 1 && (
        <Button
          size="sm"
          aria-label="Undo"
          title="Undo last revision"
          disabled={busy || disabled}
          onClick={() => void act({ action: 'restore', revision: draft.revision, version: draft.revision - 1 })}
        >
          {withDelivery ? <DraftIcon name="undo" /> : 'Undo'}
        </Button>
      )}
      <Button
        size="sm"
        aria-label={`Versions · ${draft.revision}`}
        aria-expanded={history}
        aria-controls={historyId}
        rightSection={
          <svg
            className="sky-writing-draft-caret"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="m3 6 5 5 5-5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        }
        onClick={() => {
          if (!history) setSelected(Math.max(1, draft.revision - 1))
          setHistory(!history)
        }}
      >
        {withDelivery ? versionLabel : `Versions · ${draft.revision}`}
      </Button>
      {draft.revision > 1 && !current.accepted && (
        <Button
          className="sky-writing-accept"
          variant={withDelivery ? 'primary-quiet' : 'primary'}
          leftSection={withDelivery && <DraftIcon name="accept" />}
          size="sm"
          disabled={busy || disabled}
          onClick={() => void act({ action: 'accept', revision: draft.revision })}
        >
          Use this version
        </Button>
      )}
    </>
  )
  const historyPanel = history && (
    <div className="sky-writing-draft-history" id={historyId}>
      <Select
        label="Version history"
        value={String(version.version)}
        onChange={(value) => setSelected(Number(value))}
        allowDeselect={false}
        data={draft.versions.toReversed().map((v) => ({
          value: String(v.version),
          label: [
            `Version ${v.version}`,
            v.author === 'you' ? 'You' : v.agentModel ? writerLabel(v.agentModel) : 'Sky',
            v.restoredFrom && `Restored from ${v.restoredFrom}`,
            v.version === draft.revision && 'Current',
          ]
            .filter(Boolean)
            .join(' · '),
        }))}
      />
      {comparisonHtml ? (
        <div className="sky-writing-draft-comparison" role="region" aria-label="Changes if restored">
          <p className="sky-writing-draft-comparison-title">
            Current version {draft.revision} → Version {version.version}
          </p>
          <p className="sky-writing-draft-diff-legend">
            If restored: <span className="sky-writing-draft-removed">Removed</span>
            <span className="sky-writing-draft-added">Added</span>
          </p>
          <RenderedHtml className="sky-writing-draft-diff" html={comparisonHtml} />
        </div>
      ) : (
        <>
          <p className="sky-writing-draft-reason">
            {version.version === draft.revision
              ? draft.revision === 1
                ? 'This is the first version. Edits will appear here for comparison.'
                : 'This is the current version. Choose an earlier version to compare.'
              : 'This version has the same text as the current draft.'}
          </p>
          <RenderedHtml className="sky-rendered" html={versionHtml} />
        </>
      )}
      {(version.explanation || version.direction) && (
        <p className="sky-writing-draft-reason">
          <strong>Why / direction:</strong> {version.explanation || version.direction}
        </p>
      )}
      {version.version !== draft.revision && (
        <Button
          size="sm"
          disabled={busy || disabled || !!edit || version.text === current.text}
          onClick={() => void act({ action: 'restore', revision: draft.revision, version: version.version })}
        >
          Restore this version
        </Button>
      )}
    </div>
  )
  return (
    <section
      className="sky-writing-draft"
      data-delivery={withDelivery || undefined}
      id={anchor ?? `writing-draft-${draft.id}`}
      aria-label={`Draft${draft.input.recipient ? ` to ${draft.input.recipient}` : ''}`}
    >
      <header className="sky-writing-draft-head">
        <DraftHeading input={draft.input} agentModel={current.agentModel} />
        {withDelivery && !edit ? <div className="sky-writing-versions">{versions}</div> : versionLabel}
      </header>
      {withDelivery && !edit && historyPanel}
      {edit ? (
        <div className="sky-writing-draft-edit">
          <MarkdownField
            key={editorKey}
            className="sky-writing-draft-editor"
            initial={edit.text}
            label="Edit draft text"
            disabled={busy}
            onChange={(text) => remember({ ...edit, text: text.replace(/\n*$/, ending) })}
          />
          {tooLong && (
            <p className="sky-writing-draft-conflict" role="status">
              This draft is over {MAX_WRITING_CHARS.toLocaleString('en-US')} characters. Shorten it to save.
            </p>
          )}
          <Textarea
            label="Why I changed this (optional)"
            placeholder="What should Sky learn from this edit?"
            autosize
            minRows={2}
            maxLength={4000}
            value={edit.explanation}
            disabled={busy}
            onChange={(event) => remember({ ...edit, explanation: event.currentTarget.value })}
          />
          {edit.revision !== draft.revision && (
            <div className="sky-writing-draft-conflict" role="status">
              <p>A newer version was saved while you were editing. Your text is still here.</p>
              <Button
                size="sm"
                onClick={() => {
                  setSelected(draft.revision)
                  setHistory(true)
                }}
              >
                Compare with latest
              </Button>
              <Button
                size="sm"
                disabled={busy || disabled || !edit.text.trim() || tooLong}
                onClick={() => save(draft.revision)}
              >
                Use my edit over version {draft.revision}
              </Button>
            </div>
          )}
          <div className="sky-writing-draft-actions">
            <Button
              variant="primary"
              size="sm"
              disabled={busy || disabled || !edit.text.trim() || tooLong || edit.revision !== draft.revision}
              loading={busy}
              onClick={() => save(edit.revision)}
            >
              Save edit
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                remember(null)
                setError('')
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <RenderedHtml className="sky-writing-draft-body sky-rendered" html={html} />
          {failedEdit && (
            <div className="sky-writing-draft-retry">
              <p role="status">
                Version {draft.revision} is available. Ghostwriter could not apply this edit. {failedEdit.error}
              </p>
              <p>{failedEdit.instruction}</p>
              {retry ? (
                <Button size="sm" onClick={() => retry.abort()}>
                  Stop retry
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={busy || disabled}
                  onClick={async () => {
                    const controller = new AbortController()
                    setRetry(controller)
                    try {
                      await act(
                        { action: 'retry-edit', callId: failedEdit.callId, revision: draft.revision },
                        false,
                        controller.signal,
                      )
                    } finally {
                      setRetry(null)
                    }
                  }}
                >
                  Retry this edit
                </Button>
              )}
            </div>
          )}
          <div className={withDelivery ? 'sky-writing-toolbar' : 'sky-writing-draft-actions'}>
            <div className="sky-writing-tools">
              <Button
                size="sm"
                disabled={busy || disabled}
                aria-label="Edit"
                title="Edit"
                leftSection={withDelivery && <DraftIcon name="edit" />}
                onClick={() => remember({ revision: draft.revision, text: current.text, explanation: '' })}
              >
                Edit
              </Button>
              {onAsk && (
                <Button
                  size="sm"
                  disabled={busy || disabled}
                  aria-label="Work on this…"
                  title="Work on this…"
                  leftSection={withDelivery && <DraftIcon name="discuss" />}
                  onClick={() => void ask()}
                >
                  Work on this…
                </Button>
              )}
              <Button
                size="sm"
                aria-label={copied ? 'Copied' : 'Copy'}
                title={copied ? 'Copied' : 'Copy'}
                leftSection={withDelivery && <DraftIcon name={copied ? 'accept' : 'copy'} />}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(current.text)
                    .then(() => setCopied(true))
                    .catch(() => setError('Copy failed. You can select and copy the draft text.'))
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            {withDelivery ? sendControls(busy || disabled) : versions}
          </div>
        </>
      )}
      {current.gmailDrafts?.map((copy) => (
        <div key={copy.id} className="sky-writing-draft-actions sky-writing-receipt" role="status">
          <a href={copy.url} target="_blank" rel="noopener noreferrer">
            Draft for {addressLabel(copy.to)} · Open in Gmail ↗
          </a>
        </div>
      ))}
      {current.slackDrafts?.map((copy) => (
        <div key={copy.id} className="sky-writing-draft-actions sky-writing-receipt" role="status">
          <a href={copy.url} target="_blank" rel="noopener noreferrer">
            Draft for {copy.label} · Open in Slack ↗
          </a>
        </div>
      ))}
      {current.beeperDrafts?.map((copy) => (
        <div key={copy.accountID + copy.id} className="sky-writing-draft-actions sky-writing-receipt" role="status">
          <BeeperReceipt chat={copy.id}>{`Draft for ${copy.label} · Open in Beeper`}</BeeperReceipt>
        </div>
      ))}
      {current.deliveries?.map((delivery) => (
        <div
          key={(delivery.workspace ?? delivery.provider) + delivery.sender + delivery.target}
          className="sky-writing-draft-actions sky-writing-receipt"
          role="status"
        >
          {delivery.provider === 'beeper' ? (
            <BeeperReceipt chat={delivery.target}>
              {delivery.beeperMessageID
                ? `Sent to ${delivery.label} · Open in Beeper`
                : `Delivery to ${delivery.label} is unconfirmed · Check Beeper`}
            </BeeperReceipt>
          ) : delivery.url ? (
            <a href={delivery.url} target="_blank" rel="noopener noreferrer">
              Sent to {delivery.label} · Open in {delivery.provider === 'gmail' ? 'Gmail' : 'Slack'} ↗
            </a>
          ) : (
            <span>
              Delivery to {delivery.label} is unconfirmed. Check {delivery.provider === 'gmail' ? 'Gmail' : 'Slack'}{' '}
              before sending again.
            </span>
          )}
        </div>
      ))}
      {error && (
        <p className="sky-writing-draft-error" role="alert">
          {error}
        </p>
      )}
      {(!withDelivery || edit) && historyPanel}
      {learningError && (
        <div className="sky-writing-draft-error" role="status">
          <p>Your draft is saved. Learning could not finish: {learningError}</p>
          <Button size="sm" disabled={busy} onClick={() => void act({ action: 'retry-learning' })}>
            Retry learning
          </Button>
        </div>
      )}
      {!unsaved && (
        <WritingVoiceQuestions
          source={`draft:${draft.id}`}
          refreshKey={JSON.stringify(
            draft.versions.map((v) => [v.version, v.accepted, Boolean(v.question), v.answer, Boolean(v.lesson)]),
          )}
          polling={learning}
        />
      )}
    </section>
  )
}
