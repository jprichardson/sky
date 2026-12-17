import { useEffect, useRef, useState } from 'react'
import type { SlackRoot } from '#commands/all/slack/lib/dmReplies.ts'
import type { SlackSuggestion } from '#commands/all/slack/read/lib/targets.ts'
import type { BeeperRecipient, BeeperReply } from '#lib/beeper/destinations.ts'
import { addressLabel, emailDraftParts, sameRecipients } from '#lib/messaging/email.ts'
import type { Destination, Review } from '#lib/messaging/send.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { EmailForm } from './emailRecipients.ts'
import type { BeeperAccountChoice } from './useMessageConnections.ts'

type Action = 'send' | 'save-slack-draft' | 'save-gmail-draft' | 'save-beeper-draft'
type Preview = { approvalId: string; review: Review; action: Action }
export type Recipient = Omit<SlackSuggestion, 'kind'> & {
  kind: Exclude<Destination['kind'], 'beeper'>
  lookup?: boolean
  thread?: SlackRoot
  peerId?: string
  memberIds?: string[]
}
type Result = { message: string; url?: string; beeperChat?: string; error?: boolean }
type Delivery = {
  draftId: string
  savedId?: string
  revision: number
  pending?: string
  preview?: Preview
  result?: Result
}

export function draftPath(chatId: string, draftId: string) {
  return `/chat/${encodeURIComponent(chatId)}/drafts/${encodeURIComponent(draftId)}`
}

function matchesSlack(recipient: Recipient | undefined, review: Extract<Review, { provider: 'slack' }>) {
  if (!recipient) return false
  if (recipient.kind === 'self') return review.targetId === review.senderId
  // For a DM the picker can know the D… conversation while the review names the verified U… user.
  return (
    !recipient.lookup &&
    recipient.label === review.label &&
    (recipient.id === review.targetId || (recipient.kind === 'dm' && recipient.id.startsWith('D')))
  )
}

