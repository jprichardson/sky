import * as stringSimilarity from 'string-similarity'
import type { SlackCredentials } from '../../lib/connection.ts'
import { requestSlackApi, requestSlackEdgeApi } from '../../lib/slack-api.ts'
import { extractUserProfile, readSlackCredentials } from './common.ts'
import { parseDmInput, type SlackSuggestion } from './targets.ts'

function members(rows: unknown, self: string) {
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row) => {
    if (!row || row.deleted || row.is_bot || row.id === self || row.id === 'USLACKBOT') return []
    const profile = extractUserProfile(row)
    if (!profile || !/^[UW][A-Z0-9]{6,}$/.test(profile.id)) return []
    return [profile]
  })
}

type Member = ReturnType<typeof members>[number]

function normalize(value: string) {
  return value.trim().replace(/^@/, '').replace(/\s+/g, ' ').toLowerCase()
}

function tokens(value: string) {
  return (
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

function closeSpelling(a: string, b: string) {
  return Math.min(a.length, b.length) >= 4 && a[0] === b[0] && stringSimilarity.compareTwoStrings(a, b) >= 0.6
}

// Only rank suggestions. A click always supplies the actual Slack ID for verification.
function aliasRank(wanted: string[], alias: string) {
  const parts = tokens(alias)
  if (!parts.length || !wanted.length) return 0
  const compact = parts.join('')
  if (compact === wanted.join('')) return 4
  const given = wanted[0]!
  const family = wanted.at(-1)!
  const first = parts[0]!
  const last = parts.at(-1)!
  if (wanted.length === 1) return given.length >= 3 && given === first ? 1 : 0
  if (parts.length === 1) return compact === given + family[0] || compact === given[0] + family ? 1 : 0
  if (given === first && family === last) return 3
  if ((given === first && closeSpelling(family, last)) || (family === last && closeSpelling(given, first))) return 2
  // An abbreviated profile such as "Jane D" needs both the name and a compatible initial.
  if (given === first && (family[0] === last || last[0] === family)) return 1
  if (family === last && (given[0] === first || first[0] === given)) return 1
  return 0
}

function rankedMembers(rows: Member[], wanted: string[]) {
  return rows
    .map((row) => ({ row, rank: Math.max(...row.aliases.map((alias) => aliasRank(wanted, alias))) }))
    .filter(({ rank }) => rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .map(({ row }) => row)
}

async function directory(credentials: SlackCredentials, self: string) {
  const result: ReturnType<typeof members> = []
  let cursor: string | undefined
  const signal = AbortSignal.timeout(10_000)
  for (let page = 0; page < 25; page++) {
    const response = await requestSlackApi(credentials, 'users.list', { limit: 200, cursor }, signal)
    result.push(...members(response.members, self))
    const meta = response.response_metadata as { next_cursor?: string } | undefined
    cursor = meta?.next_cursor?.trim()
    if (!cursor) break
  }
  return result
}

/** Grid has a search API. On a standard workspace, share one bounded directory read across keystrokes. */
export function createSlackMemberSearch(session?: { credentials: SlackCredentials; senderId: string }) {
  let cache: { key: string; expires: number; list: ReturnType<typeof directory> } | undefined
  return async (
    query: string,
    signal: AbortSignal,
    mode: 'search' | 'recipient' = 'search',
  ): Promise<SlackSuggestion[]> => {
    const needle = normalize(query)
    if (needle.length < 2 || needle.length > 100 || /[#/:@]/.test(needle)) return []
    if (mode === 'recipient') {
      const parsed = parseDmInput(query)
      // Only look up a single name or handle. Addresses, groups and conversation links aren't directory queries.
      if (parsed?.kind !== 'names' || parsed.names.length !== 1 || !/^[\p{L}\p{M}\p{N} ._'’-]+$/u.test(needle))
        return []
    }
    const credentials = session?.credentials ?? (await readSlackCredentials())
    const auth = await requestSlackApi(credentials, 'auth.test', {}, signal)
    const self = auth.user_id
    if (typeof self !== 'string' || (session && session.senderId !== self)) return []
    let matches: ReturnType<typeof members>
    const enterprise = credentials.cookie && typeof auth.enterprise_id === 'string' && auth.enterprise_id
    const searchGrid = async (term: string) => {
      if (!enterprise) return []
      const response = await requestSlackEdgeApi(
        credentials,
        enterprise,
        'users/search',
        { query: term, count: 10, fuzz: 1 },
        signal,
      )
      if (!response) throw new Error('Slack member search is unavailable.')
      return members(response.results, self)
    }
    if (enterprise) {
      matches = await searchGrid(needle)
    } else {
      const key = JSON.stringify([credentials.workspace, credentials.revision, self])
      if (!cache || key !== cache.key || cache.expires < performance.now()) {
        const list = directory(credentials, self)
        cache = { key, expires: performance.now() + 60_000, list }
        void list.catch(() => {
          if (cache?.list === list) cache = undefined
        })
      }
      matches = await cache.list
    }
    let likely = false
    if (mode === 'recipient') {
      const exact = ({ aliases }: Member) => aliases.some((alias) => normalize(alias) === needle)
      const wanted = query.trim().startsWith('@') ? [] : tokens(needle)
      // Grid can return nothing for a full name even when a shorter profile exists.
      // Limit the fallback to the two ends of the name and share the original session.
      if (enterprise && wanted.length > 1 && !matches.some(exact)) {
        const terms = [...new Set([wanted[0]!, wanted.at(-1)!])].filter((term) => term.length >= 2)
        const extra = await Promise.all(terms.map(searchGrid))
        matches = [...matches, ...extra.flat()]
      }
      const unique = [...new Map(matches.map((row) => [row.id, row])).values()]
      matches = unique.filter(exact)
      if (!matches.length && wanted.length) {
        matches = rankedMembers(unique, wanted)
        likely = true
      }
    } else if (!enterprise) {
      matches = matches.filter(({ aliases }) => aliases.some((alias) => normalize(alias).includes(needle)))
    }
    return matches.slice(0, 10).map(({ id, name, handle }) => ({
      id,
      kind: 'dm',
      label: name,
      detail: handle ?? id,
      ...(likely && { likely: true }),
    }))
  }
}
