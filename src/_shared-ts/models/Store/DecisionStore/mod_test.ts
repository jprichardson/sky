import { mkdir, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { writeTextFile } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import DecisionStore from './mod.ts'

const TEST_DIR = '/tmp/decision-store-test'

async function setupTestDir() {
  try {
    await rm(TEST_DIR, { recursive: true })
  } catch {
    // ignore
  }
  await mkdir(TEST_DIR, { recursive: true })
}

async function cleanupTestDir() {
  try {
    await rm(TEST_DIR, { recursive: true })
  } catch {
    // ignore
  }
}

test('DecisionStore.empty: creates empty store', () => {
  const store = DecisionStore.empty()

  assert({
    given: 'empty store',
    should: 'have size 0',
    actual: store.size,
    expected: 0,
  })
})

test('DecisionStore.build: indexes decision by name', async () => {
  await setupTestDir()

  try {
    const decisionDir = path.join(TEST_DIR, '2026/03')
    await mkdir(decisionDir, { recursive: true })

    const contents = [
      '---',
      'name: hire-backend-lead',
      'summary: Hire a backend engineering lead',
      '---',
      '',
      '# Hire Backend Lead',
    ].join('\n')

    const filePath = path.join(decisionDir, 'hire-backend-lead.md')
    await writeTextFile(filePath, contents)

    const store = await DecisionStore.build(TEST_DIR)

    assert({
      given: 'store with one decision',
      should: 'have size 1',
      actual: store.size,
      expected: 1,
    })

    const byName = store.find('hire-backend-lead')
    assert({
      given: 'find by name',
      should: 'return the decision',
      actual: byName?.value.name,
      expected: 'hire-backend-lead',
    })

    const byPath = store.findByPath(filePath)
    assert({
      given: 'find by file path',
      should: 'return the decision',
      actual: byPath?.name,
      expected: 'hire-backend-lead',
    })

    assert({
      given: 'decision without decided date',
      should: 'appear in pending list',
      actual: store.getPending().size,
      expected: 1,
    })

    assert({
      given: 'decision without decided date',
      should: 'not appear in decided list',
      actual: store.getDecided().size,
      expected: 0,
    })
  } finally {
    await cleanupTestDir()
  }
})

test('DecisionStore.build: skips decisions.md index file', async () => {
  await setupTestDir()

  try {
    const contents = '---\ntitle: Decisions\n---\n\n# Decisions'
    await writeTextFile(path.join(TEST_DIR, 'decisions.md'), contents)

    const store = await DecisionStore.build(TEST_DIR)

    assert({
      given: 'only a decisions.md index file',
      should: 'have size 0',
      actual: store.size,
      expected: 0,
    })
  } finally {
    await cleanupTestDir()
  }
})

test('DecisionStore.find: returns undefined for unknown name', () => {
  const store = DecisionStore.empty()

  assert({
    given: 'empty store',
    should: 'return undefined for any name',
    actual: store.find('unknown-decision'),
    expected: undefined,
  })
})

test('DecisionStore.getAll: returns empty collection for empty store', () => {
  const store = DecisionStore.empty()

  assert({
    given: 'empty store',
    should: 'return empty collection',
    actual: store.getAll().isEmpty,
    expected: true,
  })
})

test('DecisionStore.set: adds a decision by path', () => {
  const store = DecisionStore.empty()
  const contents = '---\nname: hire-backend-lead\nsummary: Hire a backend lead\n---\n\n# Hire Backend Lead'

  store.set('/decisions/2026/03/hire-backend-lead.md', contents)

  assert({
    given: 'set with decision contents',
    should: 'increase size to 1',
    actual: store.size,
    expected: 1,
  })

  assert({
    given: 'set with decision contents',
    should: 'find by name',
    actual: store.find('hire-backend-lead')?.value.name,
    expected: 'hire-backend-lead',
  })

  assert({
    given: 'set with decision contents',
    should: 'find by path',
    actual: store.findByPath('/decisions/2026/03/hire-backend-lead.md')?.name,
    expected: 'hire-backend-lead',
  })

  assert({
    given: 'pending decision',
    should: 'appear in pending list',
    actual: store.getPending().size,
    expected: 1,
  })
})

test('DecisionStore.set: upserts and cleans old indexes', () => {
  const store = DecisionStore.empty()
  const filePath = '/decisions/2026/03/hire-backend-lead.md'

  store.set(filePath, '---\nname: hire-backend-lead\n---\n\n# V1')
  store.set(filePath, '---\nname: hire-frontend-lead\n---\n\n# V2')

  assert({
    given: 'upsert with new name',
    should: 'still have size 1',
    actual: store.size,
    expected: 1,
  })

  assert({
    given: 'upsert with new name',
    should: 'find by new name',
    actual: store.find('hire-frontend-lead')?.value.name,
    expected: 'hire-frontend-lead',
  })

  assert({
    given: 'upsert with new name',
    should: 'not find by old name',
    actual: store.find('hire-backend-lead'),
    expected: undefined,
  })
})

test('DecisionStore.delete: removes decision and all indexes', () => {
  const store = DecisionStore.empty()
  const filePath = '/decisions/2026/03/hire-backend-lead.md'

  store.set(filePath, '---\nname: hire-backend-lead\n---\n\n# Decision')
  store.delete(filePath)

  assert({
    given: 'delete after set',
    should: 'have size 0',
    actual: store.size,
    expected: 0,
  })

  assert({
    given: 'delete after set',
    should: 'not find by name',
    actual: store.find('hire-backend-lead'),
    expected: undefined,
  })

  assert({
    given: 'delete after set',
    should: 'not find by path',
    actual: store.findByPath(filePath),
    expected: undefined,
  })
})

test('DecisionStore.getInForce: a decision in force is neither pending nor lost among the decided', () => {
  const store = DecisionStore.empty()
  store.set('/decisions/2026/pending/03/Choose-Vendor.md', '---\nname: Choose-Vendor\n---\n\n# Choose a vendor')
  store.set(
    '/decisions/2026/in-force/01/No-Friday-Releases.md',
    '---\nname: No-Friday-Releases\ndecided: 2026-01-12T09:00:00-06:00[America/Chicago]\ninForce: true\n---\n\n# No releases on Fridays',
  )
  store.set(
    '/decisions/2026/decided/02/Ship-Widget.md',
    '---\nname: Ship-Widget\ndecided: 2026-02-03T09:00:00-06:00[America/Chicago]\n---\n\n# Ship Widget',
  )
  const names = (docs: { getAll(): Array<{ name: string }> }) => docs.getAll().map((d) => d.name)

  assert({
    given: 'one pending, one in force and one done decision',
    should: 'list the in-force one alone, keep it out of pending, and count it among the decided',
    actual: [names(store.getInForce()), names(store.getPending()), names(store.getDecided()).sort()],
    expected: [['No-Friday-Releases'], ['Choose-Vendor'], ['No-Friday-Releases', 'Ship-Widget']],
  })
})
