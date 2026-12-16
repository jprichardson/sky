import { Buffer } from 'node:buffer'
import type { GoogleClient } from './client.ts'
import { buildMimeMessage } from './mime.ts'
import type { MimeMessageInput } from './mime.ts'
import type { StoredTokens } from './tokens.ts'

// Gmail REST primitives for the google:email commands. The message shape
// mirrors the IMAP pipeline's EmailMessage closely so the notebook-side code
// ports without churn, but this module stays free of notebook concepts
// (follows, day files) the same way calendar.ts stays free of notebook time.
//
// Writes here stop at labels and drafts. Sending and moving mail to Trash
// have separate account permissions in send.ts and trash.ts.

export const GMAIL_API_URL = 'https://gmail.googleapis.com/gmail/v1/users/me'

// gmail.modify is everything except permanent deletion — read, search,
// label/archive, and drafts — so one grant covers the whole google:email
// ladder without a second re-consent.
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify'

/** Grants stored before the Gmail scope was added lack it; callers should say: re-run sky google:auth. */
export function hasGmailScope(tokens: StoredTokens): boolean {
  return tokens.scopes.includes(GMAIL_SCOPE)
}

/** Verify which mailbox the token actually opens before a permission-sensitive write. */
export async function matchesGmailAccount(client: GoogleClient): Promise<boolean> {
  const profile = await client.getJson<{ emailAddress: string }>(`${GMAIL_API_URL}/profile`)
  return profile.emailAddress.toLowerCase() === client.email.toLowerCase()
}

/**
 * Gmail renders the same 64-bit thread id two ways: the REST API uses hex,
 * IMAP's X-GM-THRID uses decimal. Follow files store the decimal form (the
 * rendering the IMAP pipeline wrote first), so both pipelines match the same
 * follows. Convert at this boundary, never store the hex form in notebook
 * state.
 */
export function threadIdToDecimal(apiId: string): string {
  return BigInt(`0x${apiId}`).toString(10)
}

export function threadIdFromDecimal(decimalId: string): string {
  return BigInt(decimalId).toString(16)
}

export interface GmailAddress {
  name?: string
  address?: string
}

export interface GmailAttachment {
  filename: string
  contentType: string
  size: number
  /** Stable MIME part id. Older in-memory capture records may lack it. */
  partId?: string
  /** Opaque id for getAttachment; small attachments can carry data directly instead. */
  attachmentId?: string
  /** Base64url bytes from the message payload; never include this in chat metadata. */
  data?: string
  inline?: boolean
}

export interface GmailMessage {
  /** Gmail API message id (hex). */
  id: string
  /** Gmail API thread id (hex) — use threadIdToDecimal before storing in follow refs. */
  threadId: string
  /** Gmail's arrival timestamp (internalDate) — steadier than the Date header. */
  date?: Date
  subject?: string
  from?: GmailAddress
  replyTo?: GmailAddress[]
  to?: GmailAddress[]
  cc?: GmailAddress[]
  /** Only the sender's copy keeps a Bcc header, so this is mail the account sent. */
  bcc?: GmailAddress[]
  /** RFC 822 Message-ID header. */
  messageId?: string
  inReplyTo?: string
  /** RFC 822 References header value, when present. */
  references?: string
  labelIds: string[]
  snippet?: string
  /** Decoded text/plain body; absent in format=metadata responses. */
  bodyText?: string
  /** Decoded text/html body; absent in format=metadata responses. */
  bodyHtml?: string
  attachments: GmailAttachment[]
}

export interface GmailLabel {
  id: string
  name: string
  type: 'system' | 'user'
}

export interface GmailThreadRef {
  id: string
  snippet?: string
  historyId?: string
}

interface LabelWire {
  id?: string
  name?: string
  type?: string
}

interface LabelsPageWire {
  labels?: LabelWire[]
}

interface ThreadRefWire {
  id?: string
  snippet?: string
  historyId?: string
}

interface ThreadsPageWire {
  threads?: ThreadRefWire[]
  nextPageToken?: string
}

interface HeaderWire {
  name?: string
  value?: string
}

interface BodyWire {
  attachmentId?: string
  size?: number
  data?: string
}

interface PartWire {
  partId?: string
  mimeType?: string
  filename?: string
  headers?: HeaderWire[]
  body?: BodyWire
  parts?: PartWire[]
}

