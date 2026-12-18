import type { GmailMessage, GmailThreadRef } from '#lib/google/gmail.ts'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { hash } from '#lib/outbox/files.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { requestWindow, unansweredMessages } from './exchange.ts'
import { NEEDS_RESPONSE_EXPIRY_DAYS } from './score.ts'
import { isAutomatedSender, isOwnerAuthor, isSenderEligible, resolveSender, type SenderLookup } from './sender.ts'
import type { AnsweredExchange, CachedGmailThread, NeedsResponseCandidate } from './types.ts'

export const GMAIL_INBOX_THREAD_LIMIT = 50
const GMAIL_CACHE_VERSION = 5
const MAX_EMAIL_SUMMARY_CHARS = 120

export interface GmailInboxClient {
  listAccounts: () => Promise<string[]>
  listThreads: (account: string, options: { q: string; limit: number }) => Promise<GmailThreadRef[]>
  getThread: (account: string, threadId: string, format: 'metadata' | 'full') => Promise<GmailMessage[]>
}

export interface ScanGmailInboxOptions {
  client: GmailInboxClient
  previousCache: Readonly<Record<string, CachedGmailThread>>
  now: Instant
  timezone: string
  ownerNames: readonly string[]
  ownerAddresses: readonly string[]
  senderLookup: SenderLookup
  lookbackDays?: number
  pending?: ReadonlyMap<string, ReadonlySet<string>>
  limitPerAccount?: number
}

export interface ScanGmailInboxResult {
  candidates: NeedsResponseCandidate[]
  /** Threads the owner has answered, with the reply's own time. */
  exchanges: AnsweredExchange[]
  nextCache: Record<string, CachedGmailThread>
  threadsChecked: number
  errors: string[]
}

function messageInstant(msg: GmailMessage): Instant | null {
  if (!msg.date) return null
  const ms = msg.date.getTime()
  if (!Number.isFinite(ms)) return null
  return Instant.fromEpochMilliseconds(ms)
}

function formatLocal(instant: Instant, timezone: string): string {
  const zdt = instant.toZonedDateTimeISO(timezone)
  const y = String(zdt.year).padStart(4, '0')
  const mo = String(zdt.month).padStart(2, '0')
  const d = String(zdt.day).padStart(2, '0')
  const h = String(zdt.hour).padStart(2, '0')
  const mi = String(zdt.minute).padStart(2, '0')
  return `${y}-${mo}-${d} ${h}:${mi}`
}

function isOwnerMessage(
  msg: GmailMessage,
  account: string,
  ownerNames: readonly string[],
  ownerAddresses: readonly string[],
): boolean {
  if (msg.labelIds.includes('SENT')) return true
  const addresses = [...ownerAddresses, account]
  const fromEmail = msg.from?.address?.trim()
  if (fromEmail && isOwnerAuthor(fromEmail, ownerNames, addresses)) return true
  const fromName = msg.from?.name?.trim()
  if (fromName && isOwnerAuthor(fromName, ownerNames, addresses)) return true
  return false
}

