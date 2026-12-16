import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import truncate from '#shared/strings/truncate.ts'

/**
 * Corpus and framing for the tags and rel a chat transcript gets on save.
 *
 * The corpus is chats only: nearly every archived chat is hand-tagged, so the
 * saved transcripts carry a taxonomy of their own, and how past chats were
 * filed is the strongest guide for the next one. Chats have no conversation
 * identity (no `to:`), so the menu and the most recent archived chats stand
 * in for the per-conversation history other mediums key on.
 */
export const CHAT_ENRICH: { mediums: string[]; kind: string } = { mediums: ['chat'], kind: 'AI chat conversation' }

// The classifier prompts keep only the head of an over-long body, and chat
// transcripts run far past that budget (the median archived chat is ~40k
// chars). Pack the signal instead: every turn appears, assistant essays are
// clipped harder than the owner's typed prompts, and when the whole still
// overflows, keep the opening and the ending — the topic is set early and
// concluded late — over the middle.
const MAX_TRANSCRIPT_CHARS = 8000
const USER_TURN_CHARS = 2000
const ASSISTANT_TURN_CHARS = 1200
const CLIP_MARK = ' […]'
const OMISSION_MARK = '\n\n[... middle omitted ...]\n\n'
const HEAD_SHARE = 0.6

/**
 * Profile curation needs the complete evidence, including corrections in
 * the middle of a chat and at the end of a long turn. Sonnet receives this
 * separately from the packed classifier and memory inputs. Timestamps
 * anchor statements from resumed conversations to when they were made.
 * The chat summary reads the same text under the speakers' own names.
 */
export function buildPersonTranscript(
  messages: ConversationMessage[],
  labels: { user: string; assistant: string } = { user: 'User', assistant: 'AI' },
): string {
  return messages
    .flatMap((message) => {
      const text = visibleTurnText(message)
      if (!text) return []
      const role = message.role === 'user' ? labels.user : labels.assistant
      const when = message.when ? ` [${message.when}]` : ''
      return [`${role}${when}: ${text}`]
    })
    .join('\n\n')
}

export function visibleTurnText(message: ConversationMessage): string {
  return message.content.replace(/<!--[\s\S]*?-->/g, '').trim()
}

/**
 * Role-labeled transcript of a chat's turns, packed to the classifier budget
 * by default. A consumer that needs more of the conversation (the memory
 * distiller reads for mid-conversation corrections, not just the topic)
 * raises the total budget via maxChars; the per-turn clips stay.
 */
export function buildChatTranscript(messages: ConversationMessage[], opts: { maxChars?: number } = {}): string {
  const maxChars = opts.maxChars ?? MAX_TRANSCRIPT_CHARS
  const parts: string[] = []
  for (const message of messages) {
    // HTML comments are markup plumbing (pasted content, legacy markers), not conversation.
    const text = visibleTurnText(message)
    if (!text) continue
    const cap = message.role === 'user' ? USER_TURN_CHARS : ASSISTANT_TURN_CHARS
    const label = message.role === 'user' ? 'User' : 'AI'
    parts.push(`${label}: ${truncate(text, cap, CLIP_MARK)}`)
  }
  return keepHeadAndTail(parts.join('\n\n'), maxChars)
}

/**
 * A transcript cut to `maxChars` by dropping its middle: the topic is set
 * early and concluded late. Shorter text comes back as it was.
 */
export function keepHeadAndTail(transcript: string, maxChars: number): string {
  if (transcript.length <= maxChars) return transcript

  const budget = maxChars - OMISSION_MARK.length
  const headChars = Math.floor(budget * HEAD_SHARE)
  const head = truncate(transcript, headChars)
  let tail = transcript.slice(transcript.length - (budget - headChars))
  // truncate() protects the head cut from splitting a surrogate pair; the
  // tail cut needs the mirror guard or an orphaned low surrogate leads the
  // tail and the model API rejects the request body.
  const first = tail.charCodeAt(0)
  if (first >= 0xdc00 && first <= 0xdfff) tail = tail.slice(1)
  return head + OMISSION_MARK + tail
}
