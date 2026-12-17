import { z } from 'zod'
import type { SlackCredentials } from '../../lib/connection.ts'
import mapLimit from '../../lib/mapLimit.ts'
import { requestSlackApi, SlackApiError } from '../../lib/slack-api.ts'
import type { ConversationType } from '../../lib/types.ts'
import { isHousekeeping } from '../../pull/lib/entries.ts'
import { compareTs } from '../../pull/lib/ts.ts'
import {
  collectMentionedUserIds,
  conversationMessageId,
  DEFAULT_CONVERSATION_LIMIT,
  mapSlackMessageRow,
  PAGE_CHARS,
  PAGE_MESSAGES,
  resolveSlackUserNames,
  slackMessageRowSchema,
  slackRowBudgetSize,
  type SlackConversationMessage,
  type SlackConversationResult,
  type SlackRawMessage,
  type SlackReadMessage,
} from './common.ts'

const slackHistoryPageSchema = z.object({
  messages: z.array(slackMessageRowSchema),
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().nullish() }).nullish(),
})

type RawThreadFetch = {
  replies: SlackRawMessage[]
  complete: boolean
}

function isSkippableHistoryRow(row: SlackRawMessage): boolean {
  if (!row.subtype) return false
  // Keep a tombstone if it still anchors replies so the discussion remains visible.
  if (row.subtype === 'tombstone' && (row.reply_count ?? 0) > 0) return false
  return isHousekeeping({ subtype: row.subtype })
}

function hasThreadReplies(row: SlackRawMessage): boolean {
  if (row.thread_ts && row.thread_ts !== row.ts) return false
  return (row.reply_count ?? 0) > 0 || Boolean(row.latest_reply)
}

/**
 * Water-fill char allocation across threads: every short thread gets everything
 * it needs, and only threads exceeding their fair share are clipped (with a
 * continuation cursor for slack:read:thread).
 */
function allocateThreadBudgets(
  entries: Array<{ rootTs: string; replySizes: number[]; totalSize: number }>,
  budget: number,
): Map<string, number> {
  const allocations = new Map<string, number>()
  let remaining = Math.max(0, budget)
  const pending = [...entries].sort((a, b) => a.totalSize - b.totalSize)

  for (let i = 0; i < pending.length; i++) {
    const share = Math.floor(remaining / (pending.length - i))
    const entry = pending[i]
    const granted = Math.min(entry.totalSize, share)
    allocations.set(entry.rootTs, granted)
    remaining -= granted
  }
  return allocations
}

