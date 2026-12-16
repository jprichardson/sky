import { Loader, TextInput, UnstyledButton } from '@mantine/core'
import { useRef, useState, type KeyboardEvent } from 'react'
import { RecipientIcon as Icon } from './RecipientIcon.tsx'
import { SlackReplies } from './SlackReplies.tsx'
import type { Recipient } from './useMessageDelivery.ts'
import { useRecipientSearch } from './useRecipientSearch.ts'

function RecipientRow({
  row,
  onSelect,
  onThread,
  pending,
}: {
  row: Recipient
  onSelect: (recipient: Recipient) => void
  onThread: (recipient: Recipient) => void
  pending?: boolean
}) {
  const button = (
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
  if (row.kind !== 'dm' || pending || !/^[DUW][A-Z0-9]{6,}$/.test(row.id)) return button
  return (
    <div className="sky-dm-row">
      {button}
      <UnstyledButton
        className="sky-dm-thread"
        title="Reply in thread"
        aria-label={`Choose a thread with ${row.label}${row.detail ? ` (${row.detail})` : ''}`}
        onClick={() => onThread(row)}
      >
        <Icon name="reply" />
      </UnstyledButton>
    </div>
  )
}

function Destinations({
  matches,
  query,
  onQuery,
  onSelect,
  onThread,
}: {
  matches: ReturnType<typeof useRecipientSearch>
  query: string
  onQuery: (query: string) => void
  onSelect: (recipient: Recipient) => void
  onThread: (recipient: Recipient) => void
}) {
  const { results, error, loading, suggested } = matches
  const search = useRef<HTMLInputElement>(null)
  const placeholder = 'Search people or channels'
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return
    if (event.nativeEvent.isComposing) return
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button.sky-send-row'))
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
            <RecipientRow key={row.kind + row.id} row={row} onSelect={onSelect} onThread={onThread} />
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
  workspace,
  replyTo,
  selectedThread,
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
  workspace?: string | null
  replyTo?: string
  selectedThread?: Recipient
  hint: string
  canSend: boolean
  drafting: boolean
  onDrafting: (drafting: boolean) => void
  query: string
  onQuery: (value: string) => void
  onSelect: (recipient: Recipient) => void
}) {
  const showDestinations = canSend || drafting
  const original = !query.trim() && replyTo && replyTo !== 'choose'
  const matches = useRecipientSearch(path, false, query, original ? '' : hint, showDestinations && !original)
  const [choosing, setChoosing] = useState<Recipient>()
  const recipient = original ? hint : matches.recipient
  const selected = !query.trim() && selectedThread
  const suggested = selected || matches.suggested
  const resolving = !selected && matches.resolving
  const source = selected ? selected.thread?.url : replyTo
  const reply = choosing ?? (source && !resolving && suggested?.kind === 'dm' ? suggested : undefined)
  const replies = (reply || original) && showDestinations && (
    <SlackReplies
      key={reply?.id ?? source}
      path={path}
      sender={sender}
      workspace={workspace}
      recipient={reply}
      source={source}
      choosing={!!choosing}
      onChoose={setChoosing}
      drafting={drafting}
      onSelect={onSelect}
    />
  )
  if (choosing && replies) return replies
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
      {replies ||
        (showDestinations && suggested && (
          <RecipientRow row={suggested} pending={resolving} onSelect={onSelect} onThread={setChoosing} />
        ))}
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
        <Destinations matches={matches} query={query} onQuery={onQuery} onSelect={onSelect} onThread={setChoosing} />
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
