import ImmutableSet from '#shared/models/ImmutableSet/mod.ts'
import { assert, test } from '#test'
import Person from './mod.ts'

// Test fixtures for current org getter
const orgCurrentFixtures = [
  {
    description: 'returns org from simple org field',
    yaml: { name: 'John', org: 'Acme Corp' },
    expected: 'Acme Corp',
  },
  {
    description: 'returns current from orgs.current field',
    yaml: { name: 'John', orgs: { current: 'Acme Corp' } },
    expected: 'Acme Corp',
  },
  {
    description: 'simple org takes precedence over orgs.current',
    yaml: { name: 'John', org: 'New Company', orgs: { current: 'Old Company' } },
    expected: 'New Company',
  },
  {
    description: 'returns undefined when no org',
    yaml: { name: 'John' },
    expected: undefined,
  },
  {
    description: 'returns undefined for empty string org',
    yaml: { name: 'John', org: '' },
    expected: undefined,
  },
  {
    description: 'returns undefined for whitespace-only org',
    yaml: { name: 'John', org: '   ' },
    expected: undefined,
  },
  {
    description: 'returns undefined for empty orgs.current',
    yaml: { name: 'John', orgs: { current: '' } },
    expected: undefined,
  },
  {
    description: 'falls back to orgs.current when org is empty',
    yaml: { name: 'John', org: '', orgs: { current: 'Fallback Corp' } },
    expected: 'Fallback Corp',
  },
]

orgCurrentFixtures.forEach((fixture) => {
  test(`Person.org - ${fixture.description}`, () => {
    const person = new Person(fixture.yaml)

    assert({
      given: fixture.description,
      should: fixture.expected ? `return "${fixture.expected}"` : 'return undefined',
      actual: person.org,
      expected: fixture.expected,
    })
  })
})

// Test fixtures for orgs.current array getter
const orgsCurrentFixtures = [
  {
    description: 'returns array from orgs.current array',
    yaml: { name: 'John', orgs: { current: ['Company A', 'Company B'] } },
    expected: ['Company A', 'Company B'],
  },
  {
    description: 'handles single string current org',
    yaml: { name: 'John', orgs: { current: 'Acme Corp' } },
    expected: ['Acme Corp'],
  },
  {
    description: 'returns empty array when no current orgs',
    yaml: { name: 'John', orgs: { past: ['Old Corp'] } },
    expected: [],
  },
  {
    description: 'filters out empty strings',
    yaml: { name: 'John', orgs: { current: ['Company A', '', 'Company B', '   '] } },
    expected: ['Company A', 'Company B'],
  },
  {
    description: 'returns empty array when orgs is not an object',
    yaml: { name: 'John', orgs: 'invalid' },
    expected: [],
  },
]

orgsCurrentFixtures.forEach((fixture) => {
  test(`Person.orgs.current - ${fixture.description}`, () => {
    const person = new Person(fixture.yaml)

    assert({
      given: fixture.description,
      should: `return ${JSON.stringify(fixture.expected)}`,
      actual: person.orgs.current,
      expected: fixture.expected,
    })
  })
})

// Test fixtures for past orgs getter
const orgsPastFixtures = [
  {
    description: 'returns array from orgs.past',
    yaml: { name: 'John', orgs: { past: ['Company A', 'Company B'] } },
    expected: ['Company A', 'Company B'],
  },
  {
    description: 'handles single string past org',
    yaml: { name: 'John', orgs: { past: 'Former Company' } },
    expected: ['Former Company'],
  },
  {
    description: 'returns empty array when no past orgs',
    yaml: { name: 'John', org: 'Current Corp' },
    expected: [],
  },
  {
    description: 'returns empty array when orgs has no past field',
    yaml: { name: 'John', orgs: { current: 'Current Corp' } },
    expected: [],
  },
  {
    description: 'filters out empty strings',
    yaml: { name: 'John', orgs: { past: ['Company A', '', 'Company B', '   '] } },
    expected: ['Company A', 'Company B'],
  },
  {
    description: 'returns empty array when orgs is not an object',
    yaml: { name: 'John', orgs: 'invalid' },
    expected: [],
  },
  {
    description: 'returns empty array when orgs is an array',
    yaml: { name: 'John', orgs: ['Company A', 'Company B'] },
    expected: [],
  },
  {
    description: 'returns empty array for empty past array',
    yaml: { name: 'John', orgs: { past: [] } },
    expected: [],
  },
  {
    description: 'returns empty array for empty string past',
    yaml: { name: 'John', orgs: { past: '' } },
    expected: [],
  },
  {
    description: 'filters non-string values from past array',
    yaml: { name: 'John', orgs: { past: ['Company A', 123, null, 'Company B'] } },
    expected: ['Company A', 'Company B'],
  },
]

