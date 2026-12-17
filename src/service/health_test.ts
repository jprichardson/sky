import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { slackIssueMessage, type SlackIssue } from '#commands/all/slack/lib/connection.ts'
import { installation } from '#lib/upgrade/state.ts'
import { dismiss, notice, report } from '#lib/upgrade/status.ts'
import { assert, test } from '#test'
import { holding } from './activity.ts'
import { FIXTURE_PATHS } from './fixtures/mod.ts'
import { serviceStatusRoutes } from './health.ts'
import { createServer } from './server.ts'

test('Health reports update failures independently of sidebar acknowledgement', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'sky-health-'))
  const install = installation(path.join(home, 'code'), path.join(home, 'notebook'), home)
  const routes = serviceStatusRoutes({
    install,
    reload: () => ({ pending: null, holding: [] }),
    slackIssues: async () => [],
    beeperNotice: () => null,
  })
  const get = (route = '/health') => routes.get(route)!(new Request(`http://localhost${route}`))
  try {
    const first = await get()
    assert({
      given: 'a fresh install with no sync accounts or update history',
      should: 'be healthy',
      actual: [first.status, await first.json()],
      expected: [200, { status: 'healthy', issues: [], restart: null }],
    })

    const message = 'Cannot inspect the requested source file src/example.ts. Review the build manually.'
    const target = 'a'.repeat(40)
    const gate = 'autonomous-ready'
    await report(install, 'failed', message, target, 'private-plan', { gate })
    const saved = (await notice(install))!
    const failed = await get()
    const sidebar = await get('/service/status')
    const issue = { component: 'update', phase: 'failed', message, target, at: saved.at, gate, href: '/settings/about' }
    assert({
      given: 'a reachable service whose automatic update failed',
      should: 'expose the reason and build to monitors while preserving the shell response',
      actual: [failed.status, await failed.json(), sidebar.status, await sidebar.json()],
      expected: [
        503,
        { status: 'degraded', issues: [issue], restart: null },
        200,
        { status: 'success', data: { pending: null, holding: [], update: { id: saved.id, phase: 'failed', message } } },
      ],
    })

    await dismiss(install, saved.id)
    const dismissed = await get()
    await report(install, 'checking', 'Checking again.')
    const retry = await get()
    await report(install, 'blocked', 'Review the migration.')
    const blocked = await get()
    await report(install, 'current', 'Up to date.')
    const resolved = await get()
    await report(install, 'updated', 'Verified the new build.')
    const updated = await get()
    assert({
      given: 'dismissal, a retry, a blocked update, a successful check and a positive notice',
      should: 'clear the failure only when the update problem is resolved',
      actual: [dismissed.status, retry.status, blocked.status, resolved.status, updated.status],
      expected: [503, 503, 503, 200, 200],
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('Health probes report sync and maintenance state without holding up upgrades', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'sky-health-'))
  const install = installation(path.join(home, 'code'), path.join(home, 'notebook'), home)
  let paused = false
  let unreadable = false
  const slack: SlackIssue = { reason: 'expired', workspace: 'https://atlas.slack.com' }
  const beeper = { title: 'Beeper sync paused', message: 'No chats saved for 3 hours.' }
  const pending = { since: 123, reasons: ['source changed'], files: ['example.ts'] }
  const server = createServer({
    port: 0,
    paths: FIXTURE_PATHS,
    markdownDirs: [FIXTURE_PATHS.people, FIXTURE_PATHS.orgs],
    markdownStoreConfig: { peopleDirs: [FIXTURE_PATHS.people], orgDirs: [FIXTURE_PATHS.orgs] },
    enableFileWatcher: false,
    upgrading: () => paused,
    customRoutes: serviceStatusRoutes({
      install,
      reload: () => ({ pending, holding: holding() }),
      slackIssues: async () => {
        if (unreadable) throw new Error('Private diagnostics')
        return [slack]
      },
      beeperNotice: () => beeper,
    }),
  })
  try {
    await server.start()
    const url = `http://127.0.0.1:${server.port}/health`
    const response = await fetch(url)
    const restart = { since: pending.since, reasons: pending.reasons, holding: holding() }
    const issues = [
      {
        component: 'slack',
        reason: slack.reason,
        message: slackIssueMessage(slack),
        href: '/settings/connections?slackWorkspace=https%3A%2F%2Fatlas.slack.com',
      },
      { component: 'beeper', ...beeper, href: '/settings/connections/beeper' },
    ]
    assert({
      given: 'two stopped syncs and a pending restart',
      should: 'return both issues without caching, listing source files or counting the probe as active work',
      actual: [response.status, response.headers.get('cache-control'), await response.json()],
      expected: [503, 'no-store', { status: 'degraded', issues, restart }],
    })
    const head = await fetch(url, { method: 'HEAD' })
    const post = await fetch(url, { method: 'POST' })
    const external = await fetch(url, { headers: { Origin: 'https://example.com' } })
    assert({
      given: 'a HEAD probe, a write and a cross-origin request',
      should: 'allow only the local probe',
      actual: [head.status, await head.text(), post.status, external.status],
      expected: [503, '', 405, 403],
    })

    unreadable = true
    await report(install, 'checking', 'Checking for updates.')
    await writeFile(path.join(install.state, 'status.json'), '{')
    const broken = await fetch(url)
    assert({
      given: 'unreadable local status records',
      should: 'flag the failed reads without leaking exceptions or losing other issues',
      actual: [broken.status, await broken.json()],
      expected: [
        503,
        {
          status: 'degraded',
          issues: [
            { component: 'update', message: 'Could not read update status.', href: '/settings/about' },
            { component: 'slack', message: 'Could not read Slack sync status.', href: '/settings/connections' },
            issues[1],
          ],
          restart,
        },
      ],
    })
    paused = true
    const maintenance = await fetch(url)
    const body = (await maintenance.json()) as { status: string }
    assert({
      given: 'maintenance during a live upgrade',
      should: 'identify temporary unavailability and tell the caller when to retry',
      actual: [maintenance.status, maintenance.headers.get('retry-after'), body.status],
      expected: [503, '15', 'unavailable'],
    })
  } finally {
    server.stop()
    await rm(home, { recursive: true, force: true })
  }
})
