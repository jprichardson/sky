import { hash } from '#lib/outbox/files.ts'
import type {
  CachedGrouping,
  NeedsResponseCandidate,
  NeedsResponseScreen,
  NeedsResponseStateFile,
  RequestGrouping,
} from './types.ts'

/** The scanners normally stop at the last owner turn. Keep the competing requests for a partial answer. */
export function pendingRequests(state: NeedsResponseStateFile): Map<string, Set<string>> {
  const pending = new Map<string, Set<string>>()
  for (const [id, clear] of Object.entries(state.dismissed)) {
    // An older conversation-level clear can outlive the row when a reply syncs before the upgrade.
    pending.set(id, new Set([clear.through ?? clear.version]))
  }
  for (const item of Object.values(state.items)) {
    const id = item.conversationId ?? item.id
    const group = state.groupings?.[id]
    const versions = group && new Set(group.ids).size > 1 ? group.versions : [item.version]
    pending.set(id, new Set(versions))
  }
  return pending
}

export interface RequestCandidate extends NeedsResponseCandidate {
  conversationId: string
}

interface Requests {
  grouping?: CachedGrouping
  open: RequestCandidate[]
  /** The reply time for each row, or null when the owner replied to something else. */
  answered: Map<string, string | null>
}

/** A newly delivered message must not change which row an existing checkmark or correction belongs to. */
function rowIds(
  id: string,
  versions: string[],
  parents: number[],
  previous: CachedGrouping | undefined,
  primaryVersion: string | undefined,
): string[] {
  const retained = new Map(previous?.versions.map((version, i) => [version, previous.ids[i]]))
  // A legacy row (or a late insertion before a single known message) may belong to a later group.
  let primary = Math.max(0, versions.indexOf(primaryVersion ?? ''))
  while (parents[primary] < primary) primary = parents[primary]
  const ids: string[] = []
  for (const [i, version] of versions.entries()) {
    const parent = parents[i]
    const row = parent < i ? ids[parent] : i === primary ? id : `${id}:request:${version}`
    ids.push(retained.get(version) ?? row)
  }
  return ids
}

async function groupMessages(
  candidate: NeedsResponseCandidate,
  state: NeedsResponseStateFile,
  screen: NeedsResponseScreen | null,
  owner: string,
): Promise<CachedGrouping | null> {
  const { id, unanswered, replies } = candidate
  const versions = unanswered.map((message) => message.version)
  const previous = state.groupings?.[id]
  const exchange = unanswered.map(({ version, body }) => [version, body])
  const key = hash(JSON.stringify(['requests-v1', screen?.version(candidate), exchange, replies])).slice(0, 24)
  if (previous?.key === key) return previous
  let groups: RequestGrouping | null
  if ((versions.length === 1 && !replies?.length) || (!screen?.group && !previous && !replies?.length)) {
    groups = { parents: versions.map(() => 0), answers: versions.map(() => null) }
  } else {
    groups = (await screen?.group?.(candidate, owner)) ?? null
    if (!groups) return null
  }
  const prior = state.items[id] ?? state.skipped[id]
  const cleared = state.dismissed[id]?.through ?? state.dismissed[id]?.version
  const primary = cleared && versions.includes(cleared) ? cleared : prior?.version
  const ids = rowIds(id, versions, groups.parents, previous, primary)
  return { key, versions, ids, answers: groups.answers }
}

/**
 * Split before applying a manual clear. A clear only bounds messages belonging to that request, even if the
 * conversation's newest message was cleared. The original row keeps its id so existing checks still refer to it.
 */
export async function separateRequests(
  candidate: NeedsResponseCandidate,
  state: NeedsResponseStateFile,
  screen: NeedsResponseScreen | null,
  owner: string,
): Promise<Requests | null> {
  const { id, unanswered: messages, replies = [] } = candidate
  const grouping = await groupMessages(candidate, state, screen, owner)
  if (!grouping) return null
  const { ids, versions, answers } = grouping
  const rows = Map.groupBy(messages.keys(), (i) => ids[i])

  const open: RequestCandidate[] = []
  const answered = new Map<string, string | null>()
  for (const [row, indices] of rows) {
    let through = -1
    if (replies.length) {
      const listed = state.items[row]
      const prior = versions.indexOf(listed?.version)
      const request = versions.indexOf(listed?.screen?.requestVersion ?? listed?.version)
      // Several replies can be captured at once. Only credit the one ending the previously listed wait.
      answered.set(row, null)
      for (const [index, reply] of replies.entries()) {
        const end = versions.indexOf(reply.afterVersion)
        // Acknowledging a timing detail alone must not close the question the card actually quoted.
        const matched =
          request > through && request <= end && indices.includes(request)
            ? answers[request] === index
            : indices.some((i) => i > through && answers[i] === index)
        if (!matched) continue
        through = end
        if (through >= prior && !answered.get(row)) answered.set(row, reply.repliedAt)
      }
    }
    let unanswered = indices.filter((i) => i > through).map((i) => messages[i])
    const latest = unanswered.at(-1)
    if (!latest) continue
    const dismissed = state.dismissed[row]
    // A label-only Gmail refresh can leave a legacy dismissal keyed by the old history hash.
    const version =
      dismissed?.through === latest.version
        ? dismissed.version
        : latest === messages.at(-1)
          ? candidate.version
          : latest.version
    if (dismissed && dismissed.version !== version) {
      const cleared = unanswered.findIndex((turn) => turn.version === (dismissed.through ?? dismissed.version))
      if (cleared >= 0 && cleared < unanswered.length - 1) unanswered = unanswered.slice(cleared + 1)
    }
    open.push({
      ...candidate,
      ...(latest === messages.at(-1) && rows.size === 1 ? {} : latest),
      id: row,
      conversationId: id,
      version,
      unanswered,
    })
  }
  const keep = screen?.group && (messages.length > 1 || ids[0] !== id || replies.length > 0)
  return { grouping: keep ? grouping : undefined, open, answered }
}
