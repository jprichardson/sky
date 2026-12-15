import * as path from 'node:path'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { DayItem, DayRef } from './day.tsx'
import { helpMessage, openItemHelpChat, responseHelpMessage } from './dayItemHelp.tsx'

const DAY = new PlainDate('2026-02-04')
const FILE = path.posix.join('time', dayFile(DAY))
const DOCUMENT = 'projects/Atlas/Proposal Draft.md'
const RELATIVE_LINK = path.posix.relative(path.posix.dirname(FILE), DOCUMENT).replaceAll(' ', '%20')

const DAY_REF: DayRef = {
  ymd: DAY.ymd,
  label: 'Today',
  meta: 'Wed 02-04',
  dayRelativePath: FILE,
}

function makeItem(overrides: Partial<DayItem>): DayItem {
  return {
    text: 'Book a plumber',
    done: false,
    category: 'Personal',
    time: null,
    link: null,
    list: 'Personal Todos',
    raw: 'Book a plumber',
    ...overrides,
  }
}

test('helpMessage drafts every item kind, quotes notes, and resolves relative document links with fragments', () => {
  const important = helpMessage(
    makeItem({
      list: 'Most Important',
      category: null,
      text: 'Review Atlas proposal',
      raw: `Review [Atlas proposal](${RELATIVE_LINK}#next-steps)\n  Confirm the launch date before drafting the response.\n  See [guide](../../docs/Plan%20(v2).md) and [site](https://example.com/ref).`,
      link: { title: 'Atlas proposal', path: DOCUMENT },
    }),
    DAY_REF,
    `/explorer/${DOCUMENT.split('/').map(encodeURIComponent).join('/')}`,
  )
  const commitment = helpMessage(
    makeItem({
      list: 'Professional Commitments',
      category: 'Professional',
      time: '10:30',
      text: 'Prepare for the team meeting',
      raw: '10:30 > Prepare for the team meeting',
    }),
    DAY_REF,
    null,
  )
  const todo = helpMessage(makeItem({}), DAY_REF, null)
  const reminder = helpMessage(
    makeItem({ list: 'Reminders', category: null, text: 'Water the plants', raw: 'Water the plants' }),
    { ...DAY_REF, dayRelativePath: null },
    null,
  )

  assert({
    given: 'Most Important with notes and relative links, a timed commitment, a todo, and a reminder without a file',
    should:
      'format each section and time, rebase relative links including fragments and parens, and keep external URLs',
    actual: {
      importantHeader: important.startsWith('Help me get this done: Review Atlas proposal\n'),
      importantSection: important.includes(`From Most Important on ${DAY.ymd}.`),
      importantSource: important.includes(`/explorer/${FILE}`),
      importantNotes: important.includes('>   Confirm the launch date before drafting the response.'),
      importantResolvedLink: important.includes('/explorer/projects/Atlas/Proposal%20Draft.md#next-steps'),
      importantParenEscaped: important.includes('Plan%20%28v2%29.md'),
      importantExternalKept: important.includes('https://example.com/ref'),
      commitmentSection: commitment.includes(`From Professional Commitments on ${DAY.ymd} at 10:30.`),
      todoSection: todo.includes(`From Personal Todos on ${DAY.ymd}.`),
      reminderHasNoSource: !reminder.includes('Source:'),
      reminderSection: reminder.includes(`From Reminders on ${DAY.ymd}.`),
    },
    expected: {
      importantHeader: true,
      importantSection: true,
      importantSource: true,
      importantNotes: true,
      importantResolvedLink: true,
      importantParenEscaped: true,
      importantExternalKept: true,
      commitmentSection: true,
      todoSection: true,
      reminderHasNoSource: true,
      reminderSection: true,
    },
  })
})

test('responseHelpMessage formats NeedsResponse context and links', () => {
  const draft = responseHelpMessage({
    id: 'msg-1',
    source: 'Slack',
    sender: 'Jane Doe',
    contextLabel: '#atlas-launch',
    summary: 'Can we confirm the Friday rollout?',
    receivedLocal: '2026-02-04 09:15',
    requestLocal: '2026-02-04 09:10',
    href: 'https://example.com/thread/(1)',
    savedPath: 'time/2026/W06/02-04/actions/messages/atlas.md',
  } as Parameters<typeof responseHelpMessage>[0])

  assert({
    given: 'a NeedsResponse item with channel context, preview, external link with parens, and saved path',
    should: 'build a reply prompt carrying the quote and escaped links',
    actual: [
      draft.startsWith('Help me draft a reply to Jane Doe on Slack (#atlas-launch).'),
      draft.includes('Message preview from 2026-02-04 09:10\n\n> Can we confirm the Friday rollout?'),
      draft.includes('[Original conversation](https://example.com/thread/%281%29)'),
      draft.includes('[Saved conversation](/explorer/time/2026/W06/02-04/actions/messages/atlas.md)'),
    ],
    expected: [true, true, true, true],
  })
})

test('openItemHelpChat opens a temporary chat with staged draft and reports unavailable setup for retry', async () => {
  const requests: Array<{ url: string; body: unknown }> = []
  const staged: Array<{ id: string; text: string }> = []
  const opened: string[] = []
  let fail = true
  let nextId = 0

  const request = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) })
    if (fail) return Response.json({ message: 'Temporary chats are unavailable. Try again.' }, { status: 503 })
    return Response.json({ saves: false })
  }) as typeof fetch

  const stage = (id: string, text: string) => {
    staged.push({ id, text })
    return null
  }

  let firstError = ''
  try {
    await openItemHelpChat('Help me get this done: Book a plumber', (id) => opened.push(id), {
      request,
      stage,
      createId: () => `temp-${++nextId}`,
    })
  } catch (error) {
    firstError = (error as Error).message
  }

  fail = false
  await openItemHelpChat('Help me get this done: Book a plumber', (id) => opened.push(id), {
    request,
    stage,
    createId: () => `temp-${++nextId}`,
  })

  // Route change while temporary chat setup is in flight skips staging and navigation.
  await openItemHelpChat('Help me get this done: Water the plants', (id) => opened.push(id), {
    request,
    stage,
    isCurrent: () => false,
    createId: () => `temp-${++nextId}`,
  })

  assert({
    given: 'a 503 temporary-chat outage, a retry that succeeds, and a route change mid-request',
    should:
      'surface the server error without staging/navigating, succeed on retry with saves:false, and abort after navigation',
    actual: {
      firstError,
      requests,
      staged,
      opened,
    },
    expected: {
      firstError: 'Temporary chats are unavailable. Try again.',
      requests: [
        { url: '/chat/temp-1/settings', body: { saves: false } },
        { url: '/chat/temp-2/settings', body: { saves: false } },
        { url: '/chat/temp-3/settings', body: { saves: false } },
      ],
      staged: [{ id: 'temp-2', text: 'Help me get this done: Book a plumber' }],
      opened: ['temp-2'],
    },
  })
})
