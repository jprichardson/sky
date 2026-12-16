import { Button, Checkbox } from '@mantine/core'
import { useSessionStorage } from '@mantine/hooks'
import { useEffect, useState } from 'react'
import type { TrashReviewRow } from '#commands/lib/chat/gmailTrashBatch.ts'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import './GmailTrashReview.css'

interface Props {
  id: string
  rows: TrashReviewRow[]
  answered?: boolean
  selected?: number[]
  onAnswer?: (approved: boolean, selected?: number[]) => Promise<void>
}

export function GmailTrashReview({ id, rows, answered, selected, onAnswer }: Props) {
  // The transcript and plan panel can show the same pending review. Store only row numbers.
  const [saved, save, clear] = useSessionStorage<number[]>({
    key: `sky-gmail-review:${id}`,
    getInitialValueInEffect: false,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = answered === undefined
  useEffect(() => {
    if (!pending) clear()
  }, [pending, clear])
  const available = rows.flatMap((row, i) => (row.problem ? [] : [i]))
  const checked = pending ? (saved ?? available) : (selected ?? [])
  const count = checked.length
  const mailbox = rows.every((row) => row.account === rows[0]?.account) ? rows[0]?.account : undefined
  const answer = async (approved: boolean) => {
    if (!onAnswer || busy || (approved && !count)) return
    setBusy(true)
    setError('')
    try {
      await onAnswer(approved, approved ? checked : undefined)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not submit this review. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const messages = (
    <div className="sky-trash-list" role="group" aria-label="Emails for review">
      {rows.map((row, i) => (
        <div key={i} className="sky-trash-row">
          <Checkbox
            checked={checked.includes(i)}
            disabled={!pending || busy || Boolean(row.problem)}
            onChange={(event) =>
              save(event.currentTarget.checked ? [...checked, i] : checked.filter((index) => index !== i))
            }
            label={
              <>
                {row.subject && <strong>{row.subject}</strong>}
                {row.from && (
                  <span>
                    {row.from}
                    {!mailbox && <> → {row.account}</>}
                  </span>
                )}
                {row.received && <span className="sky-trash-meta">{row.received}</span>}
                {row.problem && <span>Skipped · {row.problem}</span>}
              </>
            }
          />
          <a
            href={gmailThreadUrl(row.account, row.thread)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${row.subject ?? 'conversation'} in Gmail`}
          >
            Gmail ↗
          </a>
        </div>
      ))}
    </div>
  )
  if (!pending)
    return (
      <details className="sky-trash-history">
        <summary>
          {answered ? `Approved ${count} of ${rows.length} for Gmail Trash` : 'Declined move to Gmail Trash'}
        </summary>
        {mailbox && <div className="sky-trash-meta">{mailbox}</div>}
        {messages}
      </details>
    )
  return (
    <div className="sky-ask sky-trash-review">
      <div className="sky-ask-head">
        <span className="sky-chip" data-act="true">
          Gmail Trash
        </span>
        <span aria-live="polite">
          {count} of {rows.length} selected
        </span>
      </div>
      <div className="sky-trash-controls">
        <Checkbox
          label="Select all"
          checked={count === available.length}
          indeterminate={count > 0 && count < available.length}
          disabled={busy}
          onChange={(event) => save(event.currentTarget.checked ? available : [])}
        />
        {mailbox && <span className="sky-trash-meta">{mailbox}</span>}
      </div>
      {messages}
      <div className="sky-trash-note">
        Only checked emails will move. Gmail permanently deletes them after 30 days in Trash.
      </div>
      {error && (
        <div role="alert" className="sky-chat-file-error">
          {error}
        </div>
      )}
      <div className="sky-ask-acts">
        <Button variant="danger" size="sm" disabled={!count || busy} onClick={() => void answer(true)}>
          Move {count} to Trash
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void answer(false)}>
          Not now
        </Button>
      </div>
    </div>
  )
}