// The first provider write can replace a provisional card with its saved id while the request is still in flight.
export function useMessageDelivery(chatId: string, initialEmail: (draft: WritingDraftView) => EmailForm) {
  const [state, setState] = useState<Delivery>()
  // An explicit choice belongs to the draft, even when a new version moves its editor to another reply.
  const [services, setServices] = useState(() => new Map<string, string>())
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    setState(undefined)
    setServices(new Map())
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [chatId])

  async function run(
    draft: WritingDraftView,
    choice?:
      | { index: number; personId: string }
      | {
          recipient?: Recipient
          beeper?: { account: BeeperAccountChoice; chat: BeeperRecipient; reply?: BeeperReply; file?: File }
          destination: Destination
          saveDraft: boolean
          sender: string
          workspace?: string | null
        },
  ) {
    if (active.current) return
    const prior = state?.draftId === draft.id || state?.savedId === draft.id ? state : undefined
    const base = { draftId: draft.id, revision: draft.revision, savedId: prior?.savedId }
    const controller = new AbortController()
    active.current = controller
    const update = (change: Partial<Delivery>) => {
      if (!controller.signal.aborted) setState({ ...base, ...change })
    }
    const post = async (input: unknown, file?: File) => {
      const form = file ? new FormData() : undefined
      if (form && file) {
        form.set('input', JSON.stringify(input))
        form.set('file', file)
      }
      const response = await fetch(`${draftPath(chatId, base.savedId ?? draft.id)}/send`, {
        method: 'POST',
        headers: form ? undefined : { 'Content-Type': 'application/json' },
        body: form ?? JSON.stringify(input),
        signal: controller.signal,
      })
      const data = await response.json()
      if (!response.ok) {
        update({
          savedId: data.draftId ?? base.savedId,
          result: {
            error: true,
            message: data.message ?? 'Check your connection and try again.',
            url: data.composerUrl,
          },
        })
        return
      }
      return data
    }
    let writing: Action | undefined
    try {
      let preview = prior?.preview
      if (choice && 'personId' in choice) {
        if (preview?.review.provider !== 'slack' || prior?.revision !== draft.revision) return
        update({ preview, pending: 'Updating mention…' })
        const data = await post({ action: 'choose-slack-mention', approvalId: preview.approvalId, ...choice })
        if (data) update({ preview: { action: preview.action, approvalId: data.approvalId, review: data.review } })
        return
      }
      if (choice) {
        const { destination, recipient, saveDraft, sender, workspace, beeper } = choice
        const provider = destination.kind === 'gmail' || destination.kind === 'beeper' ? destination.kind : 'slack'
        update({ pending: saveDraft && !recipient?.lookup ? 'Creating draft…' : 'Checking recipient…' })
        const data = await post(
          {
            action: saveDraft ? `review-${provider}-draft` : 'review',
            revision: draft.revision,
            destination,
          },
          beeper?.file,
        )
        if (!data) return
        const review: Review = data.review
        if (
          review.provider !== provider ||
          (review.provider === 'beeper'
            ? !beeper ||
              review.accountID !== sender ||
              review.userId !== beeper.account.userId ||
              review.network !== beeper.account.network ||
              (beeper.account.identity && review.sender !== beeper.account.identity) ||
              review.targetId !== beeper.chat.id ||
              review.label !== beeper.chat.label ||
              review.detail !== beeper.chat.detail ||
              review.group !== beeper.chat.group ||
              review.reply?.id !== beeper.reply?.id ||
              review.reply?.excerpt !== beeper.reply?.excerpt ||
              review.reply?.author !== beeper.reply?.author ||
              review.attachment?.name !== beeper.file?.name ||
              review.attachment?.size !== beeper.file?.size ||
              review.text !== currentDraftVersion(draft).text
            : review.provider === 'gmail'
              ? review.account !== sender ||
                destination.kind !== 'gmail' ||
                review.replyTo?.threadId !== destination.replyTo?.threadId ||
                review.replyTo?.messageId !== destination.replyTo?.messageId ||
                !sameRecipients(review, destination) ||
                review.text !== emailDraftParts(currentDraftVersion(draft).text).body ||
                review.subject !== destination.subject
              : review.senderId !== sender ||
                (review.mentions?.length && review.text !== currentDraftVersion(draft).text) ||
                recipient?.thread?.url !== review.thread?.url ||
                recipient?.thread?.excerpt !== review.thread?.excerpt ||
                (recipient?.peerId &&
                  (recipient.peerId !== review.targetId ||
                    recipient.id !== (review.thread?.channel ?? review.dmChannel))) ||
                recipient?.memberIds?.join() !== review.memberIds?.join() ||
                (recipient?.thread && recipient.id !== review.targetId && recipient.id !== review.thread?.channel) ||
                (destination.kind === 'self' && review.targetId !== sender) ||
                (workspace && new URL(workspace).origin !== review.workspace))
        ) {
          update({
            result: {
              error: true,
              message: 'The account or destination changed. Choose it again. Nothing was saved or sent.',
            },
          })
          return
        }
        preview = { approvalId: data.approvalId, review, action: saveDraft ? `save-${provider}-draft` : 'send' }
        // Choosing a known destination under Create draft is the save gesture. A pasted link or a renamed
        // conversation needs a fresh choice with the resolved identity. Real sends always stop for review.
        if (
          !saveDraft ||
          (review.provider === 'slack' && (review.mentions?.length || !matchesSlack(recipient, review)))
        ) {
          update({ preview })
          return
        }
      }
      if (!preview || controller.signal.aborted || (!choice && prior?.revision !== draft.revision)) return
      const { action, approvalId, review } = preview
      if (review.provider === 'slack' && review.mentions?.some((mention) => !mention.selected)) return
      writing = action
      update({ pending: action === 'send' ? 'Sending…' : 'Creating draft…', preview: choice ? undefined : preview })
      const receipt = await post({ action, approvalId })
      if (!receipt) return
      const label =
        review.provider === 'gmail'
          ? addressLabel(review.to)
          : review.provider === 'slack' && review.thread
            ? `${review.label} · Thread reply`
            : review.label
      const app = review.provider === 'gmail' ? 'Gmail' : review.provider === 'beeper' ? 'Beeper' : 'Slack'
      update({
        result: {
          url: receipt.url,
          beeperChat: review.provider === 'beeper' ? review.targetId : undefined,
          message: action === 'send' ? `Sent to ${label} · Open in ${app}` : `Draft for ${label} · Open in ${app}`,
        },
      })
    } catch {
      const message = !writing
        ? 'Sky could not check the destination. Check your connection and try again.'
        : writing === 'send'
          ? 'Sky lost the connection. Check your sent messages before trying again.'
          : `Check Drafts in ${writing === 'save-slack-draft' ? 'Slack' : writing === 'save-beeper-draft' ? 'Beeper' : 'Gmail'} before trying again. Nothing was sent.`
      update({ result: { error: true, message } })
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return {
    initialEmail,
    serviceFor: (id: string) => services.get(id),
    chooseService: (id: string, service: string) => setServices((current) => new Map(current).set(id, service)),
    forDraft: (draft: WritingDraftView) =>
      (state?.draftId === draft.id || state?.savedId === draft.id) && state.revision === draft.revision
        ? state
        : undefined,
    busy: !!state?.pending,
    run,
    dismiss: () => {
      if (!active.current)
        setState((current) => (current?.savedId ? { ...current, result: undefined, preview: undefined } : undefined))
    },
  }
}

export type MessageDelivery = ReturnType<typeof useMessageDelivery>
