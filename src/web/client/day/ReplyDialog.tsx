import { ActionIcon, Button, Drawer, Loader, Modal, Textarea, UnstyledButton } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useRef, useState } from 'react'
import { hasReplyPlaceholder } from '#lib/needsResponse/replyPlaceholder.ts'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import { SendReview } from '../chat/SendReview.tsx'
import { fileHref } from '../explorer/explorer.tsx'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { WritingDraftEditor } from '../writing/writingDraft.tsx'
import { ServiceLogo } from './ServiceLogo.tsx'
import { useReply } from './useReply.ts'
import './ReplyDialog.css'

function Arrow({ back = false }: { back?: boolean }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={back ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'} />
    </svg>
  )
}

function Source({ item, open }: { item: NeedsResponseItem; open: () => void }) {
  const href = item.href ?? (item.savedPath ? fileHref(item.savedPath) : null)
  if (item.openInApp)
    return (
      <UnstyledButton className="sky-reply-link" onClick={open}>
        Open in Beeper ↗
      </UnstyledButton>
    )
  return href ? (
    <a className="sky-reply-link" href={href} target="_blank" rel="noopener noreferrer">
      Open {item.href ? item.source : 'saved conversation'} ↗
    </a>
  ) : null
}

function Direction({
  busy,
  stop,
  finish,
  revise,
}: {
  busy: boolean
  stop: () => void
  finish: () => void
  revise: (instruction: string) => void
}) {
  const [instruction, setInstruction] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    input.current?.focus()
  }, [])
  const submit = () => {
    if (!busy && instruction.trim()) revise(instruction.trim())
  }
  return (
    <form
      className="sky-reply-direction"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="sky-reply-line">
        <strong>Work on this with Ghostwriter</strong>
        <UnstyledButton className="sky-reply-link" type="button" onClick={busy ? stop : finish}>
          {busy ? 'Stop' : 'Done'}
        </UnstyledButton>
      </div>
      <div className="sky-reply-ideas">
        {['Make it shorter', 'Make it warmer', 'Ask for more details', 'Suggest another approach'].map((idea) => (
          <Button
            key={idea}
            variant="primary-quiet"
            type="button"
            size="compact-sm"
            disabled={busy}
            onClick={() => {
              setInstruction(idea)
              input.current?.focus()
            }}
          >
            {idea}
          </Button>
        ))}
      </div>
      <div className="sky-reply-input">
        <Textarea
          ref={input}
          autosize
          minRows={1}
          maxRows={6}
          maxLength={4000}
          aria-label="Directions for Ghostwriter"
          placeholder="What would you like to change?"
          disabled={busy}
          value={instruction}
          onChange={(event) => setInstruction(event.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <Button size="sm" variant="primary" type="submit" disabled={!instruction.trim()} loading={busy}>
          Rewrite
        </Button>
      </div>
    </form>
  )
}

export function ReplyDialog({
  item,
  items,
  close,
  select,
  open,
  onSent,
}: {
  item: NeedsResponseItem
  items: NeedsResponseItem[]
  close: () => void
  select: (next: NeedsResponseItem) => void
  open: (item: NeedsResponseItem) => void
  onSent: () => void
}) {
  const reply = useReply(item, onSent)
  const { view, busy, working, approval, problem } = reply
  const [pane, setPane] = useState<'draft' | 'thread' | 'why'>('draft')
  const [editing, setEditing] = useState(false)
  const [own, setOwn] = useState('')
  const [manual, setManual] = useState(false)
  const phone = useMediaQuery('(max-width: 720px)')
  const root = useRef<HTMLDivElement>(null)
  const draft = view?.draft
  const unfinished = hasReplyPlaceholder(draft?.versions.at(-1)?.text ?? '')
  const context = view?.context
  const message = context?.messages.find((m) => m.requested)
  const shown = items.find((row) => row.id === item.id)
  const outdated = !shown || shown.version !== item.version
  const index = items.findIndex((row) => row.id === item.id)
  const heading =
    pane === 'thread'
      ? 'Conversation with ' + item.sender
      : pane === 'why'
        ? 'What Sky checked'
        : 'Reply to ' + item.sender
  const locked = busy === 'send' || busy === 'change' || busy === 'write'
  const original = message?.body || item.summary || 'Open the original conversation for the full message.'
  const subject = item.source === 'Gmail' && !item.contextLabel ? original.match(/^Subject: ([^\n]+)\n/) : null
  const topic = item.contextLabel || subject?.[1] || item.source
  const text = subject ? original.slice(subject[0].length).trim() || item.summary : original
  useDialogTitle('sky · ' + heading + (pane === 'why' ? ' · ' + item.sender : '') + ' · ' + item.source)
  useEffect(() => {
    const dialog = root.current?.closest('[role="dialog"]')
    if (dialog) dialog.scrollTop = 0
  }, [pane])
  useEffect(() => {
    if (editing || working || manual)
      root.current
        ?.querySelector('.sky-writing-draft-edit,.sky-reply-direction,.sky-reply-manual')
        ?.scrollIntoView({ block: 'nearest' })
  }, [editing, working, manual])
  const title = (
    <span className="sky-reply-title" tabIndex={-1} data-autofocus="">
      {pane !== 'draft' && (
        <ActionIcon aria-label="Back to reply" onClick={() => setPane('draft')}>
          <Arrow back />
        </ActionIcon>
      )}
      <span>{heading}</span>
      {pane === 'draft' && items.length > 1 && index >= 0 && (
        <span className="sky-reply-stepper">
          <ActionIcon
            size="lg"
            disabled={locked || index === 0}
            aria-label="Previous reply"
            onClick={() => select(items[index - 1])}
          >
            <Arrow back />
          </ActionIcon>
          <span>
            {index + 1} of {items.length}
          </span>
          <ActionIcon
            size="lg"
            disabled={locked || index >= items.length - 1}
            aria-label="Next reply"
            onClick={() => select(items[index + 1])}
          >
            <Arrow />
          </ActionIcon>
        </span>
      )}
    </span>
  )
  const source = <Source item={item} open={() => open(item)} />
  const classes = {
    content: 'sky-reply-dialog',
    body: 'sky-reply-main',
    header: 'sky-reply-header',
    title: 'sky-reply-heading',
    close: 'sky-reply-close',
  }
  const common = {
    opened: true,
    title,
    onClose: () => {
      if (!locked) close()
    },
    withCloseButton: !locked,
    closeButtonProps: { 'aria-label': 'Close reply' },
    classNames: classes,
  }
  const content = (
    <div ref={root}>
      {outdated && (
        <div className="sky-reply-issue" role="status">
          {shown
            ? 'New messages arrived. Check the updated request before replying.'
            : 'This request is no longer waiting. No reply can be sent from this view.'}
          {shown && (
            <Button size="compact-sm" onClick={() => select(shown)}>
              View current request
            </Button>
          )}
        </div>
      )}
      {pane === 'thread' && (
        <section className="sky-reply-transcript">
          <div className="sky-reply-line">
            <ServiceLogo service={item.source} />
            <strong>{topic}</strong>
            {source}
          </div>
          {context?.prior && (
            <div>
              <strong>Earlier in the conversation</strong>
              <p>{context.prior}</p>
            </div>
          )}
          {context?.messages.map((m, i) => (
            <div key={i} data-request={m.requested || undefined}>
              <div className="sky-reply-line">
                <strong>{m.from}</strong>
                <time>{m.time}</time>
              </div>
              <p>{m.body}</p>
            </div>
          ))}
        </section>
      )}
      {pane === 'why' && view?.plan && (
        <section className="sky-reply-transcript">
          <div>
            <strong>Why this reply</strong>
            <p>{view.plan.reason}</p>
          </div>
          <div>
            <strong>Source messages</strong>
            <p>{text}</p>
            <div className="sky-reply-line">
              <UnstyledButton className="sky-reply-link" onClick={() => setPane('thread')}>
                Read conversation <Arrow />
              </UnstyledButton>
              {source}
            </div>
          </div>
        </section>
      )}
      <div hidden={pane !== 'draft'}>
        <div className="sky-reply-source">
          <div className="sky-reply-line">
            <ServiceLogo service={item.source} />
            <strong>{topic}</strong>
            <time>{(message?.time ?? item.requestLocal ?? item.receivedLocal).slice(11)}</time>
            {context ? (
              <UnstyledButton className="sky-reply-link" onClick={() => setPane('thread')}>
                {context.prior
                  ? 'Conversation'
                  : context.messages.length > 1
                    ? context.messages.length + ' messages'
                    : 'Original message'}
                <Arrow />
              </UnstyledButton>
            ) : (
              source
            )}
          </div>
          <p>{text}</p>
          {context && message && context.messages.at(-1) !== message && (
            <div className="sky-reply-latest">Latest · {context.messages.at(-1)?.body}</div>
          )}
        </div>
        {view?.plan && (
          <section className="sky-reply-take">
            <div className="sky-reply-line">
              <img src="/favicon.png" alt="" />
              <strong>Sky’s take</strong>
              <UnstyledButton className="sky-reply-link" onClick={() => setPane('why')}>
                What Sky checked <Arrow />
              </UnstyledButton>
            </div>
            <p>{view.plan.take}</p>
          </section>
        )}
        {unfinished && !editing && (
          <p className="sky-reply-issue" role="alert">
            This reply still has a placeholder. Edit it before sending.
          </p>
        )}
        {(problem || view?.problem) && (
          <div role="alert" className="sky-reply-issue">
            <span>
              {item.sender} · {problem || view?.problem}
            </span>
            <div>
              {source}{' '}
              {!busy && !reply.uncertain && (
                <Button size="compact-sm" onClick={reply.reload}>
                  Reload reply
                </Button>
              )}
            </div>
          </div>
        )}
        {!draft && busy && (
          <p className="sky-reply-loading" role="status">
            <Loader size="sm" />
            {busy === 'open'
              ? 'Loading conversation…'
              : busy === 'write'
                ? 'Saving draft…'
                : 'Sky is checking the context and drafting a reply…'}
            {busy === 'compose' && (
              <Button
                size="compact-sm"
                onClick={() => {
                  reply.stop()
                  setManual(true)
                }}
              >
                Write my own
              </Button>
            )}
          </p>
        )}
        {!draft && view && !busy && !manual && !outdated && (
          <Button onClick={() => setManual(true)}>Write my own reply</Button>
        )}
        {!draft && manual && (
          <div className="sky-reply-manual">
            <Textarea
              autosize
              minRows={4}
              maxRows={12}
              value={own}
              maxLength={40000}
              label={'Your reply to ' + item.sender}
              onChange={(e) => setOwn(e.currentTarget.value)}
            />
            <Button
              variant="primary"
              size="sm"
              disabled={!!busy || outdated || !own.trim()}
              onClick={() => reply.write(own)}
            >
              Save draft
            </Button>
          </div>
        )}
        {draft && (
          <div className="sky-reply-frame">
            <WritingDraftEditor
              draft={draft}
              unsaved={draft.unsaved}
              mutate={reply.mutate}
              onChange={reply.update}
              onEditingChange={setEditing}
              disabled={!!busy || outdated || reply.uncertain}
              onAsk={() => reply.setWorking(!working)}
              sendControls={(disabled) => (
                <div className="sky-send">
                  <UnstyledButton
                    className="sky-send-service"
                    title="View conversation"
                    onClick={() => setPane('thread')}
                  >
                    <ServiceLogo service={item.source} />
                    <span className="sky-send-name">{item.source}</span>
                  </UnstyledButton>
                  <UnstyledButton
                    className="sky-send-target"
                    disabled={disabled || unfinished || !!draft.versions.at(-1)?.deliveries?.length}
                    title="Review the recipient and exact reply"
                    aria-label={'Review reply to ' + item.sender}
                    onClick={reply.review}
                  >
                    {busy === 'review' ? (
                      <Loader color="currentColor" size={14} />
                    ) : (
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 11 21 3l-8 18-2-8-8-2Zm8 2 10-10" />
                      </svg>
                    )}
                    Send
                  </UnstyledButton>
                </div>
              )}
            />
            {working && !editing && (
              <Direction
                busy={busy === 'rewrite'}
                stop={reply.stop}
                finish={() => reply.setWorking(false)}
                revise={reply.rewrite}
              />
            )}
          </div>
        )}
      </div>
      {pane !== 'draft' && (
        <div className="sky-reply-return">
          <Button onClick={() => setPane('draft')}>Back to reply</Button>
        </div>
      )}
    </div>
  )
  return (
    <>
      {phone ? (
        <Drawer {...common} position="bottom" size="auto">
          {content}
        </Drawer>
      ) : (
        <Modal {...common} centered yOffset="4dvh" xOffset="3vw">
          {content}
        </Modal>
      )}
      {approval && (
        <SendReview
          review={approval.review}
          saveDraft={false}
          chooseMention={reply.choose}
          busy={!!busy}
          disabled={!!busy || outdated}
          cancel={reply.dismiss}
          back={reply.dismiss}
          confirm={reply.send}
        />
      )}
    </>
  )
}
