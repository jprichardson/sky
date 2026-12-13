import { realpath } from 'node:fs/promises'
import { checkoutHazard, compareMain, git, gitText, isCommit } from './git.ts'
import { checkpoint, type Installation } from './state.ts'

export interface UpgradeCheck {
  buildHead: string | null
  lastMigratedHead: string | null
  target: string | null
  ahead: number | null
  behind: number | null
  branch: string | null
  dirty: boolean | null
  blocked: string[]
  needsReview: boolean
}

export interface Range {
  buildHead: string
  lastMigratedHead: string | null
  target: string
  /** Optional source evidence for adopting Sky's first updater. Never a verified checkpoint. */
  reviewFrom?: string
}

export async function checkoutState(code: string) {
  const [branch, status, shallow, top] = await Promise.all([
    gitText(code, 'branch', '--show-current'),
    gitText(code, 'status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none'),
    gitText(code, 'rev-parse', '--is-shallow-repository'),
    gitText(code, 'rev-parse', '--show-toplevel'),
  ])
  const blocked: string[] = []
  const hazard = await checkoutHazard(code)
  if (hazard) blocked.push(hazard)
  if ((await realpath(code)) !== (await realpath(top)))
    blocked.push('The code directory must be the root of the checkout.')
  if (branch !== 'main') blocked.push('Switch to main before upgrading.')
  if (status) blocked.push('Local changes are present. Save your work and leave a clean checkout.')
  if (shallow !== 'false') blocked.push('History is incomplete. Fetch the full history before upgrading.')
  return { branch: branch || null, dirty: !!status, blocked }
}

export async function discover(install: Installation, signal?: AbortSignal): Promise<UpgradeCheck> {
  const { code } = install
  const result: UpgradeCheck = {
    buildHead: null,
    lastMigratedHead: null,
    target: null,
    ahead: null,
    behind: null,
    branch: null,
    dirty: null,
    blocked: [],
    needsReview: true,
  }
  const { blocked } = result
  try {
    const { head, origin, cached, counts } = await compareMain(code, 120_000, signal)
    result.buildHead = head?.sha ?? null
    // A cached comparison is useful in About. It can never authorize an upgrade.
    if (cached) blocked.push('Could not fetch origin/main. Check Git access and try again.')
    else result.target = origin?.sha ?? null
    if (!head || !origin || !counts) blocked.push('Cannot compare these builds. Check the repository and its history.')
    if (counts && !cached) {
      result.ahead = counts.ahead
      result.behind = counts.behind
      if (counts.ahead) blocked.push('Local commits are ahead of or diverged from origin/main. Reconcile them first.')
    }
    result.lastMigratedHead = await checkpoint(install)
    result.needsReview = !result.target || result.lastMigratedHead !== result.target
    const state = await checkoutState(code)
    result.branch = state.branch
    result.dirty = state.dirty
    blocked.push(...state.blocked)
    if (
      result.lastMigratedHead &&
      result.target &&
      !(await git(code, ['merge-base', '--is-ancestor', result.lastMigratedHead, result.target])).success
    ) {
      blocked.push(
        'The verified notebook build is missing from the target history. Restore the history before upgrading.',
      )
    }
  } catch (error) {
    blocked.push(error instanceof Error ? error.message : 'Unable to read this installation.')
  }
  return result
}

export function pinned(check: UpgradeCheck): Range {
  const { buildHead, lastMigratedHead, target, blocked } = check
  if (blocked.length || !buildHead || !target || !isCommit(buildHead) || !isCommit(target)) {
    throw new Error(blocked.join(' ') || 'Missing upgrade revisions.')
  }
  return { buildHead, lastMigratedHead, target }
}

export async function recheck(install: Installation, range: Range) {
  const { code } = install
  if (
    range.reviewFrom !== undefined &&
    (range.lastMigratedHead !== null ||
      !isCommit(range.reviewFrom) ||
      !(await git(code, ['merge-base', '--is-ancestor', range.reviewFrom, range.buildHead])).success)
  )
    throw new Error('Use --from only for an unverified notebook, with the full SHA of an earlier installed build.')
  const { blocked } = await checkoutState(code)
  if (blocked.length) throw new Error(blocked.join(' '))
  if (
    !isCommit(range.target) ||
    (await gitText(code, 'rev-parse', 'HEAD')) !== range.buildHead ||
    (await checkpoint(install)) !== range.lastMigratedHead ||
    (range.lastMigratedHead !== null &&
      !(await git(code, ['merge-base', '--is-ancestor', range.lastMigratedHead, range.target])).success) ||
    !(await git(code, ['merge-base', '--is-ancestor', range.buildHead, range.target])).success
  ) {
    throw new Error('The installation changed. Run sky upgrade:plan again.')
  }
}
