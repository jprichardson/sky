import { gitText, isCommit } from './git.ts'

export type CI = 'passed' | 'pending' | 'failed'

interface Run {
  head_branch: string
  head_sha: string
  event: string
  status: string
  conclusion: string | null
  run_number: number
}

export function resultFor(runs: Run[], target: string): CI {
  const latest = runs
    .filter((run) => run.head_sha === target && run.head_branch === 'main' && run.event === 'push')
    .sort((a, b) => b.run_number - a.run_number)[0]
  if (!latest || latest.status !== 'completed') return 'pending'
  return latest.conclusion === 'success' ? 'passed' : 'failed'
}

export async function verifyCI(code: string, target: string, signal?: AbortSignal): Promise<CI> {
  const origin = await gitText(code, 'remote', 'get-url', 'origin')
  if (
    !isCommit(target) ||
    !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)skywrite\/sky(?:\.git)?\/?$/i.test(origin)
  ) {
    throw new Error('Cannot verify the source of this build. Check that origin points to skywrite/sky on GitHub.')
  }
  const url = new URL('https://api.github.com/repos/skywrite/sky/actions/workflows/tests.yml/runs')
  url.search = new URLSearchParams({ head_sha: target, branch: 'main', event: 'push' }).toString()
  const response = await fetch(url, {
    signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    redirect: 'error',
  })
  if (!response.ok) throw new Error(`Cannot check GitHub Actions (HTTP ${response.status}). Try again later.`)
  const data = (await response.json()) as { workflow_runs: Run[] }
  if (!Array.isArray(data.workflow_runs)) throw new Error('GitHub returned no workflow information.')
  return resultFor(data.workflow_runs, target)
}
