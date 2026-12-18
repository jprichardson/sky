import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { VIDEO_CONTENT_TYPES } from '#lib/media/video.ts'
import { resolveFile, type Source } from './catalog.ts'
import { digest, mediaKey } from './replica.ts'
import { must } from './store.ts'

const audio: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.caf': 'audio/x-caf',
}
const chunk = 1024 * 1024
export const requested = z.strictObject({ id: z.uuid(), key: digest, range: z.string().max(80) })
type RequestPart = z.infer<typeof requested>
export const part = z.strictObject({
  id: z.uuid(),
  data: z.string().max(2 * chunk),
  type: z.string().regex(/^(video|audio)\/[a-z0-9-]+$/),
  start: z.number().int().nonnegative(),
  size: z.number().int().nonnegative(),
})
type Part = z.infer<typeof part>
function byteRange(range: string, size: number) {
  const bounds = /^bytes=(\d*)-(\d*)$/i.exec(range || 'bytes=0-')
  if (!bounds || (!bounds[1] && !bounds[2])) return
  const start = bounds[1] ? Number(bounds[1]) : Math.max(0, size - Number(bounds[2]))
  const end = Math.min(size - 1, bounds[1] && bounds[2] ? Number(bounds[2]) : size - 1)
  if (start > end || !Number.isSafeInteger(start)) return
  return { start, end }
}

export async function readPart(
  data: string,
  rows: { source: Source; play: boolean }[],
  request: RequestPart,
): Promise<Part | null> {
  for (const { source, play } of rows) {
    if (!play) continue
    const name = source.item.recordings.find((f) => mediaKey(source, f) === request.key)
    if (!name) continue
    const { file, info } = await resolveFile(data, source.item.id, name)
    const ext = path.extname(name).toLowerCase()
    const type = VIDEO_CONTENT_TYPES[ext] ?? audio[ext]
    if (!type) return null
    const size = info.size
    const bounds = byteRange(request.range, size)
    const reply = { id: request.id, type, start: 0, size, data: '' }
    if (!bounds) return reply
    const { start } = bounds
    const end = Math.min(bounds.end, start + chunk - 1)
    const handle = await open(file, 'r')
    try {
      const bytes = Buffer.alloc(end - start + 1)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, start)
      return { ...reply, start, data: bytes.subarray(0, bytesRead).toString('base64') }
    } finally {
      await handle.close()
    }
  }
  return null
}
// Each read rechecks the grant. A seek or a closed tab stops fetching the remainder of the stream.
export async function mediaResponse(request: RequestPart, read: (req: RequestPart) => Promise<Part | null>) {
  const first = await read(request)
  if (!first)
    return new Response('Playback is unavailable. Check access and the owner’s Sky connection.', { status: 403 })
  const { size, type } = first
  const bounds = byteRange(request.range, size)
  if (!bounds || !first.data)
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
  const { start, end } = bounds
  let offset = start
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const part = offset === start ? first : await read(playback(request.key, 'bytes=' + offset + '-' + end))
        if (!part || part.start !== offset || part.size !== size || part.type !== type || !part.data)
          throw new Error('The recording or playback permission changed. Reopen the recording.')
        const bytes = Buffer.from(part.data, 'base64')
        if (bytes.length > end - offset + 1) throw new Error('Unexpected recording length.')
        controller.enqueue(bytes)
        offset += bytes.length
        if (offset > end) controller.close()
      },
    },
    { highWaterMark: 0 },
  )
  return new Response(stream, {
    status: request.range ? 206 : 200,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      ...(request.range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size } : {}),
    },
  })
}
export const playback = (key: string, range?: string) => requested.parse({ id: randomUUID(), key, range: range || '' })

// The guest has no route into the owner's network. A long poll from the owner carries only
// an opaque recording key and one byte range. Nothing supplied by the guest becomes a URL or file path.
export function player() {
  const pending = new Map<string, { request: RequestPart; send: (value: Part | null) => void; sent: boolean }>()
  let wake: (() => void) | undefined
  return {
    wait: async () => {
      const next = () => [...pending.values()].find((p) => !p.sent)
      if (!next())
        await new Promise<void>((resolve) => {
          wake?.()
          const timer = setTimeout(() => {
            wake = undefined
            resolve()
          }, 6000)
          wake = () => {
            clearTimeout(timer)
            wake = undefined
            resolve()
          }
        })
      const job = next()
      if (job) job.sent = true
      return job?.request ?? null
    },
    ask(request: RequestPart) {
      must(pending.size < 12, 'Too many players are open. Close one and retry.')
      return new Promise<Part | null>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(request.id)
          resolve(null)
        }, 18000)
        pending.set(request.id, {
          request,
          sent: false,
          send(value) {
            clearTimeout(timer)
            pending.delete(request.id)
            resolve(value)
          },
        })
        wake?.()
      })
    },
    deliver(id: string, value: Part | null) {
      pending.get(id)?.send(value)
    },
  }
}