interface MessageWire {
  id?: string
  threadId?: string
  labelIds?: string[]
  snippet?: string
  internalDate?: string
  payload?: PartWire
}

interface ThreadWire {
  messages?: MessageWire[]
}

interface AttachmentWire {
  data?: string
}

interface SendAsListWire {
  sendAs?: Array<{ sendAsEmail?: string; isPrimary?: boolean; verificationStatus?: string }>
}

/** The addresses a mailbox sends as: its own, and every alias its owner verified. */
export async function listSendAs(client: GoogleClient): Promise<string[]> {
  const wire = await client.getJson<SendAsListWire>(`${GMAIL_API_URL}/settings/sendAs`)
  return (wire.sendAs ?? []).flatMap((s) =>
    s.sendAsEmail && (s.isPrimary || s.verificationStatus === 'accepted') ? [s.sendAsEmail] : [],
  )
}

export async function listLabels(client: GoogleClient): Promise<GmailLabel[]> {
  const wire = await client.getJson<LabelsPageWire>(`${GMAIL_API_URL}/labels`)
  return (wire.labels ?? []).flatMap((l) =>
    l.id && l.name
      ? [{ id: l.id, name: l.name, type: l.type === 'system' ? ('system' as const) : ('user' as const) }]
      : [],
  )
}

/** A label's true totals, from labels.get — the numbers Gmail's own UI shows. */
export interface GmailLabelCounts {
  threadsTotal: number
  messagesTotal: number
  threadsUnread: number
  messagesUnread: number
}

export async function getLabelCounts(client: GoogleClient, labelId: string): Promise<GmailLabelCounts> {
  const wire = await client.getJson<{
    threadsTotal?: number
    messagesTotal?: number
    threadsUnread?: number
    messagesUnread?: number
  }>(`${GMAIL_API_URL}/labels/${encodeURIComponent(labelId)}`)
  return {
    threadsTotal: wire.threadsTotal ?? 0,
    messagesTotal: wire.messagesTotal ?? 0,
    threadsUnread: wire.threadsUnread ?? 0,
    messagesUnread: wire.messagesUnread ?? 0,
  }
}

/** Resolve a label display name ("Sky/Follow", "INBOX") to the label; exact match first, then case-insensitive. */
export async function resolveLabel(client: GoogleClient, name: string): Promise<GmailLabel | undefined> {
  const labels = await listLabels(client)
  const exact = labels.find((l) => l.name === name)
  if (exact) return exact
  const lower = name.toLowerCase()
  return labels.find((l) => l.name.toLowerCase() === lower)
}

/** Resolve a label display name ("Sky/Follow") to its API id; exact match first, then case-insensitive. */
export async function resolveLabelId(client: GoogleClient, name: string): Promise<string | undefined> {
  return (await resolveLabel(client, name))?.id
}

/** Create a visible user label if needed, tolerating another sync creating it first. */
export async function ensureLabel(client: GoogleClient, name: string): Promise<GmailLabel> {
  const existing = await resolveLabel(client, name)
  if (existing) return existing
  try {
    const label = await client.postJson<LabelWire>(`${GMAIL_API_URL}/labels`, {
      name,
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show',
    })
    if (!label.id) throw new Error(`Gmail did not return an id for label "${name}"`)
    return { id: label.id, name: label.name ?? name, type: 'user' }
  } catch (error) {
    const concurrent = await resolveLabel(client, name)
    if (concurrent) return concurrent
    throw error
  }
}

/**
 * Thread refs matching a Gmail query and/or label ids, newest-first (the
 * API's own order). Paginates until `limit` (default 100) refs are collected.
 */
export async function listThreads(
  client: GoogleClient,
  options: { q?: string; labelIds?: string[]; limit?: number } = {},
): Promise<GmailThreadRef[]> {
  const limit = options.limit ?? 100
  const threads: GmailThreadRef[] = []
  let pageToken: string | undefined
  do {
    const url = new URL(`${GMAIL_API_URL}/threads`)
    if (options.q) url.searchParams.set('q', options.q)
    for (const id of options.labelIds ?? []) url.searchParams.append('labelIds', id)
    url.searchParams.set('maxResults', String(Math.min(limit - threads.length, 500)))
    if (pageToken) url.searchParams.set('pageToken', pageToken)
    const page = await client.getJson<ThreadsPageWire>(url.toString())
    for (const wire of page.threads ?? []) {
      if (wire.id) threads.push({ id: wire.id, snippet: wire.snippet, historyId: wire.historyId })
    }
    pageToken = page.nextPageToken
  } while (pageToken && threads.length < limit)
  return threads.slice(0, limit)
}

