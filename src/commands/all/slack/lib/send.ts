import { z } from 'zod'
import { SendError, type SendPermissions } from '#lib/messaging/permissions.ts'
import type { SlackMention } from '#lib/messaging/slackMentions.ts'
import { env } from '#shared/sys/mod.ts'
import { createDraft, draftLink, listActiveDrafts, type SlackDraft } from '../draft/lib/drafts.ts'
import { messageLink } from '../land/lib/links.ts'
import { extractUserProfile, resolveSlackUserProfiles, SlackTargetResolutionError } from '../read/lib/common.ts'
import {
  fetchBootSnapshot,
  parseChannelInput,
  parseDmInput,
  parseThreadTarget,
  resolveChannelTarget,
  resolveDmTarget,
} from '../read/lib/targets.ts'
import { slackConnection } from './agentSlack.ts'
import { SlackConnectionError, type SlackCredentials } from './connection.ts'
import { readSlackReply, recentDmRoots, verifyDm, type SlackRoot } from './dmReplies.ts'
import formatNameList from './formatNameList.ts'
import { reviewSlackMentions, slackComposerText } from './mentions.ts'
import { parseConversationIdentity } from './resolveNames.ts'
import { verifySelfDm } from './selfDm.ts'
import { requestSlackApi, SlackApiError } from './slack-api.ts'

export const SlackDestination = z.object({
  kind: z.enum(['self', 'dm', 'group', 'channel']),
  to: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe(
      'Omit for self. Use a full name or Slack user/DM ID for a DM, an existing conversation ID for a group DM, or a #channel name or channel ID.',
    ),
  replyTo: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      'For a thread reply in a DM, group DM or channel, copy the original Slack message link here. Put the corresponding conversation ID in to. Omit for a top-level message.',
    ),
})

export type SlackDestination = z.infer<typeof SlackDestination>
export type SlackReview = {
  provider: 'slack'
  workspace: string
  senderId: string
  sender: string
  targetId: string
  thread?: SlackRoot
  dmChannel?: string
  memberIds?: string[]
  mentions?: SlackMention[]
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
  const from = { provider: 'slack' as const, senderId: auth.user_id, sender, workspace: credentials.workspace }
  const identity = {
    senderId: from.senderId,
    teamId: auth.team_id,
    enterpriseId: typeof auth.url === 'string' ? auth.enterprise_id : undefined,
  }
  return {
    from,
    readReply: (to: string | undefined, link: string) => readSlackReply(credentials, identity, to, link, signal),
  }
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
  if (channel?.id !== id || channel.is_archived)
    throw new SlackTargetResolutionError('Choose an active Slack conversation.')
  return channel
}

async function sharedConversation(credentials: SlackCredentials, id: string, senderId: string, signal?: AbortSignal) {
  if (!channelId.test(id)) throw new SlackTargetResolutionError('Choose an existing Slack channel or group DM.')
  const channel = await conversation(credentials, id, signal)
  const identity = parseConversationIdentity(channel)
  if (identity.kind === 'group') {
    // On Grid a group DM can also have is_channel set. Its creation-time slug can omit current members.
    const members =
      identity.memberIds ??
      (await fetchBootSnapshot(credentials, signal))?.mpims.find((row) => row.id === id)?.memberIds
    if (!members?.includes(senderId) || channel.is_member === false || members.some((member) => !userId.test(member)))
      throw new SlackTargetResolutionError(
        'Slack could not verify the members of this group DM. Check the conversation in Slack.',
      )
    const memberIds = [...new Set(members)].filter((member) => member !== senderId).sort()
    if (!memberIds.length) throw new SlackTargetResolutionError('Choose a group DM with other members.')
    return { kind: 'group' as const, id, memberIds }
  }
  if (channel.is_im || typeof channel.name !== 'string' || !channel.name)
    throw new SlackTargetResolutionError('Slack could not verify this channel. Check the channel name or ID.')
  return { kind: 'channel' as const, id, label: `#${channel.name}` }
}

