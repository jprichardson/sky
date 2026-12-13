import { fixture } from '#lib/upgrade/fixtures.ts'
import { defaultPolicy, policy } from '#lib/upgrade/state.ts'
import { notice, report } from '#lib/upgrade/status.ts'
import { assert, test } from '#test'
import { createUpdateRoutes } from './updates.ts'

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
