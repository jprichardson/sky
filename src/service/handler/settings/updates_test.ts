import * as path from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { advance, fixture } from '#lib/upgrade/fixtures.ts'
import { defaultPolicy, policy, recordCheckpoint } from '#lib/upgrade/state.ts'
import { notice, report } from '#lib/upgrade/status.ts'
import { assert, test } from '#test'
import { createUpdateRoutes, type UpdateSettings } from './updates.ts'

test('About status follows the checkout independent of notebook verification and older notices', async () => {
  await fixture(async ({ install, base }) => {
    const app = createUpdateRoutes(install, false)
    const read = async (): Promise<UpdateSettings> => (await app.request('/')).json()
    await recordCheckpoint(install, base)
    await report(install, 'blocked', 'Review the plan.')
    const before = await read()
    const next = await advance(install.code, { 'version.txt': '2' }, 'New version', base)
    await report(install, 'verifying', 'Verifying the new version.', next)
    const after = await read()
    assert({
      given: 'a local change of HEAD during verification with an undismissed notice',
      should: 'return the installed revision, previous checkpoint, current event and original notice',
      actual: [before.buildHead, after.buildHead, after.checkpoint, after.event?.phase, after.notice?.id],
      expected: [base, next, base, 'verifying', before.notice?.id],
    })
  })
})

test('About Sky scopes permissions to this installation and rejects competing settings changes', async () => {
  await fixture(async ({ install }) => {
    const write = (headless: boolean, body: unknown) =>
      createUpdateRoutes(install, headless).request('/', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    const enabled = { automatic: true, migrate: false, previous: defaultPolicy }
    const missing = await write(true, { automatic: true, migrate: true })
    const invalid = await write(true, { ...enabled, migrate: 'true' })
    const first = await Promise.all([write(true, enabled), write(true, enabled)])
    const active = await policy(install)
    const stale = await write(true, { ...enabled, migrate: true })
    assert({
      given: 'an uninitialized headless installation and simultaneous requests based on the same old settings',
      should: 'require explicit permissions and allow only one change without silently authorizing edits',
      actual: [
        missing.status,
        invalid.status,
        first.map((r) => r.status).sort(),
        active,
        stale.status,
        await policy(install),
      ],
      expected: [
        409,
        400,
        [200, 409],
        { mode: 'autonomous', migrate: false },
        409,
        { mode: 'autonomous', migrate: false },
      ],
    })
    await write(true, { automatic: false, migrate: true, previous: active })
    const disabled = await policy(install)
    await write(false, enabled)
    assert({
      given: 'updates are disabled and then enabled on a personal host',
      should: 'reset file permission and select the overnight clock',
      actual: [disabled, await policy(install)],
      expected: [defaultPolicy, { mode: 'personal', migrate: false }],
    })
  })
})

test('Dismissing an old notice from a phone cannot hide a newer update result', async () => {
  await fixture(async ({ install }) => {
    const app = createUpdateRoutes(install, false)
    await report(install, 'blocked', 'Unfinished work.')
    const old = await notice(install)
    await report(install, 'updated', 'The build was verified.')
    const current = await notice(install)
    await app.request('/dismiss/' + old!.id, { method: 'POST' })
    const kept = await notice(install)
    await app.request('/dismiss/' + current!.id, { method: 'POST' })
    const result = await app.request('/')
    const missing = await app.request('/plan/' + 'a'.repeat(64))
    assert({
      given: 'a stale dismissal, a current dismissal and a missing plan',
      should: 'only clear the intended notice, keep local history and refuse a missing plan',
      actual: [
        kept?.id,
        await notice(install),
        (await result.json()).recent.length,
        result.headers.get('Cache-Control'),
        missing.status,
      ],
      expected: [current?.id, null, 2, 'no-store', 404],
    })
  })
})

test('Update settings forward CI gate metadata and strip untrusted run URLs', async () => {
  await fixture(async ({ install }) => {
    const app = createUpdateRoutes(install, true)
    const runUrl = 'https://github.com/skywrite/sky/actions/runs/123456789'
    await report(install, 'updated', 'The build and notebook were verified.', 'a'.repeat(40), undefined, {
      gate: 'autonomous-ready',
      runUrl,
    })
    const initial: UpdateSettings = await (await app.request('/')).json()
    assert({
      given: 'an update event recorded with a CI gate and canonical GitHub Actions run URL',
      should: 'expose gate and runUrl on event, notice and recent history',
      actual: [
        initial.event?.gate,
        initial.event?.runUrl,
        initial.notice?.gate,
        initial.notice?.runUrl,
        initial.recent[0]?.gate,
        initial.recent[0]?.runUrl,
      ],
      expected: ['autonomous-ready', runUrl, 'autonomous-ready', runUrl, 'autonomous-ready', runUrl],
    })

    const tampered = {
      id: 'tampered-1',
      at: initial.event!.at,
      phase: 'failed',
      message: 'CI failed.',
      gate: 'bogus-gate',
      runUrl: 'https://example.com/skywrite/sky/actions/runs/123456789',
    }
    await writeJson(path.join(install.state, 'status.json'), tampered)
    await writeJson(path.join(install.state, 'notice.json'), tampered)
    await writeJson(path.join(install.state, 'history.json'), [tampered])
    const sanitized: UpdateSettings = await (await app.request('/')).json()
    assert({
      given: 'stored update events with an unknown gate and non-GitHub run URL',
      should: 'omit both invalid fields from the Settings API response',
      actual: [
        sanitized.event?.gate,
        sanitized.event?.runUrl,
        sanitized.notice?.gate,
        sanitized.notice?.runUrl,
        sanitized.recent[0]?.gate,
        sanitized.recent[0]?.runUrl,
      ],
      expected: [undefined, undefined, undefined, undefined, undefined, undefined],
    })
  })
})
