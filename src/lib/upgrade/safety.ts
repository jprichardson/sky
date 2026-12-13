import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { Pause } from './gate.ts'

export const rescueFile = (root: string) => path.join(root, 'recover.mjs')

export async function prepareRescue(root: string) {
  const build = await Bun.build({
    entrypoints: [path.join(import.meta.dirname, 'rescue.ts')],
    target: 'bun',
    format: 'esm',
  })
  if (!build.success || build.outputs.length !== 1) throw new Error('Could not prepare independent upgrade recovery.')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const temporary = path.join(root, randomUUID() + '.tmp')
  await writeFile(temporary, await build.outputs[0].text(), { flag: 'wx', mode: 0o600 })
  await rename(temporary, rescueFile(root))
}

export async function watchUpgrade(root: string, pause: Pause) {
  const child = spawn(process.execPath, ['--no-env-file', rescueFile(root), '--watch', pause.id], {
    cwd: root,
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
    stdio: 'ignore',
    detached: true,
  })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
}
