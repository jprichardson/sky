import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { Store } from '../store.ts'
import { createContactLookup, createScoreLookup } from './contacts.ts'
import { isFamily } from './familiarity.ts'
import { INTERACTION_WEIGHTS, RECENCY_MULTIPLIERS, ScoringStore } from './mod.ts'

const referenceDate = new PlainDate('2026-02-01')

test('ScoringStore - recency tiers, compounding, sorting, and clear across people, orgs, and tags', () => {
  const scoring = new ScoringStore()

  // Recency boundaries (week, month, quarter, year, older, and >2yr halving per year)
  const recency = [0, 7, 8, 30, 31, 90, 91, 365, 366, 730, 731, 1096].map((daysAgo) =>
    scoring.calculateRecencyMultiplier(referenceDate.addDays(-daysAgo).ymd, referenceDate),
  )
  assert({
    given: 'interaction ages spanning every recency tier including multi-year decay',
    should: 'return exact tier multipliers and halve each year past two years',
    actual: recency,
    expected: [
      RECENCY_MULTIPLIERS.week,
      RECENCY_MULTIPLIERS.week,
      RECENCY_MULTIPLIERS.month,
      RECENCY_MULTIPLIERS.month,
      RECENCY_MULTIPLIERS.quarter,
      RECENCY_MULTIPLIERS.quarter,
      RECENCY_MULTIPLIERS.year,
      RECENCY_MULTIPLIERS.year,
      RECENCY_MULTIPLIERS.older,
      RECENCY_MULTIPLIERS.older,
      RECENCY_MULTIPLIERS.older / 2,
      RECENCY_MULTIPLIERS.older / 4,
    ],
  })

  // Compounding, decay, and zero-score inclusion + sort order
  scoring.recordPersonInteraction('Bob', '2026-02-01', INTERACTION_WEIGHTS.meeting, referenceDate)
  scoring.recordPersonInteraction('Bob', '2026-01-28', INTERACTION_WEIGHTS.meeting, referenceDate)
  scoring.recordPersonInteraction('Carol', '2026-01-17', INTERACTION_WEIGHTS.meeting, referenceDate)
  scoring.recordOrgInteraction('Small Co', '2026-02-01', INTERACTION_WEIGHTS.day, referenceDate)
  scoring.recordOrgInteraction('Big Corp', '2026-02-01', INTERACTION_WEIGHTS.project, referenceDate)
  scoring.recordTagInteraction('rare', '2026-01-17', referenceDate)
  scoring.recordTagInteraction('common', '2026-02-01', referenceDate)
  scoring.recordTagInteraction('common', '2026-01-31', referenceDate)

  assert({
    given: 'scored and unscored people, orgs, and tags',
    should: 'compound weights with recency decay, sort descending then by name, and include unscored entries at 0',
    actual: {
      people: scoring
        .getPeopleWithScores(['Carol', 'Bob', 'Alice'])
        .map((p) => [p.name, p.score, p.interactionCount, p.lastInteraction]),
      orgs: scoring.getOrgsWithScores(['Small Co', 'Big Corp']).map((o) => [o.name, o.score]),
      tags: scoring.getTagsWithScores(['rare', 'common', 'unused']).map((t) => [t.name, t.score, t.fileCount]),
    },
    expected: {
      people: [
        ['Bob', 20, 2, '2026-02-01'],
        ['Carol', 5, 1, '2026-01-17'],
        ['Alice', 0, 0, null],
      ],
      orgs: [
        ['Big Corp', 10],
        ['Small Co', 2],
      ],
      tags: [
        ['common', 2, 2],
        ['rare', 0.5, 1],
        ['unused', 0, 0],
      ],
    },
  })

  scoring.clear()
  assert({
    given: 'clear() called on a populated store',
    should: 'empty person, org, and tag score maps',
    actual: [scoring.personScores.size, scoring.orgScores.size, scoring.tagScores.size],
    expected: [0, 0, 0],
  })
})

