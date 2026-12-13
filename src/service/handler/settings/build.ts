import { runCommand } from '#lib/sys/mod.ts'

const MAIN = 'refs/remotes/origin/main'

interface Commit {
  version: string
  date: string
}

export interface BuildCheck {
  head: Commit | null
  origin: Commit | null
  cached: boolean
  counts: { ahead: number; behind: number } | null
}

export function createBuildReader(dir: string) {
  const git = (...args: string[]) =>
    runCommand('git', ['-C', dir, ...args], {
      timeout: 8000,
      env: { GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=5' },
    })

  async function commit(ref: string): Promise<Commit | null> {
    const result = await git('log', '-1', '--format=%h%x09%cs', ref, '--')
    const [version, date] = result.stdout.trim().split('\t')
    return result.success && version && date ? { version, date } : null
  }

  // Settings loads at app startup. Only opening About or checking again should contact origin.
  let local: Promise<Commit | null> | undefined
  let checking: Promise<BuildCheck> | undefined

  async function check(): Promise<BuildCheck> {
    // Refresh just the tracking ref. Leave HEAD, the working tree and the user's FETCH_HEAD alone.
    const fetched = await git(
      'fetch',
      '--no-tags',
      '--no-prune',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      'origin',
      `+refs/heads/main:${MAIN}`,
    )
    local = commit('HEAD')
    const [head, origin] = await Promise.all([local, commit(MAIN)])
    const result: BuildCheck = { head, origin, cached: !fetched.success, counts: null }
    if (!head || !origin) return result
    if (head.version === origin.version) return { ...result, counts: { ahead: 0, behind: 0 } }

    // Separate both sides of a divergence. A shallow clone may be missing the common ancestor.
    if (!(await git('merge-base', head.version, origin.version)).success) return result
    const counts = await git('rev-list', '--left-right', '--count', `${head.version}...${origin.version}`, '--')
    const match = /^(\d+)\s+(\d+)$/.exec(counts.stdout.trim())
    if (counts.success && match) result.counts = { ahead: Number(match[1]), behind: Number(match[2]) }
    return result
  }

  return {
    about: async () => (await (local ??= commit('HEAD'))) ?? { version: null, date: null },
    checkBuild: () => (checking ??= check().finally(() => (checking = undefined))),
  }
}
