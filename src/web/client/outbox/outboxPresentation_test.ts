import type { OutboxRecord } from '#lib/outbox/types.ts'
import { assert, test } from '#test'
import {
  outboxApp,
  outboxCardSummary,
  outboxDone,
  outboxGlyph,
  outboxHeading,
  outboxNeedsReview,
  outboxSender,
  outboxSourceLink,
  outboxToken,
  outboxWhere,
  outboxWho,
} from './outboxPresentation.ts'

function record(overrides: Partial<OutboxRecord> = {}): OutboxRecord {
  return {
    id: '2026-09-12_1705_Approve-the-Atlas-pilot-budget',
    revision: 'r1',
    created: '2026-09-12 17:10',
    updated: '2026-09-12 17:10',
    status: 'needs_review',
    conversation: {
      key: 'Slack:atlas',
      version: 'v1',
      medium: 'Slack',
      sources: [
        {
          ref: '2026-09-12/actions/messages/17-05_slack_atlas-launch.md',
          hash: 'h',
          from: 'Maya Okafor',
          to: '#atlas-launch',
          body: '',
        },
      ],
      target: null,
      limitations: [],
    },
    title: 'Approve the Atlas pilot budget',
    situation: 'Maya asked for a budget decision.',
    reasoning: 'A decision is owed.',
    questions: ['Approve the budget?'],
    originalDraft: '',
    draft: '',
    edited: false,
    stale: false,
    reviews: [],
    native: null,
    placementError: null,
    ...overrides,
  }
}

function source(from: string, to: string): OutboxRecord['conversation'] {
  return {
    key: 'k',
    version: 'v',
    medium: 'Slack',
    sources: [{ ref: 'r.md', hash: 'h', from, to, body: '' }],
    target: null,
    limitations: [],
  }
}

test('outbox opens email in the mailbox that owns the thread', () => {
  const item = record()
  item.conversation.medium = 'Email'
  item.conversation.target = { medium: 'Email', account: 'jane+work@example.com', thread: 'abc123' }
  assert({
    given: 'a mailbox with a plus in the address',
    should: 'preserve the mailbox and thread in the Gmail link',
    actual: outboxSourceLink(item),
    expected: 'https://mail.google.com/mail/?authuser=jane%2Bwork%40example.com#all/abc123',
  })
})

test('outbox presentation - finished and stale review predicates follow delivery, history, and staleness', () => {
  const sent = record({ delivery: { at: '2026-09-13 12:00', evidence: 'Sent it', kind: 'owner_report' } })
  const answered = record({
    status: 'dismissed',
    responseHistory: [{ at: '2026-09-13 12:00', sourceVersion: 'v', kind: 'captured_reply', evidence: 'Reply seen' }],
  })
  const dismissed = record({ status: 'dismissed' })
  assert({
    given: 'sent, answered, dismissed, open, ready, and stale-ready items',
    should: 'classify finished items as done and re-open ready items when stale',
    actual: {
      done: [outboxDone(sent), outboxDone(answered), outboxDone(dismissed), outboxDone(record())],
      needsReview: [
        outboxNeedsReview(record({ status: 'ready' })),
        outboxNeedsReview(record({ status: 'ready', stale: true })),
      ],
      tones: [
        outboxToken(record()).tone,
        outboxToken(record({ draft: 'Approved.' })).tone,
        outboxToken(record({ stale: true, draft: 'x' })).tone,
        outboxToken(record({ status: 'placement_unknown', draft: 'x' })).tone,
        outboxToken(sent).tone,
      ],
    },
    expected: {
      done: [true, true, true, false],
      needsReview: [false, true],
      tones: ['decide', 'ready', 'warn', 'warn', 'done'],
    },
  })
})

test('outbox presentation - headings and summaries fall back usefully for older reviews', () => {
  const legacy = record({
    title: '3 requests need a reply',
    situation: '3 requests remain in this conversation. The background is long. '.repeat(12),
    conversation: {
      ...source('Jane Doe', '#atlas-launch'),
      sources: [
        {
          ref: '2026-09-12/actions/messages/slack_Atlas-pilot.md',
          hash: 'h',
          from: 'Jane Doe',
          to: '#atlas-launch',
          body: '# Atlas pilot scope\n\nText',
        },
      ],
    },
  })
  assert({
    given: 'a legacy count title with a capture heading and a long situation, plus a normal record',
    should: 'use the capture heading and a bounded preview without the count preamble',
    actual: [
      outboxHeading(legacy),
      outboxCardSummary(legacy).length <= 281,
      outboxCardSummary(legacy).startsWith('The background'),
      outboxHeading(record()),
      outboxCardSummary(record({ summary: 'Maya needs a budget answer.' })),
    ],
    expected: ['Atlas pilot scope', true, true, 'Approve the Atlas pilot budget', 'Maya needs a budget answer.'],
  })
})

test({ name: 'outbox presentation - an older capture with no sender reads as nobody, not as two quotes' }, () => {
  assert({
    given: 'a saved message whose sender was written as "", one with a name, and none at all',
    should: 'show nothing, the name, and nothing, and never leave outboxWho empty',
    actual: [
      outboxSender({ from: '""' }),
      outboxSender({ from: 'Jane Doe' }),
      outboxSender(undefined),
      outboxWho(record({ conversation: source('', '') })).length > 0,
    ],
    expected: ['', 'Jane Doe', '', true],
  })
})

test('outbox presentation - a Beeper chat maps to Beeper with group glyph and no external link', () => {
  const beeper = (group: boolean, to: string): OutboxRecord['conversation'] => ({
    ...source('Maya Okafor', to),
    medium: 'WhatsApp',
    target: { medium: 'Beeper', account: 'whatsapp', chat: 'c1', ...(group ? { group: true } : {}) },
  })
  const direct = record({ conversation: beeper(false, 'Jane Doe') })
  const groupChat = record({ conversation: beeper(true, 'Atlas launch team') })
  assert({
    given: 'a WhatsApp direct chat and group chat through Beeper',
    should: 'route through Beeper with no external link and distinguish group vs direct',
    actual: [
      [outboxApp(direct), outboxWhere(direct), outboxGlyph(direct), outboxSourceLink(direct)],
      [outboxApp(groupChat), outboxWhere(groupChat), outboxGlyph(groupChat), outboxSourceLink(groupChat)],
    ],
    expected: [
      ['Beeper', 'WhatsApp', 'direct', null],
      ['Beeper', 'Atlas launch team', 'channel', null],
    ],
  })
})
