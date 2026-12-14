/**
 * The parts of the notebook research searches at once, one agent each.
 *
 * Research reaches the notebook only through its tools, and the one that
 * searches, notebook_query, reads it by GraphQL root field. So the parts are
 * a split of the schema's root fields: each agent may query its own roots and
 * no others, and together the parts cover every root exactly once (a test
 * holds the split to the schema). Reads and person lookups are not split: an
 * agent may read any path its results point to.
 */

import { Kind, parse, print, type DocumentNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql'

export interface ResearchSource {
  /** Stable key, for error-log stages (`turn:<id>`) and tests. */
  id: string
  /** The part in plain words, as the merged report's Coverage line names it. */
  label: string
  /** The GraphQL root fields this part's agent may query. */
  roots: readonly string[]
  /** What to look for in this part, told to its agent. */
  focus: string
}

export const RESEARCH_SOURCES: readonly ResearchSource[] = [
  {
    id: 'people',
    label: 'people, orgs, projects and places',
    roots: ['people', 'orgs', 'projects', 'places'],
    focus:
      'Who the people are and how the owner knows them: person files (start with person_lookup for a named person), their orgs, projects with their status and files, and places.',
  },
  {
    id: 'meetings',
    label: 'meetings, videos and recaps',
    roots: ['meetings', 'videos', 'recaps'],
    focus:
      "What was discussed, decided and promised in meetings, in recorded videos (Looms posted to Slack channels included), and in recaps. Ask for a whole period's meetings in one query: when they do not all fit, each comes back as a digest of its summary, decisions, action items, important questions and loose ends, so read only the discussion you need.",
  },
  {
    id: 'messages',
    label: 'messages',
    roots: ['messages'],
    focus:
      'What was said in the messages saved in the notebook: email, Slack direct messages and channels, iMessage and the other media.',
  },
  {
    id: 'journal',
    label: 'journals, days, tracking and streaks',
    roots: ['journals', 'days', 'tracking', 'streaks'],
    focus:
      "The owner's own record: journals and day files (what they did, felt and planned), and what they track and keep streaks on.",
  },
  {
    id: 'records',
    label: 'decisions, goals, ideas, notes, documents and saved chats',
    roots: ['decisions', 'goals', 'ideas', 'notes', 'documents', 'chats'],
    focus:
      'Decisions, goals, ideas and notes, saved AI chats, and documents: use the documents root for project files and for kinds with no root of their own, since other parts search people, meetings, messages and journals.',
  },
]

/**
 * The parts a run searches: every part, or the ones named by id, in the roster's order. A follow-up names the parts
 * an earlier report left unfinished. Throws on an id that names no part, listing the ones that do.
 */
export function researchSources(ids?: readonly string[]): readonly ResearchSource[] {
  const wanted = new Set((ids ?? []).map((id) => id.trim().toLowerCase()).filter(Boolean))
  if (wanted.size === 0) return RESEARCH_SOURCES
  const unknown = [...wanted].filter((id) => !RESEARCH_SOURCES.some((source) => source.id === id))
  if (unknown.length > 0)
    throw new Error(
      `No part of the notebook is called ${unknown.map((id) => `"${id}"`).join(' or ')}. The parts are: ${RESEARCH_SOURCES.map((source) => source.id).join(', ')}.`,
    )
  return RESEARCH_SOURCES.filter((source) => wanted.has(source.id))
}

/**
 * What one agent is asked: the question and the caller's purpose, as a single
 * agent was asked them, then its part of the notebook. Everything that differs
 * between agents is here, after the instructions and tools they share, so the
 * shared prefix stays one prompt-cache entry.
 *
 * `running` is every part this run searches. A run of some parts tells its agents so: an agent that believed the
 * rest was being searched would report it as covered.
 */
export function sourceMission(
  source: ResearchSource,
  question: string,
  purpose?: string,
  running: readonly ResearchSource[] = RESEARCH_SOURCES,
): string {
  const others = running.filter((other) => other.id !== source.id)
  const rest =
    running.length === RESEARCH_SOURCES.length
      ? 'Other agents search the other parts at the same time'
      : others.length > 0
        ? `This run searches only your part and ${others.map((other) => other.label).join('; ')}: no one searches the rest of the notebook`
        : 'This run searches only your part: no one searches the rest of the notebook'
  const part = [
    `Your part of the notebook: ${source.label}. ${source.focus}`,
    `Query only these root fields: ${source.roots.join(', ')}. ${rest}, so a query on any other root is rejected.`,
  ]
  // Five agents opening on the same person file would each spend a step and a share of evidence on it.
  if (!source.roots.includes('people') && running.some((other) => other.roots.includes('people')))
    part.push(
      'Person files are read by the people part: use person_lookup only for a name the Active People list does not resolve.',
    )
  return [`Research question: ${question}`, ...(purpose ? [`Caller's purpose: ${purpose}`] : []), part.join('\n')].join(
    '\n\n',
  )
}

/**
 * The root fields a GraphQL document queries, in order and without repeats.
 * An alias counts as the field it renames, and fragments on the root type are
 * followed, so neither can carry a query past its part. Introspection fields
 * (`__typename`) read no notebook part and are left out. A document that does
 * not parse queries nothing: the validator reports it first. Pure.
 */
export function queryRoots(graphql: string): string[] {
  let document: DocumentNode
  try {
    document = parse(graphql)
  } catch {
    return []
  }
  const fragments = new Map<string, FragmentDefinitionNode>()
  for (const definition of document.definitions)
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition)

  const roots = new Set<string>()
  const followed = new Set<string>()
  const collect = (selectionSet: SelectionSetNode) => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        if (!selection.name.value.startsWith('__')) roots.add(selection.name.value)
      } else if (selection.kind === Kind.INLINE_FRAGMENT) collect(selection.selectionSet)
      else if (!followed.has(selection.name.value)) {
        followed.add(selection.name.value)
        const fragment = fragments.get(selection.name.value)
        if (fragment) collect(fragment.selectionSet)
      }
    }
  }
  for (const definition of document.definitions)
    if (definition.kind === Kind.OPERATION_DEFINITION) collect(definition.selectionSet)
  return [...roots]
}

