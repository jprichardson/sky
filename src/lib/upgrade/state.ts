import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import { Instant, instantNow } from '#universal/dates/nbdt/mod.ts'
import { isCommit } from './git.ts'

export const nowMs = () => Instant.from(instantNow()).epochMilliseconds
export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export interface Installation {
  code: string
  notebook: string
  home: string
  headless: boolean
  /** Shared by all commands and services using this checkout. */
  root: string
  /** Private to the current notebook on this machine. */
  state: string
}

// A symlink spelling of the same installation must share the same admission lock.
// Resolve existing parents even when the CLI is creating the notebook for the first time.
function resolvedPath(file: string): string {
  try {
    return realpathSync(file)
  } catch (error) {
    if (!missing(error) || file === path.dirname(file)) throw error
    return path.join(resolvedPath(path.dirname(file)), path.basename(file))
  }
}

export function installation(code: string, notebook: string, home = homedir(), headless = false): Installation {
  code = resolvedPath(path.resolve(code))
  notebook = resolvedPath(path.resolve(notebook))
  const root = path.join(skyLocalDir(home), 'upgrades', digest(code))
  return { code, notebook, home, headless, root, state: path.join(root, digest(notebook)) }
}

export async function ensurePrivateState(install: Installation) {
  const { code, notebook, root, state } = install
  const [source, data] = await Promise.all([realpath(code), realpath(notebook)])
  const inside = (dir: string, file: string) => file === dir || file.startsWith(path.join(dir, path.sep))
  const overlaps = (a: string, b: string) => inside(a, b) || inside(b, a)
  if (
    overlaps(data, source) ||
    [resolvedPath(root), resolvedPath(state)].some((file) => overlaps(data, file) || overlaps(source, file))
  ) {
    throw new Error('Keep the checkout, notebook and upgrade state in separate directories.')
  }
  await mkdir(state, { recursive: true, mode: 0o700 })
  const resolved = await realpath(state)
  if (overlaps(data, resolved) || overlaps(source, resolved))
    throw new Error('Upgrade state must be outside the notebook and checkout.')
}

export async function checkpoint(install: Installation): Promise<string | null> {
  const recorded = await readJson<{ lastMigratedHead: string | null }>(path.join(install.state, 'notebook.json'))
  if (!recorded || recorded.lastMigratedHead === null) return null
  if (!isCommit(recorded.lastMigratedHead))
    throw new Error('The notebook checkpoint is invalid. Inspect notebook.json before upgrading.')
  return recorded.lastMigratedHead
}

export async function recordCheckpoint(install: Installation, lastMigratedHead: string | null) {
  await writeJson(path.join(install.state, 'notebook.json'), { lastMigratedHead })
}

export type UpdateMode = 'off' | 'personal' | 'autonomous'
export interface UpdatePolicy {
  mode: UpdateMode
  migrate: boolean
}

export const defaultPolicy: UpdatePolicy = { mode: 'off', migrate: false }

export function validPolicy(input: unknown): input is UpdatePolicy {
  const value = input as Partial<UpdatePolicy> | null
  return (
    !!value &&
    (value.mode === 'off' || value.mode === 'personal' || value.mode === 'autonomous') &&
    typeof value.migrate === 'boolean'
  )
}

export async function policy(install: Installation): Promise<UpdatePolicy> {
  const value = await readJson<unknown>(path.join(install.state, 'policy.json'))
  return validPolicy(value) ? value : defaultPolicy
}

export async function setPolicy(install: Installation, value: UpdatePolicy, previous?: UpdatePolicy) {
  if (!validPolicy(value)) throw new Error('Choose off, personal or autonomous and whether to allow notebook changes.')
  await ensurePrivateState(install)
  return withProcessLock(path.join(install.state, 'policy-lock'), async () => {
    const current = await policy(install)
    if (previous && (previous.mode !== current.mode || previous.migrate !== current.migrate)) return false
    await writeJson(path.join(install.state, 'policy.json'), {
      mode: value.mode,
      migrate: value.mode !== 'off' && value.migrate,
    })
    return true
  })
}
