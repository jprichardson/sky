import { z } from 'zod'
import { slackMessageId } from '#shared/models/Message/slack/write.ts'
import { messageLink } from '../../land/lib/links.ts'
import { requestSlackApi, SlackApiError } from '../../lib/slack-api.ts'
import { compareTs } from '../../pull/lib/ts.ts'
import {
  collectMentionedUserIds,
  mapSlackMessageRow,
  PAGE_CHARS,
  PAGE_MESSAGES,
  readSlackCredentials,
  resolveSlackUserNames,
  slackMessageRowSchema,
  slackRowBudgetSize,
  type SlackReadMessage,
} from './common.ts'
import { replyParent, type ThreadTarget } from './targets.ts'

const slackThreadPageSchema = z.object({
  messages: z.array(slackMessageRowSchema),
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().nullish() }).nullish(),
})

type SlackThreadPage = z.infer<typeof slackThreadPageSchema>

export type SlackThreadResult = {
  threadId: string
  threadTs: string
  channelId: string
  workspace: string
  link: string
  timezone: string
  messages: SlackReadMessage[]
  complete: boolean
  next?: { thread: string; workspace: string; after: string }
}

/** One live thread page, using Slack's timestamp order to resume after the last message we can deliver. */
export async function readSlackThread(input: {
  target: ThreadTarget
  workspace?: string
  after?: string
  timezone: string
  signal?: AbortSignal
}): Promise<SlackThreadResult> {
  const { after, signal, target, timezone } = input
  const { channelId } = target
  signal?.throwIfAborted()
  const credentials = await readSlackCredentials(input.workspace, target.workspace)
  const { workspace } = credentials
  const api = (method: string, params: Record<string, unknown>) => requestSlackApi(credentials, method, params, signal)

  const fetchPage = async (ts: string): Promise<SlackThreadPage> => {
    const payload = await api('conversations.replies', { channel: channelId, ts, oldest: after, limit: PAGE_MESSAGES })
    const page = slackThreadPageSchema.safeParse(payload)
    if (!page.success) throw new SlackApiError('invalid_response')
    return page.data
  }

  let threadTs = target.ts
  let page: SlackThreadPage
  try {
    page = await fetchPage(threadTs)
  } catch (error) {
    if (after || !(error instanceof SlackApiError) || error.code !== 'thread_not_found') throw error
    const parent = await replyParent(credentials, channelId, threadTs, signal)
    if (!parent) throw error
    threadTs = parent
    page = await fetchPage(threadTs)
  }

  if (!after) {
    const parent = page.messages.find((row) => row.ts === threadTs) ?? page.messages[0]
    if (!parent) throw new SlackApiError('thread_not_found')
    threadTs = parent.thread_ts ?? parent.ts
    if (!page.messages.some((row) => row.ts === threadTs)) page = await fetchPage(threadTs)
    if (!page.messages.some((row) => row.ts === threadTs)) throw new SlackApiError('invalid_response')
  }
  const rows = [...new Map(page.messages.map((row) => [row.ts, row])).values()]
    .filter((row) => !after || compareTs(row.ts, after) > 0)
    .sort((a, b) => compareTs(a.ts, b.ts))

  let remaining = PAGE_CHARS
  const selected: typeof rows = []
  for (const row of rows) {
    const size = slackRowBudgetSize(row, workspace)
    if (selected.length > 0 && size > remaining) break
    selected.push(row)
    remaining -= size
  }
  const more = selected.length < rows.length || Boolean(page.has_more || page.response_metadata?.next_cursor?.trim())
  const last = selected.at(-1)?.ts
  if (more && !last) throw new SlackApiError('incomplete_thread')

  const authorIds = selected.flatMap((row) => (row.user && !row.username && !row.bot_profile?.name ? [row.user] : []))
  const mentionIds = collectMentionedUserIds(selected.map((row) => row.text))
  const userNames = await resolveSlackUserNames(credentials, [...authorIds, ...mentionIds], { signal })

  const threadId = slackMessageId(channelId, threadTs)
  return {
    threadId,
    threadTs,
    channelId,
    workspace,
    link: messageLink(workspace, channelId, threadTs),
    timezone,
    messages: selected.map((row) => mapSlackMessageRow(row, { workspace, channelId, threadTs, timezone, userNames })),
    complete: !more,
    next: more && last ? { thread: threadId, workspace, after: last } : undefined,
  }
}