export async function readSlackConversation(input: {
  credentials: SlackCredentials
  channelId: string
  channelName?: string
  conversationType: ConversationType
  enterpriseId?: string
  limit?: number
  includeThreads?: boolean
  before?: string
  after?: string
  timezone: string
  nextKey: 'channel' | 'dm'
  signal?: AbortSignal
}): Promise<SlackConversationResult> {
  const {
    credentials,
    channelId,
    channelName,
    conversationType,
    enterpriseId,
    limit = DEFAULT_CONVERSATION_LIMIT,
    includeThreads = true,
    before,
    after,
    timezone,
    nextKey,
    signal,
  } = input
  const { workspace } = credentials
  signal?.throwIfAborted()

  const api = (method: string, params: Record<string, unknown>) => requestSlackApi(credentials, method, params, signal)

  const fetchLimit = Math.min(PAGE_MESSAGES, Math.max(limit * 2, limit + 10))
  const seen = new Map<string, SlackRawMessage>()
  let cursorBefore = before
  let slackHasMore = false
  let oldestRawTs: string | undefined

  // Walk up to 3 pages if housekeeping events (joins/leaves/pins) fill the first page.
  for (let page = 0; page < 3; page++) {
    signal?.throwIfAborted()
    const historyPayload = await api('conversations.history', {
      channel: channelId,
      limit: fetchLimit,
      ...(cursorBefore ? { latest: cursorBefore, inclusive: false } : {}),
      ...(after ? { oldest: after, inclusive: false } : {}),
    })
    const parsed = slackHistoryPageSchema.safeParse(historyPayload)
    if (!parsed.success) throw new SlackApiError('invalid_response')

    for (const row of parsed.data.messages) {
      if (!oldestRawTs || compareTs(row.ts, oldestRawTs) < 0) oldestRawTs = row.ts
      if (isSkippableHistoryRow(row)) continue
      if (before && compareTs(row.ts, before) >= 0) continue
      if (after && compareTs(row.ts, after) <= 0) continue
      seen.set(row.ts, row)
    }

    slackHasMore = Boolean(parsed.data.has_more || parsed.data.response_metadata?.next_cursor?.trim())
    if (seen.size >= limit || !slackHasMore || parsed.data.messages.length === 0 || !oldestRawTs) break
    if (cursorBefore && compareTs(oldestRawTs, cursorBefore) >= 0) break
    cursorBefore = oldestRawTs
  }

  const filtered = [...seen.values()].sort((a, b) => compareTs(b.ts, a.ts))

  const clippedByLimit = filtered.length > limit
  // Newest `limit` messages, presented chronologically (oldest → newest).
  const selectedNewestFirst = filtered.slice(0, limit)
  const selectedRoots = [...selectedNewestFirst].reverse()

  // Enforce overall page budget on top-level messages first, prioritizing newest posts.
  let remainingBudget = PAGE_CHARS
  const fittedNewestFirst: SlackRawMessage[] = []
  for (const row of selectedNewestFirst) {
    const size = slackRowBudgetSize(row, workspace)
    if (fittedNewestFirst.length > 0 && size > remainingBudget) break
    fittedNewestFirst.push(row)
    remainingBudget = Math.max(0, remainingBudget - size)
  }
  const clippedByBudget = fittedNewestFirst.length < selectedRoots.length
  const roots = [...fittedNewestFirst].reverse()

  const fetchedThreads = new Map<string, RawThreadFetch>()
  if (includeThreads) {
    const threadRoots = roots.filter(hasThreadReplies)
    await mapLimit(threadRoots, 4, async (root) => {
      signal?.throwIfAborted()
      try {
        const payload = await api('conversations.replies', {
          channel: channelId,
          ts: root.ts,
          limit: PAGE_MESSAGES,
        })
        const threadPage = slackHistoryPageSchema.safeParse(payload)
        if (!threadPage.success) {
          fetchedThreads.set(root.ts, { replies: [], complete: false })
          return
        }
        const replies = [...new Map(threadPage.data.messages.map((row) => [row.ts, row])).values()]
          .filter((row) => row.ts !== root.ts)
          .sort((a, b) => compareTs(a.ts, b.ts))
        const complete = !(threadPage.data.has_more || threadPage.data.response_metadata?.next_cursor?.trim())
        fetchedThreads.set(root.ts, { replies, complete })
      } catch (error) {
        if (signal?.aborted) throw error
        fetchedThreads.set(root.ts, { replies: [], complete: false })
      }
    })
    signal?.throwIfAborted()
  }

  // Fit thread replies within remaining char budget using water-fill allocation.
  const threadEntries = [...fetchedThreads.entries()].map(([rootTs, thread]) => {
    const replySizes = thread.replies.map((reply) => slackRowBudgetSize(reply, workspace))
    return { rootTs, replySizes, totalSize: replySizes.reduce((sum, n) => sum + n, 0) }
  })
  const budgets = allocateThreadBudgets(threadEntries, remainingBudget)

  const deliveredThreads = new Map<
    string,
    { replies: SlackRawMessage[]; complete: boolean; lastDeliveredTs?: string }
  >()
  for (const [rootTs, thread] of fetchedThreads.entries()) {
    let allowance = budgets.get(rootTs) ?? 0
    const kept: SlackRawMessage[] = []
    for (const reply of thread.replies) {
      const size = slackRowBudgetSize(reply, workspace)
      if (size > allowance) break
      kept.push(reply)
      allowance -= size
    }
    const complete = thread.complete && kept.length === thread.replies.length
    deliveredThreads.set(rootTs, {
      replies: kept,
      complete,
      lastDeliveredTs: kept.at(-1)?.ts,
    })
  }

  // Resolve authors and @mentions across all kept top-level messages and replies.
  const allRows: SlackRawMessage[] = [...roots, ...[...deliveredThreads.values()].flatMap((entry) => entry.replies)]
  const authorIds = allRows.flatMap((row) => (row.user && !row.username && !row.bot_profile?.name ? [row.user] : []))
  const mentionIds = collectMentionedUserIds(allRows.map((row) => row.text))
  const userNames = await resolveSlackUserNames(credentials, [...authorIds, ...mentionIds], {
    enterpriseId,
    signal,
  })

  const messages: SlackConversationMessage[] = roots.map((row) => {
    const base = mapSlackMessageRow(row, {
      workspace,
      channelId,
      threadTs: row.thread_ts && row.thread_ts !== row.ts ? row.thread_ts : undefined,
      timezone,
      userNames,
    })
    const id = conversationMessageId(channelId, row.ts)
    const thread = deliveredThreads.get(row.ts)
    const replyCount = Math.max(row.reply_count ?? 0, thread?.replies.length ?? 0)
    if (!thread) {
      return { ...base, id, replyCount }
    }
    const replies: SlackReadMessage[] = thread.replies.map((reply) =>
      mapSlackMessageRow(reply, { workspace, channelId, threadTs: row.ts, timezone, userNames }),
    )
    const threadNext =
      !thread.complete && thread.lastDeliveredTs ? { thread: id, workspace, after: thread.lastDeliveredTs } : undefined
    return {
      ...base,
      id,
      replyCount,
      replies,
      repliesComplete: thread.complete,
      ...(threadNext ? { threadNext } : {}),
    }
  })

  const hasMoreOlder = clippedByLimit || clippedByBudget || slackHasMore
  const oldestTs = roots[0]?.ts ?? oldestRawTs

  return {
    channelId,
    ...(channelName ? { channelName } : {}),
    conversationType,
    workspace,
    link: `${workspace.replace(/\/$/, '')}/archives/${channelId}`,
    timezone,
    messages,
    complete: !hasMoreOlder,
    next:
      hasMoreOlder && oldestTs
        ? {
            [nextKey]: channelId,
            workspace,
            before: oldestTs,
            ...(after ? { after } : {}),
            limit,
          }
        : undefined,
  }
}