test('ScoringStore - a person scores as one across spellings and case', () => {
  const scoring = new ScoringStore()
  scoring.recordPersonInteraction('Jane Doe', '2026-01-26', INTERACTION_WEIGHTS.meeting, referenceDate)
  scoring.recordPersonInteraction('jane doe', '2026-01-30', INTERACTION_WEIGHTS.email, referenceDate)
  scoring.recordPersonInteraction('Janie', '2026-02-01', INTERACTION_WEIGHTS.slack, referenceDate)
  scoring.recordPersonInteraction('Sam Park', '2026-02-01', INTERACTION_WEIGHTS.meeting, referenceDate)
  const spellingsOf = (name: string) => (['Jane Doe', 'Janie'].includes(name) ? ['Jane Doe', 'Janie'] : [name])

  const people = scoring.getPeopleWithScores(['Jane Doe', 'Janie', 'jane doe', 'Sam Park'], spellingsOf)
  assert({
    given: 'interactions under two casings and a nickname the profile lists, reported under three names',
    should: 'add them up under each of her names, keep the latest date, and report a casing once',
    actual: people.map((p) => [p.name, p.score, p.lastInteraction, p.interactionCount]),
    expected: [
      ['Jane Doe', 18, '2026-02-01', 3],
      ['Janie', 18, '2026-02-01', 3],
      ['Sam Park', 10, '2026-02-01', 1],
    ],
  })
  assert({
    given: 'no spellings given',
    should: 'still add up the casings of one name',
    actual: scoring.getPeopleWithScores(['Jane Doe']).map((p) => [p.name, p.score]),
    expected: [['Jane Doe', 15]],
  })
})

test('ScoringStore - a source read again counts once, and a forgotten source gives back its share', () => {
  const scoring = new ScoringStore()
  const read = (source: string, name: string, dateStr: string, weight: number) =>
    scoring.recordPersonInteraction(name, dateStr, weight, referenceDate, source)
  read('/nb/a.md', 'Jane Doe', '2026-01-30', INTERACTION_WEIGHTS.meeting)
  read('/nb/b.md', 'Jane Doe', '2026-02-01', INTERACTION_WEIGHTS.email)
  scoring.recordTagInteraction('atlas', '2026-02-01', referenceDate, '/nb/b.md')
  scoring.recordOrgInteraction('Atlas', '2026-02-01', INTERACTION_WEIGHTS.project, referenceDate, '/nb/b.md')

  scoring.forgetSource('/nb/a.md')
  read('/nb/a.md', 'Jane Doe', '2026-01-30', INTERACTION_WEIGHTS.meeting)
  const afterReread = scoring.personScores.get('Jane Doe')
  assert({
    given: 'a file forgotten and read again',
    should: 'leave the score and count as after the first read',
    actual: [afterReread?.score, afterReread?.interactionCount, afterReread?.lastInteraction],
    expected: [15, 2, '2026-02-01'],
  })

  const forgot = scoring.forgetSource('/nb/b.md')
  const afterForget = scoring.personScores.get('Jane Doe')
  assert({
    given: 'the file with the latest interaction forgotten',
    should: 'take back its share, find the last date among what remains, and drop what it alone carried',
    actual: [
      forgot,
      afterForget?.score,
      afterForget?.interactionCount,
      afterForget?.lastInteraction,
      scoring.tagScores.has('atlas'),
      scoring.orgScores.has('Atlas'),
      scoring.forgetSource('/nb/b.md'),
    ],
    expected: [true, 10, 1, '2026-01-30', false, false, false],
  })
})

