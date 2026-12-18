import { Button, Modal, Checkbox } from '@mantine/core'
import { useState, useEffect } from 'react'
import { count, type Item, modes, type Access, type Mode } from '../../../service/handler/collections/types.ts'
import { request, errorText } from './api.ts'
import { DocumentRows } from './DocumentRows.tsx'

export function AccessPanel({
  access,
  collection,
  close,
  refresh,
}: {
  access: Access
  collection: string
  close: () => void
  refresh: () => void
}) {
  const [mode, set] = useState(access.mode)
  const [allow, play] = useState(access.recordings)
  const [busy, wait] = useState(false)
  const [issue, fail] = useState('')
  const [remove, ask] = useState(false)
  const [items, show] = useState<Item[]>()
  useEffect(() => {
    if (access.paused) return
    const controller = new AbortController()
    void request<Item[]>('shared-documents', { id: access.id }, controller.signal)
      .then(show)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [access.id, access.paused])
  async function apply(action: string, document?: string) {
    wait(true)
    fail('')
    try {
      await request('access', { id: access.id, action, document, mode, recordings: allow })
      refresh()
      close()
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal centered opened onClose={close} title={access.name} size={640}>
      <div className="skc-dialog">
        <p>
          <strong>{collection}</strong> · {access.email ?? 'Agent'} · Read only
        </p>
        {remove ? (
          <p>
            Remove access to this collection? Documents shared through other collections stay available.
            {access.agent ? ' Sky moves unchanged copies to Trash on the next sync.' : ''} Copies saved elsewhere will
            remain.
          </p>
        ) : (
          <>
            {access.link && <TextInputLink url={access.link} />}
            {access.paused ? (
              <p role="alert">The collection changed outside Sky. Review it and share again to restore access.</p>
            ) : (
              <>
                <details>
                  <summary>{count(items?.length ?? access.count)} shared</summary>
                  <div className="skc-picks">
                    {items ? <DocumentRows rows={items} sharing={access} /> : <p>Loading documents…</p>}
                  </div>
                </details>
                {access.pending.length > 0 && <strong>Review additions</strong>}
                {access.pending.map((d) => (
                  <div key={d.id}>
                    <DocumentRows rows={[d]} sharing={access} />
                    <div className="skc-actions">
                      <Button disabled={busy} onClick={() => apply('skip', d.id)}>
                        Keep private
                      </Button>
                      <Button disabled={busy} onClick={() => apply('allow', d.id)}>
                        Share document
                      </Button>
                    </div>
                  </div>
                ))}
                <div className="skc-settings">
                  <label>
                    Future additions{' '}
                    <select aria-label="Future additions" value={mode} onChange={(e) => set(e.target.value as Mode)}>
                      {Object.entries(modes).map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Checkbox
                    label="Allow playback of recordings"
                    checked={allow}
                    onChange={(e) => play(e.target.checked)}
                  />
                  {mode === 'live' && access.mode !== 'live' && (
                    <p>All current matches, including previously skipped documents, will be shared immediately.</p>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {issue && <p role="alert">{issue}</p>}
        <div className="sky-dialog-actions">
          {remove ? (
            <>
              <Button onClick={() => ask(false)}>Cancel</Button>
              <Button color="red" loading={busy} onClick={() => apply('revoke')}>
                Confirm removal
              </Button>
            </>
          ) : (
            <>
              <Button color="red" variant="subtle" onClick={() => ask(true)}>
                Remove access
              </Button>
              <Button loading={busy} disabled={access.paused} variant="primary" onClick={() => apply('change')}>
                Save changes
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
function TextInputLink({ url }: { url: string }) {
  return (
    <label>
      Invitation link
      <input className="skc-copy" value={url} readOnly onFocus={(e) => e.currentTarget.select()} />
    </label>
  )
}
