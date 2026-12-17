import { Menu, UnstyledButton } from '@mantine/core'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { mentionSlot, slackMentionTemplate, type SlackMention } from '#lib/messaging/slackMentions.ts'
import { escapeHtml } from '../editor/wysiwyg/html.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { chatLinkHref } from './chatLinks.ts'
import './SlackMentionPreview.css'

type Props = {
  text: string
  mentions: SlackMention[]
  busy: boolean
  raw: boolean
  choose: (index: number, personId: string) => void
}

function Mention({ mention, busy, choose }: { mention: SlackMention; busy: boolean; choose: (id: string) => void }) {
  const { token, candidates, selected } = mention
  const person = selected === 'text' ? undefined : selected
  const label = person ? `@${person.name}` : token
  const title = person
    ? `${token} → ${person.name} · ${person.handle ?? person.id}`
    : selected
      ? `${token} as plain text`
      : `Choose who to mention for ${token}`
  return (
    <Menu radius="lg" width={282} shadow="md" position="bottom-start" zIndex={400}>
      <Menu.Target>
        <UnstyledButton
          className="sky-mention"
          data-state={person ? 'person' : (selected ?? 'missing')}
          disabled={busy}
          aria-label={title}
          title={title}
        >
          {label}
          {!selected && (
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
              <path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          )}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown className="sky-send-menu sky-mention-menu">
        <Menu.Label>{candidates.length ? `Mention for ${token}` : `No match for ${token}`}</Menu.Label>
        {candidates.map(({ id, name, handle }) => (
          <Menu.Item key={id} onClick={() => choose(id)} rightSection={person?.id === id && '✓'}>
            {name}
            <small>{handle ?? id}</small>
          </Menu.Item>
        ))}
        <Menu.Divider />
        <Menu.Item onClick={() => choose('text')} rightSection={selected === 'text' && '✓'}>
          Keep as plain text
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  )
}

function messageHtml(text: string, mentions: SlackMention[]) {
  // Only numeric slots enter the HTML. React renders all user-provided names, handles and labels.
  const source = slackMentionTemplate(text, mentions)
  const slots = (html: string) => html.replace(mentionSlot, '<span data-mention="$1"></span>')
  const html = renderStatic(source, chatLinkHref)
  // Markdown can hide reference definitions or consume a token in a link. Every ping must stay visible.
  if (/<[^>]*\u0001/.test(html) || html.match(mentionSlot)?.join() !== source.match(mentionSlot)?.join())
    return `<pre class="sky-send-source">${slots(escapeHtml(source))}</pre>`
  return slots(html)
}

export function SlackMentionPreview({ text, mentions, busy, choose, raw }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const [slots, setSlots] = useState<HTMLElement[]>([])
  const html = useMemo(() => messageHtml(text, mentions), [text, mentions])
  useLayoutEffect(() => {
    setSlots([...root.current!.querySelectorAll<HTMLElement>('[data-mention]')])
  }, [html])
  return (
    <>
      {mentions.some(({ selected }) => !selected) && (
        <p className="sky-mention-help" role="status">
          {raw
            ? 'Switch to Formatted to check mentions.'
            : 'Choose a person or keep the highlighted names as plain text.'}
        </p>
      )}
      {raw && <pre className="sky-send-source">{text}</pre>}
      <div ref={root} hidden={raw}>
        <RenderedHtml html={html} className="sky-send-message sky-rendered" />
        {slots.map((slot, position) => {
          const index = Number(slot.dataset.mention)
          const mention = mentions[index]
          return (
            mention &&
            createPortal(
              <Mention mention={mention} busy={busy} choose={(id) => choose(index, id)} />,
              slot,
              String(position),
            )
          )
        })}
      </div>
    </>
  )
}
