import { Loader, TextInput, UnstyledButton } from '@mantine/core'
import { useRef, type KeyboardEvent } from 'react'
import type { Recipient } from './useMessageDelivery.ts'
import { useRecipientSearch } from './useRecipientSearch.ts'

const paths = {
  draft: 'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8 M18 2l4 4-11 11-5 1 1-5Z',
  right: 'm9 6 6 6-6 6',
  back: 'M19 12H5m6-6-6 6 6 6',
  self: 'M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2 M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  dm: 'M21 11a9 9 0 0 1-9 9 10 10 0 0 1-4-.8L3 21l1.6-5a9 9 0 1 1 16.4-5Z',
  channel: 'M5 9h16M3 15h16M10 3 6 21M18 3l-4 18',
  gmail: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M3 6l9 7 9-7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3 M5 10h14v11H5Z',
}

function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="sky-send-icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
}

function RecipientRow({
  row,
  onSelect,
  pending,
}: {
  row: Recipient
  onSelect: (recipient: Recipient) => void
  pending?: boolean
}) {
  return (
    <UnstyledButton
      className="sky-send-row"
      disabled={pending}
      aria-label={row.detail ? `${row.label} ${row.detail}` : row.label}
      aria-description={row.likely ? 'Likely match' : undefined}
      onClick={() => onSelect(row)}
    >
      <Icon name={row.kind} />
      <span>
        {row.kind === 'channel' ? row.label.replace(/^#/, '') : row.label}
        {row.detail && <small>{row.detail}</small>}
      </span>
      {pending ? <Loader size={14} /> : row.likely ? <small>Likely match</small> : row.lookup && <small>Look up</small>}
    </UnstyledButton>
  )
}

function Destinations({
  matches,
  query,
  onQuery,
  onSelect,
}: {
  matches: ReturnType<typeof useRecipientSearch>
  query: string
  onQuery: (query: string) => void
  onSelect: (recipient: Recipient) => void
}) {
  const { results, error, loading, suggested } = matches
  const search = useRef<HTMLInputElement>(null)
  const placeholder = 'Search people or channels'
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return
    if (event.nativeEvent.isComposing) return
    const options = Array.from(event.currentTarget.querySelectorAll('button'))
    const at = options.indexOf(event.target as HTMLButtonElement)
    if (event.key === 'Enter') {
      if (at === -1 && !suggested && results.length === 1 && !loading) {
        event.preventDefault()
        onSelect(results[0]!)
      }
      return
    }
    event.preventDefault()
    const next = event.key === 'ArrowDown' ? at + 1 : at === -1 ? options.length - 1 : at - 1
    ;(options[next] ?? search.current)?.focus()
  }
  return (
    <div className="sky-send-search" onKeyDown={navigate}>
      <TextInput
        ref={search}
        aria-label={placeholder}
        placeholder={placeholder}
        variant="unstyled"
        autoComplete="off"
        maxLength={300}
        leftSection={<Icon name="search" />}
        rightSection={loading && !matches.resolving ? <Loader size={14} /> : null}
        value={query}
        onChange={(event) => onQuery(event.currentTarget.value)}
      />
      {error && <p role="status">{error}</p>}
      {!!results.length && (
        <div className="sky-send-options">
          {results.map((row) => (
            <RecipientRow key={row.kind + row.id} row={row} onSelect={onSelect} />
          ))}
        </div>
      )}
      {query && !results.length && !loading && !error && (
        <p role="status">No matches. Try an @handle, #channel or Slack link.</p>
      )}
    </div>
  )
}

export function RecipientPicker({
  path,
  sender,
  hint,
  canSend,
  drafting,
  onDrafting,
  query,
  onQuery,
  onSelect,
}: {
  path: string
  sender: string
  hint: string
  canSend: boolean
  drafting: boolean
  onDrafting: (drafting: boolean) => void
  query: string
  onQuery: (value: string) => void
  onSelect: (recipient: Recipient) => void
}) {
  const showDestinations = canSend || drafting
  const matches = useRecipientSearch(path, false, query, hint, showDestinations)
  const { suggested, resolving, recipient } = matches
  return (
    <>
      {drafting && (
        <UnstyledButton
          className="sky-send-row sky-send-back"
          aria-label="Back to Send to"
          onClick={() => onDrafting(false)}
        >
          <Icon name="back" /> Create draft for…
        </UnstyledButton>
      )}
      {resolving && !suggested && (
        <div className="sky-send-row" role="status">
          <Icon name="dm" /> <span>{recipient}</span> <Loader size={14} />
        </div>
      )}
      {showDestinations && suggested && <RecipientRow row={suggested} pending={resolving} onSelect={onSelect} />}
      {!drafting && (
        <UnstyledButton
          className="sky-send-row"
          aria-label="Create draft"
          aria-description={!canSend ? recipient : undefined}
          onClick={() => onDrafting(true)}
        >
          <Icon name="draft" /> <span>Create draft{!canSend && recipient && <small>{recipient}</small>}</span>{' '}
          <Icon name="right" />
        </UnstyledButton>
      )}
      <UnstyledButton className="sky-send-row" onClick={() => onSelect({ kind: 'self', id: sender, label: 'Self' })}>
        <Icon name="self" /> <span>Self</span>
      </UnstyledButton>
      {showDestinations ? (
        <Destinations matches={matches} query={query} onQuery={onQuery} onSelect={onSelect} />
      ) : (
        <div className="sky-send-off">
          <Icon name="lock" /> Sending to others is off
          <a target="_blank" rel="noopener noreferrer" href="/settings/connections/slack">
            Settings ↗
          </a>
        </div>
      )}
    </>
  )
}
