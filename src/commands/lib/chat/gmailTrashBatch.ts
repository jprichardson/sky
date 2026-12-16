import { tool } from 'ai'
import { z } from 'zod'
import mapLimit from '#commands/all/slack/lib/mapLimit.ts'
import { ApprovalBlocked } from '#commands/lib/AIChatTool.ts'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import {
  GmailTrashError,
  gmailTrashDetails,
  gmailTrashLookup,
  gmailTrashMessage,
  prepareGmailTrash,
} from '#lib/google/trash.ts'
import { GmailTrashPermissions } from '#lib/messaging/permissions.ts'

const inputSchema = z.strictObject({ messages: z.array(gmailTrashMessage).min(1) })

export const trashReviewRow = gmailTrashMessage.extend({
  subject: z.string().optional(),
  from: z.string().optional(),
  received: z.string().optional(),
  problem: z.string().optional(),
})
export type TrashReviewRow = z.infer<typeof trashReviewRow>

export function validTrashSelection(rows: TrashReviewRow[], indices: unknown): indices is number[] {
  return (
    Array.isArray(indices) &&
    indices.length > 0 &&
    indices.length <= rows.length &&
    new Set(indices).size === indices.length &&
    indices.every((i) => Number.isSafeInteger(i) && rows[i] && !rows[i]!.problem)
  )
}

export function trashRowLabel(row: TrashReviewRow) {
  return [row.subject, row.from, row.received, row.account].filter(Boolean).join(' · ')
}

/** One approval unlocks only the checked messages of this exact call, once. */
export function createGmailTrashBatchTool(context: CommandContext) {
  const { secrets } = context
  const permissions = new GmailTrashPermissions(context.config.DIR_STATE)
  const approved = new Map<string, { rows: TrashReviewRow[]; selected: Set<number> }>()
  return {
    tool: tool({
      description:
        'Move several individual emails to Gmail Trash in one review. For requests like “delete spammy emails”, ' +
        'search and read first, then submit all confident matches together, including across mailboxes. ' +
        'Each message needs its exact account, thread and message ID from google_email_read. ' +
        'The user can uncheck messages. Never retry unchecked, declined or uncertain moves. No drafts or whole threads.',
      inputSchema,
      execute: async (input, call) => {
        const { abortSignal } = call
        const key = JSON.stringify(inputSchema.parse(input))
        const review = approved.get(key)
        if (!review) return { success: false, error: 'No current approval for these messages. Nothing moved.' }
        approved.delete(key)
        const lookup = gmailTrashLookup(secrets)
        const results = await mapLimit(review.rows, 3, async (row, index) => {
          const { account, thread, message } = row
          const target = { account, thread, message }
          if (row.problem) return { ...target, status: 'skipped', reason: row.problem }
          if (!review.selected.has(index)) return { ...target, status: 'kept' }
          if (abortSignal?.aborted) return { ...target, status: 'stopped' }
          try {
            const prepared = await prepareGmailTrash(secrets, permissions, target, lookup)
            await prepared.move(abortSignal)
            return { ...target, status: prepared.alreadyInTrash ? 'alreadyInTrash' : 'moved' }
          } catch (error) {
            if (error instanceof GmailTrashError)
              return { ...target, status: error.uncertain ? 'uncertain' : 'failed', reason: error.message }
            return {
              ...target,
              status: abortSignal?.aborted ? 'stopped' : 'failed',
              reason: 'Check this message in Gmail before trying again.',
            }
          }
        })
        return {
          success: results.every(({ status }) => ['moved', 'alreadyInTrash', 'kept'].includes(status)),
          approved: review.selected.size,
          moved: results.filter(({ status }) => status === 'moved').length,
          results,
          retryable: false,
        }
      },
    }),
    async prepare(raw: unknown, signal?: AbortSignal) {
      const parsed = inputSchema.safeParse(raw)
      if (!parsed.success)
        throw new ApprovalBlocked('Choose individual emails with their account, thread and message IDs. Nothing moved.')
      const key = JSON.stringify(parsed.data)
      const unique = new Map<string, z.infer<typeof gmailTrashMessage>>()
      for (const target of parsed.data.messages) {
        const id = JSON.stringify([target.account.toLowerCase(), target.message])
        const previous = unique.get(id)
        if (previous && previous.thread !== target.thread)
          throw new ApprovalBlocked(
            `Message ${target.message} in ${target.account} has conflicting thread IDs. Read it again. Nothing moved.`,
          )
        unique.set(id, target)
      }
      const lookup = gmailTrashLookup(secrets)
      const rows = await mapLimit([...unique.values()], 4, async (target): Promise<TrashReviewRow> => {
        signal?.throwIfAborted()
        try {
          const prepared = await prepareGmailTrash(secrets, permissions, target, lookup)
          return {
            ...target,
            ...gmailTrashDetails(prepared.selected[0]!, context.systemNow.timezone),
            ...(prepared.alreadyInTrash ? { problem: prepared.report } : {}),
          }
        } catch (error) {
          if (error instanceof GmailTrashError) return { ...target, problem: error.message }
          throw error
        }
      })
      signal?.throwIfAborted()
      const available = rows.flatMap((row, i) => (row.problem ? [] : [i]))
      if (!available.length) throw new ApprovalBlocked(rows.map((row) => row.problem).join('\n'))
      const lines = [
        `Move ${available.length} ${available.length === 1 ? 'message' : 'messages'} to Gmail Trash?`,
        ...rows.map((row, i) => (row.problem ? `Skipped · ${row.problem}` : `${i + 1}. ${trashRowLabel(row)}`)),
        'Other messages stay in place. Gmail permanently deletes messages after 30 days in Trash.',
      ]
      let granted = false
      return {
        lines,
        rows,
        available,
        async approve(indices?: number[]) {
          signal?.throwIfAborted()
          if (granted || !validTrashSelection(rows, indices))
            throw new ApprovalBlocked('Review the selected emails again. Nothing moved.')
          granted = true
          approved.set(key, { rows, selected: new Set(indices) })
        },
      }
    },
  }
}
