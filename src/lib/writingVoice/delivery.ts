import { slackDraftText } from '#commands/all/slack/draft/lib/format.ts'
import { reviewSlackMessage, saveSlackDraft } from '#commands/all/slack/lib/send.ts'
import { reviewBeeperMessage, saveBeeperDraft } from '#lib/beeper/send.ts'
import { reviewEmail, saveGmailDraft } from '#lib/google/send.ts'
import { addressLabel, emailDraftParts, emailLists } from '#lib/messaging/email.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import {
  reviewMessage,
  type Destination,
  type Review,
  type ReviewedSend,
  type MessageHost,
} from '#lib/messaging/send.ts'
import { hash } from '#lib/outbox/files.ts'
import type { WritingDraftStore } from './drafts.ts'
import { currentDraftVersion, type WritingDraft, type WritingDraftView } from './draftTypes.ts'
import { WritingVoiceError } from './types.ts'

export type DraftSendHost = MessageHost & {
  store: WritingDraftStore
  find: (id: string) => Promise<WritingDraftView | undefined>
  link: (id: string, turn: number) => Promise<void>
}

function destination(review: Review) {
  if (review.provider === 'beeper')
    return {
      provider: review.provider,
      sender: review.accountID,
      target: review.targetId,
      label: `${review.label} · ${review.network}`,
    }
  if (review.provider === 'gmail') {
    // Reordering or moving the same recipients between fields must not bypass a prior attempt.
    // Preserve old single-address keys and keep blind copies out of the visible receipt.
    const addresses = Object.values(emailLists(review))
      .flat()
      .map((address) => address.toLowerCase())
      .sort()
    return {
      provider: review.provider,
      sender: review.account,
      target: addresses.length === 1 ? addresses[0]! : 'group-' + hash(JSON.stringify(addresses)),
      label: addressLabel(review.to),
      subject: review.subject,
    }
  }
  return {
    provider: review.provider,
    sender: review.senderId,
    workspace: review.workspace,
    // A change of composer must not post a second copy to the same person after an uncertain send.
    target: review.targetId,
    label: review.thread ? `${review.label} · Thread reply` : review.label,
  }
}

function check(draft: WritingDraft | undefined, revision: number, text?: string): asserts draft is WritingDraft {
  if (!draft || draft.revision !== revision || (text !== undefined && currentDraftVersion(draft).text !== text))
    throw new WritingVoiceError('This draft changed. Nothing was sent. Reopen Send on the latest version.', 409)
  if (!draft.source.startsWith('chat:'))
    throw new WritingVoiceError('Open the linked conversation in Outbox to review this reply. Nothing was sent.', 409)
}

function checkUnsent(draft: WritingDraft, review: Review) {
  const target = destination(review)
  const prior = currentDraftVersion(draft).deliveries?.find(
    (sent) =>
      sent.provider === target.provider &&
      sent.workspace === target.workspace &&
      sent.target === target.target &&
      (sent.provider !== 'beeper' || sent.sender === target.sender),
  )
  if (prior)
    throw new WritingVoiceError(
      prior.url || prior.beeperMessageID
        ? `This version was already sent to ${prior.label}. Open the sent message from the draft.`
        : `A send to ${prior.label} is unconfirmed. Check the conversation. Sky will not send this version twice.`,
      409,
    )
}

// Slack drafts and real sends both pin the original Sky words, even if the provider uses different markup.
async function prepareDraft(host: DraftSendHost, id: string, revision: number, target: Destination) {
  const { store } = host
  const shown = await host.find(id)
  check(shown, revision)
  const source = shown.input.gmailReplyTo
  if (
    source &&
    target.kind === 'gmail' &&
    target.replyTo &&
    (source.account.toLowerCase() !== target.account?.toLowerCase() ||
      source.threadId !== target.replyTo.threadId ||
      (source.messageId && source.messageId !== target.replyTo.messageId))
  )
    throw new SendError(
      'This reply belongs to another Gmail conversation. Reopen the original thread. Nothing was sent.',
    )
  const text = currentDraftVersion(shown).text
  let savedId = id
  const provisional = shown.unsaved
  async function commit<T>(
    signal: AbortSignal | undefined,
    run: (draft: WritingDraft, save: () => Promise<void>) => Promise<T>,
  ) {
    signal?.throwIfAborted()
    // A canceled review leaves a provisional draft where it was. Confirming is its first use.
    if (provisional) {
      savedId = await store.lock(id, async () => {
        const latest = await host.find(id)
        check(latest, revision, text)
        if (!latest.unsaved) throw new WritingVoiceError('This draft was saved elsewhere. Review it again.', 409)
        const { turn, unsaved: _unsaved, ...record } = latest
        const saved = await store.adopt(record)
        await host.link(saved.id, turn)
        return saved.id
      })
    }
    return store.transaction(savedId, revision, async (draft, save) => {
      check(draft, revision, text)
      signal?.throwIfAborted()
      return run(draft, save)
    })
  }
  return { shown, text, draftId: () => savedId, commit }
}

