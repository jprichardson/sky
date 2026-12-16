import { parseThreadTarget } from '#commands/all/slack/read/lib/targets.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import type { ToolRun } from './mod.ts'

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim()

/** Recover older replies from the request that produced this card. Later reads and the newest DM are not evidence. */
export function slackReplyHint(
  draft: WritingDraftView,
  turns: readonly ConversationMessage[],
  runs: readonly ToolRun[],
) {
  const { medium, slackReplyTo, instruction, context, meaning } = draft.input
  if (slackReplyTo) return slackReplyTo
  if (!/slack|\bdm\b/i.test(medium) || !draft.turn) return
  const start = (draft.turn - 1) * 2
  const request = turns[start]?.role === 'user' ? turns[start].content : ''
  const direction = [medium, request, instruction].join('\n')
  if (!/\b(repl(?:y|ies|ying)|respond(?:ing)?|response|answer(?:ing)?|write back|respond back)\b/i.test(direction))
    return

  const links = new Map<string, string>()
  function add(link: string) {
    const target = parseThreadTarget(link)
    if (target?.channelId.startsWith('D')) links.set(`${target.workspace}/${target.channelId}/${target.ts}`, link)
  }
  for (const source of [direction, context]) {
    for (const link of source.match(/https:\/\/[^\s<>"'`\])]+/g) ?? []) add(link.replace(/[.,;!?]+$/, ''))
    if (links.size) break
  }
  if (!links.size) {
    // A draft can quote an earlier DM without copying its URL. Only an actual quotation identifies a message.
    const evidence = normalize([context, meaning, request].join('\n'))
    for (const run of runs) {
      if (run.at > start + 1 || run.status !== 'success' || !['slack_read_dm', 'slack_read_thread'].includes(run.tool))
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
