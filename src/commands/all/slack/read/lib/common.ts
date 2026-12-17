import { z } from 'zod'
import { slackMessageId } from '#shared/models/Message/slack/write.ts'
import { messageLink } from '../../land/lib/links.ts'
import { SlackConnectionError, type SlackCredentials } from '../../lib/connection.ts'
import formatSlackTimestamp from '../../lib/formatSlackTimestamp.ts'
import mapLimit from '../../lib/mapLimit.ts'
import { pickUserName } from '../../lib/resolveNames.ts'
import { requestSlackApi, requestSlackEdgeApi, SlackApiError } from '../../lib/slack-api.ts'
import type { ConversationType } from '../../lib/types.ts'
import {
  extractSlackMessageAttachments,
  readSlackCredentials,
  type SlackImageReadInput,
  type SlackReadAttachment,
} from './slackImages.ts'

export { readSlackCredentials, type SlackImageReadInput, type SlackReadAttachment }

export const DEFAULT_CONVERSATION_LIMIT = 5
export const MAX_CONVERSATION_LIMIT = 50
export const PAGE_MESSAGES = 100
export const PAGE_CHARS = 48_000

const timestampPattern = /^\d{1,12}\.\d{1,6}$/
const mentionPattern = /<@([UW][A-Z0-9]+)(?:\|([^>]*))?>/g

export function slackReadTimestamp(value: string): string | undefined {
  const ts = value.trim()
  if (!timestampPattern.test(ts)) return undefined
  const [seconds, micros] = ts.split('.')
  return `${seconds}.${micros.padEnd(6, '0')}`
}

export function validateConversationLimit(limit: number): string | undefined {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CONVERSATION_LIMIT) {
    return `Limit must be a whole number between 1 and ${MAX_CONVERSATION_LIMIT}.`
  }
  return undefined
}

const timestampSchema = z
  .string()
  .regex(timestampPattern)
  .transform((value) => slackReadTimestamp(value)!)

export const slackMessageRowSchema = z.object({
  ts: timestampSchema,
  thread_ts: timestampSchema.nullish(),
  subtype: z.string().nullish(),
  text: z.string().nullish(),
  user: z.string().nullish(),
  username: z.string().nullish(),
  bot_id: z.string().nullish(),
  bot_profile: z.object({ name: z.string().nullish() }).nullish(),
  reply_count: z.number().int().nonnegative().nullish(),
  latest_reply: timestampSchema.nullish(),
  files: z
    .array(
      z.looseObject({
        id: z.string().nullish(),
        title: z.string().nullish(),
        name: z.string().nullish(),
        permalink: z.string().nullish(),
      }),
    )
    .nullish(),
  blocks: z.array(z.unknown()).nullish(),
  attachments: z.array(z.unknown()).nullish(),
})

export type SlackRawMessage = z.infer<typeof slackMessageRowSchema>

export type SlackReadMessage = {
  ts: string
  time: string
  author: string
  userId?: string
  text: string
  link: string
  attachments?: SlackReadAttachment[]
}

export type SlackConversationMessage = SlackReadMessage & {
  id: string
  replyCount: number
  replies?: SlackReadMessage[]
  repliesComplete?: boolean
  threadNext?: { thread: string; workspace: string; after: string }
}

export type SlackConversationResult = {
  channelId: string
  channelName?: string
  conversationType: ConversationType
  workspace: string
  link: string
  timezone: string
  messages: SlackConversationMessage[]
  complete: boolean
  next?: {
    channel?: string
    dm?: string
    workspace: string
    before: string
    after?: string
    limit: number
  }
}

export class SlackTargetResolutionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SlackTargetResolutionError'
  }
}

/** Measure only the compact fields we actually deliver, not raw Block Kit JSON. */
export function slackRowBudgetSize(row: SlackRawMessage, workspace: string): number {
  const attachments = extractSlackMessageAttachments(row, workspace)
  return JSON.stringify({
    ts: row.ts,
    text: row.text ?? '',
    user: row.user,
    username: row.username,
    bot: row.bot_profile?.name ?? row.bot_id,
    ...(attachments.length > 0 ? { attachments } : {}),
  }).length
}

