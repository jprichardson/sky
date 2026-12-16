import { setTimeout as delay } from 'node:timers/promises'
import { SendError } from '#lib/messaging/permissions.ts'
import type { MessageHost } from '#lib/messaging/send.ts'
import { networkOf } from './capture.ts'
import { accountIdentity, BeeperError, type BeeperClient } from './client.ts'
import {
  beeperAccount,
  beeperChat,
  beeperOriginal,
  beeperProblem,
  resolveChatName,
  type BeeperDestination,
  type BeeperReply,
} from './destinations.ts'

export type BeeperReview = {
  provider: 'beeper'
  accountID: string
  userId?: string
  network: string
  sender: string
  targetId: string
  label: string
  detail: string
  group: boolean
  reply?: BeeperReply
  attachment?: { name: string; size: number }
  text: string
}

async function resolve(host: MessageHost, target: BeeperDestination, text: string, draft: boolean, file?: File) {
  const { client, account } = await beeperAccount(host, target.account, true)
  const { accountID, user } = account
  const identity = { provider: 'beeper' as const, accountID, userId: user?.id }
  if (!draft) await host.permissions.require(identity)
  if (draft && target.replyTo)
    throw new SendError('Beeper saves drafts in the main chat. Choose the chat to create a draft.')
  const id = target.byName ? await resolveChatName(client, account, target.to) : target.to
  const { chat, recipient } = await beeperChat(client, account, id)
  if (draft && (chat.draft?.text || Object.keys(chat.draft?.attachments ?? {}).length))
    throw new SendError(
      `A draft already exists for ${recipient.label}. Review it in Beeper first. Nothing was replaced.`,
    )
  const review: BeeperReview = {
    ...identity,
    network: networkOf(account),
    sender: accountIdentity(account),
    targetId: id,
    label: recipient.label,
    detail: recipient.detail,
    group: recipient.group,
    reply: target.replyTo ? await beeperOriginal(client, chat, target.replyTo) : undefined,
    attachment: file && { name: file.name, size: file.size },
    text,
  }
  return { client, review }
}

export async function reviewBeeperMessage(
  host: MessageHost,
  target: BeeperDestination,
  text: string,
  draft: boolean,
  file?: File,
) {
  try {
    const { review } = await resolve(host, target, text, draft, file)
    return review
  } catch (error) {
    throw beeperProblem(error)
  }
}

// The upload is local to Beeper Desktop. Only the host holds the file chosen for this review.
async function approved(host: MessageHost, review: BeeperReview, draft: boolean, file?: File, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
    // Re-read the grant, account and destination after a potentially slow upload.
    let attachment
    if (file) {
      if (!draft) await host.permissions.require(review)
      const { client, account } = await beeperAccount(host, review.accountID, true)
      if (account.accountID !== review.accountID || account.user?.id !== review.userId)
        throw new SendError('The Beeper account changed. Choose the account again. Nothing was sent.')
      attachment = await client.upload(file)
      signal?.throwIfAborted()
    }
    const { client, review: current } = await resolve(
      host,
      { kind: 'beeper', account: review.accountID, to: review.targetId, replyTo: review.reply?.id },
      review.text,
      draft,
      file,
    )
    if (
      review.label !== current.label ||
      review.detail !== current.detail ||
      review.group !== current.group ||
      review.accountID !== current.accountID ||
      review.userId !== current.userId ||
      review.network !== current.network ||
      review.sender !== current.sender ||
      review.reply?.author !== current.reply?.author ||
      review.reply?.excerpt !== current.reply?.excerpt
    )
      throw new SendError(
        'The Beeper account, recipient or original message changed. Review it again. Nothing was sent.',
      )
    if (!draft) await host.permissions.require(review)
    signal?.throwIfAborted()
    return { client, attachment }
  } catch (error) {
    throw beeperProblem(error)
  }
}

export async function saveBeeperDraft(host: MessageHost, review: BeeperReview, file?: File, signal?: AbortSignal) {
  const { client, attachment } = await approved(host, review, true, file, signal)
  try {
    const chat = await client.setDraft(review.targetId, review.text, attachment)
    if (chat.id === review.targetId && chat.accountID === review.accountID && chat.draft?.text) return { id: chat.id }
  } catch (error) {
    if (error instanceof BeeperError && error.status === 409)
      throw new SendError(`Check the existing draft for ${review.label} in Beeper. Nothing was replaced.`)
  }
  throw new SendError(`Check the draft for ${review.label} in Beeper before trying again. Nothing was sent.`, true)
}

// A pending ID acknowledges the local queue only. Retry reads, never the POST.
async function confirm(client: BeeperClient, review: BeeperReview, pending: string, signal?: AbortSignal) {
  for (const ms of [0, 250, 750]) {
    if (ms) await delay(ms, undefined, { signal })
    const row = await client.message(review.targetId, pending).catch(() => undefined)
    if (
      !row ||
      row.chatID !== review.targetId ||
      row.accountID !== review.accountID ||
      !(row.isSender ?? row.senderID === review.userId) ||
      row.isDeleted
    )
      continue
    const status = row.sendStatus?.status
    if (status === 'SUCCESS' || (!status && row.id && row.id !== pending)) return { beeperMessageID: row.id }
    if (status === 'FAIL_PERMANENT')
      throw new SendError(
        `Beeper could not send to ${review.label}. Check the conversation in Beeper before trying again.`,
      )
  }
}

export async function sendBeeperMessage(host: MessageHost, review: BeeperReview, file?: File, signal?: AbortSignal) {
  const { client, attachment } = await approved(host, review, false, file, signal)
  const uncertain = new SendError(
    `Beeper has not confirmed the message to ${review.label}. Check the chat in Beeper. Sky won’t send this version again.`,
    true,
  )
  const accepted = await client
    .sendMessage(review.targetId, { text: review.text, replyToMessageID: review.reply?.id, attachment }, signal)
    .catch((error) => {
      if (
        error instanceof BeeperError &&
        error.status &&
        [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status)
      )
        throw new SendError(
          `Beeper refused the message to ${review.label}. Check the account and chat in Beeper. Nothing was sent.`,
        )
      throw uncertain
    })
  if (accepted.chatID !== review.targetId) throw uncertain
  const receipt = await confirm(client, review, accepted.pendingMessageID, signal).catch((error) => {
    if (error instanceof SendError) throw error
    throw uncertain
  })
  if (!receipt) throw uncertain
  return receipt
}
