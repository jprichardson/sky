import type { UnansweredMessage } from './types.ts'

// Keep the whole run of short messages, including the opening request. For very busy threads
// bound the number of choices and share the text budget so a long follow-up cannot crowd it out.
const MAX_MESSAGES = 32
const BODY_BUDGET = 8_000

export function unansweredMessages<T>(turns: T[], describe: (turn: T) => UnansweredMessage): UnansweredMessage[] {
  const recent = turns.slice(-MAX_MESSAGES).map(describe)
  let remaining = BODY_BUDGET
  const byLength = recent.toSorted((a, b) => a.body.length - b.body.length)
  for (const [index, message] of byLength.entries()) {
    const limit = Math.floor(remaining / (recent.length - index))
    if (message.body.length > limit) message.body = message.body.slice(0, limit - 1) + '…'
    remaining -= message.body.length
  }
  return recent
}
