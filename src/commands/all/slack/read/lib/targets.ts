import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { DIR_STATE_SLACK_DMS, FILE_STATE_SLACK_CHANNELS, SLACK_WORKSPACE } from '#config'
import { readDmRecord, type DmRecord } from '../../land/lib/dms.ts'
import type { SlackCredentials } from '../../lib/connection.ts'
import { mpdmMemberHandles } from '../../lib/mpdmMembers.ts'
import { parseSlackMessageLink } from '../../lib/parseSlackMessageLink.ts'
import { pickChannelByName, type NamedChannel } from '../../lib/resolveChannelName.ts'
import { parseConversationIdentity } from '../../lib/resolveNames.ts'
import { requestSlackApi, SlackApiError } from '../../lib/slack-api.ts'
import type { ConversationType } from '../../lib/types.ts'
import { parseMessageId } from '../../pull/lib/entries.ts'
import { readRoster } from '../../pull/lib/roster.ts'
import { compareTs } from '../../pull/lib/ts.ts'
import {
  readSlackCredentials,
  resolveSlackUserProfiles,
  slackReadTimestamp,
  SlackTargetResolutionError,
  type ResolvedUserProfile,
} from './common.ts'

const CONVERSATION_ID = /^[CDG][A-Z0-9]{6,}$/
const THREAD_CHANNEL_ID = /^[CDG][A-Z0-9]+$/
const USER_ID = /^[UW][A-Z0-9]{6,}$/
const SELF_DM_ALIASES = new Set(['self', 'me', 'myself', 'self-dm', 'self dm', 'notes to self'])
const MAX_SUGGESTIONS = 6

export type ThreadTarget = { channelId: string; ts: string; workspace?: string }

/** A bare reply link can omit thread_ts. Only Slack's permalink for that exact message can supply it. */
export async function replyParent(credentials: SlackCredentials, channel: string, ts: string, signal?: AbortSignal) {
  const result = await requestSlackApi(credentials, 'chat.getPermalink', { channel, message_ts: ts }, signal).catch(
    () => undefined,
  )
  signal?.throwIfAborted()
  if (typeof result?.permalink !== 'string') return
  const link = parseSlackMessageLink(result.permalink).parsed
  if (link?.channelId !== channel || slackReadTimestamp(link.messageTs ?? '') !== ts) return
  const parent = slackReadTimestamp(link.threadTs ?? '')
  return parent !== ts ? parent : undefined
}

function isSlackOrigin(url: URL): boolean {
  if (url.protocol === 'slack:') return true
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
  return url.hostname.endsWith('.slack.com') || url.hostname.endsWith('.slack-gov.com')
}

