import { assert, test } from '#test'
import DocumentStore from './mod.ts'

// DocumentStore.build() requires file system access, so we test with empty dirs
// and verify the store structure works correctly

test('DocumentStore.build - empty directories returns empty store', async () => {
  const store = await DocumentStore.build([])

  assert({
    given: 'empty directories',
    should: 'return store with size 0',
    actual: store.size,
    expected: 0,
  })

  assert({
    given: 'empty directories',
    should: 'return store with no paths',
    actual: store.paths.length,
    expected: 0,
  })

  assert({
    given: 'empty directories',
    should: 'return store with no errors',
    actual: store.errors.length,
    expected: 0,
  })

  assert({
    given: 'empty directories',
    should: 'return store with no warnings',
    actual: store.warnings.length,
    expected: 0,
  })
})

test('DocumentStore.findByPath - returns undefined for unknown path', async () => {
  const store = await DocumentStore.build([])

  assert({
    given: 'empty store',
    should: 'return undefined for any path',
    actual: store.findByPath('/some/path.md'),
    expected: undefined,
  })
})

test('DocumentStore.getAll - returns empty collection for empty store', async () => {
  const store = await DocumentStore.build([])

  assert({
    given: 'empty store',
    should: 'return empty collection',
    actual: store.getAll().isEmpty,
    expected: true,
  })
})

test('DocumentStore.resolveRef - returns undefined for empty store', async () => {
  const store = await DocumentStore.build([])

  assert({
    given: 'empty store with YYYY-MM-DD ref',
    should: 'return undefined',
    actual: store.resolveRef('2025-01-15/meeting', {}),
    expected: undefined,
  })

  assert({
    given: 'empty store with MM-DD ref',
    should: 'return undefined',
    actual: store.resolveRef('01-15/meeting', { year: 2025 }),
    expected: undefined,
  })

  assert({
    given: 'empty store with DD ref',
    should: 'return undefined',
    actual: store.resolveRef('15/meeting', { year: 2025, month: 1 }),
    expected: undefined,
  })
})

test('DocumentStore.resolveRef - returns undefined when context missing', async () => {
  const store = await DocumentStore.build([])

  assert({
    given: 'MM-DD ref without year context',
    should: 'return undefined',
    actual: store.resolveRef('01-15/meeting', {}),
    expected: undefined,
  })

  assert({
    given: 'DD ref without year context',
    should: 'return undefined',
    actual: store.resolveRef('15/meeting', { month: 1 }),
    expected: undefined,
  })

  assert({
    given: 'DD ref without month context',
    should: 'return undefined',
    actual: store.resolveRef('15/meeting', { year: 2025 }),
    expected: undefined,
  })
})

test('DocumentStore.resolveRef - returns undefined for invalid refs', async () => {
  const store = await DocumentStore.build([])

  assert({
    given: 'invalid ref (no subpath)',
    should: 'return undefined',
    actual: store.resolveRef('2025-01-15', {}),
    expected: undefined,
  })

  assert({
    given: 'invalid ref (just text)',
    should: 'return undefined',
    actual: store.resolveRef('some random text', {}),
    expected: undefined,
  })

  assert({
    given: 'invalid ref (month out of range)',
    should: 'return undefined',
    actual: store.resolveRef('13-15/meeting', { year: 2025 }),
    expected: undefined,
  })

  assert({
    given: 'invalid ref (day out of range)',
    should: 'return undefined',
    actual: store.resolveRef('01-32/meeting', { year: 2025 }),
    expected: undefined,
  })
})

test('DocumentStore.set: adds a document by path', async () => {
  const store = await DocumentStore.build([])
  const contents = '---\ntitle: Hello\n---\n\n# Hello World'

  store.set('/docs/hello.md', contents)

  assert({
    given: 'set with path and contents',
    should: 'increase size to 1',
    actual: store.size,
    expected: 1,
  })

  const doc = store.findByPath('/docs/hello.md')
  assert({
    given: 'set with path and contents',
    should: 'find by path',
    actual: doc?.yaml['title'],
    expected: 'Hello',
  })
})

test('DocumentStore.set: upserts existing document', async () => {
  const store = await DocumentStore.build([])

  store.set('/docs/hello.md', '---\ntitle: V1\n---\n\n# V1')
  store.set('/docs/hello.md', '---\ntitle: V2\n---\n\n# V2')

  assert({
    given: 'set same path twice',
    should: 'still have size 1',
    actual: store.size,
    expected: 1,
  })

  assert({
    given: 'set same path twice',
    should: 'return updated document',
    actual: store.findByPath('/docs/hello.md')?.yaml['title'],
    expected: 'V2',
  })
})

test('DocumentStore.delete: removes a document', async () => {
  const store = await DocumentStore.build([])

  store.set('/docs/hello.md', '---\ntitle: Hello\n---\n\n# Hello')
  store.delete('/docs/hello.md')

  assert({
    given: 'delete after set',
    should: 'have size 0',
    actual: store.size,
    expected: 0,
  })

  assert({
    given: 'delete after set',
    should: 'return undefined for findByPath',
    actual: store.findByPath('/docs/hello.md'),
    expected: undefined,
  })
})

test('DocumentStore.delete: no-op for unknown path', async () => {
  const store = await DocumentStore.build([])

  store.delete('/docs/nonexistent.md')

  assert({
    given: 'delete unknown path',
    should: 'still have size 0',
    actual: store.size,
    expected: 0,
  })
})