export function formatSlackReadError(error: unknown): string {
  if (error instanceof SlackTargetResolutionError) return error.message
  if (error instanceof SlackConnectionError) return error.message
  if (!(error instanceof SlackApiError)) return 'Check your connection in Settings → Connections → Slack.'
  switch (error.code) {
    case 'channel_not_found':
    case 'thread_not_found':
    case 'message_not_found':
      return 'Slack could not find it for the connected account. Check the link or target and workspace.'
    case 'not_in_channel':
    case 'access_denied':
    case 'missing_scope':
      return 'The connected account lacks permission to read it. Check the conversation access and Slack history permissions.'
    case 'ratelimited':
      return 'Slack is limiting requests. Try again shortly.'
    case 'invalid_response':
    case 'incomplete_thread':
      return 'Slack returned an incomplete response. Open the conversation in Slack to check it.'
    default:
      return error.message
  }
}

export function collectMentionedUserIds(texts: Iterable<string | null | undefined>): string[] {
  const ids = new Set<string>()
  for (const text of texts) {
    if (!text) continue
    mentionPattern.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = mentionPattern.exec(text)) !== null) {
      ids.add(match[1])
    }
  }
  return [...ids]
}

export function formatSlackMessageText(text: string, userNames: ReadonlyMap<string, string>): string {
  return text.replace(mentionPattern, (raw, userId: string, label: string | undefined) => {
    const resolved = userNames.get(userId)
    if (resolved) return `@${resolved}`
    if (label?.trim()) return `@${label.trim()}`
    return raw
  })
}

export type ResolvedUserProfile = {
  id: string
  name: string
  aliases: string[]
  handle?: string
  inactive?: boolean
}

export function extractUserProfile(
  user: Record<string, unknown>,
  fallbackId?: string,
): ResolvedUserProfile | undefined {
  const profile = (user.profile ?? {}) as Record<string, unknown>
  const aliases = [
    ...new Set(
      [
        user.real_name,
        profile.real_name_normalized,
        profile.real_name,
        user.display_name,
        profile.display_name_normalized,
        profile.display_name,
        user.name,
      ]
        .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
        .map((value) => value.trim()),
    ),
  ]
  const id = typeof user.id === 'string' ? user.id : fallbackId
  if (!id || aliases.length === 0) return undefined
  return {
    id,
    name: pickUserName(user) ?? aliases[0],
    aliases,
    ...(typeof user.name === 'string' && user.name && { handle: `@${user.name}` }),
    ...((user.deleted || user.is_bot || id === 'USLACKBOT') && { inactive: true }),
  }
}

/**
 * Resolve Slack user IDs to display names (and searchable aliases) without stalling a read.
 * Uses Enterprise Grid's bulk edge cache when an enterprise ID is already known, falling back
 * to bounded parallel users.info requests.
 */
export async function resolveSlackUserProfiles(
  credentials: SlackCredentials,
  userIds: string[],
  options: { enterpriseId?: string; signal?: AbortSignal; timeoutMs?: number; requireId?: boolean } = {},
): Promise<Map<string, ResolvedUserProfile>> {
  const uniqueIds = [...new Set(userIds.filter(Boolean))]
  const profiles = new Map<string, ResolvedUserProfile>()
  if (uniqueIds.length === 0) return profiles

  const { enterpriseId, signal, timeoutMs = 2_000 } = options
  const nameTimeout = AbortSignal.timeout(timeoutMs)
  const nameSignal = signal ? AbortSignal.any([signal, nameTimeout]) : nameTimeout

  if (enterpriseId && credentials.cookie) {
    const chunks: string[][] = []
    for (let i = 0; i < uniqueIds.length; i += 50) chunks.push(uniqueIds.slice(i, i + 50))
    await mapLimit(chunks, 4, async (ids) => {
      if (nameSignal.aborted) return
      const json = await requestSlackEdgeApi(credentials, enterpriseId, 'users/info', { ids }, nameSignal).catch(
        () => undefined,
      )
      const results = Array.isArray(json?.results) ? (json.results as Record<string, unknown>[]) : []
      for (const user of results) {
        const parsed = extractUserProfile(user)
        if (parsed) profiles.set(parsed.id, parsed)
      }
    })
    signal?.throwIfAborted()
  }

  const remaining = uniqueIds.filter((id) => !profiles.has(id))
  if (remaining.length > 0 && !nameSignal.aborted) {
    await mapLimit(remaining, 8, async (user) => {
      if (nameSignal.aborted) return
      const result = await requestSlackApi(credentials, 'users.info', { user }, nameSignal).catch(() => undefined)
      const raw = result?.user as Record<string, unknown> | undefined
      // Display-only reads can use the requested ID when Slack omits it. A ping needs a verified identity.
      const parsed = raw ? extractUserProfile(raw, options.requireId ? undefined : user) : undefined
      if (parsed?.id === user) profiles.set(user, parsed)
    })
  }

  signal?.throwIfAborted()
  return profiles
}

