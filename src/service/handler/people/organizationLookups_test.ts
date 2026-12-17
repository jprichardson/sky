import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { assert, test } from '#test'
import { createOrganizationLookups } from './organizationLookups.ts'

test('Organization lookups can recover when the queue write fails after saving a person', async () => {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'sky-lookup-'))
  try {
    const published: string[] = []
    const lookups = createOrganizationLookups({
      stateDir,
      lock: path.join(stateDir, 'write.lock'),
      needed: () => true,
      draft: async ({ name }) => ({ name, sector: 'research', subcategory: 'labs', kind: 'company' }),
      publish: async ({ name }) => {
        published.push(name)
      },
    })
    const current = [{ name: 'Atlas' }]
    const plan = await lookups.plan({ current, past: [] }, '2026-02-12')
    // Block just the atomic queue replacement between planning and committing the person's affiliations.
    const file = path.join(stateDir, 'organization-lookups.json')
    await mkdir(file)
    await plan.commit?.()
    const [failure] = await lookups.status(current)
    await rename(file, path.join(stateDir, 'moved'))
    await lookups.retry('Atlas')
    for (let i = 0; i < 100 && (await lookups.pending()).length; i++) await delay(10)
    assert({
      given: 'the person was saved but the queue file could not be written',
      should: 'report the problem on the profile and allow a retry without another profile save',
      actual: [failure?.name, Boolean(failure?.error), published, await lookups.status(current)],
      expected: ['Atlas', true, ['Atlas'], []],
    })
  } finally {
    await rm(stateDir, { recursive: true, force: true })
  }
})