export function parseThreadTarget(thread: string, channel?: string): ThreadTarget | undefined {
  const value = thread.trim()
  const anchor = parseMessageId(value.replace(/^#/, ''))
  const pair = /^([CDG][A-Z0-9]+)-(\d+\.\d+)$/.exec(value)
  const coordinates = anchor ?? (pair ? { channelId: pair[1], ts: pair[2] } : { channelId: channel?.trim(), ts: value })
  const ts = slackReadTimestamp(coordinates.ts)
  if (ts && coordinates.channelId && THREAD_CHANNEL_ID.test(coordinates.channelId))
    return { channelId: coordinates.channelId, ts }

  const { parsed } = parseSlackMessageLink(value)
  if (!parsed?.channelId || !THREAD_CHANNEL_ID.test(parsed.channelId)) return undefined
  const rootTs = slackReadTimestamp(parsed.threadTs ?? parsed.messageTs ?? '')
  if (!rootTs) return undefined
  const url = new URL(parsed.link)
  if (!isSlackOrigin(url)) return undefined
  return {
    channelId: parsed.channelId,
    ts: rootTs,
    workspace: parsed.linkType === 'workspace' ? url.origin : parsed.teamId,
  }
}

export function parseSlackConversationUrl(value: string): { channelId: string; workspace?: string } | undefined {
  const trimmed = value.trim()
  if (!/^(https?:|slack:)/i.test(trimmed)) return undefined

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  if (!isSlackOrigin(url)) return undefined

  if (url.protocol === 'slack:') {
    const channelId = url.searchParams.get('id')?.trim()
    if (!channelId || !CONVERSATION_ID.test(channelId)) return undefined
    const teamId = url.searchParams.get('team')?.trim() || undefined
    return { channelId, workspace: teamId }
  }

  // Message links carry a channel ID too — accept them seamlessly.
  const { parsed } = parseSlackMessageLink(trimmed)
  if (parsed?.channelId && CONVERSATION_ID.test(parsed.channelId)) {
    return {
      channelId: parsed.channelId,
      workspace: parsed.linkType === 'workspace' ? url.origin : parsed.teamId,
    }
  }

  const segments = url.pathname.split('/').filter(Boolean)
  if (url.hostname === 'app.slack.com') {
    // https://app.slack.com/client/<TEAM>/<CHANNEL>[/...]
    if (segments[0] === 'client' && segments[1] && segments[2] && CONVERSATION_ID.test(segments[2])) {
      return { channelId: segments[2], workspace: segments[1] }
    }
    return undefined
  }

  // https://<ws>.slack.com/archives/<CHANNEL>[/...] or /messages/<CHANNEL>[/...]
  if ((segments[0] === 'archives' || segments[0] === 'messages') && segments[1] && CONVERSATION_ID.test(segments[1])) {
    return { channelId: segments[1], workspace: url.origin }
  }
  return undefined
}

export type ParsedChannelInput = { kind: 'id'; channelId: string; workspace?: string } | { kind: 'name'; name: string }

export function parseChannelInput(input: string): ParsedChannelInput | undefined {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  if (/^(https?:|slack:)/i.test(trimmed)) {
    const parsed = parseSlackConversationUrl(trimmed)
    return parsed ? { kind: 'id', channelId: parsed.channelId, workspace: parsed.workspace } : undefined
  }
  if (CONVERSATION_ID.test(trimmed)) return { kind: 'id', channelId: trimmed }
  const name = trimmed.replace(/^#/, '').trim()
  return name ? { kind: 'name', name } : undefined
}

export type ParsedDmInput =
  | { kind: 'id'; channelId: string; workspace?: string }
  | { kind: 'userId'; userId: string }
  | { kind: 'self' }
  | { kind: 'names'; names: string[] }

export function parseDmInput(input: string): ParsedDmInput | undefined {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  if (/^(https?:|slack:)/i.test(trimmed)) {
    const parsed = parseSlackConversationUrl(trimmed)
    return parsed ? { kind: 'id', channelId: parsed.channelId, workspace: parsed.workspace } : undefined
  }
  if (CONVERSATION_ID.test(trimmed)) return { kind: 'id', channelId: trimmed }
  if (USER_ID.test(trimmed)) return { kind: 'userId', userId: trimmed }
  const cleaned = trimmed.replace(/^@/, '').trim()
  if (SELF_DM_ALIASES.has(cleaned.toLowerCase())) return { kind: 'self' }
  const names = trimmed
    .split(/(?:\s*,\s*(?:and\s+)?|\s+(?:and|&|\+)\s+|\s*\+\s*)/i)
    .map((part) => part.replace(/^@/, '').trim())
    .filter(Boolean)
  return names.length > 0 ? { kind: 'names', names } : undefined
}

export type ResolvedConversation = {
  credentials: SlackCredentials
  channelId: string
  channelName?: string
  conversationType: ConversationType
  enterpriseId?: string
}

function isDefaultWorkspace(
  workspace: string,
  explicitWorkspace: string | undefined,
  configuredWorkspace: string | undefined,
): boolean {
  if (!explicitWorkspace) return true
  if (!configuredWorkspace) return false
  return workspace.replace(/\/$/, '').toLowerCase() === configuredWorkspace.replace(/\/$/, '').toLowerCase()
}

type BootSnapshot = {
  selfId?: string
  enterpriseId?: string
  channels: NamedChannel[]
  ims: Array<{ id: string; userId?: string }>
  mpims: Array<{ id: string; name?: string; memberIds?: string[] }>
}

function extractEnterpriseId(boot: Record<string, unknown>): string | undefined {
  const team = boot.team as Record<string, unknown> | undefined
  const self = boot.self as Record<string, unknown> | undefined
  const id = team?.enterprise_id ?? self?.enterprise_id ?? boot.enterprise_id
  return typeof id === 'string' && id ? id : undefined
}

async function trySlackApi(
  credentials: SlackCredentials,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
  try {
    return await requestSlackApi(credentials, method, params, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    if (error instanceof SlackApiError) return undefined
    throw error
  }
}

export async function fetchBootSnapshot(
  credentials: SlackCredentials,
  signal?: AbortSignal,
): Promise<BootSnapshot | undefined> {
  const boot = await trySlackApi(credentials, 'client.userBoot', {}, signal)
  if (!boot) return undefined
  const self = boot.self as Record<string, unknown> | undefined
  const selfId = typeof self?.id === 'string' ? self.id : undefined
  const enterpriseId = extractEnterpriseId(boot)
  const channels: NamedChannel[] = []
  const seenChannels = new Set<string>()
  const ims: Array<{ id: string; userId?: string }> = []
  const seenIms = new Set<string>()
  const mpims: Array<{ id: string; name?: string; memberIds?: string[] }> = []
  const seenMpims = new Set<string>()

  for (const key of ['channels', 'groups', 'ims', 'mpims']) {
    const section = boot[key]
    if (!Array.isArray(section)) continue
    for (const raw of section as Record<string, unknown>[]) {
      const id = typeof raw.id === 'string' ? raw.id : undefined
      if (!id) continue
      const identity = parseConversationIdentity(raw, key)
      if (identity.kind === 'dm') {
        if (seenIms.has(id)) continue
        seenIms.add(id)
        ims.push({ id, userId: identity.memberIds?.[0] })
      } else if (identity.kind === 'group') {
        if (seenMpims.has(id)) continue
        seenMpims.add(id)
        mpims.push({ id, name: identity.name, memberIds: identity.memberIds })
      } else if (identity.kind === 'channel' && identity.name) {
        if (seenChannels.has(id)) continue
        seenChannels.add(id)
        channels.push({ id, name: identity.name })
      }
    }
  }
  return { selfId, enterpriseId, channels, ims, mpims }
}

async function listConversationsFallback(
  credentials: SlackCredentials,
  types: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>[]> {
  const results: Record<string, unknown>[] = []
  let cursor: string | undefined
  for (let page = 0; page < 10; page++) {
    signal?.throwIfAborted()
    const response = await trySlackApi(
      credentials,
      'users.conversations',
      { types, exclude_archived: true, limit: 200, ...(cursor ? { cursor } : {}) },
      signal,
    )
    if (!response) break
    const rows = Array.isArray(response.channels) ? (response.channels as Record<string, unknown>[]) : []
    results.push(...rows)
    const meta = response.response_metadata as Record<string, unknown> | undefined
    const next = typeof meta?.next_cursor === 'string' ? meta.next_cursor.trim() : ''
    if (!next) break
    cursor = next
  }
  return results
}

function inferTypeFromId(channelId: string): ConversationType {
  if (channelId.startsWith('D')) return 'dm'
  if (channelId.startsWith('G')) return 'group'
  if (channelId.startsWith('C')) return 'channel'
  return 'unknown'
}

export async function resolveChannelTarget(
  input: string,
  options: { workspace?: string; configuredWorkspace?: string; rosterPath?: string; signal?: AbortSignal } = {},
): Promise<ResolvedConversation> {
  const parsed = parseChannelInput(input)
  if (!parsed) {
    throw new SlackTargetResolutionError('Provide a Slack #channel name, channel URL, or channel ID (C…/G…).')
  }
  const { workspace, configuredWorkspace = SLACK_WORKSPACE, rosterPath = FILE_STATE_SLACK_CHANNELS, signal } = options
  const credentials = await readSlackCredentials(workspace, parsed.kind === 'id' ? parsed.workspace : undefined)
  const useLocalCache = isDefaultWorkspace(credentials.workspace, workspace, configuredWorkspace)
  const roster = useLocalCache ? await readRoster(rosterPath).catch(() => ({ channels: [], runs: [] })) : undefined

  if (parsed.kind === 'id') {
    const cached = roster?.channels.find((channel) => channel.id === parsed.channelId)
    return {
      credentials,
      channelId: parsed.channelId,
      channelName: cached?.name,
      conversationType: cached ? 'channel' : inferTypeFromId(parsed.channelId),
    }
  }

  const rosterChannels: NamedChannel[] = (roster?.channels ?? []).map(({ id, name }) => ({ id, name }))
  const fromRoster = pickChannelByName(rosterChannels, parsed.name)
  if (fromRoster.kind === 'match') {
    return {
      credentials,
      channelId: fromRoster.channel.id,
      channelName: fromRoster.channel.name,
      conversationType: 'channel',
    }
  }

  const boot = await fetchBootSnapshot(credentials, signal)
  let liveChannels = boot?.channels ?? []
  if (liveChannels.length === 0) {
    const fallback = await listConversationsFallback(credentials, 'public_channel,private_channel', signal)
    liveChannels = fallback
      .map((row) => ({
        id: typeof row.id === 'string' ? row.id : '',
        name: typeof row.name === 'string' ? row.name : '',
      }))
      .filter((row) => row.id && row.name)
  }

  const merged = new Map<string, NamedChannel>()
  for (const channel of rosterChannels) merged.set(channel.id, channel)
  for (const channel of liveChannels) merged.set(channel.id, channel)

  const pick = pickChannelByName([...merged.values()], parsed.name)
  if (pick.kind === 'match') {
    return {
      credentials,
      channelId: pick.channel.id,
      channelName: pick.channel.name,
      conversationType: 'channel',
      enterpriseId: boot?.enterpriseId,
    }
  }
  if (pick.kind === 'suggestions') {
    const list = pick.channels.map((c) => `#${c.name} (${c.id})`).join(', ')
    throw new SlackTargetResolutionError(
      `No Slack channel named "${parsed.name}". Close matches: ${list}. Specify one of those.`,
    )
  }
  throw new SlackTargetResolutionError(
    `No joined Slack channel matches "${parsed.name}". Pass an exact #channel name, channel URL, or channel ID.`,
  )
}

async function readLocalDmRecords(dmsDir: string): Promise<DmRecord[]> {
  let files: string[]
  try {
    files = await readdir(dmsDir)
  } catch {
    return []
  }
  const records: DmRecord[] = []
  for (const file of files) {
    if (!file.endsWith('.yaml')) continue
    const id = file.slice(0, -'.yaml'.length)
    const record = await readDmRecord(dmsDir, id).catch(() => undefined)
    if (record) records.push(record)
  }
  return records
}

export type SlackSuggestion = { kind: 'channel' | 'dm'; id: string; label: string; detail?: string; likely?: boolean }

/** Recent conversations for the picker. A suggestion never replaces live verification on selection. */
export async function slackSuggestions(
  signal?: AbortSignal,
  rosterPath = FILE_STATE_SLACK_CHANNELS,
  dmsDir = DIR_STATE_SLACK_DMS,
): Promise<SlackSuggestion[]> {
  const [roster, records] = await Promise.all([readRoster(rosterPath), readLocalDmRecords(dmsDir)])
  const rows: (SlackSuggestion & { cursor?: string })[] = []
  for (const { id, name, cursor } of roster.channels)
    if (/^[CG]/.test(id)) rows.push({ id, kind: 'channel', label: `#${name}`, cursor })
  for (const { id, kind, label, cursor } of records)
    if (kind === 'dm' && id.startsWith('D')) rows.push({ id, kind, label: label.replace(/^DM with /, ''), cursor })
  if (!rows.length) {
    // A new connection may not have run its first pull yet.
    const credentials = await readSlackCredentials()
    const boot = await fetchBootSnapshot(credentials, signal)
    if (boot) {
      for (const { id, name } of boot.channels) rows.push({ id, kind: 'channel', label: `#${name}` })
      const ids = boot.ims.flatMap(({ userId }) => (userId && userId !== boot.selfId ? [userId] : []))
      const profiles = await resolveSlackUserProfiles(credentials, ids.slice(0, 50), {
        signal,
        enterpriseId: boot.enterpriseId,
      })
      for (const { id, name } of profiles.values()) rows.push({ id, kind: 'dm', label: name })
    }
  }
  return rows
    .sort((a, b) => compareTs(b.cursor ?? '0', a.cursor ?? '0') || a.label.localeCompare(b.label))
    .map(({ id, kind, label }) => ({ id, kind, label }))
}

type MatchRank = 3 | 2 | 1 | 0

function normalizeName(value: string): string {
  return value.replace(/^@/, '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function nameTokens(value: string): string[] {
  return normalizeName(value)
    .split(/[\s._-]+/)
    .filter(Boolean)
}

function scoreAliasMatch(aliases: readonly string[], query: string): MatchRank {
  const q = normalizeName(query)
  if (!q) return 0
  const qTokens = nameTokens(q)
  let best: MatchRank = 0
  for (const raw of aliases) {
    const alias = normalizeName(raw)
    if (!alias) continue
    if (alias === q) return 3
    const aTokens = nameTokens(alias)
    if (qTokens.length > 0 && qTokens.every((qt) => aTokens.some((at) => at === qt || at.startsWith(qt)))) {
      if (best < 2) best = 2
      continue
    }
    if (q.length >= 2 && alias.includes(q) && best < 1) {
      best = 1
    }
  }
  return best
}

type DmCandidate = {
  id: string
  kind: 'dm' | 'group'
  label: string
  memberAliases: string[][]
}

function buildGroupCandidates(
  mpims: Array<{ id: string; name?: string; memberIds?: string[] }>,
  selfId: string | undefined,
  profiles: ReadonlyMap<string, ResolvedUserProfile>,
): DmCandidate[] {
  return mpims.map((mpim) => {
    const otherIds = (mpim.memberIds ?? []).filter((id) => id !== selfId)
    if (otherIds.length > 0) {
      const memberAliases = otherIds.map((id) => {
        const profile = profiles.get(id)
        return profile ? profile.aliases : [id]
      })
      const memberNames = otherIds.map((id) => profiles.get(id)?.name ?? id)
      return {
        id: mpim.id,
        kind: 'group',
        label: `DM with ${memberNames.join(', ')}`,
        memberAliases,
      }
    }
    const handles = mpdmMemberHandles(mpim.name)
    return {
      id: mpim.id,
      kind: 'group',
      label: handles.length > 0 ? `DM with ${handles.join(', ')}` : (mpim.name ?? mpim.id),
      memberAliases: handles.map((handle) => [handle]),
    }
  })
}

function pickSinglePersonDm(
  candidates: DmCandidate[],
  query: string,
):
  | { kind: 'match'; candidate: DmCandidate }
  | { kind: 'suggestions'; candidates: DmCandidate[]; groupOnly: boolean }
  | { kind: 'none' } {
  const direct = candidates.filter((c) => c.kind === 'dm')
  for (const rank of [3, 2, 1] as const) {
    const hits = direct.filter((c) => c.memberAliases.some((aliases) => scoreAliasMatch(aliases, query) >= rank))
    if (hits.length === 1) return { kind: 'match', candidate: hits[0] }
    if (hits.length > 1) return { kind: 'suggestions', candidates: hits.slice(0, MAX_SUGGESTIONS), groupOnly: false }
  }
  const groups = candidates.filter(
    (c) => c.kind === 'group' && c.memberAliases.some((aliases) => scoreAliasMatch(aliases, query) >= 1),
  )
  if (groups.length > 0) return { kind: 'suggestions', candidates: groups.slice(0, MAX_SUGGESTIONS), groupOnly: true }
  return { kind: 'none' }
}

function pickGroupDm(
  candidates: DmCandidate[],
  queries: string[],
): { kind: 'match'; candidate: DmCandidate } | { kind: 'suggestions'; candidates: DmCandidate[] } | { kind: 'none' } {
  const groups = candidates.filter((c) => c.kind === 'group')
  const scored: Array<{ candidate: DmCandidate; exactSize: boolean; minRank: MatchRank }> = []
  for (const candidate of groups) {
    const used = new Set<number>()
    let minRank: MatchRank = 3
    let matchedAll = true
    for (const query of queries) {
      let bestIndex = -1
      let bestRank: MatchRank = 0
      for (let i = 0; i < candidate.memberAliases.length; i++) {
        if (used.has(i)) continue
        const rank = scoreAliasMatch(candidate.memberAliases[i], query)
        if (rank > bestRank) {
          bestRank = rank
          bestIndex = i
        }
      }
      if (bestIndex < 0) {
        matchedAll = false
        break
      }
      used.add(bestIndex)
      if (bestRank < minRank) minRank = bestRank
    }
    if (matchedAll) {
      scored.push({ candidate, exactSize: candidate.memberAliases.length === queries.length, minRank })
    }
  }
  if (scored.length === 0) return { kind: 'none' }
  const exactSized = scored.filter((item) => item.exactSize)
  const pool = exactSized.length > 0 ? exactSized : scored
  const topRank = Math.max(...pool.map((item) => item.minRank)) as MatchRank
  const best = pool.filter((item) => item.minRank === topRank).map((item) => item.candidate)
  if (best.length === 1) return { kind: 'match', candidate: best[0] }
  return { kind: 'suggestions', candidates: best.slice(0, MAX_SUGGESTIONS) }
}

export async function resolveDmTarget(
  input: string,
  options: { workspace?: string; configuredWorkspace?: string; dmsDir?: string; signal?: AbortSignal } = {},
): Promise<ResolvedConversation> {
  const parsed = parseDmInput(input)
  if (!parsed) {
    throw new SlackTargetResolutionError(
      'Provide a person name (or names for a group DM), "self" for your self-DM, a Slack DM URL, or a DM/user ID.',
    )
  }
  const { workspace, configuredWorkspace = SLACK_WORKSPACE, dmsDir = DIR_STATE_SLACK_DMS, signal } = options
  const credentials = await readSlackCredentials(workspace, parsed.kind === 'id' ? parsed.workspace : undefined)
  const useLocalCache = isDefaultWorkspace(credentials.workspace, workspace, configuredWorkspace)

  if (parsed.kind === 'id') {
    const local = useLocalCache ? await readDmRecord(dmsDir, parsed.channelId).catch(() => undefined) : undefined
    return {
      credentials,
      channelId: parsed.channelId,
      channelName: local ? (local.label.startsWith('DM with ') ? local.label : `DM with ${local.label}`) : undefined,
      conversationType: local?.kind ?? inferTypeFromId(parsed.channelId),
    }
  }

  let boot = await fetchBootSnapshot(credentials, signal)
  if (!boot) {
    const auth = await trySlackApi(credentials, 'auth.test', {}, signal)
    const selfId = typeof auth?.user_id === 'string' ? auth.user_id : undefined
    const enterpriseId = typeof auth?.enterprise_id === 'string' ? auth.enterprise_id : undefined
    const imRows = await listConversationsFallback(credentials, 'im', signal)
    const mpimRows = await listConversationsFallback(credentials, 'mpim', signal)
    boot = {
      selfId,
      enterpriseId,
      channels: [],
      ims: imRows
        .map((row) => ({
          id: typeof row.id === 'string' ? row.id : '',
          userId: typeof row.user === 'string' ? row.user : undefined,
        }))
        .filter((row) => Boolean(row.id)),
      mpims: mpimRows
        .map((row) => ({
          id: typeof row.id === 'string' ? row.id : '',
          name: typeof row.name === 'string' ? row.name : undefined,
          memberIds: Array.isArray(row.members)
            ? row.members.filter((m): m is string => typeof m === 'string')
            : undefined,
        }))
        .filter((row) => Boolean(row.id)),
    }
  }

  if (parsed.kind === 'self') {
    const selfDm = boot.selfId ? boot.ims.find((im) => im.userId === boot.selfId) : undefined
    if (!selfDm) {
      throw new SlackTargetResolutionError(
        'Could not find your Slack self-DM in the connected workspace. Pass its Slack DM URL or D… ID.',
      )
    }
    return {
      credentials,
      channelId: selfDm.id,
      channelName: 'Self-DM',
      conversationType: 'dm',
      enterpriseId: boot.enterpriseId,
    }
  }

  if (parsed.kind === 'userId') {
    const im = boot.ims.find((row) => row.userId === parsed.userId)
    if (!im) {
      throw new SlackTargetResolutionError(
        `No Slack DM found for user ${parsed.userId}. Pass the DM link or D… conversation ID.`,
      )
    }
    return {
      credentials,
      channelId: im.id,
      conversationType: 'dm',
      enterpriseId: boot.enterpriseId,
    }
  }

  // Resolve names across live DMs + locally cached DM records.
  const localRecords = useLocalCache ? await readLocalDmRecords(dmsDir) : []
  const localById = new Map(localRecords.map((record) => [record.id, record]))

  const userIdsToResolve: string[] = []
  for (const im of boot.ims) {
    if (im.userId && im.userId !== boot.selfId) userIdsToResolve.push(im.userId)
  }
  for (const mpim of boot.mpims) {
    for (const memberId of mpim.memberIds ?? []) {
      if (memberId !== boot.selfId) userIdsToResolve.push(memberId)
    }
  }

  let enterpriseId = boot.enterpriseId
  if (!enterpriseId && credentials.cookie && userIdsToResolve.length > 10) {
    const auth = await trySlackApi(credentials, 'auth.test', {}, signal)
    if (typeof auth?.enterprise_id === 'string' && auth.enterprise_id) enterpriseId = auth.enterprise_id
  }

  const profiles = await resolveSlackUserProfiles(credentials, userIdsToResolve, {
    enterpriseId,
    signal,
    timeoutMs: 4_000,
  })

  const candidates: DmCandidate[] = []
  const seenIds = new Set<string>()

  for (const im of boot.ims) {
    if (!im.userId || im.userId === boot.selfId) continue
    seenIds.add(im.id)
    const profile = profiles.get(im.userId)
    const local = localById.get(im.id)
    const aliases = [...new Set([...(profile?.aliases ?? []), ...(local?.label ? [local.label] : [])])]
    const label = profile?.name ?? local?.label ?? im.userId
    candidates.push({
      id: im.id,
      kind: 'dm',
      label: `DM with ${label}`,
      memberAliases: [aliases.length > 0 ? aliases : [im.userId]],
    })
  }

  for (const candidate of buildGroupCandidates(boot.mpims, boot.selfId, profiles)) {
    seenIds.add(candidate.id)
    candidates.push(candidate)
  }

  for (const record of localRecords) {
    if (seenIds.has(record.id)) continue
    if (record.kind === 'dm') {
      candidates.push({
        id: record.id,
        kind: 'dm',
        label: `DM with ${record.label}`,
        memberAliases: [[record.label]],
      })
    } else {
      const members = record.label
        .split(/\s*(?:,|\band\b)\s*/i)
        .map((part) => part.trim())
        .filter(Boolean)
      candidates.push({
        id: record.id,
        kind: 'group',
        label: `DM with ${record.label}`,
        memberAliases: members.map((member) => [member]),
      })
    }
  }

  if (parsed.names.length === 1) {
    const query = parsed.names[0]
    const pick = pickSinglePersonDm(candidates, query)
    if (pick.kind === 'match') {
      return {
        credentials,
        channelId: pick.candidate.id,
        channelName: pick.candidate.label,
        conversationType: pick.candidate.kind,
        enterpriseId,
      }
    }
    if (pick.kind === 'suggestions') {
      const list = pick.candidates.map((c) => `${c.label} (${c.id})`).join(', ')
      const prefix = pick.groupOnly
        ? `No 1:1 Slack DM matched "${query}". Group DMs including "${query}"`
        : `Multiple Slack DMs match "${query}"`
      throw new SlackTargetResolutionError(`${prefix}: ${list}. Specify one of those.`)
    }
    throw new SlackTargetResolutionError(
      `No Slack DM matched "${query}". Pass a full name, "self", a DM URL, or a D… conversation ID.`,
    )
  }

  const pick = pickGroupDm(candidates, parsed.names)
  if (pick.kind === 'match') {
    return {
      credentials,
      channelId: pick.candidate.id,
      channelName: pick.candidate.label,
      conversationType: 'group',
      enterpriseId,
    }
  }
  if (pick.kind === 'suggestions') {
    const list = pick.candidates.map((c) => `${c.label} (${c.id})`).join(', ')
    throw new SlackTargetResolutionError(`Multiple group DMs match "${input}": ${list}. Specify one of those.`)
  }
  throw new SlackTargetResolutionError(
    `No group DM matched "${input}". Pass the group DM URL or its G…/C… conversation ID.`,
  )
}