orgsPastFixtures.forEach((fixture) => {
  test(`Person.orgs.past - ${fixture.description}`, () => {
    const person = new Person(fixture.yaml)

    assert({
      given: fixture.description,
      should: `return ${JSON.stringify(fixture.expected)}`,
      actual: person.orgs.past,
      expected: fixture.expected,
    })
  })
})

// Test fixtures for combined current + past scenarios
const combinedOrgFixtures = [
  {
    description: 'hybrid format with org and orgs.past',
    yaml: { name: 'John', org: 'Current Corp', orgs: { past: ['Old Corp', 'Ancient Inc'] } },
    expectedCurrent: 'Current Corp',
    expectedPast: ['Old Corp', 'Ancient Inc'],
  },
  {
    description: 'fully structured orgs format',
    yaml: { name: 'John', orgs: { current: 'Current Corp', past: ['Old Corp', 'Ancient Inc'] } },
    expectedCurrent: 'Current Corp',
    expectedPast: ['Old Corp', 'Ancient Inc'],
  },
  {
    description: 'only past orgs, no current',
    yaml: { name: 'John', orgs: { past: ['Old Corp'] } },
    expectedCurrent: undefined,
    expectedPast: ['Old Corp'],
  },
  {
    description: 'only current org via orgs.current',
    yaml: { name: 'John', orgs: { current: 'Current Corp' } },
    expectedCurrent: 'Current Corp',
    expectedPast: [],
  },
]

combinedOrgFixtures.forEach((fixture) => {
  test(`Person orgs combined - ${fixture.description}`, () => {
    const person = new Person(fixture.yaml)

    assert({
      given: `${fixture.description} (current)`,
      should: fixture.expectedCurrent ? `return "${fixture.expectedCurrent}"` : 'return undefined',
      actual: person.org,
      expected: fixture.expectedCurrent,
    })

    assert({
      given: `${fixture.description} (past)`,
      should: `return ${JSON.stringify(fixture.expectedPast)}`,
      actual: person.orgs.past,
      expected: fixture.expectedPast,
    })
  })
})

// Test fixtures for sites getter
const sitesGetterFixtures = [
  {
    description: 'empty by default',
    yaml: { name: 'John Doe' },
    expectedSize: 0,
    expectedContains: [],
  },
  {
    description: 'parses array from YAML',
    yaml: {
      name: 'John Doe',
      sites: ['https://example.com', 'https://twitter.com/johndoe'],
    },
    expectedSize: 2,
    expectedContains: ['https://example.com', 'https://twitter.com/johndoe'],
  },
  {
    description: 'parses semicolon-separated string',
    yaml: {
      name: 'John Doe',
      sites: 'https://example.com; https://github.com/johndoe',
    },
    expectedSize: 2,
    expectedContains: ['https://example.com', 'https://github.com/johndoe'],
  },
  {
    description: 'handles undefined sites',
    yaml: {
      name: 'Jane Doe',
      sites: undefined,
    },
    expectedSize: 0,
    expectedContains: [],
  },
  {
    description: 'handles null sites',
    yaml: {
      name: 'Jane Doe',
      sites: null,
    },
    expectedSize: 0,
    expectedContains: [],
  },
]

sitesGetterFixtures.forEach((fixture) => {
  test(`Person.sites - ${fixture.description}`, () => {
    const person = Person.create(fixture.yaml)

    assert({
      given: fixture.description,
      should: `have ${fixture.expectedSize} site(s)`,
      actual: person.sites.size,
      expected: fixture.expectedSize,
    })

    fixture.expectedContains.forEach((site) => {
      assert({
        given: fixture.description,
        should: `contain ${site}`,
        actual: person.sites.has(site),
        expected: true,
      })
    })
  })
})

// Test fixtures for setSites
const setSitesFixtures = [
  {
    description: 'sets sites from ImmutableSet',
    initialYaml: { name: 'John Doe' },
    sitesToSet: ['https://example.com', 'https://linkedin.com/in/johndoe'],
    expectedSize: 2,
    expectedContains: ['https://example.com'],
  },
  {
    description: 'removes sites when empty',
    initialYaml: { name: 'John Doe', sites: ['https://example.com'] },
    sitesToSet: [],
    expectedSize: 0,
    yamlShouldBeUndefined: true,
  },
  {
    description: 'replaces existing sites',
    initialYaml: { name: 'John Doe', sites: ['https://old.com'] },
    sitesToSet: ['https://new.com', 'https://updated.com'],
    expectedSize: 2,
    expectedContains: ['https://new.com', 'https://updated.com'],
  },
]

