import { Kind, parse, print, validate, type ArgumentNode, type FieldNode } from 'graphql'
import { executeQuery, getSchema } from '#shared/models/DomainCollection/query/execute.ts'
import { parseDuration } from '#shared/models/DomainCollection/query/filters/mod.ts'
import type { DomainResolverOptions } from '#shared/models/DomainCollection/query/resolvers/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

export class QueryError extends Error {}
function requireQuery(valid: unknown): asserts valid {
  if (!valid) throw new Error('Invalid collection query')
}

// Membership uses every matching path. A model limit or the engine's default page of 500
// would silently remove older records from a live collection as new ones arrive.
const allPaths: ArgumentNode = {
  kind: Kind.ARGUMENT,
  name: { kind: Kind.NAME, value: 'limit' },
  value: { kind: Kind.INT, value: '2147483647' },
}

const captions: Record<string, string> = {
  dateGte: 'since',
  dateLte: 'through',
  date: 'on',
  bodyContains: 'text',
  whoContains: 'with',
  summaryContains: 'summary',
  tagsContains: 'tag',
  tagsStartsWith: 'tag prefix',
  relContains: 'linked to',
  toContains: 'recipient contains',
  toNotContains: 'recipient does not contain',
  toNot: 'excluding recipient',
  fromContains: 'from',
}

function checkValue(key: string, value: string) {
  requireQuery(value.trim().length > 0 && value.length <= 500)
  if (['date', 'dateGte', 'dateLte'].includes(key)) requireQuery(new PlainDate(value).ymd === value)
  if (['recent', 'createdRecently', 'updatedRecently'].includes(key)) requireQuery(parseDuration(value) > 0)
  if (key === 'series') requireQuery(/[\p{L}\p{N}]/u.test(value))
}

// The very same check applies to generated, browser-supplied and hand-edited Markdown queries.
// No variables, directives, nested expansion, partial results or hidden pagination.
export async function prepareQuery(source: string) {
  try {
    requireQuery(source.length <= 4096)
    const doc = parse(source, { maxTokens: 512 })
    const [op] = doc.definitions
    requireQuery(doc.definitions.length === 1 && op.kind === Kind.OPERATION_DEFINITION && op.operation === 'query')
    requireQuery(!op.directives?.length && !op.variableDefinitions?.length && op.selectionSet.selections.length <= 6)
    const fields: FieldNode[] = []
    const labels: string[] = []
    let highlight: string | undefined
    for (const root of op.selectionSet.selections) {
      requireQuery(root.kind === Kind.FIELD && !root.directives?.length && !root.name.value.startsWith('__'))
      const selection = root.selectionSet?.selections
      requireQuery(selection?.length === 1)
      const path = selection[0]
      requireQuery(
        path.kind === Kind.FIELD &&
          path.name.value === 'path' &&
          !path.alias &&
          !path.directives?.length &&
          !path.selectionSet,
      )
      const args = root.arguments ?? []
      requireQuery(args.every((arg) => ['where', 'orderBy'].includes(arg.name.value)))
      const where = args.find((arg) => arg.name.value === 'where')?.value
      const name = root.name.value
      requireQuery(name !== 'groups')
      const parts = [name.charAt(0).toUpperCase() + name.slice(1)]
      if (where) {
        requireQuery(where.kind === Kind.OBJECT && where.fields.length > 0)
        let start: string | undefined, end: string | undefined
        for (const field of where.fields) {
          const key = field.name.value
          const values = field.value.kind === Kind.LIST ? field.value.values : [field.value]
          requireQuery(values.length && values.length <= 20)
          const words = values.map((v) => {
            requireQuery(v.kind === Kind.STRING || v.kind === Kind.INT)
            checkValue(key, v.value)
            return v.value
          })
          if (key === 'bodyContains') highlight ??= words[0]
          if (key === 'dateGte') start = words[0]
          if (key === 'dateLte') end = words[0]
          const caption = captions[key] ?? key.replace(/([A-Z])/g, ' $1').toLowerCase()
          parts.push(caption + ' “' + words.join(', ') + '”')
        }
        requireQuery(!start || !end || start <= end)
      } else requireQuery(name !== 'documents')
      labels.push(parts.join(' · '))
      fields.push({ ...root, arguments: [...args, allPaths] })
    }
    requireQuery(!validate(await getSchema(), doc).length)
    const graphql = print(doc)
    requireQuery(graphql.length <= 4096)
    const operation = { ...op, selectionSet: { ...op.selectionSet, selections: fields } }
    return { graphql, executable: print(operation), label: labels.join(' or '), highlight }
  } catch {
    throw new QueryError('This notebook query is invalid. Edit the search and review its matches before saving.')
  }
}

type Result = { paths: Set<string>; highlight?: string }

export function queryRunner(store: MarkdownStore, options: DomainResolverOptions) {
  // Scope the cache to one catalog snapshot, including its attachment versions.
  const cache = new Map<string, Promise<Result>>()
  async function run(source: string): Promise<Result> {
    const { executable, highlight } = await prepareQuery(source)
    const result = await executeQuery<Record<string, { path: string }[]>>(executable, store, options)
    if (!result.data || result.errors?.length || result.truncations?.length)
      throw new QueryError('Sky could not run the complete notebook query. Check the search and retry.')
    const paths = new Set<string>()
    for (const rows of Object.values(result.data)) for (const row of rows) paths.add(row.path)
    return { paths, highlight }
  }
  return (source: string) => {
    let result = cache.get(source)
    if (!result) {
      if (cache.size >= 32) cache.delete(cache.keys().next().value!)
      result = run(source).catch((err) => {
        cache.delete(source)
        throw err
      })
      cache.set(source, result)
    }
    return result
  }
}
