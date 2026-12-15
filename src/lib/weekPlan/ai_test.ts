import { assert, test } from '#test'
import { cleanProposal, composeBody } from './ai.ts'

test('week plan proposal - what comes back is made safe to show and to save', () => {
  const proposal = cleanProposal({
    priorities: [
      { text: ' Atlas launch\nreadiness ', why: 'WHY: the date is fixed', origin: 'kept' },
      { text: 'atlas launch readiness', why: 'again', origin: 'new' },
      { text: '', why: 'nothing', origin: 'new' },
    ],
    dropped: [
      { text: 'Atlas launch readiness', why: 'listed twice' },
      { text: 'Close the Q4 books', why: 'The quarter closed.' },
    ],
    goals: [
      {
        category: 'Professional',
        text: '- Sign off the Atlas checklist',
        stamp: 'Due Thursday.',
        why: 'ok',
        pick: true,
      },
      { category: 'Professional', text: 'Sign off the Atlas checklist', stamp: 'again', why: 'dup', pick: false },
      { category: 'Personal', text: 'Walk <b>daily</b>', stamp: 'Streak', why: 'html', pick: true },
      {
        category: 'Personal',
        text: 'Atlas launch readiness',
        stamp: 'Year goal',
        why: 'a goal may share a priority’s words',
        pick: false,
      },
    ],
  })
  assert({
    given: 'a line break, a repeated priority, an empty line, a repeated goal and a goal with HTML',
    should: 'flatten, drop the repeats and the unsafe line, and keep the rest in order',
    actual: proposal,
    expected: {
      priorities: [{ text: 'Atlas launch readiness', why: 'the date is fixed', origin: 'kept' }],
      dropped: [{ text: 'Close the Q4 books', why: 'The quarter closed.' }],
      goals: [
        {
          category: 'Professional',
          text: 'Sign off the Atlas checklist',
          stamp: 'Due Thursday',
          why: 'ok',
          pick: true,
        },
        {
          category: 'Personal',
          text: 'Atlas launch readiness',
          stamp: 'Year goal',
          why: 'a goal may share a priority’s words',
          pick: false,
        },
      ],
    },
  })
})

const CHOICES = {
  priorities: [{ text: 'Atlas launch readiness', why: 'The date is fixed.' }],
  goals: [
    {
      category: 'Professional' as const,
      text: 'Sign off the Atlas checklist',
      why: 'The launch depends on it.',
      own: false,
    },
    { category: 'Professional' as const, text: 'call auditors re q1', why: '', own: true },
    { category: 'Personal' as const, text: 'dentist', why: '', own: true },
  ],
  direction: 'Keep Friday light.',
}

test('week plan writer - chosen lines stay as chosen, typed lines take their tidied words', () => {
  const plan = composeBody(CHOICES, {
    summaryLine: ' Atlas ships, and the auditors get their call ',
    summary: 'Atlas ships this week.\nThe auditors get their call.',
    tidied: [
      { number: 1, text: 'Call the auditors about Q1.', why: '' },
      { number: 7, text: 'A line nobody typed', why: 'ignored' },
    ],
  })
  assert({
    given:
      'a tidy rewrite ending in a period for the first typed line, none for the second, and one for a line that does not exist',
    should: 'use the rewrite without its period, keep the untouched line as typed, and never touch a chosen line',
    actual: plan,
    expected: {
      summaryLine: 'Atlas ships, and the auditors get their call',
      body: [
        '## Summary',
        '',
        'Atlas ships this week. The auditors get their call.',
        '',
        '## Priorities',
        '',
        '1. Atlas launch readiness',
        '   - WHY: The date is fixed.',
        '',
        '## Goals',
        '',
        '### Professional',
        '',
        '- Sign off the Atlas checklist',
        '  - WHY: The launch depends on it.',
        '- Call the auditors about Q1',
        '',
        '### Personal',
        '',
        '- dentist',
      ].join('\n'),
    },
  })
})