setSitesFixtures.forEach((fixture) => {
  test(`Person.setSites - ${fixture.description}`, () => {
    const person = Person.create(fixture.initialYaml)
    const sites = ImmutableSet._fromArray(ImmutableSet<string>, fixture.sitesToSet)
    const updated = person.setSites(sites)

    assert({
      given: fixture.description,
      should: `have ${fixture.expectedSize} site(s)`,
      actual: updated.sites.size,
      expected: fixture.expectedSize,
    })

    if (fixture.yamlShouldBeUndefined) {
      assert({
        given: fixture.description,
        should: 'have no sites field in YAML',
        actual: updated.yaml['sites'],
        expected: undefined,
      })
    }

    if (fixture.expectedContains) {
      fixture.expectedContains.forEach((site) => {
        assert({
          given: fixture.description,
          should: `contain ${site}`,
          actual: updated.sites.has(site),
          expected: true,
        })
      })
    }
  })
})

// Test fixtures for addSite
const addSiteFixtures = [
  {
    description: 'adds single site string',
    initialYaml: { name: 'John Doe' },
    siteToAdd: 'https://example.com',
    isString: true,
    expectedSize: 1,
    expectedContains: ['https://example.com'],
  },
  {
    description: 'adds semicolon-separated sites',
    initialYaml: { name: 'John Doe' },
    siteToAdd: 'https://example.com; https://github.com/johndoe',
    isString: true,
    expectedSize: 2,
    expectedContains: ['https://example.com', 'https://github.com/johndoe'],
  },
  {
    description: 'adds ImmutableSet of sites',
    initialYaml: { name: 'John Doe', sites: ['https://example.com'] },
    siteToAdd: ['https://twitter.com/johndoe', 'https://linkedin.com/in/johndoe'],
    isString: false,
    expectedSize: 3,
    expectedContains: ['https://example.com', 'https://twitter.com/johndoe'],
  },
  {
    description: 'deduplicates sites',
    initialYaml: { name: 'John Doe', sites: ['https://example.com'] },
    siteToAdd: 'https://example.com',
    isString: true,
    expectedSize: 1,
    expectedContains: ['https://example.com'],
  },
  {
    description: 'adds to empty sites',
    initialYaml: { name: 'John Doe' },
    siteToAdd: 'https://first.com; https://second.com',
    isString: true,
    expectedSize: 2,
    expectedContains: ['https://first.com', 'https://second.com'],
  },
]

addSiteFixtures.forEach((fixture) => {
  test(`Person.addSite - ${fixture.description}`, () => {
    const person = Person.create(fixture.initialYaml)

    let updated: Person
    if (fixture.isString) {
      updated = person.addSite(fixture.siteToAdd as string)
    } else {
      const sites = ImmutableSet._fromArray(ImmutableSet<string>, fixture.siteToAdd as string[])
      updated = person.addSite(sites)
    }

    assert({
      given: fixture.description,
      should: `have ${fixture.expectedSize} site(s)`,
      actual: updated.sites.size,
      expected: fixture.expectedSize,
    })

    fixture.expectedContains.forEach((site) => {
      assert({
        given: fixture.description,
        should: `contain ${site}`,
        actual: updated.sites.has(site),
        expected: true,
      })
    })
  })
})

// Test fixtures for edge cases
const edgeCaseFixtures = [
  {
    description: 'round trip through markdown',
    yaml: {
      name: 'John Doe',
      sites: ['https://example.com', 'https://twitter.com/johndoe'],
    },
    testRoundTrip: true,
    expectedSize: 2,
    expectedContains: ['https://example.com', 'https://twitter.com/johndoe'],
  },
  {
    description: 'immutability',
    yaml: {
      name: 'John Doe',
      sites: ['https://example.com'],
    },
    testImmutability: true,
    siteToAdd: 'https://twitter.com/johndoe',
    originalSize: 1,
    updatedSize: 2,
  },
]

edgeCaseFixtures.forEach((fixture) => {
  test(`Person sites - ${fixture.description}`, () => {
    if (fixture.testRoundTrip) {
      const person = Person.create(fixture.yaml)
      const markdown = person.toMarkdown()
      const loaded = Person.fromMarkdown(markdown)

      assert({
        given: fixture.description,
        should: `preserve ${fixture.expectedSize} site(s)`,
        actual: loaded.sites.size,
        expected: fixture.expectedSize,
      })

      fixture.expectedContains?.forEach((site) => {
        assert({
          given: fixture.description,
          should: `preserve ${site}`,
          actual: loaded.sites.has(site),
          expected: true,
        })
      })
    }

    if (fixture.testImmutability) {
      const person = Person.create(fixture.yaml)
      const updated = person.addSite(fixture.siteToAdd!)

      assert({
        given: 'original person after addSite',
        should: `still have ${fixture.originalSize} site(s)`,
        actual: person.sites.size,
        expected: fixture.originalSize,
      })

      assert({
        given: 'updated person after addSite',
        should: `have ${fixture.updatedSize} site(s)`,
        actual: updated.sites.size,
        expected: fixture.updatedSize,
      })
    }
  })
})
