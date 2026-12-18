import { SendError } from '#lib/messaging/permissions.ts'
import { isEnterpriseSlackWorkspace, messageLink } from '../land/lib/links.ts'
import { slackMessageRowSchema, type SlackRawMessage } from '../read/lib/common.ts'
import { parseThreadTarget, replyParent, resolveDmTarget } from '../read/lib/targets.ts'
import { slackConnection } from './agentSlack.ts'
import { SlackConnectionError, type SlackCredentials } from './connection.ts'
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

type ReplyIdentity = { senderId: string; teamId: unknown; enterpriseId: unknown }

// A Grid read can produce a team permalink while the selected connection is the organization.
// Verify both saved sessions. Never use the link's hostname with the selected account's credentials.
async function gridSource(
  credentials: SlackCredentials,
  { senderId, teamId, enterpriseId }: ReplyIdentity,
  workspace: string,
  signal?: AbortSignal,
) {
  const org = isEnterpriseSlackWorkspace(credentials.workspace)
  if (
    typeof enterpriseId !== 'string' ||
    !/^E[A-Z0-9]+$/.test(enterpriseId) ||
    !workspace.startsWith('https://') ||
    isEnterpriseSlackWorkspace(workspace) === org ||
    (org ? teamId !== enterpriseId : typeof teamId !== 'string' || !/^T[A-Z0-9]+$/.test(teamId))
  )
    throw mismatch()
  const linked = await slackConnection.credentials(workspace).catch((error) => {
    if (error instanceof SlackConnectionError && error.issue.reason === 'missing') throw mismatch()
    throw error
  })
  if (linked.workspace !== workspace) throw mismatch()
  const auth = await requestSlackApi(linked, 'auth.test', {}, signal)
  if (
    auth.bot_id ||
    auth.user_id !== senderId ||
    auth.enterprise_id !== enterpriseId ||
    typeof auth.url !== 'string' ||
    new URL(auth.url).origin !== workspace ||
    (org ? typeof auth.team_id !== 'string' || !/^T[A-Z0-9]+$/.test(auth.team_id) : auth.team_id !== enterpriseId)
  )
    throw mismatch()
  return linked
}

/** Resolve a reply permalink to its parent. Never substitute the newest message in the conversation. */
export async function readSlackReply(
  credentials: SlackCredentials,
  identity: ReplyIdentity,
  to: string | undefined,
  link: string,
  signal?: AbortSignal,
) {
  const target = parseThreadTarget(link)
  if (!target || !/^[CDG][A-Z0-9]{6,}$/.test(target.channelId))
    throw new SendError('Choose a Slack message link to reply in its thread.')
  const { senderId, teamId } = identity
  let linked: SlackCredentials | undefined
  if (
    target.workspace &&
    target.workspace !== credentials.workspace &&
    !(target.workspace === teamId && /^T[A-Z0-9]+$/.test(target.workspace))
  )
    linked = await gridSource(credentials, identity, target.workspace, signal)
  const { channelId: channel } = target
  const peer = channel.startsWith('D') ? await verifyDm(credentials, channel, to, senderId, signal) : undefined
  if (!peer && to !== undefined && to !== channel) throw mismatch()
  const read = async (ts: string, session = credentials) => {
    const page = await requestSlackApi(session, 'conversations.replies', { channel, ts, limit: 1 }, signal)
    return roots(page).find((row) => row.ts === ts)
  }
  const row = await read(target.ts).catch(async (error) => {
    if (!(error instanceof SlackApiError) || error.code !== 'thread_not_found') throw error
    const parent = await replyParent(credentials, channel, target.ts, signal)
    if (parent) return read(parent)
  })
  if (!row) throw unavailable()
  if (linked) {
    const original = await read(row.ts, linked)
    if (!original || original.user !== row.user || original.bot_id !== row.bot_id || original.text !== row.text)
      throw mismatch()
  }
  return { peer, thread: preview(credentials.workspace, channel, senderId, row) }
}