/**
 * The part of a query an agent may run: its top-level fields within `roots`, with the others dropped and
 * named. The shared query rules sometimes put roots from two parts in one query (a person's profile beside
 * their messages); dropping the stray field keeps the agent's own instead of refusing the whole query, and
 * another agent searches the dropped one. A query whose top level uses fragments is left whole, so the caller
 * refuses it if it reaches outside. Undefined for a query that does not parse. Pure.
 */
export function scopeQuery(
  graphql: string,
  roots: readonly string[],
): { query: string; dropped: string[] } | undefined {
  let document: DocumentNode
  try {
    document = parse(graphql)
  } catch {
    return undefined
  }
  const dropped: string[] = []
  let fragments = false
  const definitions = document.definitions.map((definition) => {
    if (definition.kind !== Kind.OPERATION_DEFINITION) return definition
    const selections = definition.selectionSet.selections.filter((selection) => {
      if (selection.kind !== Kind.FIELD) {
        fragments = true
        return true
      }
      const name = selection.name.value
      if (name.startsWith('__') || roots.includes(name)) return true
      dropped.push(name)
      return false
    })
    return { ...definition, selectionSet: { ...definition.selectionSet, selections } }
  })
  if (!dropped.length || fragments) return { query: graphql, dropped: [] }
  const kept = definitions.some(
    (definition) => definition.kind === Kind.OPERATION_DEFINITION && definition.selectionSet.selections.length > 0,
  )
  return { query: kept ? print({ ...document, definitions }) : '', dropped: [...new Set(dropped)] }
}
