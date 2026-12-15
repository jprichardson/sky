import { ActionIcon, Button, Tooltip } from '@mantine/core'
import { Lexer, type Token } from 'marked'
import { createContext, type ReactNode, useContext, useRef, useState } from 'react'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import { stageChatDraft } from '../chat/chatDraft.ts'
import { fileHref, resolvePath } from '../explorer/explorer.tsx'
import type { DayItem, DayRef } from './day.tsx'

type HelpItem = DayItem | NeedsResponseItem

function markdownHref(href: string): string {
  return href.replaceAll('(', '%28').replaceAll(')', '%29')
}

function quoteMarkdown(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n')
}

/** Copied item links still open from the source day, including links in its notes. */
function itemMarkdown(raw: string, source: string | null): string {
  if (!source) return raw
  const directory = source.split('/').slice(0, -1).join('/')
  const href = (value: string) => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(value)) return value
    const [, encoded, suffix] = /^([^?#]*)(.*)$/.exec(value)!
    let file = encoded
    try {
      file = decodeURIComponent(encoded)
    } catch {
      // A literal percent sign can be part of a filename.
    }
    return fileHref(file ? resolvePath(directory, file).replace(/^\/+/, '') : source) + suffix
  }
  const render = (token: Token): string => {
    if (token.type === 'link' || token.type === 'image') {
      const label = token.type === 'image' ? token.text : (token.tokens?.map(render).join('') ?? token.text)
      const title = token.title ? ` "${token.title.replace(/"/g, '&quot;')}"` : ''
      const url = markdownHref(href(token.href))
      return `${token.type === 'image' ? '!' : ''}[${label}](${url}${title})`
    }
    const children = token.type === 'list' ? token.items : 'tokens' in token ? token.tokens : []
    let cursor = 0
    let result = ''
    for (const child of children ?? []) {
      const at = token.raw.indexOf(child.raw, cursor)
      if (at < 0) continue
      result += token.raw.slice(cursor, at) + render(child)
      cursor = at + child.raw.length
    }
    return result + token.raw.slice(cursor)
  }
  return Lexer.lex(raw).map(render).join('')
}

export function helpMessage(item: DayItem, day: DayRef, href: string | null): string {
  return [
    `Help me get this done: ${itemMarkdown(item.text, day.dayRelativePath)}`,
    'Use the context available to you and take the next useful step. Ask me for any information or decisions you need.',
    `From ${item.list} on ${day.ymd}${item.time ? ` at ${item.time}` : ''}.`,
    day.dayRelativePath ? `Source: [Day file](${fileHref(day.dayRelativePath)}).` : '',
    `Original item and notes:\n\n${quoteMarkdown(itemMarkdown(item.raw, day.dayRelativePath))}`,
    href ? `Related: [${item.link?.title ?? item.text}](${href})` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function responseHelpMessage(item: NeedsResponseItem): string {
  const conversation = item.contextLabel ? ` (${item.contextLabel})` : ''
  return [
    `Help me draft a reply to ${item.sender} on ${item.source}${conversation}.`,
    'Use the original conversation for context where available. Draft the reply here for me to review and ask me for any details or decisions you need.',
    item.summary
      ? `Message preview from ${item.requestLocal ?? item.receivedLocal}\n\n${quoteMarkdown(item.summary)}`
      : '',
    item.href ? `[Original conversation](${markdownHref(item.href)})` : '',
    item.savedPath ? `[Saved conversation](${markdownHref(fileHref(item.savedPath))})` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Opens a temporary chat with the request staged in its composer; sending stays the person's action. */
export async function openItemHelpChat(
  message: string,
  onOpen: (id: string) => void,
  {
    isCurrent = () => true,
    request = fetch,
    stage = stageChatDraft,
    createId = () => crypto.randomUUID(),
  }: {
    isCurrent?: () => boolean
    request?: typeof fetch
    stage?: (id: string, text: string) => string | null
    createId?: () => string
  } = {},
): Promise<void> {
  // An ephemeral routing key keeps private task text out of browser URLs.
  // If the person later saves, the chat's existing naming flow names its file.
  const id = createId()
  const response = await request(`/chat/${id}/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ saves: false }),
  })
  const body = (await response.json().catch(() => ({}))) as { saves?: boolean; message?: string }
  if (!response.ok || body.saves !== false)
    throw new Error(body.message ?? 'Could not open a temporary chat. Try again.')
  if (!isCurrent()) return
  const error = stage(id, message)
  if (error) throw new Error(error)
  onOpen(id)
}

/** Opens a temporary chat with the request in its composer; sending stays the person's action. */
export function useItemHelpChat(route: string, onOpen: (id: string) => void) {
  const currentRoute = useRef(route)
  currentRoute.current = route

  return (message: string) => {
    const sourceRoute = route
    return openItemHelpChat(message, onOpen, { isCurrent: () => currentRoute.current === sourceRoute })
  }
}

const HelpContext = createContext<{
  start: (item: HelpItem, href: string | null) => void
  busy: boolean
} | null>(null)

export function DayItemHelp({
  day,
  onStart,
  children,
}: {
  day: DayRef | null
  onStart?: (message: string) => Promise<void>
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const starting = useRef(false)
  const start = async (item: HelpItem, href: string | null) => {
    if (!day || !onStart || starting.current) return
    starting.current = true
    setBusy(true)
    setError(null)
    const response = 'sender' in item
    try {
      await onStart(response ? responseHelpMessage(item) : helpMessage(item, day, href))
    } catch (problem) {
      const message = problem instanceof Error ? problem.message : 'Could not open a temporary chat. Try again.'
      setError(response ? `Reply to ${item.sender} — ${message}` : message)
    } finally {
      starting.current = false
      setBusy(false)
    }
  }
  return (
    <HelpContext.Provider value={day && onStart ? { start, busy } : null}>
      {children}
      {error && (
        <div className="sky-undo sky-item-help-error" role="alert">
          <span>{error}</span>
          <Button size="compact-sm" onClick={() => setError(null)}>
            Dismiss
          </Button>
        </div>
      )}
    </HelpContext.Provider>
  )
}

export function ItemHelpButton({
  item,
  href = null,
  disabled,
  label = false,
}: {
  item: HelpItem
  href?: string | null
  disabled: boolean
  label?: boolean
}) {
  const help = useContext(HelpContext)
  if (!help) return null
  if (label)
    return (
      <Button
        variant="secondary"
        className="sky-item-help-link"
        disabled={disabled || help.busy}
        onClick={() => help.start(item, href)}
      >
        Get Sky’s help
      </Button>
    )
  return (
    <Tooltip label="Get Sky’s help" withArrow events={{ hover: true, focus: true, touch: false }}>
      <ActionIcon
        variant="primary-quiet"
        size={32}
        className="sky-item-help"
        aria-label="Get Sky’s help"
        disabled={disabled || help.busy}
        onClick={() => help.start(item, href)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" />
        </svg>
      </ActionIcon>
    </Tooltip>
  )
}
