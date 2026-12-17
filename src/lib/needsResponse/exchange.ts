import type { OwnerReply, UnansweredMessage } from './types.ts'

// Keep the whole run of short messages, including the opening request. For very busy threads
// bound the number of choices and share the text budget so a long follow-up cannot crowd it out.
const MAX_MESSAGES = 32
const BODY_BUDGET = 8_000

/** Keep an earlier request in view across an owner turn when that turn could have answered a different request. */
export function requestWindow<T>(
  turns: readonly T[],
  pending: ReadonlySet<string> | undefined,
  isOwner: (turn: T) => boolean,
  version: (turn: T) => string,
  reply: (turn: T) => Omit<OwnerReply, 'afterVersion'> | null,
): { start: number; replies?: OwnerReply[] } {
  const start = turns.findLastIndex(isOwner) + 1
  if (!start || !pending) return { start }
  let first = turns.findIndex((turn, i) => i < start && !isOwner(turn) && pending.has(version(turn)))
  // A reply can land before the first scan, or the old conversation-level clear may be all that remains.
  if (first < 0 && start === turns.length) first = turns.findLastIndex((turn) => !isOwner(turn))
  if (first < 0) return { start }
  while (first > 0 && !isOwner(turns[first - 1])) first--
  if (isOwner(turns[first + 1])) return { start }
  const replies: OwnerReply[] = []
  let afterVersion = ''
  for (const turn of turns.slice(first)) {
    if (!isOwner(turn)) {
      afterVersion = version(turn)
      continue
    }
    const sent = reply(turn)
    if (sent) replies.push({ afterVersion, ...sent, body: sent.body.slice(0, 800) })
  }
  return { start: first, replies: replies.slice(-MAX_MESSAGES) }
}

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