/** The reply that answered a thread's last inbound message, when the owner's message is the newest. */
function answeredExchange(
  id: string,
  messages: readonly GmailMessage[],
  account: string,
  ownerNames: readonly string[],
  ownerAddresses: readonly string[],
): AnsweredExchange | null {
  const lastInbound = messages.findLastIndex((msg) => !isOwnerMessage(msg, account, ownerNames, ownerAddresses))
  const inbound = messages[lastInbound]
  const reply = messages[lastInbound + 1]
  if (!inbound || !reply) return null
  if (isAutomatedSender({ name: inbound.from?.name, email: inbound.from?.address, labels: inbound.labelIds })) {
    return null
  }
  const lastInboundAt = messageInstant(inbound)
  const repliedAt = messageInstant(reply)
  if (!lastInboundAt || !repliedAt) return null
  return { id, lastInboundAt: lastInboundAt.toString(), repliedAt: repliedAt.toString(), direct: true }
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

export function cleanBody(msg: GmailMessage): string {
  const raw = msg.bodyText?.trim() || (msg.bodyHtml ? stripHtml(msg.bodyHtml) : '') || msg.snippet?.trim() || ''
  // Trim quoted reply chains (lines starting with ">") so Jev focuses on the actual new content.
  const withoutQuotes = raw
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n')
    .trim()
  return (withoutQuotes || raw).slice(0, 2_500)
}

function emailSummary(subject: string | undefined, snippet: string | undefined): string {
  const cleanSubject = (subject ?? '').replace(/^(?:(?:re|fwd|fw)\s*:\s*)+/i, '').trim()
  const cleanSnippet = (snippet ?? '').replace(/\s+/g, ' ').trim()
  const chosen = cleanSubject || cleanSnippet || '(No subject)'
  if (chosen.length <= MAX_EMAIL_SUMMARY_CHARS) return chosen
  return `${chosen.slice(0, MAX_EMAIL_SUMMARY_CHARS - 1).trimEnd()}…`
}

function buildEmailTranscript(messages: readonly GmailMessage[], timezone: string): string {
  const recent = messages.slice(-2)
  const parts = recent.map((msg) => {
    const instant = messageInstant(msg)
    const when = instant ? formatLocal(instant, timezone) : ''
    const from = msg.from?.name || msg.from?.address || 'Unknown'
    const subject = msg.subject ? `Subject: ${msg.subject}\n` : ''
    return `[${when}] ${from}:\n${subject}${cleanBody(msg)}`
  })
  return parts.join('\n\n---\n\n').slice(-2_000)
}

/**
 * Read-only scan of every connected Gmail account's `INBOX` over the rolling 7-day window.
 *
 * Does NOT require a `sky/follow` label and never modifies Gmail labels or drafts.
 * Uses `thread.historyId` caching so unchanged threads cost zero `getThread` calls.
 */
export async function scanGmailInbox(options: ScanGmailInboxOptions): Promise<ScanGmailInboxResult> {
  const lookbackDays = options.lookbackDays ?? NEEDS_RESPONSE_EXPIRY_DAYS
  const limitPerAccount = options.limitPerAccount ?? GMAIL_INBOX_THREAD_LIMIT
  const cutoffMs = options.now.epochMilliseconds - lookbackDays * 24 * 3_600_000
  const pruneBeforeMs = options.now.epochMilliseconds - 14 * 24 * 3_600_000
  const nowStr = options.now.toString()

  const nextCache: Record<string, CachedGmailThread> = {}
  for (const [key, entry] of Object.entries(options.previousCache)) {
    try {
      if (Instant.from(entry.checkedAt).epochMilliseconds >= pruneBeforeMs) {
        nextCache[key] = entry
      }
    } catch {
      // Drop malformed timestamps
    }
  }

  const candidates: NeedsResponseCandidate[] = []
  const exchanges: AnsweredExchange[] = []
  const errors: string[] = []
  let threadsChecked = 0
  const noteReply = (id: string, messages: readonly GmailMessage[], account: string) => {
    const exchange = answeredExchange(id, messages, account, options.ownerNames, options.ownerAddresses)
    if (exchange && Instant.from(exchange.repliedAt).epochMilliseconds >= cutoffMs) exchanges.push(exchange)
  }

  let accounts: string[]
  try {
    accounts = await options.client.listAccounts()
  } catch (error) {
    return {
      candidates: [],
      exchanges: [],
      nextCache,
      threadsChecked: 0,
      errors: [error instanceof Error ? error.message : String(error)],
    }
  }

  const query = `in:inbox newer_than:${lookbackDays}d`

  for (const account of accounts) {
    const accountKey = account.toLowerCase()
    let refs: GmailThreadRef[]
    try {
      refs = await options.client.listThreads(account, { q: query, limit: limitPerAccount })
    } catch (error) {
      errors.push(`Gmail (${account}): ${error instanceof Error ? error.message : String(error)}`)
      continue
    }

    const seenInInbox = new Set<string>()

    for (const ref of refs) {
      const id = `Email:${accountKey}:${ref.id}`
      seenInInbox.add(id)

      // Fast path: unchanged historyId + cache version reuses the cached classification without fetching the thread.
      const cached = nextCache[id]
      if (
        cached &&
        ref.historyId &&
        cached.historyId === ref.historyId &&
        (cached.cacheVersion === GMAIL_CACHE_VERSION ||
          (cached.cacheVersion && cached.cacheVersion >= 2 && cached.status !== 'active'))
      ) {
        if (cached.status === 'active' && cached.candidate) {
          const received = Instant.from(cached.candidate.receivedAt)
          if (received.epochMilliseconds >= cutoffMs) {
            candidates.push(cached.candidate)
          }
        }
        continue
      }

      threadsChecked++
      let metaMessages: GmailMessage[]
      try {
        metaMessages = await options.client.getThread(account, ref.id, 'metadata')
      } catch (error) {
        errors.push(`Gmail (${account}) thread ${ref.id}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }

      const historyId = ref.historyId ?? hash(metaMessages.map((m) => m.id).join(','))
      const nonDrafts = metaMessages.filter((m) => !m.labelIds.includes('DRAFT'))
      if (nonDrafts.length === 0) {
        nextCache[id] = { historyId, status: 'ignored', checkedAt: nowStr, cacheVersion: GMAIL_CACHE_VERSION }
        continue
      }

      const isOwner = (msg: GmailMessage) => isOwnerMessage(msg, account, options.ownerNames, options.ownerAddresses)
      const windowOf = (messages: GmailMessage[]) =>
        requestWindow(
          messages,
          options.pending && (options.pending.get(id) ?? new Set()),
          isOwner,
          (msg) => msg.id,
          (msg) => {
            const sent = messageInstant(msg)
            return sent ? { repliedAt: sent.toString(), body: cleanBody(msg) } : null
          },
        )
      const lastMsg = nonDrafts.findLast((message) => !isOwner(message))
      if (!lastMsg || windowOf(nonDrafts).start === nonDrafts.length) {
        noteReply(id, nonDrafts, account)
        nextCache[id] = { historyId, status: 'replied', checkedAt: nowStr, cacheVersion: GMAIL_CACHE_VERSION }
        continue
      }
      const lastInstant = messageInstant(lastMsg)
      if (!lastInstant || lastInstant.epochMilliseconds < cutoffMs) {
        nextCache[id] = { historyId, status: 'ignored', checkedAt: nowStr, cacheVersion: GMAIL_CACHE_VERSION }
        continue
      }

      if (
        isAutomatedSender({
          name: lastMsg.from?.name,
          email: lastMsg.from?.address,
          labels: lastMsg.labelIds,
        })
      ) {
        nextCache[id] = { historyId, status: 'ignored', checkedAt: nowStr, cacheVersion: GMAIL_CACHE_VERSION }
        continue
      }

      const ownerParticipated = nonDrafts.some((m) =>
        isOwnerMessage(m, account, options.ownerNames, options.ownerAddresses),
      )
      const resolved = resolveSender({ name: lastMsg.from?.name, email: lastMsg.from?.address }, options.senderLookup)
      if (!isSenderEligible({ registered: resolved.registered, ownerParticipated })) {
        nextCache[id] = { historyId, status: 'unregistered', checkedAt: nowStr, cacheVersion: GMAIL_CACHE_VERSION }
        continue
      }

      // Fetch full bodies only for surviving human inbox threads from registered/engaged senders.
      let fullMessages: GmailMessage[]
      try {
        fullMessages = (await options.client.getThread(account, ref.id, 'full')).filter(
          (m) => !m.labelIds.includes('DRAFT'),
        )
      } catch (error) {
        errors.push(`Gmail (${account}) thread ${ref.id}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      if (!fullMessages.length) fullMessages = nonDrafts
      const { start, replies } = windowOf(fullMessages)
      const lastOwner = fullMessages.findLastIndex(isOwner)
      const fullLast = fullMessages.findLast((message) => !isOwner(message))
      if (lastOwner >= 0) noteReply(id, fullMessages.slice(0, lastOwner + 1), account)
      // The owner may have answered between the metadata and full reads.
      if (!fullLast || start === fullMessages.length) {
        nextCache[id] = { historyId, status: 'replied', checkedAt: nowStr, cacheVersion: GMAIL_CACHE_VERSION }
        continue
      }
      const subject = fullLast.subject || fullMessages[0]?.subject
      const received = messageInstant(fullLast) ?? lastInstant
      const target = { medium: 'Email' as const, account, thread: ref.id, link: gmailThreadUrl(account, ref.id) }
      const incoming = fullMessages
        .slice(start)
        .filter(
          (message) =>
            !isOwner(message) &&
            (message === fullLast || (messageInstant(message)?.epochMilliseconds ?? 0) >= cutoffMs),
        )
      const unanswered = unansweredMessages(incoming, (message) => {
        const body = cleanBody(message)
        const at = messageInstant(message) ?? lastInstant
        return {
          version: message.id,
          receivedAt: at.toString(),
          receivedLocal: formatLocal(at, options.timezone),
          senderName: message.from?.name || message.from?.address || 'Unknown',
          senderEmail: message.from?.address,
          body: message.subject ? `Subject: ${message.subject}\n${body}` : body,
          summary: emailSummary(undefined, body || message.subject),
          target,
        }
      })
      // A label change bumps historyId without creating a new message. Keep prior clears attached to it.
      const prior = cached?.candidate
      const sameMessage =
        prior?.unanswered?.at(-1)?.version === fullLast.id ||
        prior?.version === hash(JSON.stringify({ id: fullLast.id, historyId: cached?.historyId })).slice(0, 16)
      const version = sameMessage && prior ? prior.version : fullLast.id

      const candidate: NeedsResponseCandidate = {
        id,
        version,
        source: 'Gmail',
        medium: 'Email',
        kind: 'inbox',
        senderName: fullLast.from?.name || fullLast.from?.address || 'Unknown',
        ...(fullLast.from?.address ? { senderEmail: fullLast.from.address } : {}),
        summary: emailSummary(subject, fullLast.snippet ?? ref.snippet),
        receivedAt: received.toString(),
        receivedLocal: formatLocal(received, options.timezone),
        ownerParticipated: lastOwner >= 0,
        latestMessageId: fullMessages.at(-1)!.id,
        transcript: buildEmailTranscript(fullMessages.slice(0, start), options.timezone),
        unanswered,
        replies,
        target,
      }

      nextCache[id] = {
        historyId,
        status: 'active',
        checkedAt: nowStr,
        cacheVersion: GMAIL_CACHE_VERSION,
        candidate,
      }
      candidates.push(candidate)
    }

    // Threads archived out of INBOX drop out of cached active state automatically.
    const prefix = `Email:${accountKey}:`
    for (const [key, entry] of Object.entries(nextCache)) {
      if (key.startsWith(prefix) && entry.status === 'active' && !seenInInbox.has(key)) {
        // Reply-and-archive takes the thread out of the inbox: read it once more for the reply's time.
        const target = entry.candidate?.target
        if (target?.medium === 'Email') {
          try {
            const archived = await options.client.getThread(account, target.thread, 'metadata')
            noteReply(
              key,
              archived.filter((msg) => !msg.labelIds.includes('DRAFT')),
              account,
            )
          } catch {
            // A deleted thread has no reply to find; the item simply leaves the list.
          }
        }
        delete nextCache[key]
      }
    }
  }

  return { candidates, exchanges, nextCache, threadsChecked, errors }
}
