import { Loader, TextInput, UnstyledButton } from '@mantine/core'
import { useLocalStorage } from '@mantine/hooks'
import { useState } from 'react'
import type { SlackRoot } from '#commands/all/slack/lib/dmReplies.ts'
import formatSlackTimestamp from '#commands/all/slack/lib/formatSlackTimestamp.ts'
import { RecipientIcon } from './RecipientIcon.tsx'
import { useDmRoots } from './useDmRoots.ts'
import type { Recipient } from './useMessageDelivery.ts'
import './SlackReplies.css'

export function SlackReplies({
  path,
  sender,
  workspace,
  recipient: selected,
  source,
  choosing,
  onChoose,
  drafting,
  onSelect,
}: {
  path: string
  sender: string
  workspace?: string | null
  recipient?: Recipient
  source?: string
  choosing: boolean
  onChoose: (recipient?: Recipient) => void
  drafting: boolean
  onSelect: (recipient: Recipient) => void
}) {
  const [pasted, setPasted] = useState('')
  const [lookup, setLookup] = useState<string>()
  const link = choosing ? lookup : source
  const {
    messages,
    recipient: original,
    loading,
    error,
    retry,
  } = useDmRoots(path, sender, workspace, selected?.id, link, choosing || (!!source && source !== 'choose'))
  const parent = link && messages.length === 1 ? messages[0] : undefined
  const recipient = selected ?? original
  if (!recipient) {
    if (loading)
      return (
        <div className="sky-send-row" role="status">
          <RecipientIcon name="reply" /> <span>Finding the original thread…</span> <Loader size={14} />
        </div>
      )
    return (
      <div className="sky-dm-options">
        <p role="alert">
          {error || 'Sky could not verify the original Slack thread. Check the conversation in Slack.'}
        </p>
        <UnstyledButton className="sky-dm-action" onClick={retry}>
          Try again
        </UnstyledButton>
      </div>
    )
  }
  const person = recipient.label
  if (choosing) {
    return (
      <>
        <UnstyledButton className="sky-send-row sky-send-back" onClick={() => onChoose()}>
          ← {drafting ? 'Create draft' : 'Send to…'}
        </UnstyledButton>
        <div className="sky-dm-heading">Reply to a message with {person}</div>
        <form
          className="sky-dm-link"
          onSubmit={(event) => {
            event.preventDefault()
            setLookup(pasted.trim() || undefined)
          }}
        >
          <TextInput
            aria-label="Slack message link"
            placeholder="Paste a Slack message link"
            variant="unstyled"
            maxLength={2000}
            value={pasted}
            onChange={(event) => {
              setPasted(event.currentTarget.value)
              if (!event.currentTarget.value.trim()) setLookup(undefined)
            }}
          />
          <UnstyledButton type="submit" className="sky-dm-action" disabled={!pasted.trim()}>
            Find
          </UnstyledButton>
        </form>
        {loading && <p role="status">Looking up messages…</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && !error && !messages.length && <p>No messages found. Paste a link to the original DM.</p>}
        {messages.map((root) => (
          <UnstyledButton
            className="sky-send-row sky-dm-message"
            key={root.url}
            onClick={() => onSelect({ ...recipient, thread: root })}
          >
            <span>
              <small>
                {root.fromSelf ? 'You' : person} ·{' '}
                {formatSlackTimestamp(root.ts, Intl.DateTimeFormat().resolvedOptions().timeZone)}
              </small>
              <span className="sky-dm-quote">{root.excerpt}</span>
            </span>
          </UnstyledButton>
        ))}
      </>
    )
  }
  const account = `${workspace}:${sender}`
  return (
    <ReplyOptions
      account={account}
      recipient={recipient}
      parent={parent}
      error={error}
      loading={loading}
      drafting={drafting}
      choose={() => onChoose(recipient)}
      onSelect={onSelect}
    />
  )
}

function ReplyOptions({
  account,
  recipient,
  parent,
  error,
  loading,
  drafting,
  choose,
  onSelect,
}: {
  account: string
  recipient: Recipient
  parent?: SlackRoot
  error?: string
  loading: boolean
  drafting: boolean
  choose: () => void
  onSelect: (recipient: Recipient) => void
}) {
  const { kind, label: person } = recipient
  const [preferThread, setPreferThread] = useLocalStorage({
    key: `sky-slack-reply-in-thread:${account}${kind === 'dm' ? '' : `:${kind}`}`,
    defaultValue: true,
    getInitialValueInEffect: false,
  })
  const location = kind === 'channel' ? 'channel' : kind === 'group' ? 'group DM' : 'DM'
  const main = drafting ? `Draft in ${location}` : kind === 'dm' ? 'Send via DM' : `Send to ${location}`
  return (
    <div className="sky-dm-options" role="group" aria-label={`Reply options for ${person}`}>
      <div className="sky-dm-heading">
        <span>
          {person} <small>{recipient.detail}</small>
        </span>
        {parent && kind === 'dm' && (
          <UnstyledButton className="sky-dm-action" onClick={choose}>
            Change message
          </UnstyledButton>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {[preferThread, !preferThread].map((thread) => {
        const label = thread ? 'Reply in thread' : main
        const preferred = thread === preferThread
        return (
          <div className="sky-dm-row" key={label}>
            <UnstyledButton
              className="sky-send-row"
              aria-label={label}
              aria-description={preferred ? 'Default for replies' : undefined}
              disabled={thread && (loading || (!parent && kind !== 'dm'))}
              onClick={() =>
                thread && !parent ? choose() : onSelect({ ...recipient, thread: thread ? parent : undefined })
              }
            >
              <RecipientIcon name={thread ? 'reply' : kind} />
              <span>
                {label}
                {!thread && kind !== 'dm' && <small>Outside this thread</small>}
                {thread && (
                  <small className="sky-dm-quote">
                    {loading ? <Loader size={14} /> : parent ? `“${parent.excerpt}”` : 'Choose a message…'}
                  </small>
                )}
              </span>
            </UnstyledButton>
            {preferred ? (
              <small className="sky-dm-default">✓ Default</small>
            ) : (
              <UnstyledButton
                className="sky-dm-action"
                aria-label={`Make ${label} the default for ${location} replies`}
                onClick={() => setPreferThread(thread)}
              >
                Make default
              </UnstyledButton>
            )}
          </div>
        )
      })}
    </div>
  )
}
