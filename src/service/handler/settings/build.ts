import { compareMain, revision, type Revision } from '#lib/upgrade/git.ts'

// Saved settings and older hosts can have just the calendar date.
export interface AboutBuild {
  version: string | null
  date: string | null
  committedAt?: number
}

type Commit = Omit<Revision, 'sha'>

export interface BuildCheck {
  head: Commit | null
  origin: Commit | null
  cached: boolean
  counts: { ahead: number; behind: number } | null
}

export function createBuildReader(dir: string) {
  const summary = (value: Revision | null): Commit | null =>
    value ? { version: value.version, date: value.date, committedAt: value.committedAt } : null

  // Ordinary settings reads and status polls stay local. Only About's build check contacts origin.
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
