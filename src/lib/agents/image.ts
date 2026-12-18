import { constants } from 'node:fs'
import { mkdir, open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { workstreamFile } from '#lib/workstreams/files.ts'
import { readableWorkstreamId } from '#lib/workstreams/identities.ts'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import type { AgentTurn } from './assignments.ts'

export const maxImageBytes = 12 * 1024 * 1024
export const imageId = /^\d{4}-\d\d-\d\d_\d{6}_[A-Za-z0-9-]+$/
export type ImageTask = { root: string; id: string; prompt: string; reference?: string }
export function imageJob(requestId: string) {
  return createProcessJob<ImageTask, void>({
    // Reconnect the transport retry to one worker. The PNG itself has a readable creation name.
    dir: join(DIR_SKY_LOCAL, 'jobs', 'agent-images', requestId),
    module: new URL('./renderImage.ts', import.meta.url),
  })
}

export async function reserveImage(root: string, title: string, time: string) {
  const base = readableWorkstreamId({ title }, time).replace(/_(\d\d)-(\d\d)-(\d\d)_/, '_$1$2$3_')
  const folder = await workstreamFile(root, join(root, 'agent-images'))
  await mkdir(folder, { recursive: true, mode: 0o700 })
  for (let suffix = 1; ; suffix++) {
    const id = suffix === 1 ? base : base + '-' + suffix
    if (!imageId.test(id)) throw new Error('Invalid image identifier')
    try {
      await mkdir(join(folder, id), { mode: 0o700 })
      return id
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}
export function imagePath(root: string, id: string) {
  if (!imageId.test(id)) throw new Error('Invalid image identifier')
  return workstreamFile(root, join(root, 'agent-images', id, id + '.png'))
}
export async function imageStatus(
  root: string,
  id: string,
  requestId: string,
): Promise<NonNullable<AgentTurn['image']>['status']> {
  const file = await imagePath(root, id)
  if ((await stat(file).catch(() => null))?.isFile()) return 'ready'
  return (await imageJob(requestId).status())?.status === 'running' ? 'creating' : 'failed'
}
export function isChatPng(bytes: Buffer) {
  if (
    bytes.length < 33 ||
    bytes.length > maxImageBytes ||
    !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    return false
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20)
  return width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 10_000_000
}
export async function readImage(root: string, id: string) {
  const handle = await open(await imagePath(root, id), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxImageBytes) throw new Error('Invalid image.')
    const bytes = await handle.readFile()
    if (!isChatPng(bytes)) throw new Error('Invalid PNG.')
    return bytes
  } finally {
    await handle.close()
  }
}
