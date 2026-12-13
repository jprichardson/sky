import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import {
  CIError,
  DEFAULT_CI_GATE,
  formatCIError,
  resultForGate,
  selectGate,
  selectRun,
  validRunUrl,
  verifyCI,
  type CIGate,
  type WorkflowJob,
  type WorkflowRun,
} from './ci.ts'
import { fixture } from './fixtures.ts'
import { gitText } from './git.ts'
import { nowMs, type UpdateMode } from './state.ts'

const TARGET = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)

function makeRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 1001,
    run_number: 10,
    run_attempt: 1,
    head_branch: 'main',
    head_sha: TARGET,
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/skywrite/sky/actions/runs/1001',
    ...overrides,
  }
}

function makeJob(overrides: Partial<WorkflowJob> = {}): WorkflowJob {
  return {
    id: 5001,
    run_id: 1001,
    run_attempt: 1,
    head_sha: TARGET,
    name: DEFAULT_CI_GATE,
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/skywrite/sky/actions/runs/1001/job/5001',
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

async function withTrustedRepo(run: (code: string, scratch: string) => Promise<void>) {
  await fixture(async ({ install }) => {
    await gitText(install.code, 'remote', 'set-url', 'origin', 'https://github.com/skywrite/sky.git')
    const scratch = await mkdtemp(path.join(tmpdir(), 'sky-ci-test-'))
    try {
      await run(install.code, scratch)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
}

async function catchCIError(task: Promise<unknown>): Promise<CIError | null> {
  try {
    await task
    return null
  } catch (error) {
    return error instanceof CIError ? error : null
  }
}

test('selectGate restricts autonomous-ready strictly to automatic autonomous headless runs', () => {
  const modes: UpdateMode[] = ['off', 'personal', 'autonomous']
  const results: Record<string, CIGate> = {}
  for (const automatic of [false, true]) {
    for (const mode of modes) {
      for (const headless of [false, true]) {
        results[`${automatic}:${mode}:${headless}`] = selectGate({ automatic, mode, headless })
      }
    }
  }
  const fastKeys = Object.entries(results)
    .filter(([, gate]) => gate === 'autonomous-ready')
    .map(([key]) => key)
  assert({
    given: 'all combinations of automatic, mode, and headless',
    should: 'select autonomous-ready only when automatic, autonomous, and headless are all true',
    actual: [DEFAULT_CI_GATE, fastKeys],
    expected: ['personal-ready', ['true:autonomous:true']],
  })
})

test('validRunUrl allows only trusted skywrite/sky GitHub Actions run URLs', () => {
  assert({
    given: 'valid run/attempt/job URLs alongside untrusted or malformed values',
    should: 'accept only canonical https://github.com/skywrite/sky/actions/runs/... URLs',
    actual: [
      validRunUrl('https://github.com/skywrite/sky/actions/runs/42'),
      validRunUrl('https://github.com/skywrite/sky/actions/runs/42/attempts/2'),
      validRunUrl('https://github.com/skywrite/sky/actions/runs/42/job/99'),
      validRunUrl('http://github.com/skywrite/sky/actions/runs/42'),
      validRunUrl('https://evil.example/skywrite/sky/actions/runs/42'),
      validRunUrl('https://github.com/other/sky/actions/runs/42'),
      validRunUrl('https://github.com/skywrite/sky/actions/runs/42?tab=summary'),
      validRunUrl('https://github.com/skywrite/sky/actions/runs/42#top'),
      validRunUrl('https://user@github.com/skywrite/sky/actions/runs/42'),
      validRunUrl('https://github.com/skywrite/sky/actions/runs/42/../../evil'),
      validRunUrl('https://github.com/skywrite/sky/actions/runs/0'),
      validRunUrl('javascript:alert(1)'),
      validRunUrl(null),
    ],
    expected: [
      'https://github.com/skywrite/sky/actions/runs/42',
      'https://github.com/skywrite/sky/actions/runs/42/attempts/2',
      'https://github.com/skywrite/sky/actions/runs/42/job/99',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ],
  })
})

test('selectRun picks the latest matching main push run by run_number then id', () => {
  const older = makeRun({ id: 200, run_number: 5 })
  const sameNumberHigherId = makeRun({ id: 205, run_number: 5 })
  const newest = makeRun({ id: 199, run_number: 6 })
  const ignored = [
    makeRun({ id: 999, run_number: 99, head_sha: OTHER_SHA }),
    makeRun({ id: 998, run_number: 98, head_branch: 'feature' }),
    makeRun({ id: 997, run_number: 97, event: 'pull_request' }),
    makeRun({ id: 996, run_number: 96, event: 'workflow_dispatch' }),
  ]
  assert({
    given: 'non-matching runs, equal run_number tie-breakers, and a newer run_number',
    should: 'ignore non-main/non-push/wrong-SHA runs and pick run_number desc then id desc',
    actual: [
      selectRun(ignored, TARGET),
      selectRun([older, sameNumberHigherId, ...ignored], TARGET)?.id,
      selectRun([older, sameNumberHigherId, newest, ...ignored], TARGET)?.id,
    ],
    expected: [null, 205, 199],
  })
})

test('resultForGate enforces the full gate state table', () => {
  const running = makeRun({ status: 'in_progress', conclusion: null })
  const completed = makeRun({ status: 'completed', conclusion: 'success' })
  const webFailed = makeRun({ status: 'completed', conclusion: 'failure' })
  const cancelled = makeRun({ status: 'completed', conclusion: 'cancelled' })
  const queued = makeRun({ status: 'queued', conclusion: null })

  const autoGreen = makeJob({ name: 'autonomous-ready', status: 'completed', conclusion: 'success' })
  const personalPending = makeJob({ name: 'personal-ready', status: 'in_progress', conclusion: null })
  const personalFailed = makeJob({ name: 'personal-ready', status: 'completed', conclusion: 'failure' })
  const autoFailed = makeJob({ name: 'autonomous-ready', status: 'completed', conclusion: 'failure' })

  assert({
    given: 'running, queued, failing-UI, failing-CLI, cancelled, duplicate, missing, and non-success gate states',
    should: 'match every rule in the CI gate decision table',
    actual: {
      noRun: resultForGate(null, [], TARGET, 'personal-ready').status,
      queuedNoJobs: resultForGate(queued, null, TARGET, 'autonomous-ready').status,
      // Missing gate job while parent run is still running -> pending; after completion -> failed
      missingWhileRunning: resultForGate(running, [], TARGET, 'autonomous-ready').status,
      missingWhenCompleted: resultForGate(completed, [], TARGET, 'autonomous-ready').status,
      // Slow web UI shard: autonomous-ready already green while parent run is still in progress
      slowWebAuto: resultForGate(running, [autoGreen, personalPending], TARGET, 'autonomous-ready').status,
      slowWebPersonal: resultForGate(running, [autoGreen, personalPending], TARGET, 'personal-ready').status,
      // Failed web UI shard: parent concludes failure, autonomous-ready green, personal-ready failed
      failedWebAuto: resultForGate(webFailed, [autoGreen, personalFailed], TARGET, 'autonomous-ready').status,
      failedWebPersonal: resultForGate(webFailed, [autoGreen, personalFailed], TARGET, 'personal-ready').status,
      // Failed CLI shard or security scan: both gates fail
      failedCoreAuto: resultForGate(webFailed, [autoFailed, personalFailed], TARGET, 'autonomous-ready').status,
      failedCorePersonal: resultForGate(webFailed, [autoFailed, personalFailed], TARGET, 'personal-ready').status,
      // Cancelled parent run NEVER authorizes even when autonomous-ready already passed
      cancelledWithGreenAuto: resultForGate(cancelled, [autoGreen], TARGET, 'autonomous-ready').status,
      cancelledWithNullJobs: resultForGate(cancelled, null, TARGET, 'personal-ready').status,
      // Ambiguous duplicate gate jobs fail closed even if one passed
      duplicateGate: resultForGate(completed, [autoGreen, { ...autoGreen, id: 5002 }], TARGET, 'autonomous-ready')
        .status,
      // Job with wrong SHA or wrong run_id is ignored
      wrongJobSha: resultForGate(completed, [{ ...autoGreen, head_sha: OTHER_SHA }], TARGET, 'autonomous-ready').status,
      wrongJobRunId: resultForGate(completed, [{ ...autoGreen, run_id: 9999 }], TARGET, 'autonomous-ready').status,
      // Non-success conclusions all fail closed
      skipped: resultForGate(completed, [{ ...autoGreen, conclusion: 'skipped' }], TARGET, 'autonomous-ready').status,
      neutral: resultForGate(completed, [{ ...autoGreen, conclusion: 'neutral' }], TARGET, 'autonomous-ready').status,
      timedOut: resultForGate(completed, [{ ...autoGreen, conclusion: 'timed_out' }], TARGET, 'autonomous-ready')
        .status,
      actionRequired: resultForGate(
        completed,
        [{ ...autoGreen, conclusion: 'action_required' }],
        TARGET,
        'autonomous-ready',
      ).status,
      cancelledJob: resultForGate(completed, [{ ...autoGreen, conclusion: 'cancelled' }], TARGET, 'autonomous-ready')
        .status,
      nullConclusion: resultForGate(completed, [{ ...autoGreen, conclusion: null }], TARGET, 'autonomous-ready').status,
    },
    expected: {
      noRun: 'pending',
      queuedNoJobs: 'pending',
      missingWhileRunning: 'pending',
      missingWhenCompleted: 'failed',
      slowWebAuto: 'passed',
      slowWebPersonal: 'pending',
      failedWebAuto: 'passed',
      failedWebPersonal: 'failed',
      failedCoreAuto: 'failed',
      failedCorePersonal: 'failed',
      cancelledWithGreenAuto: 'failed',
      cancelledWithNullJobs: 'failed',
      duplicateGate: 'failed',
      wrongJobSha: 'failed',
      wrongJobRunId: 'failed',
      skipped: 'failed',
      neutral: 'failed',
      timedOut: 'failed',
      actionRequired: 'failed',
      cancelledJob: 'failed',
      nullConclusion: 'failed',
    },
  })
})

test('formatCIError includes gate, short SHA, reason, and validated run URL only', () => {
  const pending = formatCIError({
    status: 'pending',
    gate: 'autonomous-ready',
    target: TARGET,
    reason: 'The autonomous-ready job is in_progress.',
    runUrl: 'https://github.com/skywrite/sky/actions/runs/77',
  })
  const failed = formatCIError({
    status: 'failed',
    gate: 'personal-ready',
    target: TARGET,
    reason: 'The personal-ready job concluded failure.',
    runUrl: 'https://evil.example/skywrite/sky/actions/runs/77',
  })
  assert({
    given: 'pending with a valid run URL and failed with an untrusted run URL',
    should: 'render concise messages with gate, short SHA, and only trusted run links',
    actual: [
      pending.includes('autonomous-ready'),
      pending.includes(TARGET.slice(0, 8)),
      pending.includes('https://github.com/skywrite/sky/actions/runs/77'),
      failed.includes('personal-ready'),
      failed.includes(TARGET.slice(0, 8)),
      failed.includes('left in place'),
      failed.includes('evil.example'),
    ],
    expected: [true, true, true, true, true, true, false],
  })
})

test('verifyCI sends GitHub headers, requests per_page=100, uses latest attempt, and skips /jobs when queued or cancelled', async () => {
  await withTrustedRepo(async (code) => {
    const requests: Array<{ url: string; headers: Headers; redirect?: RequestRedirect }> = []
    const runAttempt2 = makeRun({ id: 202, run_number: 12, run_attempt: 2, status: 'in_progress', conclusion: null })
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString()
      requests.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect })
      if (url.includes('/runs?')) {
        return jsonResponse({ total_count: 1, workflow_runs: [runAttempt2] })
      }
      if (url.includes('/runs/202/attempts/2/jobs')) {
        return jsonResponse({
          total_count: 2,
          jobs: [
            makeJob({ run_id: 202, run_attempt: 2, name: 'autonomous-ready', status: 'in_progress', conclusion: null }),
            makeJob({ run_id: 202, run_attempt: 2, name: 'personal-ready', status: 'queued', conclusion: null }),
          ],
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const pending = await verifyCI(code, TARGET, {
      gate: 'autonomous-ready',
      fetch: mockFetch,
      token: 'ghs_synthetic_token',
    })

    // Older attempt 1 passed, newer attempt 2 failed -> must use attempt 2 and report failed.
    const attempt2Failed = await verifyCI(code, TARGET, {
      gate: 'autonomous-ready',
      token: null,
      fetch: async (input) => {
        const url = input.toString()
        if (url.includes('/runs?')) {
          return jsonResponse({
            total_count: 1,
            workflow_runs: [
              makeRun({ id: 202, run_number: 12, run_attempt: 2, status: 'completed', conclusion: 'failure' }),
            ],
          })
        }
        if (url.includes('/runs/202/attempts/1/jobs')) {
          return jsonResponse({
            total_count: 1,
            jobs: [
              makeJob({
                run_id: 202,
                run_attempt: 1,
                name: 'autonomous-ready',
                status: 'completed',
                conclusion: 'success',
              }),
            ],
          })
        }
        if (url.includes('/runs/202/attempts/2/jobs')) {
          return jsonResponse({
            total_count: 1,
            jobs: [
              makeJob({
                run_id: 202,
                run_attempt: 2,
                name: 'autonomous-ready',
                status: 'completed',
                conclusion: 'failure',
              }),
            ],
          })
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
    })

    // Queued run and cancelled run must skip /jobs fetch completely.
    const skippedJobsUrls: string[] = []
    const queuedFetch = async (input: RequestInfo | URL) => {
      const url = input.toString()
      skippedJobsUrls.push(url)
      return jsonResponse({
        total_count: 1,
        workflow_runs: [makeRun({ id: 303, run_attempt: 1, status: 'queued', conclusion: null })],
      })
    }
    const cancelledFetch = async (input: RequestInfo | URL) => {
      const url = input.toString()
      skippedJobsUrls.push(url)
      return jsonResponse({
        total_count: 1,
        workflow_runs: [makeRun({ id: 304, run_attempt: 1, status: 'completed', conclusion: 'cancelled' })],
      })
    }

    const queuedResult = await verifyCI(code, TARGET, { gate: 'autonomous-ready', fetch: queuedFetch, token: null })
    const cancelledResult = await verifyCI(code, TARGET, {
      gate: 'autonomous-ready',
      fetch: cancelledFetch,
      token: null,
    })

    assert({
      given: 'a newer attempt pending or failed plus queued and cancelled runs',
      should: 'send required headers, query attempt 2 with per_page=100, and skip /jobs on queued or cancelled runs',
      actual: [
        pending.status,
        pending.runId,
        pending.attempt,
        attempt2Failed.status,
        attempt2Failed.attempt,
        requests.length,
        requests.every((r) => r.redirect === 'error'),
        requests.every((r) => r.headers.get('accept') === 'application/vnd.github+json'),
        requests.every((r) => r.headers.get('x-github-api-version') === '2022-11-28'),
        requests.every((r) => r.headers.get('user-agent') === 'sky-updater'),
        requests.every((r) => r.headers.get('authorization') === 'Bearer ghs_synthetic_token'),
        requests[0]?.url.includes('per_page=100'),
        requests[1]?.url.includes('/runs/202/attempts/2/jobs?per_page=100'),
        queuedResult.status,
        cancelledResult.status,
        skippedJobsUrls.some((url) => url.includes('/jobs')),
      ],
      expected: [
        'pending',
        202,
        2,
        'failed',
        2,
        2,
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        'pending',
        'failed',
        false,
      ],
    })
  })
})

test('verifyCI follows Link rel=next pagination and fails closed on truncated total_count or untrusted next URL', async () => {
  await withTrustedRepo(async (code) => {
    const run = makeRun({ id: 401, run_number: 20, run_attempt: 1 })
    const page1Jobs = Array.from({ length: 30 }, (_, index) =>
      makeJob({ id: 1000 + index, run_id: 401, name: `shard-${index}` }),
    )
    const page2Jobs = [
      makeJob({ id: 2001, run_id: 401, name: 'autonomous-ready', status: 'completed', conclusion: 'success' }),
      makeJob({ id: 2002, run_id: 401, name: 'personal-ready', status: 'completed', conclusion: 'success' }),
    ]

    const paginatedFetch = async (input: RequestInfo | URL) => {
      const url = input.toString()
      if (url.includes('/runs?')) return jsonResponse({ total_count: 1, workflow_runs: [run] })
      if (url.endsWith('/runs/401/attempts/1/jobs?per_page=100')) {
        return jsonResponse({ total_count: 32, jobs: page1Jobs }, 200, {
          link: '<https://api.github.com/repos/skywrite/sky/actions/runs/401/attempts/1/jobs?per_page=100&page=2>; rel="next", <https://api.github.com/repos/skywrite/sky/actions/runs/401/attempts/1/jobs?per_page=100&page=2>; rel="last"',
        })
      }
      if (url.endsWith('/runs/401/attempts/1/jobs?per_page=100&page=2')) {
        return jsonResponse({ total_count: 32, jobs: page2Jobs })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const passed = await verifyCI(code, TARGET, { gate: 'personal-ready', fetch: paginatedFetch, token: null })

    // Truncated response (total_count > collected.length, no next link) must fail closed.
    const truncatedFetch = async (input: RequestInfo | URL) => {
      const url = input.toString()
      if (url.includes('/runs?')) return jsonResponse({ total_count: 1, workflow_runs: [run] })
      return jsonResponse({ total_count: 35, jobs: page2Jobs })
    }
    const truncatedError = await catchCIError(
      verifyCI(code, TARGET, { gate: 'personal-ready', fetch: truncatedFetch, token: null }),
    )

    // Untrusted Link: rel="next" host must be rejected before fetching.
    let fetchedEvil = false
    const evilNextFetch = async (input: RequestInfo | URL) => {
      const url = input.toString()
      if (url.includes('evil.example')) {
        fetchedEvil = true
        return jsonResponse({ total_count: 1, jobs: [] })
      }
      if (url.includes('/runs?')) return jsonResponse({ total_count: 1, workflow_runs: [run] })
      return jsonResponse({ total_count: 2, jobs: [page2Jobs[0]] }, 200, {
        link: '<https://evil.example/repos/skywrite/sky/jobs?page=2>; rel="next"',
      })
    }
    const evilNextError = await catchCIError(
      verifyCI(code, TARGET, { gate: 'personal-ready', fetch: evilNextFetch, token: 'ghs_secret' }),
    )

    // Pagination loop pointing back to the same page must fail closed.
    const loopError = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'personal-ready',
        token: null,
        fetch: async (input) => {
          const url = input.toString()
          if (url.includes('/runs?')) return jsonResponse({ total_count: 1, workflow_runs: [run] })
          return jsonResponse({ total_count: 2, jobs: [page2Jobs[0]] }, 200, {
            link: `<${url}>; rel="next"`,
          })
        },
      }),
    )

    assert({
      given: 'a multi-page job list, a truncated total_count response, a cross-origin next link, and a pagination loop',
      should: 'collect all pages cleanly and fail closed on truncation, untrusted links, or repeated pages',
      actual: [
        passed.status,
        !!truncatedError &&
          truncatedError.message.includes('incomplete') &&
          truncatedError.message.includes('personal-ready'),
        fetchedEvil,
        !!evilNextError && evilNextError.message.includes('untrusted'),
        !!loopError && loopError.message.includes('repeated'),
      ],
      expected: ['passed', true, false, true, true],
    })
  })
})

test('verifyCI persists ETags to cacheDir and reuses cached bodies on HTTP 304 across calls', async () => {
  await withTrustedRepo(async (code, scratch) => {
    const cacheDir = path.join(scratch, 'ci-cache')
    const run = makeRun({ id: 501, run_number: 25, run_attempt: 1 })
    const seenIfNoneMatch: Array<string | null> = []
    let calls = 0

    const cachedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls++
      const url = input.toString()
      const etagSent = new Headers(init?.headers).get('if-none-match')
      seenIfNoneMatch.push(etagSent)
      if (url.includes('/runs?')) {
        if (etagSent === '"runs-etag-1"') return new Response(null, { status: 304 })
        return jsonResponse({ total_count: 1, workflow_runs: [run] }, 200, { etag: '"runs-etag-1"' })
      }
      if (url.endsWith('/runs/501/attempts/1/jobs?per_page=100')) {
        if (etagSent === '"jobs-p1-etag"') return new Response(null, { status: 304 })
        return jsonResponse({ total_count: 2, jobs: [makeJob({ run_id: 501, name: 'cli-1' })] }, 200, {
          etag: '"jobs-p1-etag"',
          link: '<https://api.github.com/repos/skywrite/sky/actions/runs/501/attempts/1/jobs?per_page=100&page=2>; rel="next"',
        })
      }
      if (url.endsWith('/runs/501/attempts/1/jobs?per_page=100&page=2')) {
        if (etagSent === '"jobs-p2-etag"') return new Response(null, { status: 304 })
        return jsonResponse(
          { total_count: 2, jobs: [makeJob({ run_id: 501, name: 'autonomous-ready', conclusion: 'success' })] },
          200,
          { etag: '"jobs-p2-etag"' },
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const first = await verifyCI(code, TARGET, {
      gate: 'autonomous-ready',
      cacheDir,
      fetch: cachedFetch,
      token: null,
    })
    const second = await verifyCI(code, TARGET, {
      gate: 'autonomous-ready',
      cacheDir,
      fetch: cachedFetch,
      token: null,
    })
    const cachedFiles = (await readdir(cacheDir)).filter((name) => name.endsWith('.json'))

    assert({
      given: 'two paginated verifyCI calls sharing a disk cacheDir where the second returns 304 Not Modified',
      should: 'persist cache files, send If-None-Match, preserve next links, and resolve passed on 304',
      actual: [first.status, second.status, calls, cachedFiles.length, seenIfNoneMatch],
      expected: ['passed', 'passed', 6, 3, [null, null, null, '"runs-etag-1"', '"jobs-p1-etag"', '"jobs-p2-etag"']],
    })
  })
})

test('verifyCI fails closed with gate and commit context on rate limits, HTTP errors, bad JSON, redirects, and bad run IDs', async () => {
  await withTrustedRepo(async (code) => {
    const resetEpoch = Math.floor(nowMs() / 1000) + 1200

    const err403 = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'autonomous-ready',
        token: null,
        fetch: async () =>
          new Response('rate limited', {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetEpoch) },
          }),
      }),
    )

    const err403Forbidden = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'autonomous-ready',
        token: null,
        fetch: async () =>
          new Response('forbidden', {
            status: 403,
            headers: { 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': String(resetEpoch) },
          }),
      }),
    )

    const err429 = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'personal-ready',
        token: null,
        fetch: async () =>
          new Response('slow down', {
            status: 429,
            headers: {
              'retry-after': '180',
              'x-ratelimit-remaining': '4999',
              'x-ratelimit-reset': String(resetEpoch),
            },
          }),
      }),
    )

    const err403Secondary = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'personal-ready',
        token: null,
        fetch: async () =>
          new Response('secondary limit', {
            status: 403,
            headers: {
              'retry-after': '60',
              'x-ratelimit-remaining': '4999',
              'x-ratelimit-reset': String(resetEpoch),
            },
          }),
      }),
    )

    const err502 = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'personal-ready',
        token: null,
        fetch: async () => new Response('bad gateway', { status: 502 }),
      }),
    )

    const errBadJson = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'autonomous-ready',
        token: null,
        fetch: async () => new Response('{not json', { status: 200 }),
      }),
    )

    const errRedirectResponse = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'personal-ready',
        token: null,
        fetch: async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
      }),
    )

    const errRedirectThrow = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'personal-ready',
        token: null,
        fetch: async () => {
          throw new TypeError('Failed to fetch: redirect mode is error')
        },
      }),
    )

    const errBadRunId = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'autonomous-ready',
        token: null,
        fetch: async () =>
          jsonResponse({
            total_count: 1,
            workflow_runs: [makeRun({ id: 0, run_attempt: 0 })],
          }),
      }),
    )

    const errUncached304 = await catchCIError(
      verifyCI(code, TARGET, {
        gate: 'personal-ready',
        token: null,
        fetch: async () => new Response(null, { status: 304 }),
      }),
    )

    await gitText(code, 'remote', 'set-url', 'origin', 'https://github.com/untrusted/sky.git')
    const errUntrustedOrigin = await catchCIError(verifyCI(code, TARGET, { gate: 'personal-ready', token: null }))

    assert({
      given:
        'HTTP 403/429 rate limits, non-rate-limit 403, 502, bad JSON, redirects, invalid run IDs, uncached 304, and untrusted origin',
      should: 'fail closed with CIError naming the gate, short commit, and accurate rate-limit reset context',
      actual: [
        !!err403 &&
          err403.message.includes('autonomous-ready') &&
          err403.message.includes(TARGET.slice(0, 8)) &&
          err403.message.includes('Rate limit resets at') &&
          typeof err403.retryAfterMs === 'number' &&
          err403.retryAfterMs > 0,
        !!err403Forbidden &&
          err403Forbidden.message.includes('HTTP 403') &&
          err403Forbidden.message.includes('autonomous-ready') &&
          !err403Forbidden.message.toLowerCase().includes('rate limit') &&
          err403Forbidden.retryAfterMs === undefined,
        !!err429 &&
          err429.message.includes('personal-ready') &&
          err429.message.includes('Retry after 180s') &&
          !err429.message.includes('Rate limit resets at') &&
          err429.retryAfterMs === 180_000,
        !!err403Secondary &&
          err403Secondary.message.includes('rate limit') &&
          err403Secondary.message.includes('Retry after 60s') &&
          !err403Secondary.message.includes('Rate limit resets at') &&
          err403Secondary.retryAfterMs === 60_000,
        !!err502 && err502.message.includes('HTTP 502') && err502.message.includes('personal-ready'),
        !!errBadJson && errBadJson.message.includes('invalid JSON') && errBadJson.message.includes('autonomous-ready'),
        !!errRedirectResponse && errRedirectResponse.message.includes('redirect refused'),
        !!errRedirectThrow && errRedirectThrow.message.includes('redirect refused'),
        !!errBadRunId && errBadRunId.message.includes('invalid workflow run identifier'),
        !!errUncached304 && errUncached304.message.includes('HTTP 304'),
        !!errUntrustedOrigin && errUntrustedOrigin.message.includes('skywrite/sky'),
      ],
      expected: [true, true, true, true, true, true, true, true, true, true, true],
    })
  })
})

test('verifyCI prunes disk ETag cache when entries exceed the cap', async () => {
  await withTrustedRepo(async (code, scratch) => {
    const cacheDir = path.join(scratch, 'ci-cache-prune')
    await mkdir(cacheDir, { recursive: true })
    // Seed 70 dummy cache files; a fresh cached fetch should prune back to <= 64.
    const { writeFile } = await import('node:fs/promises')
    await Promise.all(
      Array.from({ length: 70 }, (_, i) =>
        writeFile(path.join(cacheDir, `old-${String(i).padStart(3, '0')}.json`), '{}'),
      ),
    )
    const run = makeRun({ id: 601, run_attempt: 1, status: 'queued', conclusion: null })
    const result = await verifyCI(code, TARGET, {
      gate: 'personal-ready',
      cacheDir,
      token: null,
      fetch: async () => jsonResponse({ total_count: 1, workflow_runs: [run] }, 200, { etag: '"e1"' }),
    })
    const remaining = (await readdir(cacheDir)).filter((name) => name.endsWith('.json'))
    assert({
      given: 'more than 64 cache files before a cached write',
      should: 'prune older cache entries down to the configured bound',
      actual: [result.status, remaining.length <= 64],
      expected: ['pending', true],
    })
  })
})
