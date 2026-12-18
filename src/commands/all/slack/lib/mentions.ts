import { Lexer, marked, type Token } from 'marked'
import { SendError } from '#lib/messaging/permissions.ts'
import {
  mentionSlot,
  slackMentionTemplate,
  type MentionPerson,
  type SlackMention,
} from '#lib/messaging/slackMentions.ts'
import { slackDraftText } from '../draft/lib/format.ts'
import { resolveSlackUserProfiles, type ResolvedUserProfile } from '../read/lib/common.ts'
import { createSlackMemberSearch } from '../read/lib/memberSearch.ts'
import type { SlackCredentials } from './connection.ts'
import { requestSlackApi } from './slack-api.ts'

const userId = /^[UW][A-Z0-9]{6,}$/
const tokenPattern =
  /<@[\p{L}\p{M}\p{N}_.-]+(?:\|[^<>`\n]*)?>|(?<![\p{L}\p{M}\p{N}_@/\\.+-])@[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*(?:[.-][\p{L}\p{M}\p{N}_]+)*/gu

/** Follow the same Markdown boundaries as the Slack composer. Keep positions in the original draft. */
export function findSlackMentions(text: string): SlackMention[] {
  if (!text.includes('@')) return []
  const found = new Map<string, SlackMention>()
  function visit(tokens: Token[], offset: number) {
    for (const token of tokens) {
      if (token.type === 'text') {
        for (const match of token.raw.matchAll(tokenPattern)) {
          const key = match[0]
          if (/^<?@(channel|everyone|here)>?$/i.test(key)) continue
          const mention = found.get(key) ?? { token: key, offsets: [], candidates: [] }
          mention.offsets.push(offset + match.index)
          found.set(key, mention)
        }
      } else if (token.type === 'strong' || token.type === 'em' || token.type === 'del') {
        if (token.tokens) visit(token.tokens, offset + token.raw.indexOf(token.text))
      }
      offset += token.raw.length
    }
  }
  const source = text.replace(/\r\n?/g, '\n')
  let start = 0
  for (const block of marked.lexer(source)) {
    const index = source.indexOf(block.raw, start)
    if (index < 0) throw new SendError('Check the Slack message formatting. Nothing was saved or sent.')
    if (block.type !== 'code' && block.type !== 'html') visit(Lexer.lexInline(block.raw), index)
    start = index + block.raw.length
  }
  if (source.length !== text.length) {
    const indices: number[] = []
    for (let i = 0; i < text.length; i++) {
      indices.push(i)
      if (text[i] === '\r' && text[i + 1] === '\n') i++
    }
    for (const mention of found.values()) mention.offsets = mention.offsets.map((index) => indices[index]!)
  }
  return [...found.values()]
}

function normalize(value: string) {
  return value.trim().replace(/^@/, '').normalize('NFKC').toLowerCase()
}

function matchesFirstName(needle: string, first: string) {
  return first === needle || (needle.length >= 3 && /^\p{L}+$/u.test(needle) && first.startsWith(needle))
}

function matchesName(needle: string, profile: ResolvedUserProfile) {
  return profile.aliases.some((alias) => {
    const name = normalize(alias)
    if (name === needle) return true
    // Short first names can stand for longer ones, but never guess from part of a username.
    const first = name.split(/\s+/)[0]!
    return name !== normalize(profile.handle ?? '') && matchesFirstName(needle, first)
  })
}

// A first name can occur alone and with different surnames in the same message. Only consume
// following words that complete a profile name, never an arbitrary word or the start of a longer name.
function fullNames(text: string, mention: SlackMention, profiles: Map<string, ResolvedUserProfile>, complete: boolean) {
  const { token, candidates } = mention
  if (token.startsWith('<') || userId.test(token.slice(1))) return [mention]
  const first = normalize(token)
  const names = candidates.flatMap((candidate) => {
    const aliases = profiles.get(candidate.id)?.aliases ?? [candidate.name]
    return aliases.flatMap((alias) => {
      const [given, ...rest] = normalize(alias).split(/\s+/)
      return rest.length && matchesFirstName(first, given!) ? [{ candidate, rest }] : []
    })
  })
  if (!names.length) return [mention]

  const groups = new Map<string, SlackMention>()
  for (const offset of mention.offsets) {
    let longest = token
    const matches = new Set<MentionPerson>()
    for (const { candidate, rest } of names) {
      let end = offset + token.length
      const matched = rest.every((word) => {
        const next = /^[ \t]+([\p{L}\p{M}\p{N}_'’-]+)(?![\p{L}\p{M}\p{N}_'’@/-]|\.[\p{L}\p{N}])/u.exec(text.slice(end))
        if (!next || normalize(next[1]!) !== word) return false
        end += next[0].length
        return true
      })
      if (!matched || end < offset + longest.length) continue
      if (end > offset + longest.length) matches.clear()
      longest = text.slice(offset, end)
      matches.add(candidate)
    }
    let group = groups.get(longest)
    if (!group) {
      const [unique] = matches
      group = matches.size
        ? {
            token: longest,
            offsets: [],
            candidates: [...matches, ...candidates.filter((candidate) => !matches.has(candidate))],
            selected: complete && matches.size === 1 && profiles.has(unique!.id) ? unique : undefined,
          }
        : { ...mention, offsets: [] }
      groups.set(longest, group)
    }
    group.offsets.push(offset)
  }
  return [...groups.values()]
}

function person({ id, name, handle }: ResolvedUserProfile): MentionPerson {
  return { id, name, handle }
}

export type Participants = { profiles: ResolvedUserProfile[]; complete: boolean }

// Large channels and some Grid workspaces have no cheap, complete roster. Partial results can
// suggest a person but must never make an ambiguous name look unique.
async function channelParticipants(
  credentials: SlackCredentials,
  channel: string,
  senderId: string,
  signal?: AbortSignal,
): Promise<Participants> {
  const result = await requestSlackApi(credentials, 'conversations.members', { channel, limit: 40 }, signal).catch(
    () => undefined,
  )
  signal?.throwIfAborted()
  const ids = result?.members
  const metadata = result?.response_metadata as { next_cursor?: string } | undefined
  if (
    !Array.isArray(ids) ||
    ids.length > 40 ||
    result?.has_more ||
    metadata?.next_cursor ||
    !ids.every((id) => typeof id === 'string' && userId.test(id))
  )
    return { profiles: [], complete: false }
  const others = ids.filter((id) => id !== senderId)
  const profiles = await resolveSlackUserProfiles(credentials, others, { signal, requireId: true })
  return { profiles: [...profiles.values()], complete: profiles.size === others.length }
}

export async function reviewSlackMentions(
  text: string,
  credentials: SlackCredentials,
  { senderId, targetId }: { senderId: string; targetId: string },
  participants: Participants | undefined,
  signal?: AbortSignal,
): Promise<SlackMention[] | undefined> {
  const mentions = findSlackMentions(text)
  if (!mentions.length) return undefined
  const { profiles, complete } = participants ?? (await channelParticipants(credentials, targetId, senderId, signal))
  const people = profiles.filter((profile) => !profile.inactive)
  const search = createSlackMemberSearch({ credentials, senderId })
  const timeout = AbortSignal.timeout(8_000)
  const lookupSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  for (const mention of mentions) {
    const name = mention.token.replace(/^<?@/, '').split(/[|>]/)[0]!
    const byId = userId.test(name)
    const matches = people.filter((profile) => (byId ? name === profile.id : matchesName(normalize(name), profile)))
    const candidates = matches.map(person)
    if (matches.length === 1 && (complete || byId)) mention.selected = candidates[0]
    if (!matches.length && byId && !lookupSignal.aborted) {
      const profiles = await resolveSlackUserProfiles(credentials, [name], {
        signal: lookupSignal,
        requireId: true,
      }).catch(() => undefined)
      signal?.throwIfAborted()
      const profile = profiles?.get(name)
      if (profile && !profile.inactive) {
        mention.selected = person(profile)
        candidates.push(mention.selected)
      }
    } else if (!matches.length && !lookupSignal.aborted) {
      // A workspace search is a suggestion for the owner, never authority to ping someone.
      const results = await search(name, lookupSignal).catch(() => [])
      signal?.throwIfAborted()
      for (const { id, label, detail } of results)
        candidates.push({ id, name: label, handle: detail?.startsWith('@') ? detail : undefined })
    }
    if (!byId) {
      for (const profile of people) {
        if (!candidates.some(({ id }) => id === profile.id)) candidates.push(person(profile))
      }
    }
    mention.candidates = candidates
  }
  const participantsById = new Map(people.map((profile) => [profile.id, profile]))
  return mentions
    .flatMap((mention) => fullNames(text, mention, participantsById, complete))
    .sort((a, b) => a.offsets[0]! - b.offsets[0]!)
}

export function requireSlackMentions(mentions?: SlackMention[]) {
  const missing = mentions?.filter((mention) => !mention.selected).map((mention) => mention.token)
  if (missing?.length)
    throw new SendError(
      `Choose who to mention for ${missing.join(', ')} in the Slack review or edit the draft to use exact handles. Nothing was saved or sent.`,
    )
}

/** Convert only approved occurrences to Slack control sequences. Never re-resolve a name at dispatch. */
export function slackComposerText(text: string, mentions?: SlackMention[], mode: 'draft' | 'send' = 'draft') {
  if (!mentions?.length) return slackDraftText(text, mode)
  requireSlackMentions(mentions)
  const source = slackMentionTemplate(text, mentions)
  const body = slackDraftText(source, mode)
  if (source.match(mentionSlot)?.join() !== body.match(mentionSlot)?.join())
    throw new SendError(
      'A Slack mention was hidden by formatting. Edit the draft and review it again. Nothing was saved or sent.',
    )
  const safe = mode === 'send' ? body.replace(/<(?=[@!])/g, '&lt;') : body
  return safe.replace(mentionSlot, (_, index) => {
    const { token, selected } = mentions[Number(index)]!
    if (!selected) throw new SendError('Review the Slack mentions again.')
    if (selected !== 'text') return `<@${selected.id}>`
    // agent-slack recognizes bare user IDs as pings even without angle brackets.
    return /^<?@[UWB][A-Z0-9]{6,}\b/.test(token) ? '`' + token + '`' : token
  })
}
