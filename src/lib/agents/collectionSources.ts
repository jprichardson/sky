import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { readJson } from '#lib/jobs/files.ts'

export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const receivedDocument = z.object({
  id: digest,
  revision: digest,
  title: z.string(),
  file: z.string().regex(/^[a-zA-Z0-9_-]+\.md$/),
  fingerprint: digest,
  playback: digest.array().default([]),
  attachments: z.array(z.object({ file: z.string().regex(/^[a-zA-Z0-9_-]+\.(?:vtt|srt|txt)$/i), fingerprint: digest })),
})
export const receivedIndex = (stateDir: string) => path.join(stateDir, 'collections', 'received.json')
export interface SharedSource {
  id: string
  title: string
  content: string
  version: string
  truncated: boolean
}
const stop = new Set(
  'the and for what did have last our you all about three these with from please them they how can would could should before after were that this when latest first recent'.split(
    ' ',
  ),
)
const words = (text: string) =>
  [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [])
        .filter((w) => !stop.has(w))
        .map((w) => (w.length > 3 && !w.endsWith('ss') ? w.replace(/s$/, '') : w)),
    ),
  ].slice(0, 30)

type Delivery = z.infer<typeof receivedDocument>
const sourceId = (row: Delivery) => 'shared-' + row.id.slice(0, 16)
const deliveries = async (stateDir: string) =>
  receivedDocument.array().parse((await readJson(receivedIndex(stateDir))) ?? [])

// Consult only managed, unchanged deliveries in this guest. A local edit, a pasted link or a file
// placed beside a delivery never becomes evidence from the owner.
async function managedText(root: string, row: Delivery) {
  const file = path.join(root, 'library', 'Shared', row.file)
  if ((await realpath(file).catch(() => null)) !== file) return
  const contents = await readFile(file, 'utf8').catch(() => null)
  if (contents && createHash('sha256').update(contents).digest('hex') === row.fingerprint) return contents
}

export async function collectionSources(
  base: string,
  stateDir: string,
  query: string,
  preferred?: string,
): Promise<SharedSource[]> {
  const terms = words(query)
  if (!terms.length && !preferred) return []
  const index = await deliveries(stateDir)
  if (!index.length) return []
  const root = await realpath(base)
  const best: { score: number; date: string; source: SharedSource }[] = []
  for (const row of index) {
    const contents = await managedText(root, row)
    if (!contents) continue
    const id = sourceId(row)
    const title = row.title.toLowerCase()
    const text = contents.toLowerCase()
    const hits = terms.filter((t) => text.includes(t))
    if (!hits.length && id !== preferred) continue
    const score = id === preferred ? Infinity : hits.reduce((n, t) => n + (title.includes(t) ? 5 : 1), 0)
    const anchor =
      hits
        .filter((t) => !title.includes(t))
        .map((t) => text.indexOf(t))
        .sort((a, b) => a - b)[0] ?? 0
    const excerpt =
      anchor > 3800 && id !== preferred
        ? contents.slice(0, 1400) + '\n…\n' + contents.slice(anchor - 900, anchor + 2400)
        : contents.slice(0, 4800)
    const source = {
      id,
      version: row.fingerprint,
      title: row.title,
      content: excerpt,
      truncated: contents.length > excerpt.length,
    }
    best.push({ score, date: row.file.slice(0, 10), source })
  }
  return best
    .sort((a, b) => b.score - a.score || b.date.localeCompare(a.date) || a.source.id.localeCompare(b.source.id))
    .slice(0, 6)
    .map((row) => row.source)
}
