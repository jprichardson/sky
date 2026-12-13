import * as path from 'node:path'
import { DIR_BASE } from '#config'
import { writeJson } from '#lib/jobs/files.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import DocumentStore from '#shared/models/Store/DocumentStore/mod.ts'
import { markdown, notebookPaths } from './notebook.ts'
import { digest } from './state.ts'

export interface ReadRecord {
  name: string
  parsed: string
  indexed: boolean
  typed: boolean
  problems: number
  relationships: (string | null)[]
}

export function parsedRecord(doc: Document) {
  return digest(JSON.stringify([doc.yaml, doc.markdown, !!doc.yamlError]))
}

interface Collection {
  findByPath(file: string): unknown
  warnings: { path: string }[]
  errors: { path: string }[]
}

/** Inspect the stores the build actually registered. A file can fall through to
 * the generic document viewer while disappearing from its owning feature. */
export async function readNotebook(root: string, store: MarkdownStore) {
  const records: ReadRecord[] = []
  const collections = Object.values(store).filter(
    (value: unknown): value is Collection =>
      !!value && typeof value === 'object' && 'findByPath' in value && typeof value.findByPath === 'function',
  )
  const problems = new Map<string, number>()
  for (const reader of collections) {
    for (const item of [...reader.errors, ...reader.warnings])
      problems.set(item.path, 1 + (problems.get(item.path) ?? 0))
  }
  for (const name of await notebookPaths(root)) {
    if (!/\.md$/i.test(name)) continue
    const absolute = path.join(root, name)
    const doc = Document.fromMarkdown(await markdown(absolute))
    const relationships = store
      .resolveAll(doc.rel, { sourceFilePath: absolute })
      .map((ref) => ('path' in ref && ref.path ? path.relative(root, ref.path) : null))
    const readers = collections.filter((reader) => reader.findByPath(absolute))
    records.push({
      name,
      parsed: parsedRecord(doc),
      indexed: readers.length > 0,
      typed: readers.some((reader) => !(reader instanceof DocumentStore)),
      problems: problems.get(absolute) ?? 0,
      relationships,
    })
  }
  return records
}

if (import.meta.main) {
  const file = process.argv[2]
  if (!file) throw new Error('Missing verification report path.')
  await writeJson(file, await readNotebook(DIR_BASE, await MarkdownStore.buildFromAll()))
}
