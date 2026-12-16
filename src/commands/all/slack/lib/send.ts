import { z } from 'zod'
import { SendError, type SendPermissions } from '#lib/messaging/permissions.ts'
import { env } from '#shared/sys/mod.ts'
import { createDraft, draftLink, listActiveDrafts, type SlackDraft } from '../draft/lib/drafts.ts'
import { messageLink } from '../land/lib/links.ts'
import { extractUserProfile, SlackTargetResolutionError } from '../read/lib/common.ts'
import {
  parseChannelInput,
  parseDmInput,
  parseThreadTarget,
  resolveChannelTarget,
  resolveDmTarget,
} from '../read/lib/targets.ts'
import { slackConnection } from './agentSlack.ts'
import { SlackConnectionError, type SlackCredentials } from './connection.ts'
import { readDmRoot, recentDmRoots, type DmRoot } from './dmReplies.ts'
import { verifySelfDm } from './selfDm.ts'
import { requestSlackApi, SlackApiError } from './slack-api.ts'

export const SlackDestination = z.object({
  kind: z.enum(['self', 'dm', 'channel']),
  to: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe('Omit for self. Use a full name or Slack user/DM ID for a DM, or a #channel name or channel ID.'),
  replyTo: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      'Only for a threaded one-to-one DM reply. Copy the original Slack message link here and put the person in to. Omit for a top-level DM.',
    ),
})

export type SlackDestination = z.infer<typeof SlackDestination>
export type SlackReview = {
  provider: 'slack'
  workspace: string
  senderId: string
  sender: string
  targetId: string
  thread?: DmRoot
  label: string
  text: string
}

export type SlackReceipt = { channel: string; ts: string; url: string }

const userId = /^[UW][A-Z0-9]{6,}$/
const channelId = /^[CG][A-Z0-9]{6,}$/
const dmId = /^D[A-Z0-9]{6,}$/
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()

function checkMode() {
  if (/^(1|true|yes|on)$/i.test(env.get('AGENT_SLACK_SAFE_MODE') ?? ''))
    throw new SendError('Slack safe mode is on. Nothing was sent. Save a draft and send it in Slack.')
}

function refused(error: unknown, label: string): SendError {
  if (error instanceof SendError) return error
  const reason =
    error instanceof SlackTargetResolutionError || error instanceof SlackApiError
      ? error.message
      : error instanceof SlackConnectionError && error.issue.reason !== 'network'
        ? error.message
        : 'Check the account and permissions in Settings → Connections → Slack.'
  return new SendError(`Nothing was sent to ${label}. ${reason}`)
}

async function account(credentials: SlackCredentials, signal?: AbortSignal) {
  const auth = await requestSlackApi(credentials, 'auth.test', {}, signal)
  if (typeof auth.user_id !== 'string' || !userId.test(auth.user_id) || auth.bot_id)
    throw new SendError('Connect your own Slack account in Settings → Connections → Slack. Nothing was sent.')
  const sender = typeof auth.user === 'string' && auth.user ? auth.user : auth.user_id
  if (typeof auth.url === 'string' && new URL(auth.url).origin !== credentials.workspace)
    throw new SendError(
      'The signed-in Slack workspace changed. Check Slack in Settings → Connections. Nothing was sent.',
    )
  return { provider: 'slack' as const, senderId: auth.user_id, sender, workspace: credentials.workspace }
}

// Only the live Slack user ID can establish that this is a note to yourself.
async function requirePosting(
  permissions: SendPermissions | 'draft',
  { workspace, senderId, targetId }: Pick<SlackReview, 'workspace' | 'senderId' | 'targetId'>,
) {
  if (permissions === 'draft' || targetId === senderId) return
  await permissions.require({ provider: 'slack', workspace, userId: senderId })
}

