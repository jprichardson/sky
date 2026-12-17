import { assert, test } from '#test'
import { blankProfile, type ProfileSummary } from '../../../service/handler/people/types.ts'
import { assignOrganization, contactReview, organizationSuggestions } from './organizations.ts'

const org = (name: string, fields: Partial<ProfileSummary> = {}): ProfileSummary => ({
  ...blankProfile('org'),
  name,
  id: `orgs/${name}.md`,
  slug: name.toLowerCase(),
  score: 0,
  locationLabel: '',
  locationRef: '',
  ...fields,
})

test('A job change affects only the selected affiliation and keeps other history intact', () => {
  const board = { name: 'Example Council' }
  const employer = { name: 'Atlas', linkedin: 'https://www.linkedin.com/company/atlas-example/' }
  const former = { name: 'Cedar', id: 'orgs/Cedar.md', slug: 'cedar' }
  const older = { name: 'Maple' }
  const original = { current: [employer, board], past: [older, former] }
  const changed = assignOrganization(
    original,
    { status: 'current', replacing: employer },
    { id: former.id, name: former.name },
  )
  assert({
    given: 'a return to a previous employer alongside a board seat',
    should: 'move the old employer to the front of history, keep the board seat and preserve the original for undo',
    actual: [changed, original],
    expected: [
      { current: [former, board], past: [employer, older] },
      { current: [employer, board], past: [older, former] },
    ],
  })
  const left = assignOrganization(changed, { status: 'past' }, former)
  const returned = assignOrganization(left, { status: 'current' }, former)
  assert({
    given: 'move to past and make current with no replacement',
    should: 'keep each organization once and preserve the chosen record',
    actual: [left, returned],
    expected: [
      { current: [board], past: [former, employer, older] },
      { current: [board, former], past: [employer, older] },
    ],
  })
})

test('Organization search ranks aliases, respects existing and pending choices, and limits results', () => {
  const atlas = org('Atlas Law', { aliases: ['Atlas, Inc.'], sites: ['https://www.atlas.example/team'] })
  const pending = { name: 'Maple Foundation' }
  const lists = { current: [pending], past: [{ id: atlas.id, name: atlas.name }] }
  const orgs = [...Array.from({ length: 8 }, (_, i) => org(`Atlas Group ${i}`, { score: i })), atlas]
  const search = (q: string) => organizationSuggestions(q, orgs, lists)
  const broad = search('atlas')
  const alias = search('ATLAS INC')
  const unsaved = search('maple foundation')
  assert({
    given: 'a blank search, a broad prefix, an exact alias and a previously typed name',
    should: 'show five best matches, distinguish moves and offer creation only for new names',
    actual: [
      search('   '),
      broad.results.length,
      broad.results[0].choice.name,
      alias.results[0].site,
      alias.results[0].status,
      alias.create,
      unsaved.results[0].status,
      unsaved.create,
      search(' New Studio ').create,
    ],
    expected: [
      { results: [], create: '' },
      5,
      'Atlas Group 7',
      'atlas.example',
      'past',
      '',
      'current',
      '',
      'New Studio',
    ],
  })
})

test('Review work and personal contact details without treating shared websites as employers', () => {
  const atlas = org('Atlas', {
    sites: ['https://www.linkedin.com/company/atlas-example/', 'https://www.atlas.example/'],
  })
  const original = [{ name: 'Atlas' }]
  const draft = {
    ...blankProfile('person'),
    past: original,
    emailPersonal: ['jane@mail.atlas.example'],
    emailBusiness: ['jane@otheratlas.example'],
    sites: ['https://linkedin.com/in/jane-doe-example/', 'https://atlas.example/jane'],
  }
  const review = contactReview(original, draft, [atlas])
  assert({
    given: 'an old employer, a subdomain, an unrelated suffix match and a shared social network',
    should: 'flag the previous employer’s website and personal email only when the affiliation moves to past',
    actual: [
      review?.personalEmail,
      review?.business,
      review?.website,
      contactReview(original, { ...draft, current: original }, [atlas]),
      contactReview(original, { ...draft, emailPersonal: [], sites: [draft.sites[0]] }, [atlas]),
      contactReview(
        original,
        { ...draft, emailPersonal: ['jane@atlaslaw.example'], sites: ['https://www.atlaslaw.example/jane'] },
        [],
      )?.personalEmail,
    ],
    expected: [true, false, true, null, null, true],
  })
})