async function sharedRecipient(credentials: SlackCredentials, id: string, senderId: string, signal?: AbortSignal) {
  const target = await sharedConversation(credentials, id, senderId, signal)
  if (target.kind === 'channel') return { recipient: target }
  const profiles = await resolveSlackUserProfiles(credentials, target.memberIds, { signal, requireId: true })
  const people = target.memberIds.map((member) => profiles.get(member)?.name ?? member)
  return {
    recipient: { ...target, label: `Group DM with ${formatNameList(people)}` },
    participants: { profiles: [...profiles.values()], complete: profiles.size === target.memberIds.length },
  }
}

async function person(credentials: SlackCredentials, id: string, signal?: AbortSignal) {
  const info = await requestSlackApi(credentials, 'users.info', { user: id }, signal)
  const user = info.user as Record<string, unknown> | undefined
  const profile = user && extractUserProfile(user)
  if (!profile || profile.id !== id || user?.deleted)
    throw new SlackTargetResolutionError('Slack could not verify this person. Check the user ID.')
  return { ...profile, detail: typeof user?.name === 'string' && user.name ? `@${user.name}` : undefined }
}

/** A known permalink identifies its own destination. Only the manual DM picker needs a person first. */
export async function slackReplyOptions(to: string | undefined, link: string | undefined, signal?: AbortSignal) {
  if (to && !userId.test(to) && !dmId.test(to)) throw new SendError('Choose a Slack person or DM.')
  const credentials = await slackConnection.credentials()
  const {
    from: { senderId, workspace },
    readReply,
  } = await account(credentials, signal)
  if (!link) {
    if (!to) throw new SendError('Choose a Slack conversation or message.')
    return { senderId, workspace, messages: await recentDmRoots(credentials, senderId, to, signal) }
  }
  const { peer, thread } = await readReply(to, link)
  const result = { senderId, workspace, messages: [thread] }
  if (to) return result
  if (peer) {
    const { name, detail } = await person(credentials, peer, signal)
    return { ...result, recipient: { kind: 'dm' as const, id: thread.channel, peerId: peer, label: name, detail } }
  }
  const { recipient } = await sharedRecipient(credentials, thread.channel, senderId, signal)
  return { ...result, recipient }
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
  if (replyTo !== undefined && (kind === 'self' || !replyTo.trim()))
    throw new SendError('Choose a conversation and an original message for a threaded reply.')
  if (parseThreadTarget(destination))
    throw new SendError('Choose the conversation as the destination and the original message under Reply in thread.')
  try {
    if (kind === 'channel' || kind === 'group') {
      if (kind === 'group' && !channelId.test(destination))
        throw new SlackTargetResolutionError('Choose an existing group DM by its conversation ID.')
      const parsed = parseChannelInput(destination)
      const { credentials, channelId: targetId } = await resolveChannelTarget(destination, {
        workspace: parsed?.kind === 'id' ? parsed.workspace : undefined,
        signal,
      })
      const { from, readReply } = await account(credentials, signal)
      const target = { ...from, targetId }
      await requirePosting(permissions, target)
      const { recipient, participants } = await sharedRecipient(credentials, targetId, target.senderId, signal)
      if (kind !== recipient.kind)
        throw new SlackTargetResolutionError('The Slack conversation type changed. Check the destination again.')
      const { label } = recipient
      if (parsed?.kind === 'name' && normalize(label.slice(1)) !== normalize(parsed.name))
        throw new SlackTargetResolutionError(`This channel is now called ${label}. Review the name and try again.`)
      const thread = replyTo ? (await readReply(targetId, replyTo)).thread : undefined
      const mentions = await reviewSlackMentions(text, credentials, target, participants, signal)
      return {
        ...target,
        label,
        text,
        thread,
        mentions,
        memberIds: recipient.kind === 'group' ? recipient.memberIds : undefined,
      }
    }
    const parsed = parseDmInput(kind === 'self' ? 'self' : destination)
    if (!parsed || (parsed.kind === 'names' && parsed.names.length !== 1) || (kind === 'dm' && parsed.kind === 'self'))
      throw new SlackTargetResolutionError('Enter one full name, Slack user ID or DM link, or choose Yourself.')
    const dm =
      parsed.kind === 'names' || parsed.kind === 'id'
        ? await resolveDmTarget(destination, { workspace: parsed.kind === 'id' ? parsed.workspace : undefined, signal })
        : undefined
    const credentials = dm?.credentials ?? (await slackConnection.credentials())
    const { from, readReply } = await account(credentials, signal)
    let thread: SlackRoot | undefined
    let targetId: unknown =
      parsed.kind === 'self' ? from.senderId : parsed.kind === 'userId' ? parsed.userId : undefined
    if (dm && dmId.test(dm.channelId)) {
      if (replyTo) {
        const source = await readReply(dm.channelId, replyTo)
        targetId = source.peer
        thread = source.thread
      } else {
        const channel = await conversation(credentials, dm.channelId, signal)
        if (channel.is_im && !channel.is_mpim) targetId = channel.user
      }
    }
    if (typeof targetId !== 'string' || !userId.test(targetId))
      throw new SlackTargetResolutionError('Choose a one-to-one DM or a Slack user ID.')
    const target = { ...from, targetId }
    await requirePosting(permissions, target)
    if (targetId === from.senderId) {
      if (replyTo) throw new SendError('Choose a DM with another person to reply in a thread.')
      const mentions = await reviewSlackMentions(text, credentials, target, { profiles: [], complete: true }, signal)
      return { ...target, label: 'Yourself', text, mentions }
    }
    const profile = await person(credentials, targetId, signal)
    // Live reads can select a fuzzy match. Only a verified exact name or ID can address a send.
    if (parsed.kind === 'names' && !profile.aliases.some((alias) => normalize(alias) === normalize(parsed.names[0])))
      throw new SlackTargetResolutionError(`Did you mean ${profile.name} (${targetId})? Use the full name or user ID.`)
    const mentions = await reviewSlackMentions(
      text,
      credentials,
      target,
      { profiles: [profile], complete: true },
      signal,
    )
    const review = { ...target, label: profile.name, text, mentions }
    if (!replyTo) return { ...review, dmChannel: dm?.channelId }
    thread ??= (await readReply(targetId, replyTo)).thread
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
    const { from, readReply } = await account(credentials, signal)
    if (credentials.workspace !== workspace || from.senderId !== review.senderId)
      throw new SlackTargetResolutionError('The connected Slack account changed. Review the message again.')
    await requirePosting(permissions, review)
    if (channelId.test(targetId)) {
      const current = await sharedConversation(credentials, targetId, review.senderId, signal)
      if (
        current.kind === 'group'
          ? current.memberIds.join() !== review.memberIds?.join()
          : review.memberIds !== undefined || current.label !== label
      )
        throw new SlackTargetResolutionError('The Slack conversation changed. Review the destination again.')
    }
    if (review.thread) {
      const { thread: current } = await readReply(targetId, review.thread.url)
      if (
        current.channel !== review.thread.channel ||
        current.ts !== review.thread.ts ||
        current.excerpt !== review.thread.excerpt
      )
        throw new SendError('The original Slack message changed. Review the thread again before continuing.')
      channel = current.channel
    } else if (review.dmChannel) {
      await verifyDm(credentials, review.dmChannel, targetId, review.senderId, signal)
      channel = review.dmChannel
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
  const { workspace, label } = review
  const text = slackComposerText(review.text, review.mentions)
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
  // Slack's Markdown converter treats @names as prose. Its mrkdwn field accepts explicit user IDs.
  const body = review.mentions?.length
    ? { text: slackComposerText(text, review.mentions, 'send'), mrkdwn: true, link_names: false }
    : { markdown_text: text }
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
        ...body,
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