async function conversation(credentials: SlackCredentials, id: string, signal?: AbortSignal) {
  const result = await requestSlackApi(credentials, 'conversations.info', { channel: id }, signal)
  const channel = result.channel as Record<string, unknown> | undefined
  if (channel?.id !== id || channel.is_archived || channel.is_mpim)
    throw new SlackTargetResolutionError('Choose an active channel or a one-to-one DM.')
  return channel
}

async function channelLabel(credentials: SlackCredentials, id: string, signal?: AbortSignal) {
  if (!channelId.test(id)) throw new SlackTargetResolutionError('Choose a Slack channel.')
  const channel = await conversation(credentials, id, signal)
  if (channel.is_im || typeof channel.name !== 'string' || !channel.name)
    throw new SlackTargetResolutionError('Slack could not verify this channel. Check the channel name or ID.')
  return `#${channel.name}`
}

/** The picker can inspect an existing DM even when the account only allows draft writes. */
export async function slackReplyOptions(to: string, link: string | undefined, signal?: AbortSignal) {
  if (!userId.test(to) && !dmId.test(to)) throw new SendError('Choose one Slack person before selecting a message.')
  const credentials = await slackConnection.credentials()
  const { senderId, workspace } = await account(credentials, signal)
  const messages = link
    ? [await readDmRoot(credentials, senderId, to, link, signal)]
    : await recentDmRoots(credentials, senderId, to, signal)
  return { senderId, workspace, messages }
}

