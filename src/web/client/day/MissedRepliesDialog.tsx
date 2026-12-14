import { Button, Modal, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { NeedsResponseList } from '#lib/needsResponse/store.ts'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import { messageHref } from '../messages/messageRoute.ts'
import { ServiceLogo } from './ServiceLogo.tsx'
import './MissedRepliesDialog.css'

const ENDPOINT = '/day/needs-response/missed'

export function MissedRepliesDialog({
  onAdded,
  onClose,
}: {
  onAdded: (list: NeedsResponseList) => void
  onClose: () => void
}) {
  const [items, setItems] = useState<NeedsResponseItem[] | null>(null)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      setError('')
      setItems(null)
      try {
        const response = await fetch(ENDPOINT, { signal: controller.signal })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (!controller.signal.aborted) setItems(data)
      } catch {
        if (!controller.signal.aborted)
          setError('Sky couldn’t load recent conversations. Check your connection and try again.')
      }
    }
    void load()
    return () => controller.abort()
  }, [reload])

  const add = async (item: NeedsResponseItem) => {
    setAdding(item.id)
    setError('')
    const failure = `Couldn’t add ${item.sender} on ${item.source}.`
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: item.id, version: item.version }),
      })
      if (!response.ok) {
        const result = await response.json().catch(() => null)
        setError(`${failure} ${result?.error || 'Refresh the list and try again.'}`)
        return
      }
      onAdded(await response.json())
    } catch {
      setError(`${failure} Check your connection and refresh the list.`)
    } finally {
      setAdding(null)
    }
  }

  const search = query.trim().toLowerCase()
  const matches = items?.filter((item) =>
    [item.sender, item.contextLabel, item.summary, item.source].some((value) => value?.toLowerCase().includes(search)),
  )

  return (
    <Modal opened onClose={onClose} title="Add a missed reply" size={600} centered>
      <p className="sky-missed-intro">
        Choose a conversation from the past 7 days. Sky uses your picks as examples when checking new messages.
      </p>
      <TextInput
        data-autofocus
        aria-label="Search recent conversations"
        placeholder="Search by sender, app or message"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      {error && (
        <div className="sky-missed-error" role="alert">
          {error}
          <Button variant="primary-quiet" size="compact-sm" onClick={() => setReload((count) => count + 1)}>
            Refresh
          </Button>
        </div>
      )}
      {!items && !error && <p role="status">Loading conversations…</p>}
      {matches?.length === 0 && (
        <p role="status">
          {search ? 'No matches. Try another name or app.' : 'No other unanswered conversations this week.'}
        </p>
      )}
      <div className="sky-missed-list">
        {matches?.map((item) => {
          const href = item.href ?? (item.savedPath && messageHref(item.savedPath))
          return (
            <div className="sky-missed-row" key={item.id}>
              <ServiceLogo service={item.source} />
              <div>
                <strong>{item.sender}</strong>
                <span className="sky-nr-context">{item.requestLocal ?? item.receivedLocal}</span>
                {item.contextLabel && <div className="sky-missed-context">{item.contextLabel}</div>}
                <div>
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      {item.summary || 'View conversation'}
                    </a>
                  ) : (
                    item.summary
                  )}
                </div>
              </div>
              <Button
                variant="secondary"
                size="compact-sm"
                aria-label={`Add ${item.sender} on ${item.source} to Needs response`}
                loading={adding === item.id}
                disabled={adding !== null}
                onClick={() => void add(item)}
              >
                Add
              </Button>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}