test('ScoringStore - mentions aid relevance while familiarity follows direct contact through aliases and removal', () => {
  const scoring = new ScoringStore()
  scoring.recordPersonInteraction('Jane Doe', '2026-01-17', 10, referenceDate, '/nb/meeting.md')
  scoring.recordPersonInteraction('Jane Doe', '2026-02-01', 10, referenceDate, '/nb/mention.md', 'mention')
  scoring.recordPersonInteraction('Janie', '2026-02-01', 5, referenceDate, '/nb/email.md')
  const aliases = () => ['Jane Doe', 'Janie']
  const scores = () =>
    scoring.getPeopleWithScores(['Jane Doe', 'Janie'], aliases).map((person) => [person.score, person.familiarityScore])
  assert({
    given: 'an older direct meeting, a current mention, and an email under an alias',
    should: 'discount the mention and exclude it from familiarity while combining aliases once',
    actual: scores(),
    expected: [
      [11, 10],
      [11, 10],
    ],
  })
  scoring.forgetSource('/nb/meeting.md')
  assert({
    given: 'the meeting removed',
    should: 'take its decayed share back from both totals',
    actual: scores(),
    expected: [
      [6, 5],
      [6, 5],
    ],
  })
  scoring.forgetSource('/nb/mention.md')
  assert({
    given: 'the mention removed too',
    should: 'leave familiarity unchanged',
    actual: scores(),
    expected: [
      [5, 5],
      [5, 5],
    ],
  })
  const replacement = new ScoringStore()
  replacement.replaceFrom(scoring)
  replacement.clear()
  replacement.recordPersonInteraction('Janie', '2026-02-01', 3, referenceDate, '/nb/new.md')
  assert({
    given: 'a rebuilt store cleared before new activity',
    should: 'retain no old source that could subtract from the new scores',
    actual: [replacement.forgetSource('/nb/email.md'), replacement.personScores.get('Janie')?.familiarityScore],
    expected: [false, 3],
  })
})

test('ScoringStore - last contact follows direct contact only, across aliases and removal', () => {
  const scoring = new ScoringStore()
  scoring.recordPersonInteraction('Jane Doe', '2026-01-10', 10, referenceDate, '/nb/meeting.md')
  scoring.recordPersonInteraction('Janie', '2026-01-20', 5, referenceDate, '/nb/email.md')
  scoring.recordPersonInteraction('Jane Doe', '2026-01-30', 2, referenceDate, '/nb/day.md', 'mention')
  const dates = () =>
    scoring
      .getPeopleWithScores(['Jane Doe'], () => ['Jane Doe', 'Janie'])
      .map((person) => [person.lastInteraction, person.lastContact])
  assert({
    given: 'a meeting, a later email under an alias, and a still later mention',
    should: 'date the last contact by the email and the last interaction by the mention',
    actual: dates(),
    expected: [['2026-01-30', '2026-01-20']],
  })
  scoring.forgetSource('/nb/email.md')
  assert({
    given: 'the email removed',
    should: 'fall back to the earlier meeting',
    actual: dates(),
    expected: [['2026-01-30', '2026-01-10']],
  })
  scoring.forgetSource('/nb/meeting.md')
  assert({
    given: 'only the mention left',
    should: 'have no contact date',
    actual: dates(),
    expected: [['2026-01-30', null]],
  })
})

test('family means the Person/Family tag or a tag under it, never one that only looks like it', () => {
  assert({
    given: 'the family tag, a tag under it in any case, and lookalike or legacy tags',
    should: 'count only the Person/Family hierarchy',
    actual: [
      ['Person/Family'],
      ['Person/Family/Spouse'],
      ['person/family/son'],
      ['Person/FamilyFriends'],
      ['Person/Spouse'],
      ['Organization/Family'],
      [],
    ].map(isFamily),
    expected: [true, true, true, false, false, false, false],
  })
})

test('contacts: each person’s place by interaction score, by any of their names', () => {
  const store = {
    getPeopleWithScores: () => [
      { name: 'Jane Doe', score: 120, lastContact: '2026-10-28', lastInteraction: '2026-10-30' },
      { name: 'Sam Rivera', score: 35, lastContact: null, lastInteraction: '2026-09-01' },
      { name: 'Alex Kim', score: 0, lastContact: null, lastInteraction: null },
    ],
  } as unknown as Store
  const contactOf = createContactLookup(store)
  const scoreFor = createScoreLookup(store)
  assert({
    given: 'two people with logged contact, one without, a second name, and a stranger',
    should: 'number the active by score, leave the rest unranked, and take a profile’s best name',
    actual: [
      contactOf(['Jane Doe']),
      contactOf(['Sam Rivera']),
      contactOf(['Alex Kim']),
      contactOf(['Samuel', 'sam rivera']),
      contactOf(['Nobody Here']),
      [scoreFor('jane doe'), scoreFor('Nobody Here')],
    ],
    expected: [
      { rank: 1, lastContact: '2026-10-28' },
      { rank: 2, lastContact: null },
      { lastContact: null },
      { rank: 2, lastContact: null },
      null,
      [120, 0],
    ],
  })
})
