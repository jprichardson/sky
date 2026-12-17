import { constants, lstatSync } from 'node:fs'
import { open } from 'node:fs/promises'
import * as path from 'node:path'

// The host's registration and the guest's copy are both outside the writable mounts.
export const portraitPath = (local: string) => path.join(local, 'portrait.png')
const maxPortraitBytes = 8 * 1024 * 1024

export function portraitVersion(local: string) {
  try {
    const photo = lstatSync(portraitPath(local))
    if (photo.isFile() && photo.size <= maxPortraitBytes) return photo.mtimeMs
  } catch {
    // A profile without a readable portrait shows its initial.
  }
  return undefined
}

export async function readPortrait(local: string) {
  const file = await open(portraitPath(local), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    () => null,
  )
  if (!file) return null
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxPortraitBytes) return null
    const bytes = await file.readFile()
    return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? bytes : null
  } finally {
    await file.close()
  }
}
