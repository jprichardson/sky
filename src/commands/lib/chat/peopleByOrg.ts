import * as path from 'node:path'
import { tool } from 'ai'
import { z } from 'zod'
import { PORT_SERVER } from '#shared/config.ts'
import type { PersonFilter } from '#shared/models/DomainCollection/query/resolvers/person.ts'
import type { QueryTruncation } from '#shared/models/DomainCollection/query/resolvers/shared.ts'

const inputSchema = z.object({
  organization: z.string().trim().min(1),
  status: z.enum(['current', 'past', 'any']),
  countOnly: z.boolean().optional().describe('Return only the total when no names are needed.'),
  offset: z.number().int().min(0).optional(),
})
type Input = z.infer<typeof inputSchema>

const filters = {
  current: 'currentOrg',
  past: 'pastOrg',
  any: 'anyOrg',
} satisfies Record<Input['status'], keyof PersonFilter>

interface LookupOptions {
  notebookDir: string
  contextTokens?: number
  request?: (url: string, init: RequestInit) => Promise<Response>
}

interface PersonRow {
  name: string
  path: string
  org: string | null
  orgs: { current: string[]; past: string[] }
}

const query = `query PeopleByOrg($where: PersonFilter!, $limit: Int!, $offset: Int!) {
  people(where: $where, limit: $limit, offset: $offset) { name path org orgs { current past } }
}`

async function lookupPeopleByOrg(
  { notebookDir, contextTokens, request = fetch }: LookupOptions,
  { organization, status, countOnly, offset = 0 }: Input,
  signal?: AbortSignal,
) {
  if (contextTokens === 0) {
    return {
      success: false as const,
      error: `The notebook is closed. Enable notebook reading to check profiles for “${organization}”.`,
    }
  }
  const where = { [filters[status]]: organization }
  try {
    const response = await request(`http://localhost:${PORT_SERVER}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { where, limit: countOnly ? 0 : 50, offset } }),
      signal,
    })
    if (!response.ok) throw new Error('Could not reach the notebook service')
    const { data, errors, extensions } = (await response.json()) as {
      data?: { people: PersonRow[] }
      errors?: unknown[]
      extensions?: { truncations?: QueryTruncation[] }
    }
    if (!data || errors?.length) throw new Error('Could not query the people directory')
    // The service reports the pre-slice count whenever any rows are omitted, even for limit 0.
    const total = extensions?.truncations?.find((t) => t.field === 'people')?.matched ?? data.people.length
    const next = offset + data.people.length
    return {
      success: true as const,
      organization,
      status,
      total,
      people: data.people.map((person) => ({ ...person, path: path.relative(notebookDir, person.path) })),
      ...(!countOnly && next < total ? { nextOffset: next } : {}),
    }
  } catch {
    signal?.throwIfAborted()
    return {
      success: false as const,
      error: `Could not check profiles for “${organization}”. Check that the Sky service is running and up to date, then retry.`,
    }
  }
}

export function createPeopleByOrgTool(options: LookupOptions) {
  return {
    people_by_org: tool({
      description:
        'Count or list people by exact organization name across all profiles. Use current for works at, past for used to work at, and any for ever worked at. The total covers every match. Follow nextOffset for more names.',
      inputSchema,
      execute: (input: Input, execution?: { abortSignal?: AbortSignal }) =>
        lookupPeopleByOrg(options, input, execution?.abortSignal),
    }),
  }
}