export async function reviewProviderDraft(
  host: DraftSendHost,
  id: string,
  revision: number,
  target: Destination,
  signal?: AbortSignal,
  file?: File,
) {
  const { text, draftId, commit } = await prepareDraft(host, id, revision, target)
  const review =
    target.kind === 'beeper'
      ? await reviewBeeperMessage(host, target, text, true, file)
      : target.kind === 'gmail'
        ? await reviewEmail(host, target, emailDraftParts(text).body, 'draft')
        : await reviewSlackMessage('draft', target, slackDraftText(text), signal)
  return {
    review,
    draftId,
    saveDraft: (signal?: AbortSignal) =>
      commit(signal, async (draft, save) => {
        const version = currentDraftVersion(draft)
        if (review.provider === 'beeper') {
          const receipt = await saveBeeperDraft(host, review, file, signal)
          version.beeperDrafts = [
            ...(version.beeperDrafts ?? []).filter(
              (copy) => copy.id !== receipt.id || copy.accountID !== review.accountID,
            ),
            { ...receipt, accountID: review.accountID, label: `${review.label} · ${review.network}` },
          ]
          try {
            await save()
          } catch {
            throw new SendError(
              `The draft for ${review.label} was saved in Beeper. Sky couldn’t record it. Nothing was sent.`,
              true,
            )
          }
          return receipt
        }
        const receipt =
          review.provider === 'gmail'
            ? await saveGmailDraft(host, review, signal)
            : await saveSlackDraft(review, signal)
        if (review.provider === 'gmail') {
          const copies = (version.gmailDrafts ??= [])
          copies.push({ ...receipt, account: review.account, to: review.to })
        } else {
          const copies = version.slackDrafts ?? []
          // A composer has only one active draft. Keep its latest link if the previous copy has been cleared.
          version.slackDrafts = [
            ...copies.filter((copy) => copy.url !== receipt.url),
            { ...receipt, label: review.thread ? `${review.label} · Thread reply` : review.label },
          ]
        }
        try {
          await save()
        } catch {
          throw new SendError(
            `The draft for ${review.provider === 'gmail' ? addressLabel(review.to) : review.label} was saved, but Sky could not store its link. Nothing was sent. ${receipt.url}`,
            true,
          )
        }
        return receipt
      }),
  }
}

/** Both the draft button and chat approve the same version and the same resolved destination. */
export async function reviewDraftSend(
  host: DraftSendHost,
  id: string,
  revision: number,
  target: Destination,
  signal?: AbortSignal,
  file?: File,
): Promise<ReviewedSend & { draftId: () => string }> {
  const { shown, text, draftId, commit } = await prepareDraft(host, id, revision, target)
  const body = target.kind === 'gmail' ? emailDraftParts(text).body : text
  const { review, send: dispatch } = await reviewMessage(host, target, body, signal, file)
  checkUnsent(shown, review)
  return {
    review,
    draftId,
    send: (signal) =>
      commit(signal, async (draft, save) => {
        checkUnsent(draft, review)
        const version = currentDraftVersion(draft)
        const sends = (version.deliveries ??= [])
        const attempt: (typeof sends)[number] = destination(review)
        sends.push(attempt)
        await save()
        let receipt
        try {
          receipt = await dispatch(signal)
        } catch (error) {
          // Lost response or interrupted process: leave the reservation in place across reloads.
          if (error instanceof SendError && !error.uncertain) {
            sends.pop()
            await save()
          }
          throw error
        }
        if ('beeperMessageID' in receipt) attempt.beeperMessageID = receipt.beeperMessageID
        else attempt.url = receipt.url
        try {
          await save()
        } catch {
          throw new SendError(
            `The message was sent to ${attempt.label}, but Sky could not save its receipt. Do not resend. ${'url' in receipt ? receipt.url : 'Check Beeper.'}`,
            true,
          )
        }
        return receipt
      }),
  }
}
