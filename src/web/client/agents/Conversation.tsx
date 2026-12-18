import { ActionIcon, Button, Loader } from '@mantine/core'
import { Fragment, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import type { AgentChat, AgentMessage } from '#lib/agents/assignments.ts'
import { ComposerEditor, type ComposerEditorHandle } from '../chat/composerEditor.tsx'
import { useComposerRoom } from '../chat/useComposerRoom.ts'
import './Conversation.css'

interface Props {
  name: string
  chat: AgentChat
  visible: boolean
  disabled: boolean
  send: (message: AgentMessage) => Promise<boolean>
  earlier: (before: string) => Promise<void>
  open: (id: string) => void
  children: ReactNode
}

function ChatPicture({ agent, turn, onLoad }: { agent: string; turn: AgentChat['turns'][number]; onLoad: () => void }) {
  const [failed, setFailed] = useState(false)
  const image = turn.image
  if (!image) return null
  if (image.status === 'creating')
    return (
      <p role="status">
        <Loader size={14} /> Creating {image.title}…
      </p>
    )
  if (image.status === 'failed')
    return (
      <p role="alert">
        Couldn’t create “{image.title}”. Check the OpenAI connection and daily limits in Profile, then request a new
        image.
      </p>
    )
  const url = '/agents/_api/' + encodeURIComponent(agent) + '/chat/' + encodeURIComponent(turn.requestId) + '/image'
  if (failed)
    return (
      <p role="alert">
        Couldn’t load “{image.title}”. Check that the agent is running.{' '}
        <Button onClick={() => setFailed(false)}>Try again</Button>
      </p>
    )
  return (
    <figure className="sky-agent-picture">
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={'Open ' + image.title}>
        <img src={url} alt={image.title} onError={() => setFailed(true)} onLoad={onLoad} />
      </a>
      <figcaption>
        <span>{image.title}</span>
        <a href={url} download={image.title.replace(/[^a-zA-Z0-9-]+/g, '-') + '.png'}>
          Download PNG
        </a>
      </figcaption>
    </figure>
  )
}

function Question({ text }: { text: string }) {
  return (
    <div className="sky-turn sky-turn-user">
      <div className="sky-question">
        <div className="sky-bubble">
          <div className="sky-bubble-text">{text}</div>
        </div>
      </div>
    </div>
  )
}

export function Conversation({ name, chat, visible, disabled, send, earlier, open, children }: Props) {
  const { turns, selected, before } = chat
  const zone = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<ComposerEditorHandle>(null)
  const attempt = useRef<AgentMessage | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(false)
  const [fileHint, setFileHint] = useState(false)
  const [target, setTarget] = useState<AgentMessage['replyTo']>()
  const active =
    selected && ['review', 'waiting'].includes(selected.status)
      ? { id: selected.id, revision: selected.revision }
      : undefined
  const stale = !!target && (target.id !== active?.id || target.revision !== active.revision)
  const last = turns.at(-1)?.requestId
  const lastForProject = new Map(turns.filter((turn) => turn.workId).map((turn) => [turn.workId, turn]))
  const latestWork = selected && lastForProject.get(selected.id)
  const tooLong = draft.trim().length > 12000
  const nearEnd = useRef(true)
  const anchor = useRef<{ id: string; height: number; top: number } | undefined>(undefined)
  useComposerRoom(zone)

  useLayoutEffect(() => {
    const el = list.current
    if (!visible || !el) return
    if (anchor.current && anchor.current.id !== turns[0]?.requestId) {
      el.scrollTop = anchor.current.top + el.scrollHeight - anchor.current.height
      anchor.current = undefined
    }
  }, [turns, visible])
  useLayoutEffect(() => {
    const el = list.current
    if (!visible || !el) return
    el.scrollTop = el.scrollHeight
    nearEnd.current = true
  }, [last, visible, sending])
  useLayoutEffect(() => {
    const el = list.current
    if (visible && el && nearEnd.current) {
      const card = el.querySelector<HTMLElement>('.sky-assignment-review')
      // Start a long draft at its heading, even when the previous progress note was one line.
      if (card && card.offsetHeight > el.clientHeight) card.scrollIntoView({ block: 'start' })
      else el.scrollTop = el.scrollHeight
    }
  }, [visible, selected?.revision])

  function change(text: string) {
    if (!draft.trim() || !text.trim()) setTarget(text.trim() ? active : undefined)
    setDraft(text)
    setFileHint(false)
  }

  async function submit() {
    const text = (input.current?.content() ?? draft).trim()
    if (!text || disabled || sending || text.length > 12000 || stale) return
    const previous = attempt.current
    if (
      !previous ||
      previous.text !== text ||
      previous.replyTo?.id !== target?.id ||
      previous.replyTo?.revision !== target?.revision
    )
      attempt.current = { requestId: crypto.randomUUID(), text, replyTo: target }
    setSending(true)
    setFileHint(false)
    const sent = await send(attempt.current!)
    if (sent) {
      setDraft('')
      setTarget(undefined)
      attempt.current = null
    }
    setSending(false)
  }

  return (
    <div className="sky-agent-chat" hidden={!visible}>
      <div className="sky-chat-viewport">
        <div
          className="sky-scroll sky-agent-messages"
          ref={list}
          onScroll={(event) => {
            const el = event.currentTarget
            nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
        >
          {before && (
            <Button
              variant="subtle"
              loading={loading}
              onClick={async () => {
                const el = list.current!
                anchor.current = { id: before, height: el.scrollHeight, top: el.scrollTop }
                setLoading(true)
                await earlier(before)
                setLoading(false)
              }}
            >
              Earlier messages
            </Button>
          )}
          {!turns.length && !sending && (
            <div className="sky-agent-chat-start">
              <h2>Chat with {name}</h2>
              <p>
                Ask a question, request an image or describe a draft you need. {name} can keep working after you leave
                and bring the draft back here for review.
              </p>
              <p>Only what you send here is shared with {name}.</p>
            </div>
          )}
          {turns.map((turn) => {
            const work = turn.workId && chat.items.find((item) => item.id === turn.workId)
            return (
              <Fragment key={turn.requestId}>
                {turn.question && <div className="sky-turn sky-body">{turn.question}</div>}
                <Question text={turn.text} />
                <div className="sky-turn sky-body">{turn.reply}</div>
                {turn.image && (
                  <ChatPicture
                    agent={chat.agent}
                    turn={turn}
                    onLoad={() => {
                      const el = list.current
                      if (el && nearEnd.current) el.scrollTop = el.scrollHeight
                    }}
                  />
                )}
                {turn === latestWork
                  ? children
                  : work &&
                    lastForProject.get(work.id) === turn && (
                      <button className="sky-agent-work-link" onClick={() => open(work.id)}>
                        {work.title} · {work.summary}
                      </button>
                    )}
              </Fragment>
            )
          })}
          {selected && !latestWork && children}
          {sending && (
            <>
              <Question text={attempt.current!.text} />
              <p role="status">
                <Loader size={14} /> {name} is replying…
              </p>
            </>
          )}
        </div>
      </div>
      <div className="sky-composer-zone" ref={zone}>
        {stale ? (
          <div role="alert">
            The work changed while you were writing. Check it before sending.{' '}
            <Button onClick={() => setTarget(active)}>{active ? 'Use latest version' : 'Continue in chat'}</Button>
          </div>
        ) : (
          active &&
          (!draft.trim() || target) && (
            <div className="sky-chat-draft-status">
              {selected?.status === 'review' ? 'Discuss or request changes to ' : 'Reply about '}
              {selected?.title}
            </div>
          )
        )}
        {fileHint && <div role="alert">This chat accepts text. Paste the parts of the file you want to share.</div>}
        {tooLong && <div role="alert">Shorten your message to 12,000 characters.</div>}
        <div className="sky-composer-shell">
          <div className="sky-composer-row">
            <div className="sky-input">
              <ComposerEditor
                ref={input}
                text={sending ? '' : draft}
                placeholder={'Message ' + name}
                disabled={sending}
                onText={change}
                onFiles={() => setFileHint(true)}
                onSubmit={() => void submit()}
              />
            </div>
            <ActionIcon
              variant="primary"
              aria-label="Send"
              loading={sending}
              disabled={disabled || !draft.trim() || tooLong || stale}
              onClick={() => void submit()}
            >
              ↑
            </ActionIcon>
          </div>
        </div>
      </div>
    </div>
  )
}
