import { z } from 'zod'
import { SendError } from '#lib/messaging/permissions.ts'
import type { MessageHost } from '#lib/messaging/send.ts'
import { chatLabel, isSlackAccount, networkOf } from './capture.ts'
import { BeeperClient, BeeperError, type BeeperChat, type BeeperAccount, type BeeperMessage } from './client.ts'
import { grantExpired } from './oauth.ts'
import { loadBeeperGrant } from './secrets.ts'
import { beeperText } from './text.ts'

export const BeeperDestination = z.strictObject({
  kind: z.literal('beeper'),
  account: z.string().trim().min(1).max(512).describe('Exact Beeper account ID or a network with a single account.'),
  to: z.string().trim().min(1).max(1024).describe('Existing Beeper chat ID. For an exact chat title also set byName.'),
  byName: z.boolean().optional(),
  replyTo: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .optional()
    .describe('Exact Beeper message ID in that chat, only for a reply.'),
})
export type BeeperDestination = z.infer<typeof BeeperDestination>

const key = (s: string) => s.trim().toLowerCase()
const validId = (s: string) => !!s && s !== '.' && s !== '..'

export function beeperProblem(error: unknown): SendError {
  if (error instanceof SendError) return error
  if (error instanceof BeeperError) {
    if (error.kind === 'unavailable' || error.kind === 'unresponsive')
      return new SendError('Open Beeper Desktop on this Mac and try again. Nothing was sent.')
    if (error.kind === 'unauthorized' || error.status === 403)
      return new SendError('Reconnect Beeper in Settings → Connections. Nothing was sent.')
  }
  return new SendError(
    'Could not verify this Beeper conversation. Check the account and chat in Beeper. Nothing was sent.',
  )
}

export async function beeperAccount(host: MessageHost, id: string, writable = false) {
  const grant = await loadBeeperGrant(host.secrets)
  if (!grant || grantExpired(grant) || (writable && grant.scope && !grant.scope.split(/[,\s]+/).includes('write')))
    throw new SendError('Connect Beeper with write access in Settings → Connections. Nothing was sent.')
  const client = new BeeperClient(grant.token)
  const accounts = (await client.accounts()).filter((a) => !isSlackAccount(a))
  const exact = accounts.find((a) => a.accountID === id)
  const matches = exact ? [exact] : accounts.filter((a) => key(networkOf(a)) === key(id))
  const account = matches[0]
  if (!account || matches.length !== 1)
    throw new SendError(
      'Choose one connected account in Ghostwriter. Use the Slack connection for Slack. Nothing was sent.',
    )
  if (account.status && !/^(connected|backfilling)$/i.test(account.status))
    throw new SendError(`Check the ${networkOf(account)} connection in Beeper Desktop. Nothing was sent.`)
  return { client, account }
}

function describe(chat: BeeperChat, account: BeeperAccount) {
  const person = chat.participants?.items.find((item) => !item.isSelf && item.id !== account.user?.id)
  const detail =
    chat.type === 'group'
      ? chat.participants?.total
        ? `Group · ${chat.participants.total} members`
        : 'Group'
      : person?.phoneNumber || person?.email || person?.username || person?.id
  return {
    id: chat.id,
    label: chatLabel(chat, account),
    detail: detail || chat.id,
    group: chat.type === 'group',
    canReply: (chat.capabilities?.reply ?? 2) > 0,
  }
}
export type BeeperRecipient = ReturnType<typeof describe>

function usable(chat: BeeperChat, account: BeeperAccount) {
  // A merged chat lets Beeper choose the sending account after review. Only its individual member chats are safe.
  return (
    validId(chat.id) &&
    chat.accountID === account.accountID &&
    !chat.isReadOnly &&
    !chat.merge &&
    key(chat.network) !== 'slack'
  )
}

export async function beeperChat(client: BeeperClient, account: BeeperAccount, id: string) {
  if (!validId(id)) throw new SendError('Choose an existing Beeper chat.')
  const chat = await client.chat(id)
  if (chat.merge)
    throw new SendError(
      'Choose the individual network chat in Beeper. A merged chat can switch accounts. Nothing was sent.',
    )
  if (chat.id !== id || !usable(chat, account))
    throw new SendError(
      'This chat is read-only or belongs to another account. Choose a writable chat in Beeper. Nothing was sent.',
    )
  return { chat, recipient: describe(chat, account) }
}

function source(msg: BeeperMessage, chat: BeeperChat) {
  if (msg.chatID !== chat.id || msg.accountID !== chat.accountID || !validId(msg.id) || msg.isDeleted || msg.isHidden)
    return
  const text = (beeperText(msg.text) || msg.attachments?.[0]?.fileName || '').replace(/\s+/g, ' ').trim()
  if (!text) return
  return {
    id: msg.id,
    author: msg.isSender ? 'You' : msg.senderName || msg.senderID,
    excerpt: text.length > 160 ? text.slice(0, 159) + '…' : text,
  }
}
export type BeeperReply = NonNullable<ReturnType<typeof source>>

export async function beeperOriginal(client: BeeperClient, chat: BeeperChat, id: string) {
  if (!validId(id) || (chat.capabilities?.reply ?? 2) <= 0)
    throw new SendError('Choose a chat that supports replies in Beeper.')
  const original = source(await client.message(chat.id, id), chat)
  if (!original || original.id !== id)
    throw new SendError('This message is unavailable. Choose the original again. Nothing was sent.')
  return original
}

export async function beeperDestinations(host: MessageHost, accountID: string, query: string, chatID?: string) {
  try {
    const { client, account } = await beeperAccount(host, accountID)
    if (account.accountID !== accountID) throw new SendError('Choose the connected account again.')
    if (chatID) {
      const { chat, recipient } = await beeperChat(client, account, chatID)
      if (!recipient.canReply) throw new SendError('This chat does not support replies.')
      const { items } = await client.messages(chat.id)
      return { messages: items.flatMap((row) => source(row, chat) ?? []).slice(0, 15) }
    }
    const { items } = await client.searchChats({ accountIDs: [accountID], query: query || undefined, limit: 25 })
    return { chats: items.filter((chat) => usable(chat, account)).map((chat) => describe(chat, account)) }
  } catch (error) {
    throw beeperProblem(error)
  }
}

export async function resolveChatName(client: BeeperClient, account: BeeperAccount, title: string) {
  const { items, hasMore } = await client.searchChats({ accountIDs: [account.accountID], query: title, limit: 100 })
  const matches = items.filter(
    (chat) => !chat.merge && chat.accountID === account.accountID && key(chatLabel(chat, account)) === key(title),
  )
  if (hasMore || matches.length !== 1)
    throw new SendError(
      `Could not identify one ${networkOf(account)} chat named “${title}”. Choose the chat in Ghostwriter. Nothing was sent.`,
    )
  return matches[0]!.id
}
