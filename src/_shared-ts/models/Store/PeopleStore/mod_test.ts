import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { handleKey, recordHandleKeys } from './handles.ts'
import PeopleStore from './mod.ts'

// PeopleStore.build() requires file system access, so we test with empty dirs
// and verify the store structure works correctly

test('PeopleStore.build - empty directories returns empty store', async () => {
  const store = await PeopleStore.build([])

  assert({
    given: 'empty directories',
    should: 'return store with size 0',
    actual: store.size,
    expected: 0,
  })

  assert({
    given: 'empty directories',
    should: 'return store with no names',
    actual: store.names.length,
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

test('PeopleStore.find - returns undefined for unknown name', async () => {
  const store = await PeopleStore.build([])

  assert({
    given: 'empty store',
    should: 'return undefined for any name',
    actual: store.find('Unknown Person'),
    expected: undefined,
  })
})

test('PeopleStore.findByPath - returns undefined for unknown path', async () => {
  const store = await PeopleStore.build([])

  assert({
    given: 'empty store',
    should: 'return undefined for any path',
    actual: store.findByPath('/some/path.md'),
    expected: undefined,
  })
})

test('PeopleStore.getAll - returns empty collection for empty store', async () => {
  const store = await PeopleStore.build([])

  assert({
    given: 'empty store',
    should: 'return empty collection',
    actual: store.getAll().isEmpty,
    expected: true,
  })
})

test('PeopleStore.set: adds a person by path', async () => {
  const store = await PeopleStore.build([])
  const contents = '---\nname: Jane Doe\n---\n\n# Jane Doe'

  store.set('/people/jane-doe.md', contents)

  assert({
    given: 'set with person contents',
    should: 'increase size to 1',
    actual: store.size,
    expected: 1,
  })

  assert({
    given: 'set with person contents',
    should: 'find by name',
    actual: store.find('Jane Doe')?.value.name,
    expected: 'Jane Doe',
  })

  assert({
    given: 'set with person contents',
    should: 'find by path',
    actual: store.findByPath('/people/jane-doe.md')?.name,
    expected: 'Jane Doe',
  })
})

test('PeopleStore.set: indexes multiple names', async () => {
  const store = await PeopleStore.build([])
  const contents = '---\nname:\n  - Jane Doe\n  - JD\nalt: Janey\n---\n\n# Jane'

  store.set('/people/jane.md', contents)

  assert({
    given: 'person with multiple names + alt',
    should: 'find by first name',
    actual: store.find('Jane Doe')?.value.name,
    expected: 'Jane Doe',
  })

  assert({
    given: 'person with multiple names + alt',
    should: 'find by second name',
    actual: store.find('JD')?.value.name,
    expected: 'Jane Doe',
  })

  assert({
    given: 'person with multiple names + alt',
    should: 'find by alt name',
    actual: store.find('Janey')?.value.name,
    expected: 'Jane Doe',
  })
})

test('PeopleStore.set: upserts and cleans old name indexes', async () => {
  const store = await PeopleStore.build([])

  store.set('/people/jane.md', '---\nname: Jane Doe\n---\n\n# Jane')
  store.set('/people/jane.md', '---\nname: Jane Smith\n---\n\n# Jane')

  assert({
    given: 'upsert with new name',
    should: 'still have size 1',
    actual: store.size,
    expected: 1,
  })

  assert({
    given: 'upsert with new name',
    should: 'find by new name',
    actual: store.find('Jane Smith')?.value.name,
    expected: 'Jane Smith',
  })

  assert({
    given: 'upsert with new name',
    should: 'not find by old name',
    actual: store.find('Jane Doe'),
    expected: undefined,
  })
})

test('PeopleStore.delete: removes person and all name indexes', async () => {
  const store = await PeopleStore.build([])

  store.set('/people/jane.md', '---\nname:\n  - Jane Doe\n  - JD\n---\n\n# Jane')
  store.delete('/people/jane.md')

  assert({
    given: 'delete after set',
    should: 'have size 0',
    actual: store.size,
    expected: 0,
  })

  assert({
    given: 'delete after set',
    should: 'not find by name',
    actual: store.find('Jane Doe'),
    expected: undefined,
  })

  assert({
    given: 'delete after set',
    should: 'not find by second name',
    actual: store.find('JD'),
    expected: undefined,
  })

  assert({
    given: 'delete after set',
    should: 'not find by path',
    actual: store.findByPath('/people/jane.md'),
    expected: undefined,
  })
})

test('people handles - a record’s numbers and addresses become keys, in every shape the fields take', () => {
  assert({
    given: 'phone as a value, a list, and personal/business lines; email as the same; and junk',
    should:
      'key each number by its digits without the North American code, each address lower-cased, and skip the rest',
    actual: [
      recordHandleKeys(undefined, '+1 (555) 010-2277'),
      recordHandleKeys(undefined, ['555-010-2277', '+44 20 7946 0958']),
      recordHandleKeys(
        { personal: 'Jane@Example.com', business: ['j.doe@atlas.example', 'not an address'] },
        {
          personal: ['555 010 2277', '5550102278'],
          business: '+1 555-010-2279',
        },
      ),
      recordHandleKeys('a@b.co, c@d.co', '12345'),
      handleKey(' +1 555 010 2277 '),
      handleKey('Jane@Example.com'),
    ],
    expected: [
      ['5550102277'],
      ['5550102277', '442079460958'],
      ['jane@example.com', 'j.doe@atlas.example', '5550102277', '5550102278', '5550102279'],
      ['a@b.co', 'c@d.co'],
      '5550102277',
      'jane@example.com',
    ],
  })
})

test('people handles - the store finds a person by a number or address their record carries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-handles-'))
  try {
    const people = path.join(root, 'people')
    await mkdir(people, { recursive: true })
    await writeFile(
      path.join(people, 'Jane-Doe.md'),
      [
        '---',
        'name: Jane Doe',
        'email:',
        '  personal: jane@example.com',
        'phone:',
        '  - +1 (555) 010-2277',
        '  - 555-010-2278',
        '---',
        '',
        '# Jane Doe',
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(people, 'Sam-Lee.md'),
      ['---', 'name: Sam Lee', 'phone: 555 010 3000', '---', '', '# Sam Lee', ''].join('\n'),
    )
    const store = await PeopleStore.build([people])
    assert({
      given: 'two records, one with an address and two numbers, one with a single number',
      should: 'find each by any handle however written, and nobody by a stranger’s number',
      actual: [
        store.findByHandle('+15550102277')?.value.names[0],
        store.findByHandle('(555) 010-2278')?.value.names[0],
        store.findByHandle('JANE@example.com')?.value.names[0],
        store.findByHandle('+1 555 010 3000')?.value.names[0],
        store.findByHandle('+15550109999'),
      ],
      expected: ['Jane Doe', 'Jane Doe', 'Jane Doe', 'Sam Lee', undefined],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
