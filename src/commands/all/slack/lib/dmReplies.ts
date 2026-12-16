import { SendError } from '#lib/messaging/permissions.ts'
import { messageLink } from '../land/lib/links.ts'
import { slackMessageRowSchema, type SlackRawMessage } from '../read/lib/common.ts'
import { parseThreadTarget, replyParent, resolveDmTarget } from '../read/lib/targets.ts'
import type { SlackCredentials } from './connection.ts'
import { requestSlackApi, SlackApiError } from './slack-api.ts'

export type SlackRoot = {
  channel: string
  ts: string
  url: string
  excerpt: string
  fromSelf: boolean
}

const unavailable = () =>
  new SendError('Slack could not find the original message. Check the thread in Slack or choose another destination.')
const mismatch = () =>
  new SendError('This message does not belong to the selected Slack conversation. Check the destination and workspace.')

function preview(workspace: string, channel: string, senderId: string, row: SlackRawMessage): SlackRoot {
  const text = row.text || row.files?.[0]?.title || row.files?.[0]?.name || 'Attachment'
  const compact = text.replace(/\s+/g, ' ').trim()
  return {
    channel,
    ts: row.ts,
    url: messageLink(workspace, channel, row.ts),
    excerpt: compact.length > 160 ? compact.slice(0, 159) + '…' : compact,
    fromSelf: row.user === senderId,
  }
}

function roots(payload: Record<string, unknown>) {
  if (!Array.isArray(payload.messages)) throw unavailable()
  return payload.messages.flatMap((value) => {
    const row = slackMessageRowSchema.safeParse(value).data
    if (
      !row ||
      (row.thread_ts && row.thread_ts !== row.ts) ||
      ['tombstone', 'message_deleted'].includes(row.subtype ?? '')
    )
      return []
    return [row]
  })
}

/** Never open a conversation just to populate the picker. A DM ID alone does not identify its other member. */
export async function verifyDm(
  credentials: SlackCredentials,
  channel: string,
  to: string | undefined,
  senderId: string,
  signal?: AbortSignal,
) {
  if (!/^D[A-Z0-9]{6,}$/.test(channel)) throw mismatch()
  const info = await requestSlackApi(credentials, 'conversations.info', { channel }, signal)
  const dm = info.channel as Record<string, unknown> | undefined
  if (
    dm?.id !== channel ||
    !dm.is_im ||
    dm.is_mpim ||
    dm.is_archived ||
    typeof dm.user !== 'string' ||
    !/^[UW][A-Z0-9]{6,}$/.test(dm.user) ||
    dm.user === senderId ||
    (to !== undefined && to !== dm.user && to !== channel)
  )
    throw mismatch()
  return dm.user
}

export async function recentDmRoots(credentials: SlackCredentials, senderId: string, to: string, signal?: AbortSignal) {
  const channel = to.startsWith('D')
    ? to
    : (await resolveDmTarget(to, { workspace: credentials.workspace, signal })).channelId
  await verifyDm(credentials, channel, to, senderId, signal)
  const page = await requestSlackApi(credentials, 'conversations.history', { channel, limit: 12 }, signal)
  return roots(page).map((row) => preview(credentials.workspace, channel, senderId, row))
}

/** Resolve a reply permalink to its parent. Never substitute the newest message in the conversation. */
export async function readSlackReply(
  credentials: SlackCredentials,
  senderId: string,
  to: string | undefined,
  link: string,
  signal?: AbortSignal,
) {
  const target = parseThreadTarget(link)
  if (!target || !/^[CDG][A-Z0-9]{6,}$/.test(target.channelId))
    throw new SendError('Choose a Slack message link to reply in its thread.')
  if (target.workspace && target.workspace !== credentials.workspace) {
    if (
      !/^T[A-Z0-9]+$/.test(target.workspace) ||
      (await requestSlackApi(credentials, 'auth.test', {}, signal)).team_id !== target.workspace
    )
      throw mismatch()
  }
  const { channelId: channel } = target
  const peer = channel.startsWith('D') ? await verifyDm(credentials, channel, to, senderId, signal) : undefined
  if (!peer && to !== undefined && to !== channel) throw mismatch()
  const read = async (ts: string) => {
    const page = await requestSlackApi(credentials, 'conversations.replies', { channel, ts, limit: 1 }, signal)
    return roots(page).find((row) => row.ts === ts)
  }
  const row = await read(target.ts).catch(async (error) => {
    if (!(error instanceof SlackApiError) || error.code !== 'thread_not_found') throw error
    const parent = await replyParent(credentials, channel, target.ts, signal)
    if (parent) return read(parent)
  })
  if (!row) throw unavailable()
  return { peer, thread: preview(credentials.workspace, channel, senderId, row) }
}
