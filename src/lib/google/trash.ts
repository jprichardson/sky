import { z } from 'zod'
import { resolveGmailClient } from '#commands/all/google/email/lib/resolveGmailClient.ts'
import type { GmailTrashPermissions } from '#lib/messaging/permissions.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { GoogleApiError } from './client.ts'
import { GMAIL_API_URL, getThread, matchesGmailAccount, type GmailMessage } from './gmail.ts'

const id = z.string().regex(/^[a-zA-Z0-9_-]+$/)
export const gmailTrashMessage = z.strictObject({ account: z.email(), thread: id, message: id })
const selection = z.object({
  ...gmailTrashMessage.shape,
  message: id.optional(),
  wholeThread: z.boolean().default(false),
})

export class GmailTrashError extends Error {
  constructor(
    message: string,
    readonly uncertain = false,
  ) {
    super(message)
  }
}

/** Treat headers as text, including in a terminal approval. */
export function gmailTrashDetails(message: GmailMessage, zone: string) {
  const header = (value = '') => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()
  const date =
    message.date && Number.isFinite(Number(message.date))
      ? Instant.fromEpochMilliseconds(Number(message.date)).toZonedDateTimeISO(zone)
      : undefined
  return {
    subject: header(message.subject) || '(no subject)',
    from: header(message.from?.address || message.from?.name) || '(unknown)',
    received: date
      ? `${date.toPlainDate()} ${date.toPlainTime().toString({ smallestUnit: 'minute' })} ${zone}`
      : undefined,
  }
}

/** Share profile and thread reads within one pass. Always start a fresh pass after review. */
export function gmailTrashLookup(secrets: SecretsProvider) {
  async function connect(account: string) {
    const client = await resolveGmailClient({ secrets, requested: account, interactive: false })
    if (client.email.toLowerCase() !== account.toLowerCase() || !(await matchesGmailAccount(client)))
      throw new GmailTrashError(
        `Could not verify ${account}. Nothing moved. Reconnect it in Settings → Connections → Google.`,
      )
    return client
  }
  const accounts = new Map<string, ReturnType<typeof connect>>()
  const threads = new Map<string, ReturnType<typeof getThread>>()
  return async (account: string, thread: string) => {
    const mailbox = account.toLowerCase()
    const key = `${mailbox}/${thread}`
    if (!accounts.has(mailbox)) accounts.set(mailbox, connect(account))
    const client = await accounts.get(mailbox)!
    if (!threads.has(key)) threads.set(key, getThread(client, thread, { format: 'metadata' }))
    return { client, messages: await threads.get(key)! }
  }
}

/** Both the approval preview and execution resolve the exact mailbox and re-read the target. */
export async function prepareGmailTrash(
  secrets: SecretsProvider,
  permissions: GmailTrashPermissions,
  input: unknown,
  lookup = gmailTrashLookup(secrets),
) {
  const parsed = selection.safeParse(input)
  if (!parsed.success)
    throw new GmailTrashError('Use the full account address and Gmail IDs from google:email:read. Nothing moved.')
  const { account, thread, message, wholeThread } = parsed.data
  if (wholeThread === Boolean(message))
    throw new GmailTrashError(
      `Choose one message in thread ${thread} with --message or explicitly select --whole-thread. Nothing moved.`,
    )

  const item = message ? `message ${message} in thread ${thread}` : `conversation ${thread}`
  const requirePermission = async () => {
    if (!(await permissions.enabled(account)))
      throw new GmailTrashError(
        `Moving email to Trash is off for ${account}. Sky left ${item} unchanged. Turn on “Allow moving email to Trash” in Settings → Connections → Google.`,
      )
  }
  await requirePermission()

  // Reads can try other accounts. A Trash request must never follow a thread into another mailbox.
  let client
  let messages
  try {
    const result = await lookup(account, thread)
    client = result.client
    messages = result.messages
  } catch (error) {
    if (error instanceof GmailTrashError) throw error
    const next =
      error instanceof GoogleApiError && error.status === 404
        ? 'Check the account and thread ID with google:email:read.'
        : 'Check Mail access in Settings → Connections → Google.'
    throw new GmailTrashError(`Could not open ${item} in ${account}. Nothing moved. ${next}`)
  }
  const selected = message ? messages.filter((m) => m.id === message) : messages
  if (!selected.length || selected.some((m) => m.threadId !== thread))
    throw new GmailTrashError(
      `Could not find ${item} in ${account}. Nothing moved. Check the IDs with google:email:read.`,
    )
  if (selected.some((m) => m.labelIds.includes('DRAFT')))
    throw new GmailTrashError(
      `Sky left ${item} in ${account} unchanged. Gmail cannot restore discarded drafts. Select a message other than the draft.`,
    )

  const alreadyInTrash = selected.every((m) => m.labelIds.includes('TRASH'))
  const targetId = message ?? thread
  const url = `${GMAIL_API_URL}/${message ? 'messages' : 'threads'}/${encodeURIComponent(targetId)}/trash`
  const report = alreadyInTrash
    ? `The ${item} is already in Gmail Trash for ${account}.`
    : `Moved ${item} to Gmail Trash for ${account}.`
  return {
    selected,
    report,
    alreadyInTrash,
    async move(signal?: AbortSignal) {
      if (alreadyInTrash) return
      await requirePermission()
      signal?.throwIfAborted()
      try {
        // A lost reply may follow a successful move. Replaying a thread operation could include new arrivals.
        const response = await client.request(url, { method: 'POST', redirect: 'error' }, { retryTransient: false })
        const result = (await response.json()) as { id?: string; threadId?: string }
        if (result.id !== targetId || (message && result.threadId !== thread))
          throw new Error('Unexpected Gmail receipt')
      } catch (error) {
        if (error instanceof GoogleApiError && error.status >= 400 && error.status < 500)
          throw new GmailTrashError(
            `Gmail refused to move ${item} in ${account} (${error.status}). Nothing moved. Check the message and Mail access.`,
          )
        throw new GmailTrashError(
          `Gmail did not confirm moving ${item} in ${account}. Check Gmail Trash before trying again.`,
          true,
        )
      }
    },
  }
}
