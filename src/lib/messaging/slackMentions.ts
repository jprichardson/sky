export type MentionPerson = { id: string; name: string; handle?: string }
export type SlackMention = {
  token: string
  offsets: number[]
  candidates: MentionPerson[]
  // Missing means a decision is still required. Only the owner can choose literal text.
  selected?: MentionPerson | 'text'
}

// Slack review rejects control characters in user text. These slots survive both Markdown renderers
// and can never be typed into a draft to introduce an unreviewed mention.
export const mentionSlot = /\u0001(\d+)\u0002/g

/** Mark just the reviewed occurrences. The same spelling in code, an address or a URL stays literal. */
export function slackMentionTemplate(text: string, mentions: SlackMention[]) {
  const spans = mentions.flatMap((mention, index) => mention.offsets.map((start) => ({ start, index })))
  let output = ''
  let offset = 0
  for (const { start, index } of spans.sort((a, b) => a.start - b.start)) {
    const mention = mentions[index]!
    output += text.slice(offset, start) + `\u0001${index}\u0002`
    offset = start + mention.token.length
  }
  return output + text.slice(offset)
}
