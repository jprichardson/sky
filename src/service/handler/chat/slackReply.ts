import { parseThreadTarget } from '#commands/all/slack/read/lib/targets.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import type { ToolRun } from './mod.ts'

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim()

/** Only the request that produced the card or a matching quote can identify the original thread. */
export function slackReplyHint(
  draft: WritingDraftView,
  turns: readonly ConversationMessage[],
  runs: readonly ToolRun[],
) {
  const { medium, slackReplyTo, instruction, context, meaning } = draft.input
  if (slackReplyTo) return slackReplyTo
  if (!/slack|\bdm\b/i.test(medium)) return
  // A draft discussion has no originating turn, but the saved draft can still carry the original link.
  const start = (draft.turn - 1) * 2
  const request = draft.turn && turns[start]?.role === 'user' ? turns[start].content : ''
  const direction = [medium, request, instruction].join('\n')
  if (!/\b(repl(?:y|ies|ying)|respond(?:ing)?|response|answer(?:ing)?|write back|respond back)\b/i.test(direction))
    return

  const links = new Map<string, string>()
  function add(link: string) {
    const target = parseThreadTarget(link)
    if (target) links.set(`${target.workspace}/${target.channelId}/${target.ts}`, link)
  }
  for (const source of [direction, context]) {
    for (const link of source.match(/https:\/\/[^\s<>"'`\])]+/g) ?? []) add(link.replace(/[.,;!?]+$/, ''))
    if (links.size) break
  }
  if (!links.size && draft.turn) {
    // A draft can quote an earlier message without copying its URL.
    const evidence = normalize([context, meaning, request].join('\n'))
    for (const run of runs) {
      if (
        run.at > start + 1 ||
        run.status !== 'success' ||
        !['slack_read_dm', 'slack_read_channel', 'slack_read_thread'].includes(run.tool)
      )
        continue
      const output = run.output as { messages?: unknown[] } | undefined
      if (!Array.isArray(output?.messages)) continue
      for (const message of output.messages) {
        const row = message as { text?: string; link?: string }
        if (typeof row?.text !== 'string' || typeof row.link !== 'string') continue
        const quote = normalize(row.text).slice(0, 80)
        if (quote.length >= 20 && evidence.includes(quote)) add(row.link)
      }
    }
  }
  return links.size === 1 ? [...links.values()][0] : 'choose'
}
