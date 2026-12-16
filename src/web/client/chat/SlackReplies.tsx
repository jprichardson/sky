import { Loader, TextInput, UnstyledButton } from '@mantine/core'
import { useLocalStorage } from '@mantine/hooks'
import { useState } from 'react'
import formatSlackTimestamp from '#commands/all/slack/lib/formatSlackTimestamp.ts'
import { RecipientIcon } from './RecipientIcon.tsx'
import { useDmRoots } from './useDmRoots.ts'
import type { Recipient } from './useMessageDelivery.ts'
import './SlackReplies.css'

export function SlackReplies({
  path,
  sender,
  workspace,
  recipient,
  source,
  choosing,
  onChoose,
  drafting,
  onSelect,
}: {
  path: string
  sender: string
  workspace?: string | null
  recipient: Recipient
  source?: string
  choosing: boolean
  onChoose: (recipient?: Recipient) => void
  drafting: boolean
  onSelect: (recipient: Recipient) => void
}) {
  const [preferThread, setPreferThread] = useLocalStorage({
    key: `sky-slack-reply-in-thread:${workspace}:${sender}`,
    defaultValue: true,
    getInitialValueInEffect: false,
  })
  const [pasted, setPasted] = useState('')
  const [lookup, setLookup] = useState<string>()
  const link = choosing ? lookup : source
  const { messages, loading, error } = useDmRoots(
    path,
    sender,
    workspace,
    recipient.id,
    link,
    choosing || (!!source && source !== 'choose'),
  )
  const parent = link && messages.length === 1 ? messages[0] : undefined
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
  const choose = () => onChoose(recipient)
  return (
    <div className="sky-dm-options" role="group" aria-label={`Reply options for ${person}`}>
      <div className="sky-dm-heading">
        <span>
          {person} <small>{recipient.detail}</small>
        </span>
        {parent && (
          <UnstyledButton className="sky-dm-action" onClick={choose}>
            Change message
          </UnstyledButton>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {[preferThread, !preferThread].map((thread) => {
        const label = thread ? 'Reply in thread' : drafting ? 'Draft in DM' : 'Send via DM'
        const preferred = thread === preferThread
        return (
          <div className="sky-dm-row" key={label}>
            <UnstyledButton
              className="sky-send-row"
              aria-label={label}
              aria-description={preferred ? 'Default for replies' : undefined}
              disabled={thread && loading}
              onClick={() =>
                thread && !parent ? choose() : onSelect({ ...recipient, thread: thread ? parent : undefined })
              }
            >
              <RecipientIcon name={thread ? 'reply' : 'dm'} />
              <span>
                {label}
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
                aria-label={`Make ${label} the default for Slack replies`}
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
