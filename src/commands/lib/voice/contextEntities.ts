type ContextEntry = { source: string; body: string }
export type VoiceEntityFetcher = (input: string, init: RequestInit) => Promise<Response>

/** The most pending decisions a call starts with; the index may hold more. */
export const DECISIONS_LIMIT = 12

/** The latest meetings a call starts with, newest first */
export const MEETINGS_LIMIT = 8

/**
 * Meetings come back sorted by day only, the earliest of a day first, so more are fetched than kept and
 * sorted by time here; otherwise a busy day's latest meetings would be the ones cut.
 */
const MEETINGS_FETCHED = 30

export interface VoiceEntities {
  people: ContextEntry[]
  projects: ContextEntry[]
  decisions: ContextEntry[]
  /** Whether the index answered for pending decisions, so an empty list means none pending */
  decisionsRead: boolean
  unavailable: string[]
  notes: string[]
}

const ENTITY_QUERY = `{
  projects(where: {status: "open"}, limit: 20) {path name status}
  decisions(where: {pending: true}, limit: ${DECISIONS_LIMIT}) {path name summary identified target}
  peopleWithScores {name}
}`

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function optionalText(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

/** A bounded, model-free view of the service's existing notebook index. */
export async function loadVoiceEntities(
  port: number,
  fetcher: VoiceEntityFetcher = fetch,
  timeoutMs = 1500,
): Promise<VoiceEntities> {
  const result: VoiceEntities = {
    people: [],
    projects: [],
    decisions: [],
    decisionsRead: false,
    unavailable: [],
    notes: [
      'Open projects: at most the first 20 service results; additional projects may be omitted.',
      `Pending decisions: at most the first ${DECISIONS_LIMIT} service results; additional decisions may be omitted.`,
      'People: at most the top 30 interaction-ranked names; this is not a complete contact list.',
    ],
  }
  const unavailable = (message: string) => {
    if (!result.unavailable.includes(message)) result.unavailable.push(message)
  }
  const query = async (text: string): Promise<Record<string, unknown>> => {
    const response = await fetcher(`http://localhost:${port}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: text }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) throw new Error('Notebook service request failed')
    const payload: unknown = await response.json()
    if (!record(payload) || !record(payload.data)) throw new Error('Notebook service returned no usable data')
    if (payload.errors !== undefined && (!Array.isArray(payload.errors) || payload.errors.length > 0)) {
      unavailable('The notebook service reported errors; returned context may be incomplete.')
    }
    return payload.data
  }

  let data: Record<string, unknown>
  try {
    data = await query(ENTITY_QUERY)
  } catch {
    unavailable('People, open projects, and pending decisions were unavailable from the notebook service.')
    return result
  }

  for (const [field, limit] of [
    ['projects', 20],
    ['decisions', DECISIONS_LIMIT],
  ] as const) {
    const entries = data[field]
    if (!Array.isArray(entries)) {
      unavailable(`${field === 'projects' ? 'Open projects' : 'Pending decisions'} were unavailable.`)
      continue
    }
    if (field === 'decisions') result.decisionsRead = true
    for (const entry of entries.slice(0, limit)) {
      if (!record(entry) || !nonempty(entry.path) || !nonempty(entry.name)) {
        unavailable(`Some ${field} could not be loaded.`)
        continue
      }
      if (field === 'projects' && nonempty(entry.status)) {
        result.projects.push({ source: entry.path, body: `${entry.name}\nStatus: ${entry.status}` })
      } else if (
        field === 'decisions' &&
        optionalText(entry.summary) &&
        optionalText(entry.identified) &&
        optionalText(entry.target)
      ) {
        result.decisions.push({
          source: entry.path,
          body: [
            entry.name,
            ...(entry.summary ? [`Summary: ${entry.summary}`] : []),
            ...(entry.identified ? [`Identified: ${entry.identified}`] : []),
            ...(entry.target ? [`Target: ${entry.target}`] : []),
          ].join('\n'),
        })
      } else {
        unavailable(`Some ${field} could not be loaded.`)
      }
    }
  }

  if (!Array.isArray(data.peopleWithScores)) {
    unavailable('Interaction-ranked people were unavailable.')
    return result
  }
  const names: string[] = []
  for (const person of data.peopleWithScores) {
    if (!record(person) || !nonempty(person.name)) {
      unavailable('Some interaction-ranked names could not be loaded.')
    } else if (!names.includes(person.name)) {
      names.push(person.name)
      if (names.length === 30) break
    }
  }
  if (names.length === 0) return result

  const unresolved = (name: string): ContextEntry => ({ source: 'interaction ranking', body: name })
  let profiles: Record<string, unknown>
  try {
    profiles = await query(
      `{${names.map((name, i) => `p${i}: person(name: ${JSON.stringify(name)}) {name names title org path}`).join('\n')}}`,
    )
  } catch {
    result.people = names.map(unresolved)
    unavailable('Ranked people profiles were unavailable; names are from interaction ranking only.')
    return result
  }

  const seenPaths = new Set<string>()
  for (const [i, name] of names.entries()) {
    const profile = profiles[`p${i}`]
    if (profile === null) {
      result.people.push(unresolved(name))
      continue
    }
    if (
      !record(profile) ||
      !nonempty(profile.name) ||
      !nonempty(profile.path) ||
      !Array.isArray(profile.names) ||
      !profile.names.every(nonempty) ||
      !optionalText(profile.title) ||
      !optionalText(profile.org)
    ) {
      result.people.push(unresolved(name))
      unavailable('Some ranked people profiles were unavailable; those names use interaction ranking only.')
      continue
    }
    if (seenPaths.has(profile.path)) continue
    seenPaths.add(profile.path)
    const aliases = profile.names.filter((alias) => alias !== profile.name)
    result.people.push({
      source: profile.path,
      body: [
        profile.name,
        ...(aliases.length ? [`Aliases: ${aliases.join(', ')}`] : []),
        ...(profile.title ? [`Title: ${profile.title}`] : []),
        ...(profile.org ? [`Organization: ${profile.org}`] : []),
      ].join('\n'),
    })
  }
  return result
}

/**
 * The latest meetings, newest first: summary, when, and with whom (each record's path is its source). Its own
 * request, so one meeting the service cannot read costs only this list, never people, projects or decisions.
 */
export async function loadLatestMeetings(
  port: number,
  fetcher: VoiceEntityFetcher = fetch,
  timeoutMs = 1500,
): Promise<{ meetings: ContextEntry[]; unavailable?: string }> {
  try {
    const response = await fetcher(`http://localhost:${port}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `{ meetings(limit: ${MEETINGS_FETCHED}) {path date who summary medium when {datetime}} }`,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const payload: unknown = response.ok ? await response.json() : undefined
    const entries = record(payload) && record(payload.data) ? payload.data.meetings : undefined
    if (!Array.isArray(entries)) return { meetings: [], unavailable: 'Latest meetings were unavailable.' }
    const meetings = entries.flatMap((entry) => {
      if (!record(entry) || !nonempty(entry.path)) return []
      const when = record(entry.when) && nonempty(entry.when.datetime) ? entry.when.datetime : entry.date
      return [
        {
          // "YYYY-MM-DD HH:MM" sorts as text, late-night hours past 24 included.
          at: nonempty(when) ? when : '',
          entry: {
            source: entry.path,
            body: [
              nonempty(entry.summary) ? entry.summary : '(no summary)',
              ...(nonempty(when) ? [`When: ${when}`] : []),
              ...(nonempty(entry.who) ? [`With: ${entry.who}`] : []),
              ...(nonempty(entry.medium) ? [`Medium: ${entry.medium}`] : []),
            ].join('\n'),
          },
        },
      ]
    })
    return {
      meetings: meetings
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, MEETINGS_LIMIT)
        .map((meeting) => meeting.entry),
    }
  } catch {
    return { meetings: [], unavailable: 'Latest meetings were unavailable.' }
  }
}