/**
 * All messages in a thread, oldest-first (the API's own order), regardless of
 * which labels the individual messages carry — this is what replaces the IMAP
 * pipeline's separate INBOX scan for unlabeled replies. format=metadata
 * returns headers only; format=full adds decoded bodies and attachment refs.
 */
export async function getThread(
  client: GoogleClient,
  threadId: string,
  options: { format?: 'metadata' | 'full' } = {},
): Promise<GmailMessage[]> {
  const url = new URL(`${GMAIL_API_URL}/threads/${encodeURIComponent(threadId)}`)
  url.searchParams.set('format', options.format ?? 'metadata')
  const wire = await client.getJson<ThreadWire>(url.toString())
  return (wire.messages ?? []).flatMap((m) => {
    const message = normalizeMessage(m)
    return message ? [message] : []
  })
}

export async function getMessage(
  client: GoogleClient,
  messageId: string,
  options: { format?: 'metadata' | 'full' } = {},
): Promise<GmailMessage> {
  const url = new URL(`${GMAIL_API_URL}/messages/${encodeURIComponent(messageId)}`)
  url.searchParams.set('format', options.format ?? 'full')
  const wire = await client.getJson<MessageWire>(url.toString())
  const message = normalizeMessage(wire)
  if (!message) throw new Error(`Gmail message ${messageId} came back without id/threadId`)
  return message
}

export async function getAttachment(
  client: GoogleClient,
  messageId: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const url = `${GMAIL_API_URL}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`
  const wire = await client.getJson<AttachmentWire>(url)
  if (typeof wire.data !== 'string') throw new Error('Gmail returned no attachment data. Retry this attachment.')
  return decodeAttachment(wire.data)
}

/** Both Gmail attachment representations produce checked original bytes. */
export async function getMessageAttachment(
  client: GoogleClient,
  messageId: string,
  attachment: GmailAttachment,
): Promise<Uint8Array> {
  const data = attachment.attachmentId
    ? await getAttachment(client, messageId, attachment.attachmentId)
    : attachment.data !== undefined
      ? decodeAttachment(attachment.data)
      : undefined
  if (!data) throw new Error(`Gmail supplied no downloadable content for ${attachment.filename}.`)
  if (attachment.size > 0 && data.byteLength !== attachment.size)
    throw new Error(`Incomplete attachment: expected ${attachment.size} bytes, received ${data.byteLength}. Retry it.`)
  return data
}

function decodeAttachment(data: string): Uint8Array {
  if (!/^[A-Za-z0-9_+/-]*={0,2}$/.test(data) || data.replace(/=+$/, '').length % 4 === 1)
    throw new Error('Gmail returned invalid attachment data. Retry this attachment.')
  return new Uint8Array(Buffer.from(data, 'base64url'))
}

/**
 * Add/remove labels across every message in a thread. Archiving is
 * removeLabelIds: ['INBOX']; system label ids ('INBOX', 'UNREAD', …) are
 * their own names and need no resolveLabelId.
 */
export async function modifyThread(
  client: GoogleClient,
  threadId: string,
  options: { addLabelIds?: string[]; removeLabelIds?: string[] },
): Promise<void> {
  if (options.addLabelIds?.some((id) => id.toUpperCase() === 'TRASH'))
    throw new Error('Use google:email:trash to move mail to Trash. Label changes cannot do this.')
  await client.postJson<unknown>(`${GMAIL_API_URL}/threads/${encodeURIComponent(threadId)}/modify`, {
    addLabelIds: options.addLabelIds ?? [],
    removeLabelIds: options.removeLabelIds ?? [],
  })
}

export interface GmailDraft {
  /** Draft id (drafts.* endpoints). */
  id: string
  /** The draft's message id — what Gmail's web URLs address. */
  messageId: string
  threadId: string
}

interface DraftWire {
  id?: string
  message?: { id?: string; threadId?: string }
}

/**
 * File a new message under Drafts. drafts.create stores the message and
 * nothing more — it cannot send, and no send primitive exists in this
 * module (see the header comment). A fresh message by default; passing
 * `threadId` (with the reply headers set on the input) files the draft
 * as a reply inside that thread.
 */
