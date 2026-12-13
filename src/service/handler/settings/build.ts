import { compareMain, revision, type Revision } from '#lib/upgrade/git.ts'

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
  const summary = (value: Revision | null) => (value ? { version: value.version, date: value.date } : null)

  // Settings loads at app startup. Only opening About or checking again should contact origin.
  let local: Promise<Commit | null> | undefined
  let checking: Promise<BuildCheck> | undefined

  async function check(): Promise<BuildCheck> {
    const comparison = await compareMain(dir)
    const head = summary(comparison.head)
    local = Promise.resolve(head)
    return { head, origin: summary(comparison.origin), cached: comparison.cached, counts: comparison.counts }
  }

  return {
    about: async () => (await (local ??= revision(dir, 'HEAD').then(summary))) ?? { version: null, date: null },
    checkBuild: () => (checking ??= check().finally(() => (checking = undefined))),
  }
}
