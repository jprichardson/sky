import { assert, test } from '#test'
import { openWithAnswer, renderReports } from './merge.ts'
import { RESEARCH_SOURCES } from './sources.ts'

const [people, meetings, messages, journal] = RESEARCH_SOURCES

test('the merge reads each report under its part and how its turn ended', () => {
  assert({
    given: 'a complete, a cut-short, a stopped and a failed report, with a purpose',
    should: 'ask the question first, then label every report, saying a failed part was not searched',
    actual: renderReports('Who is Jane Doe?', 'Preparing for the Atlas review', [
      { source: people!, status: 'complete', text: 'Jane Doe is the Atlas CFO (people/j/jane-doe.md).' },
      { source: meetings!, status: 'cut short', text: 'Two kickoff meetings so far; more remain unread.' },
      { source: journal!, status: 'stopped', text: '' },
      { source: messages!, status: 'failed', text: 'Synthetic provider outage' },
    ]),
    expected: [
      'Research question: Who is Jane Doe?',
      "Caller's purpose: Preparing for the Atlas review",
      '<report part="people, orgs, projects and places" status="complete">\nJane Doe is the Atlas CFO (people/j/jane-doe.md).\n</report>',
      '<report part="meetings, videos and recaps" status="cut short">\nTwo kickoff meetings so far; more remain unread.\n</report>',
      '<report part="journals, days, tracking and streaks" status="stopped">\nThe agent returned no report.\n</report>',
      '<report part="messages" status="failed">\nThis part was not searched: its agent failed before it reported (Synthetic provider outage).\n</report>',
    ].join('\n\n'),
  })
})

test('the merged report opens with its answer, never a heading', () => {
  const answer = 'Jane Doe is the Atlas CFO (people/j/jane-doe.md).\n\n- Led the May pricing talks (projects/atlas.md).'
  assert({
    given: 'a report led by headings, a report led by its answer, and a report that is only a heading',
    should: 'drop the leading headings, keep an answer-first report as written, and never empty a report',
    actual: [
      openWithAnswer(`# Findings\n\n## By source\n${answer}`),
      openWithAnswer(`\n${answer}\n`),
      openWithAnswer('## Findings'),
    ],
    expected: [answer, answer, '## Findings'],
  })
})

test('the merge is told when a part ran out of reading room', () => {
  assert({
    given: 'a report from an agent that could not read all it found',
    should: 'label it out of room, with what it did report',
    actual: renderReports('Who is Jane Doe?', undefined, [
      { source: messages!, status: 'out of room', text: 'Two pricing threads read; later ones were not shown.' },
    ]),
    expected: [
      'Research question: Who is Jane Doe?',
      '<report part="messages" status="out of room">\nTwo pricing threads read; later ones were not shown.\n</report>',
    ].join('\n\n'),
  })
})
