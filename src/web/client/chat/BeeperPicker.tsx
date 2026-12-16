import { FileButton, Loader, TextInput, UnstyledButton } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { BeeperRecipient, BeeperReply } from '#lib/beeper/destinations.ts'
import { chatFileError } from '#universal/ai/chatFiles.ts'
import { RecipientIcon as Icon } from './RecipientIcon.tsx'
import type { BeeperAccountChoice } from './useMessageConnections.ts'
import './BeeperPicker.css'

type Results = { request: string; chats?: BeeperRecipient[]; messages?: BeeperReply[]; message?: string }

export function BeeperPicker({
  path,
  account,
  drafting,
  onDrafting,
  query,
  onQuery,
  file,
  onFile,
  onSelect,
}: {
  path: string
  account: BeeperAccountChoice
  drafting: boolean
  onDrafting: (value: boolean) => void
  query: string
  onQuery: (query: string) => void
  file?: File
  onFile: (file?: File) => void
  onSelect: (chat: BeeperRecipient, reply?: BeeperReply) => void
}) {
  const [parent, setParent] = useState<BeeperRecipient>()
  const [result, setResult] = useState<Results>()
  const [problem, setProblem] = useState('')
  const show = !!account.sending || drafting
  const request = JSON.stringify({ account: account.id, ...(parent ? { chatID: parent.id } : { query: query.trim() }) })
  const current = result?.request === request ? result : undefined
  useEffect(() => {
    if (!show) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(
      () => {
        void fetch(path + '/beeper-destinations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request,
          signal,
        })
          .then(async (response) => {
            const data = await response.json()
            if (!signal.aborted) setResult({ ...data, request })
          })
          .catch(() => {
            if (!signal.aborted) setResult({ request, message: 'Open Beeper Desktop and try again.' })
          })
      },
      parent || !query ? 0 : 180,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [path, request, show, parent, query])
  const attach = (chosen: File | null) => {
    if (!chosen) return
    const error = chatFileError([chosen])
    setProblem(error ?? '')
    if (!error) onFile(chosen)
  }
  return (
    <>
      {parent && show ? (
        <UnstyledButton className="sky-send-row sky-send-back" onClick={() => setParent(undefined)}>
          <Icon name="back" /> Reply to a message in {parent.label}
        </UnstyledButton>
      ) : drafting ? (
        <UnstyledButton
          className="sky-send-row sky-send-back"
          aria-label="Back to Send to"
          onClick={() => onDrafting(false)}
        >
          <Icon name="back" /> Create draft for…
        </UnstyledButton>
      ) : (
        <UnstyledButton
          className="sky-send-row"
          onClick={() => {
            setParent(undefined)
            onDrafting(true)
          }}
        >
          <Icon name="draft" />
          <span>Create draft</span>
          <Icon name="right" />
        </UnstyledButton>
      )}
      {!show ? (
        <div className="sky-send-off">
          <Icon name="lock" /> Sending is off for {account.network}
          <a href="/settings/connections/beeper" target="_blank" rel="noopener noreferrer">
            Settings ↗
          </a>
        </div>
      ) : (
        <>
          {!parent && (
            <div className="sky-send-search">
              <TextInput
                aria-label="Search Beeper chats"
                variant="unstyled"
                autoComplete="off"
                maxLength={300}
                placeholder={`Search ${account.network} chats`}
                value={query}
                onChange={(e) => onQuery(e.currentTarget.value)}
                leftSection={<Icon name="search" />}
                rightSection={
                  <FileButton onChange={attach}>
                    {(props) => (
                      <UnstyledButton
                        {...props}
                        className="sky-beeper-attach"
                        aria-label="Attach a file"
                        title="Attach a file"
                      >
                        <Icon name="attach" />
                      </UnstyledButton>
                    )}
                  </FileButton>
                }
                rightSectionPointerEvents="all"
              />
            </div>
          )}
          {file && (
            <UnstyledButton
              className="sky-send-row sky-beeper-file"
              onClick={() => {
                onFile()
                setProblem('')
              }}
              aria-label={`Remove ${file.name}`}
            >
              <Icon name="attach" />
              <span>{file.name}</span> ×
            </UnstyledButton>
          )}
          {problem && <p role="alert">{problem}</p>}
          {!current ? (
            <p role="status">
              <Loader size={14} /> {parent ? 'Loading messages…' : 'Finding chats…'}
            </p>
          ) : current.message ? (
            <p role="alert">{current.message}</p>
          ) : parent ? (
            current.messages?.length ? (
              current.messages.map((reply) => (
                <UnstyledButton
                  className="sky-send-row sky-dm-message"
                  key={reply.id}
                  onClick={() => onSelect(parent, reply)}
                >
                  <span>
                    <small>{reply.author}</small>
                    <span className="sky-dm-quote">{reply.excerpt}</span>
                  </span>
                </UnstyledButton>
              ))
            ) : (
              <p>No recent messages to reply to. Go back to send a new message.</p>
            )
          ) : current.chats?.length ? (
            current.chats.map((chat) => (
              <div className="sky-dm-row" key={chat.id}>
                <UnstyledButton className="sky-send-row" onClick={() => onSelect(chat)}>
                  <Icon name={chat.group ? 'channel' : 'dm'} />
                  <span>
                    {chat.label}
                    <small>
                      {chat.detail}
                      {current.chats?.some(
                        (other) => other.id !== chat.id && other.label === chat.label && other.detail === chat.detail,
                      ) && ` · ${chat.id}`}
                    </small>
                  </span>
                </UnstyledButton>
                {!drafting && chat.canReply && (
                  <UnstyledButton
                    className="sky-dm-thread"
                    title="Reply to a message"
                    aria-label={`Reply to a message in ${chat.label}`}
                    onClick={() => setParent(chat)}
                  >
                    <Icon name="reply" />
                  </UnstyledButton>
                )}
              </div>
            ))
          ) : (
            <p>No matching chats. Try another name or start a chat in Beeper.</p>
          )}
        </>
      )}
    </>
  )
}