export async function resolveSlackUserNames(
  credentials: SlackCredentials,
  userIds: string[],
  options: { enterpriseId?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Map<string, string>> {
  const profiles = await resolveSlackUserProfiles(credentials, userIds, options)
  return new Map([...profiles.entries()].map(([id, profile]) => [id, profile.name]))
}

export function mapSlackMessageRow(
  row: SlackRawMessage,
  options: {
    workspace: string
    channelId: string
    threadTs?: string
    timezone: string
    userNames: ReadonlyMap<string, string>
  },
): SlackReadMessage {
  const { workspace, channelId, threadTs, timezone, userNames } = options
  const attachments = extractSlackMessageAttachments(row, workspace)
  return {
    ts: row.ts,
    time: formatSlackTimestamp(row.ts, timezone),
    author:
      row.username ||
      row.bot_profile?.name ||
      (row.user && (userNames.get(row.user) ?? row.user)) ||
      row.bot_id ||
      'Unknown author',
    userId: row.user ?? undefined,
    text: formatSlackMessageText(row.text ?? '', userNames),
    link: messageLink(workspace, channelId, row.ts, threadTs),
    ...(attachments.length > 0 ? { attachments } : {}),
  }
}

export function formatSlackAttachmentLine(attachment: SlackReadAttachment): string {
  const details = [
    attachment.title && attachment.title !== attachment.name ? attachment.title : undefined,
    attachment.mediaType,
    attachment.id,
  ].filter(Boolean)
  return details.length > 0 ? `${attachment.name} (${details.join(', ')})` : attachment.name
}

export function conversationMessageId(channelId: string, ts: string): string {
  return slackMessageId(channelId, ts)
}

export function formatConversationOutput(
  result: SlackConversationResult,
  options: { commandName: 'slack:read:channel' | 'slack:read:dm'; log: (line: string) => void },
): void {
  const { commandName, log } = options
  const heading =
    result.channelName && result.conversationType === 'channel'
      ? `#${result.channelName}`
      : (result.channelName ?? result.channelId)
  log(`${heading}  ${result.link}`)
  if (result.messages.length === 0) {
    log('\nNo messages found.')
    return
  }
  for (const message of result.messages) {
    log(`\n${message.time}  ${message.author}\n${message.text}`)
    for (const attachment of message.attachments ?? []) log(`  Attached: ${formatSlackAttachmentLine(attachment)}`)
    if (message.replies && message.replies.length > 0) {
      for (const reply of message.replies) {
        const indented = reply.text.replace(/\n/g, '\n    ')
        log(`  ↳ ${reply.time}  ${reply.author}\n    ${indented}`)
        for (const attachment of reply.attachments ?? [])
          log(`      Attached: ${formatSlackAttachmentLine(attachment)}`)
      }
      if (message.repliesComplete === false && message.threadNext) {
        const { thread, workspace, after } = message.threadNext
        log(`  ↳ More replies. Run sky slack:read:thread ${thread} --workspace ${workspace} --after ${after}`)
      } else if (message.repliesComplete === false) {
        log(`  ↳ More replies. Run sky slack:read:thread ${message.id} --workspace ${result.workspace}`)
      }
    } else if (message.replyCount > 0) {
      const word = message.replyCount === 1 ? 'reply' : 'replies'
      log(`  (${message.replyCount} ${word} — run sky slack:read:thread ${message.id} --workspace ${result.workspace})`)
    }
  }
  if (result.next) {
    const target = result.next.channel ?? result.next.dm ?? result.channelId
    const afterFlag = result.next.after ? ` --after ${result.next.after}` : ''
    log(
      `\nOlder messages available. Run sky ${commandName} ${target} --workspace ${result.next.workspace} --before ${result.next.before}${afterFlag} --limit ${result.next.limit}`,
    )
  }
}