export async function createDraft(
  client: GoogleClient,
  input: MimeMessageInput,
  opts: { threadId?: string; retryTransient?: boolean } = {},
): Promise<GmailDraft> {
  const raw = Buffer.from(buildMimeMessage(input), 'utf-8').toString('base64url')
  const message = opts.threadId ? { raw, threadId: opts.threadId } : { raw }
  const wire = await client.postJson<DraftWire>(
    `${GMAIL_API_URL}/drafts`,
    { message },
    { retryTransient: opts.retryTransient },
  )
  if (!wire.id || !wire.message?.id) throw new Error('Gmail draft came back without ids')
  return { id: wire.id, messageId: wire.message.id, threadId: wire.message.threadId ?? wire.message.id }
}

/** One stored draft with its message decoded — the headers a rewrite must carry forward. */
export async function getDraft(
  client: GoogleClient,
  draftId: string,
): Promise<{ draft: GmailDraft; message: GmailMessage }> {
  const wire = await client.getJson<DraftWire>(`${GMAIL_API_URL}/drafts/${encodeURIComponent(draftId)}?format=full`)
  if (!wire.id || !wire.message?.id) throw new Error(`Gmail draft ${draftId} came back without ids`)
  const message = normalizeMessage(wire.message as MessageWire)
  if (!message) throw new Error(`Gmail draft ${draftId} came back without a message`)
  return {
    draft: { id: wire.id, messageId: wire.message.id, threadId: wire.message.threadId ?? wire.message.id },
    message,
  }
}

/**
 * Replace a draft's content in place — drafts.update rewrites the stored
 * message and, like every write in this module, cannot send. The caller
 * carries the headers forward (see getDraft); `threadId` keeps a reply
 * draft inside its thread.
 */
export async function updateDraft(
  client: GoogleClient,
  draftId: string,
  input: MimeMessageInput,
  opts: { threadId?: string } = {},
): Promise<GmailDraft> {
  const raw = Buffer.from(buildMimeMessage(input), 'utf-8').toString('base64url')
  const message = opts.threadId ? { raw, threadId: opts.threadId } : { raw }
  const wire = await client.putJson<DraftWire>(`${GMAIL_API_URL}/drafts/${encodeURIComponent(draftId)}`, { message })
  if (!wire.id || !wire.message?.id) throw new Error('Gmail draft came back without ids')
  return { id: wire.id, messageId: wire.message.id, threadId: wire.message.threadId ?? wire.message.id }
}

/**
 * Gmail web URL opening the draft in compose. authuser picks the account in
 * a multi-login browser (the /u/N index is per browser, not per account).
 */
export function draftUrl(email: string, messageId: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#drafts?compose=${encodeURIComponent(messageId)}`
}

const ADDRESS_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/

/**
 * Recipients as typed — `"Doe, Jane" <jane@example.com>, bob@example.com` —
 * to addresses; blank input is no recipients. Throws naming the first entry
 * that carries no usable email address.
 */
export function parseRecipients(text: string | undefined): GmailAddress[] {
  if (!text?.trim()) return []
  return splitAddressList(text).map((raw) => {
    const parsed = parseAddress(raw)
    if (!parsed?.address || !ADDRESS_RE.test(parsed.address)) {
      throw new Error(`Not an email address: ${raw.trim()}`)
    }
    return parsed
  })
}

function normalizeMessage(wire: MessageWire): GmailMessage | null {
  if (!wire.id || !wire.threadId) return null

  // First occurrence wins — headers can legally repeat.
  const headers = new Map<string, string>()
  for (const h of wire.payload?.headers ?? []) {
    const key = h.name?.toLowerCase()
    if (key && h.value && !headers.has(key)) headers.set(key, h.value)
  }

  const collected: BodyCollector = { attachments: [] }
  collectParts(wire.payload, collected)

  const subject = headers.get('subject')
  const to = parseAddressList(headers.get('to'))
  const cc = parseAddressList(headers.get('cc'))
  const bcc = parseAddressList(headers.get('bcc'))

  return {
    id: wire.id,
    threadId: wire.threadId,
    labelIds: wire.labelIds ?? [],
    snippet: wire.snippet,
    date: wire.internalDate ? new Date(Number(wire.internalDate)) : undefined,
    subject: subject ? decodeEncodedWords(subject) : undefined,
    from: parseAddressList(headers.get('from'))[0],
    replyTo: headers.has('reply-to') ? parseAddressList(headers.get('reply-to')) : undefined,
    to: to.length > 0 ? to : undefined,
    cc: cc.length > 0 ? cc : undefined,
    bcc: bcc.length > 0 ? bcc : undefined,
    messageId: headers.get('message-id'),
    inReplyTo: headers.get('in-reply-to'),
    references: headers.get('references'),
    bodyText: collected.text,
    bodyHtml: collected.html,
    attachments: collected.attachments,
  }
}

