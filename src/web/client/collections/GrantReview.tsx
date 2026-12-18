import { Button, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import { count, modes, type Review, type Selection } from '../../../service/handler/collections/types.ts'
import { errorText, request } from './api.ts'
import { DocumentRows } from './DocumentRows.tsx'
export function GrantReview({
  who,
  selection,
  agent,
  close,
  confirm,
  label,
  busy,
  error,
}: {
  who: string
  selection: Selection
  agent: boolean
  close: () => void
  confirm: (revision: string) => void
  label: string
  busy: boolean
  error?: string
}) {
  const [data, set] = useState<Review>()
  const [issue, fail] = useState('')
  const [attempt, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void request<Review>('review', selection, controller.signal)
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [selection, attempt])
  const transcripts = data?.items.reduce((n, d) => n + d.transcripts.length, 0) ?? 0
  const overlap = data ? data.groups.reduce((n, g) => n + g.count, 0) - data.items.length : 0
  const missing = data?.items.flatMap((d) => d.missing.map((f) => d.title + ' · ' + f))
  return (
    <Modal
      centered
      opened
      onClose={() => {
        if (!busy) close()
      }}
      title="Review access"
      size={690}
    >
      <div className="skc-dialog">
        {data ? (
          <>
            <p>
              <strong>{who}</strong> will get read-only access to <strong>{count(data.items.length)}</strong> and{' '}
              {count(transcripts, 'transcript file')}.
            </p>
            <div>
              {data.groups.map((g) => (
                <div className="skc-pair" key={g.name}>
                  <strong>{g.name}</strong>
                  <small>{count(g.count)}</small>
                </div>
              ))}
              {overlap > 0 && <small>Documents in multiple collections are shared once.</small>}
            </div>
            <small>
              {modes[selection.mode]} ·{' '}
              {selection.recordings ? 'Recording playback allowed' : 'Recordings stay private'}
            </small>
            <small>
              {agent ? 'Documents and transcripts sync when the agent is running. ' : ''}Edits to shared documents and
              their transcripts are included.
            </small>
            {!!missing?.length && (
              <p role="alert">
                These files are unavailable and won’t transfer. Check their attachments before sharing.{' '}
                {missing.join(', ')}
              </p>
            )}
            <div className="skc-picks">
              <DocumentRows rows={data.items} sharing={selection} />
            </div>
            {!data.items.length && selection.mode === 'snapshot' && (
              <p>There are no current documents to share. Choose a different collection or include future matches.</p>
            )}
          </>
        ) : issue ? (
          <p role="alert">
            {issue}{' '}
            <Button
              onClick={() => {
                fail('')
                refresh((n) => n + 1)
              }}
            >
              Retry
            </Button>
          </p>
        ) : (
          <p>Checking documents…</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="sky-dialog-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!data || (!data.items.length && selection.mode === 'snapshot')}
            loading={busy}
            onClick={() => data && confirm(data.revision)}
          >
            {label}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
