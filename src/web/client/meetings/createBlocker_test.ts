import type { CalendarAvailability, CalendarDraft, CalendarSetup } from '#lib/calendarScheduler/types.ts'
import { assert, test } from '#test'
import { createBlocker, defaultMeetingAccount } from './createBlocker.ts'

const DRAFT: CalendarDraft = {
  fields: {
    title: 'Atlas review',
    date: '2030-05-03',
    time: '15:00',
    timezone: 'America/New_York',
    duration: 30,
    account: 'work@example.com',
    guests: [],
    description: '',
  },
  invitees: [{ query: 'Jane', candidates: [], selected: { name: 'Jane Doe', email: 'jane@example.com' } }],
  assumptions: [],
  questions: [],
  unsupported: [],
}

const SETUP: CalendarSetup = {
  date: '2030-05-01',
  timezone: 'America/New_York',
  accounts: ['work@example.com', 'personal@example.com'],
  defaultAccount: 'work@example.com',
}

const AVAILABLE_WITH_CONFLICT: CalendarAvailability = {
  date: '2030-05-03',
  timezone: 'America/New_York',
  calendars: ['Work'],
  warnings: ['Could not check Personal.'],
  alternatives: ['16:00'],
  reviewKey: 'a'.repeat(64),
  events: [
    {
      id: 'busy',
      title: 'Hold',
      start: '2030-05-03T15:00:00-04:00',
      end: '2030-05-03T16:00:00-04:00',
      allDay: false,
      calendar: 'Work',
      busy: true,
      conflict: true,
    },
  ],
}

const baseInput = (): Parameters<typeof createBlocker>[0] => ({
  draft: structuredClone(DRAFT),
  setup: SETUP,
  setupError: '',
  available: AVAILABLE_WITH_CONFLICT,
  checking: false,
  checkError: '',
  parsing: false,
  parseError: '',
  stale: false,
  unresolved: 0,
  connection: { enabled: false, ready: true, state: null },
})

test('defaultMeetingAccount prefers a valid defaultAccount and falls back to a sole account', () => {
  assert({
    given: 'null setup, single account without default, multiple accounts with and without default, and stale default',
    should: 'choose only an unambiguous default account',
    actual: [
      defaultMeetingAccount(null),
      defaultMeetingAccount({ ...SETUP, accounts: ['only@example.com'], defaultAccount: undefined }),
      defaultMeetingAccount(SETUP),
      defaultMeetingAccount({ ...SETUP, defaultAccount: undefined }),
      defaultMeetingAccount({ ...SETUP, defaultAccount: 'removed@example.com' }),
    ],
    expected: ['', 'only@example.com', 'work@example.com', '', ''],
  })
})

test('createBlocker never blocks on conflicts or incomplete calendar warnings', () => {
  assert({
    given: 'a complete draft with overlapping events and incomplete calendar warnings',
    should: 'return no blocker so scheduling stays enabled',
    actual: createBlocker(baseInput()),
    expected: null,
  })
})

test('createBlocker maps every disabled condition to a non-empty blocker with its target or pending state', () => {
  const withChange = (mutate: (input: Parameters<typeof createBlocker>[0]) => void) => {
    const input = baseInput()
    mutate(input)
    const blocker = createBlocker(input)
    return blocker
      ? { hasMessage: blocker.message.length > 0, target: blocker.target, pending: blocker.pending ?? false }
      : null
  }

  assert({
    given: 'each disabled condition across accounts, fields, calendar check, sign-in, parsing, and unsupported rules',
    should: 'return a blocker targeting the blocking control or marking it pending',
    actual: [
      withChange((i) => {
        i.draft!.fields.account = ''
      }),
      withChange((i) => {
        i.draft!.fields.account = ''
        i.setup = { ...SETUP, accounts: [], defaultAccount: undefined }
      }),
      withChange((i) => {
        i.draft!.fields.account = ''
        i.setup = null
      }),
      withChange((i) => {
        i.draft!.fields.account = ''
        i.setup = null
        i.setupError = 'Service unavailable'
      }),
      withChange((i) => {
        i.draft!.fields.title = '   '
      }),
      withChange((i) => {
        i.unresolved = 2
      }),
      withChange((i) => {
        i.draft!.fields.time = ''
        i.available = null
      }),
      withChange((i) => {
        i.available = null
        i.checkError = 'Timeout'
      }),
      withChange((i) => {
        i.checking = true
      }),
      withChange((i) => {
        i.connection = {
          enabled: true,
          ready: false,
          state: { account: 'work@example.com', state: 'sign_in_required' },
        }
      }),
      withChange((i) => {
        i.connection = { enabled: true, ready: false, state: { account: 'work@example.com', state: 'checking' } }
      }),
      withChange((i) => {
        i.stale = true
        i.parseError = 'Temporarily unavailable.'
      }),
      withChange((i) => {
        i.draft!.unsupported = ['Every Monday and Wednesday is not supported.']
      }),
    ],
    expected: [
      { hasMessage: true, target: 'account', pending: false },
      { hasMessage: true, target: 'connections', pending: false },
      { hasMessage: true, target: undefined, pending: true },
      { hasMessage: true, target: 'prompt', pending: false },
      { hasMessage: true, target: 'title', pending: false },
      { hasMessage: true, target: 'invitee', pending: false },
      { hasMessage: true, target: 'time', pending: false },
      { hasMessage: true, target: 'retry-check', pending: false },
      { hasMessage: true, target: undefined, pending: true },
      { hasMessage: true, target: 'browser', pending: false },
      { hasMessage: true, target: undefined, pending: true },
      { hasMessage: true, target: 'retry-parse', pending: false },
      { hasMessage: true, target: 'unsupported', pending: false },
    ],
  })
})