type BodyCollector = {
  text?: string
  html?: string
  attachments: GmailAttachment[]
}

function collectParts(part: PartWire | undefined, out: BodyCollector, location = '0'): void {
  if (!part) return
  const mime = (part.mimeType ?? '').toLowerCase()
  const filename = (part.filename ?? '').trim()
  if (filename) {
    const disposition = part.headers?.find((header) => header.name?.toLowerCase() === 'content-disposition')?.value
    out.attachments.push({
      filename,
      contentType: mime || 'application/octet-stream',
      size: part.body?.size ?? 0,
      partId: part.partId || location,
      ...(part.body?.attachmentId ? { attachmentId: part.body.attachmentId } : {}),
      ...(typeof part.body?.data === 'string' ? { data: part.body.data } : {}),
      ...(disposition?.toLowerCase().startsWith('inline') ? { inline: true } : {}),
    })
  } else if (mime === 'text/plain' && out.text === undefined && part.body?.data) {
    out.text = decodeBody(part.body.data)
  } else if (mime === 'text/html' && out.html === undefined && part.body?.data) {
    out.html = decodeBody(part.body.data)
  }
  for (const [index, child] of (part.parts ?? []).entries()) collectParts(child, out, `${location}.${index}`)
}

/** Capture policy only: chat still exposes inline images so an attached scan cannot disappear. */
export function isInlineSignatureAttachment(attachment: GmailAttachment): boolean {
  return attachment.inline === true && /^image\d+\.\w+$/i.test(attachment.filename)
}

/** Gmail body data is URL-safe base64. Decoded as UTF-8, matching the IMAP pipeline's tolerance for other charsets. */
function decodeBody(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf-8')
}

/**
 * RFC 2047 encoded-words arrive raw in API header values (the IMAP envelope
 * decoded them for us); decode B and Q encodings for display parity.
 */
function decodeEncodedWords(value: string): string {
  if (!value.includes('=?')) return value
  // Whitespace between adjacent encoded words is transport padding, not content.
  const joined = value.replace(/(\?=)\s+(=\?)/g, '$1$2')
  return joined.replace(
    /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi,
    (match, charset: string, encoding: string, text: string) => {
      try {
        const bytes =
          encoding.toLowerCase() === 'b'
            ? Buffer.from(text, 'base64')
            : Buffer.from(
                text
                  .replace(/_/g, ' ')
                  .replace(/=([0-9a-f]{2})/gi, (_hex, hex: string) => String.fromCharCode(parseInt(hex, 16))),
                'latin1',
              )
        return new TextDecoder(charset.toLowerCase()).decode(bytes)
      } catch {
        return match
      }
    },
  )
}

function parseAddressList(value: string | undefined): GmailAddress[] {
  if (!value) return []
  return splitAddressList(value).flatMap((raw) => {
    const address = parseAddress(raw)
    return address ? [address] : []
  })
}

/** Split on commas outside double quotes — display names may contain them ("Doe, Jane" <jane@example.com>). */
function splitAddressList(value: string): string[] {
  const parts: string[] = []
  let current = ''
  let inQuotes = false
  for (const ch of value) {
    if (ch === '"') inQuotes = !inQuotes
    if (ch === ',' && !inQuotes) {
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  parts.push(current)
  return parts.map((p) => p.trim()).filter(Boolean)
}

function parseAddress(raw: string): GmailAddress | undefined {
  const angled = raw.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/)
  if (angled) {
    const name = decodeEncodedWords((angled[1] ?? '').replace(/^"|"$/g, '').trim())
    return { ...(name ? { name } : {}), address: (angled[2] ?? '').trim() }
  }
  const bare = raw.trim().replace(/^<|>$/g, '')
  if (!bare) return undefined
  return bare.includes('@') ? { address: bare } : { name: decodeEncodedWords(bare) }
}