/** Reads only. Even opening a DM waits until the owner has approved the identified person. */
export async function reviewSlackMessage(
  permissions: SendPermissions | 'draft',
  { kind, to: destination = '', replyTo }: SlackDestination,
  text: string,
  signal?: AbortSignal,
): Promise<SlackReview> {
  if (permissions !== 'draft') checkMode()
  if (!text.trim() || text.length > 12_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
    throw new SendError('Use a nonempty message up to 12,000 characters without control characters. Nothing was sent.')
  if (kind === 'self' ? destination : !destination)
    throw new SendError('Choose one Slack destination. Nothing was sent.')
  if (replyTo !== undefined && (kind !== 'dm' || !replyTo.trim()))
    throw new SendError('Choose a person and an original message for a threaded DM reply.')
  if (parseThreadTarget(destination))
    throw new SendError('Choose the person as the destination and the original message under Reply in thread.')
  try {
    if (kind === 'channel') {
      const parsed = parseChannelInput(destination)
      const { credentials, channelId: targetId } = await resolveChannelTarget(destination, {
        workspace: parsed?.kind === 'id' ? parsed.workspace : undefined,
        signal,
      })
      const target = { ...(await account(credentials, signal)), targetId }
      await requirePosting(permissions, target)
      const label = await channelLabel(credentials, targetId, signal)
      if (parsed?.kind === 'name' && normalize(label.slice(1)) !== normalize(parsed.name))
        throw new SlackTargetResolutionError(`This channel is now called ${label}. Review the name and try again.`)
      return { ...target, label, text }
    }
    const parsed = parseDmInput(kind === 'self' ? 'self' : destination)
    if (!parsed || (parsed.kind === 'names' && parsed.names.length !== 1) || (kind === 'dm' && parsed.kind === 'self'))
      throw new SlackTargetResolutionError('Enter one full name, Slack user ID or DM link, or choose Yourself.')
    const dm =
      parsed.kind === 'names' || parsed.kind === 'id'
        ? await resolveDmTarget(destination, { workspace: parsed.kind === 'id' ? parsed.workspace : undefined, signal })
        : undefined
    const credentials = dm?.credentials ?? (await slackConnection.credentials())
    const from = await account(credentials, signal)
    let targetId: unknown =
      parsed.kind === 'self' ? from.senderId : parsed.kind === 'userId' ? parsed.userId : undefined
    if (dm && dmId.test(dm.channelId)) {
      const channel = await conversation(credentials, dm.channelId, signal)
      if (channel.is_im) targetId = channel.user
    }
    if (typeof targetId !== 'string' || !userId.test(targetId))
      throw new SlackTargetResolutionError('Choose a one-to-one DM or a Slack user ID.')
    const target = { ...from, targetId }
    await requirePosting(permissions, target)
    if (targetId === from.senderId) {
      if (replyTo) throw new SendError('Choose a DM with another person to reply in a thread.')
      return { ...target, label: 'Yourself', text }
    }
    const info = await requestSlackApi(credentials, 'users.info', { user: targetId }, signal)
    const user = info.user as Record<string, unknown> | undefined
    const profile = user && extractUserProfile(user)
    if (!profile || profile.id !== targetId || user?.deleted)
      throw new SlackTargetResolutionError('Slack could not verify this person. Check the user ID.')
    // Live reads can select a fuzzy match. Only a verified exact name or ID can address a send.
    if (parsed.kind === 'names' && !profile.aliases.some((alias) => normalize(alias) === normalize(parsed.names[0])))
      throw new SlackTargetResolutionError(`Did you mean ${profile.name} (${targetId})? Use the full name or user ID.`)
    const review = { ...target, label: profile.name, text }
    if (!replyTo) return review
    const thread = await readDmRoot(credentials, from.senderId, targetId, replyTo, signal)
    if (dm && dm.channelId !== thread.channel)
      throw new SendError('The message is in another conversation. Check the DM and choose the original message again.')
    return { ...review, thread }
  } catch (error) {
    throw refused(error, destination || 'yourself')
  }
}

// Opening a DM is a write, even for a draft. Only do it after the owner has reviewed the person.
async function approvedConversation(permissions: SendPermissions | 'draft', review: SlackReview, signal?: AbortSignal) {
  if (permissions !== 'draft') checkMode()
  const { targetId, workspace, label } = review
  let credentials: SlackCredentials
  let channel = targetId
  try {
    credentials = await slackConnection.credentials(workspace)
    if (credentials.workspace !== workspace || (await account(credentials, signal)).senderId !== review.senderId)
      throw new SlackTargetResolutionError('The connected Slack account changed. Review the message again.')
    await requirePosting(permissions, review)
    if (review.thread) {
      const current = await readDmRoot(credentials, review.senderId, targetId, review.thread.url, signal)
      if (
        current.channel !== review.thread.channel ||
        current.ts !== review.thread.ts ||
        current.excerpt !== review.thread.excerpt
      )
        throw new SendError('The original Slack message changed. Review the thread again before continuing.')
      channel = current.channel
    } else if (permissions !== 'draft' && targetId === review.senderId) {
      const opened = await requestSlackApi(
        credentials,
        'conversations.open',
        { users: targetId, return_im: true },
        signal,
      )
      channel = await verifySelfDm(targetId, opened.channel, (id) => conversation(credentials, id, signal))
    } else if (userId.test(targetId)) {
      const opened = await requestSlackApi(credentials, 'conversations.open', { users: targetId }, signal)
      const dm = opened.channel as { id?: string; user?: string } | undefined
      if (!dm?.id || !dmId.test(dm.id) || (dm.user && dm.user !== targetId))
        throw new SlackTargetResolutionError('Slack could not open this DM. Check the person and try again.')
      channel = dm.id
    } else if ((await channelLabel(credentials, targetId, signal)) !== label) {
      throw new SlackTargetResolutionError('The channel changed. Review the destination again.')
    }
    signal?.throwIfAborted()
    return { credentials, channel }
  } catch (error) {
    throw refused(error, label)
  }
}

export class SlackDraftProblem extends SendError {
  constructor(
    message: string,
    readonly composerUrl: string,
    uncertain = false,
  ) {
    super(message, uncertain)
  }
}

/** Only writes a private composer draft. The send switch and safe mode do not restrict native drafts. */
export async function saveSlackDraft(review: SlackReview, signal?: AbortSignal) {
  const { workspace, label, text } = review
  const { credentials, channel } = await approvedConversation('draft', review, signal)
  const threadTs = review.thread?.ts
  const url = draftLink(workspace, { channel_id: channel, thread_ts: threadTs })!
  const run = (args: string[]) => slackConnection.run(args, credentials)
  const page = await listActiveDrafts(workspace, run)
  if ('error' in page)
    throw new SendError(
      `Could not check drafts for ${label}. Check the connection in Slack. Nothing was saved or sent.`,
    )
  // Like Outbox, never replace words the owner may have written directly in Slack.
  const occupied = page.drafts.some((draft) =>
    draft.destinations.some((target) => target.channel_id === channel && target.thread_ts === threadTs),
  )
  if (occupied || page.hasMore) {
    const why = occupied
      ? `There is already a draft for ${label}.`
      : `Slack could not show the full draft list for ${label}.`
    throw new SlackDraftProblem(`${why} Check the composer in Slack. Nothing was replaced or sent.`, url)
  }
  signal?.throwIfAborted()
  const result = await createDraft(workspace, { target: channel, text, threadTs }, run)
  const matches = (draft: SlackDraft) =>
    !draft.date_scheduled &&
    draft.destinations.length === 1 &&
    draft.destinations[0]?.channel_id === channel &&
    draft.destinations[0].thread_ts === threadTs
  let draft = result.ok ? result.draft : undefined
  // Some agent-slack builds acknowledge a create without echoing the draft. Read back once, never create twice.
  if (result.ok && !draft) {
    const after = await listActiveDrafts(workspace, run)
    if (!('error' in after))
      draft = after.drafts.find((copy) => matches(copy) && copy.text === text && !copy.file_ids.length)
  }
  if (!draft || !matches(draft))
    throw new SlackDraftProblem(
      `Slack did not confirm the draft for ${label}. Check Drafts in Slack before trying again. Nothing was sent.`,
      url,
      true,
    )
  return { id: draft.id, url }
}

/** Re-open the reviewed account, never re-resolve a name to a possibly different person. One POST, no retries. */
export async function sendSlackMessage(
  permissions: SendPermissions,
  review: SlackReview,
  signal?: AbortSignal,
): Promise<SlackReceipt> {
  const { workspace, label, text } = review
  const { credentials, channel } = await approvedConversation(permissions, review, signal)
  // The owner may have disabled sending while Slack opened the conversation.
  await requirePosting(permissions, review)
  checkMode()
  if (signal?.aborted) throw new SendError('Slack message canceled before sending.')
  const uncertain = new SendError(
    `Slack did not confirm delivery to ${label}. Check the conversation in Slack before sending again.`,
    true,
  )
  try {
    const posted = await requestSlackApi(
      credentials,
      'chat.postMessage',
      {
        channel,
        thread_ts: review.thread?.ts,
        markdown_text: text,
        unfurl_links: false,
        unfurl_media: false,
      },
      signal,
    )
    if (
      posted.ok !== true ||
      posted.channel !== channel ||
      typeof posted.ts !== 'string' ||
      !/^\d{1,12}\.\d{6}$/.test(posted.ts)
    )
      throw uncertain
    const returned = posted.message as { thread_ts?: string } | undefined
    if (returned?.thread_ts && returned.thread_ts !== review.thread?.ts) throw uncertain
    return { channel, ts: posted.ts, url: messageLink(workspace, channel, posted.ts, review.thread?.ts) }
  } catch (error) {
    if (
      (error instanceof SlackConnectionError && error.issue.reason === 'expired') ||
      (error instanceof SlackApiError &&
        [
          'missing_scope',
          'not_in_channel',
          'channel_not_found',
          'thread_not_found',
          'thread_locked',
          'is_archived',
          'msg_too_long',
          'no_text',
          'restricted_action',
          'ratelimited',
        ].includes(error.code))
    )
      throw refused(error, label)
    throw uncertain
  }
}
