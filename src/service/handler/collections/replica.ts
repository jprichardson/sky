import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { digest, receivedDocument as record, receivedIndex } from '#lib/agents/collectionSources.ts'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { slugify } from '#lib/string/mod.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { trashFile, defaultTrashDir } from '../attachments/keep.ts'
import { CollectionError, hash, type Source } from './catalog.ts'
import { must, type Setup } from './store.ts'

export { digest }
export const revisionOf = (s: Source, play: boolean) => hash(s.revision + String(play))
export const mediaKey = (s: Source, name: string) => hash(JSON.stringify([s.item.id, name]))
export const packet = z.strictObject({
  id: digest,
  revision: digest,
  title: z.string(),
  kind: z.string(),
  date: z.string().optional(),
  body: z.string(),
  tags: z.array(z.string()),
  files: z.array(z.object({ name: z.string(), content: z.string() })),
  media: z.array(z.object({ name: z.string(), key: digest })),
})
export function pack(source: Source, play: boolean): z.infer<typeof packet> {
  const { item, entry, values, files } = source
  return {
    id: hash(item.id),
    revision: revisionOf(source, play),
    title: item.title,
    kind: item.kind,
    date: item.date,
    body: entry.doc.markdown,
    tags: values.tag,
    files: files.map((f) => ({ name: f.name, content: f.data.toString('base64') })),
    media: play ? item.recordings.map((name) => ({ name, key: mediaKey(source, name) })) : [],
  }
}

type RecordData = z.infer<typeof record>
const slug = (s: string) => slugify(s, { preserveCase: true }).slice(0, 76) || 'Document'

// Only the guest writes into its own filesystem. No guest-supplied path is ever resolved by the owner.
export function replica({ base, data, store, trashDir }: Setup) {
  const index = receivedIndex(path.join(data, 'state'))
  const documents = path.join(base, 'library', 'Shared')
  const files = path.join(data, 'files', 'library', 'Shared')
  const trash = trashDir ?? defaultTrashDir(data)
  const load = async () => z.array(record).parse((await readJson(index)) ?? [])
  const lock = <T>(fn: (items: RecordData[]) => Promise<T>) =>
    withProcessLock(index + '.lock', async () => fn(await load()))
  async function ensure(root: string, dir: string) {
    let cursor = root
    for (const part of path.relative(root, dir).split(path.sep)) {
      cursor = path.join(cursor, part)
      await mkdir(cursor, { mode: 0o700 }).catch((err) => {
        if (err.code !== 'EEXIST') throw err
      })
      must((await lstat(cursor)).isDirectory(), 'Check the shared folder in this notebook.')
    }
  }
  async function discard(item: RecordData, revoking = false) {
    const targets = [
      { file: path.join(documents, item.file), fingerprint: item.fingerprint },
      ...item.attachments.map((f) => ({ ...f, file: path.join(files, f.file) })),
    ]
    const existing: string[] = []
    for (const f of targets) {
      try {
        if (!(await lstat(f.file)).isFile() || hash(await readFile(f.file)) !== f.fingerprint) {
          // A recipient edit is no longer a managed copy. It cannot hold up another revocation.
          if (revoking) continue
          throw new CollectionError('A local copy changed. Move it out of Shared before syncing again.')
        }
        existing.push(f.file)
      } catch (err) {
        if (!missing(err)) throw err
      }
    }
    for (const file of existing) await trashFile(file, trash)
    const markdown = path.join(documents, item.file)
    if (existing.includes(markdown) || !revoking) store?.delete(markdown)
  }
  return {
    load,
    async prune(keep: string[]) {
      return lock(async (records) => {
        const left = new Set(keep)
        const removed = records.filter((r) => !left.has(r.id))
        if (!removed.length) return
        await ensure(base, documents)
        await ensure(data, files)
        for (const r of removed) await discard(r, true)
        await writeJson(
          index,
          records.filter((r) => left.has(r.id)),
        )
      })
    },
    async put(input: z.infer<typeof packet>) {
      return lock(async (records) => {
        await ensure(base, documents)
        await ensure(data, files)
        const prior = records.find((r) => r.id === input.id)
        if (prior?.revision === input.revision) return
        // The stable source digest distinguishes two same-titled documents from different folders.
        const stem =
          prior?.file.slice(0, -3) ??
          (input.date ? slug(input.date).slice(0, 10) + '_' : '') + slug(input.title) + '-' + input.id.slice(0, 12)
        const attachments = input.files.map((f, i) => ({
          file: stem + '-' + (i + 1) + '-' + slug(path.parse(f.name).name) + path.extname(f.name).toLowerCase(),
          bytes: Buffer.from(f.content, 'base64'),
        }))
        const recordingLinks = input.media.map(
          ({ key }, i) =>
            '[Play recording' + (input.media.length > 1 ? ' ' + (i + 1) : '') + '](/collections/_api/play/' + key + ')',
        )
        const transcript = attachments
          .map((a) => a.bytes.toString('utf8'))
          .filter((t) => !input.body.includes(t.trim()))
          .map((t) => '## Transcript\n\n' + t)
          .join('\n\n')
        const body = [input.body, ...recordingLinks, transcript].filter(Boolean).join('\n\n')
        const doc = new Document(
          {
            title: input.title,
            source: input.kind,
            shared: true,
            ...(input.date ? { created: input.date } : {}),
            tags: input.tags,
            attachments: attachments.map((f) => ({ file: f.file })),
          },
          body,
        ).toMarkdown()
        const next = record.parse({
          id: input.id,
          revision: input.revision,
          title: input.title,
          file: stem + '.md',
          fingerprint: hash(doc),
          playback: input.media.map((m) => m.key),
          attachments: attachments.map((a) => ({ file: a.file, fingerprint: hash(a.bytes) })),
        })
        if (prior) await discard(prior)
        for (const f of [
          ...attachments.map((a) => ({ dest: path.join(files, a.file), content: a.bytes })),
          { dest: path.join(documents, next.file), content: doc },
        ]) {
          try {
            await writeFile(f.dest, f.content, { flag: 'wx', mode: 0o600 })
          } catch (err) {
            if (
              (err as NodeJS.ErrnoException).code !== 'EEXIST' ||
              !(await lstat(f.dest)).isFile() ||
              hash(await readFile(f.dest)) !== hash(f.content)
            )
              throw err
          }
        }
        store?.set(path.join(documents, next.file), doc)
        await writeJson(index, [...records.filter((r) => r.id !== next.id), next])
      })
    },
  }
}
