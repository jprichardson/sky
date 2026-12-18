import type { GmailMessage } from '#lib/google/gmail.ts'
import { hash } from '#lib/outbox/files.ts'
import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { type GmailInboxClient, scanGmailInbox } from './gmailInbox.ts'

function mockGmailMessage(
  overrides: Partial<GmailMessage> & { id: string; threadId: string; isoDate: string },
): GmailMessage {
  const { isoDate, ...rest } = overrides
  const epochMs = Instant.from(isoDate).epochMilliseconds
  return {
    // External Gmail API boundary carries Date objects; test helper uses epoch ms from Temporal Instant.
    date: { getTime: () => epochMs } as unknown as GmailMessage['date'],
    labelIds: ['INBOX'],
    attachments: [],
    ...rest,
  }
}

test('Gmail keeps each message time and the evidence for a partial answer across cached reads', async () => {
  const account = 'sam@example.com'
  const threadId = 'atlas'
  const id = `Email:${account}:${threadId}`
  const messages = [
    ['one', '09:00', 'Can you send the schedule?'],
    ['two', '09:20', 'Can you approve the venue?'],
    ['reply', '09:30', 'The venue is approved.'],
  ].map(([key, time, bodyText]) =>
    mockGmailMessage({
      id: key,
      threadId,
      isoDate: `2025-03-15T${time}:00Z`,
      from: key === 'reply' ? { address: account } : { name: 'Jane Doe' },
      bodyText,
    }),
  )
  const options = {
    now: Instant.from('2025-03-15T12:00:00Z'),
    client: {
      listAccounts: async () => [account],
      listThreads: async () => [{ id: threadId, historyId: 'history' }],
      getThread: async () => messages,
    },
    timezone: 'UTC',
    ownerNames: ['Sam Owner'],
    ownerAddresses: [account],
    senderLookup: {},
    pending: new Map([[id, new Set(['one', 'two'])]]),
  }
  const first = await scanGmailInbox({ ...options, previousCache: {} })
  const cached = await scanGmailInbox({ ...options, previousCache: first.nextCache })
  const [candidate] = cached.candidates
  assert({
    given: 'an inbox thread with two incoming requests and one outgoing answer',
    should: 'allow the screen to match the reply without fetching the thread again',
    actual: [
      cached.threadsChecked,
      candidate.latestMessageId,
      candidate.unanswered.map((m) => m.receivedAt),
      candidate.replies,
    ],
    expected: [
      0,
      'reply',
      ['2025-03-15T09:00:00Z', '2025-03-15T09:20:00Z'],
      [{ afterVersion: 'two', repliedAt: '2025-03-15T09:30:00Z', body: 'The venue is approved.' }],
    ],
  })
})

test('Gmail rebuilds older active threads once and keeps a request together with its timing follow-up', async () => {
  const account = 'sam@example.com'
  const threadId = 'atlas'
  const key = `Email:${account}:${threadId}`
  const messages = [
    mockGmailMessage({
      id: 'one',
      threadId,
      isoDate: '2025-03-15T09:00:00Z',
      labelIds: ['SENT'],
      from: { name: 'Sam Owner', address: account },
      bodyText: 'Thanks for the update.',
    }),
    mockGmailMessage({
      id: 'two',
      threadId,
      isoDate: '2025-03-15T09:30:00Z',
      from: { name: 'Jane Doe' },
      subject: 'Atlas',
      bodyText: 'Could you review the schedule?',
    }),
    mockGmailMessage({
      id: 'three',
      threadId,
      isoDate: '2025-03-15T10:00:00Z',
      from: { name: 'Jane Doe' },
      subject: 'Re: Atlas',
      bodyText: 'Next month is fine.',
    }),
  ]
  let historyId = 'history'
  const options = {
    now: Instant.from('2025-03-15T12:00:00Z'),
    client: {
      listAccounts: async () => [account],
      listThreads: async () => [{ id: threadId, historyId }],
      getThread: async () => messages,
    },
    timezone: 'UTC',
    ownerNames: ['Sam Owner'],
    ownerAddresses: [account],
    senderLookup: {},
  }
  const first = await scanGmailInbox({ ...options, previousCache: {} })
  const original = first.nextCache[key]
  const oldVersion = hash(JSON.stringify({ id: 'three', historyId })).slice(0, 16)
  original.cacheVersion = 2
  original.candidate!.version = oldVersion
  const upgrade = await scanGmailInbox({ ...options, previousCache: first.nextCache })
  historyId = 'new-label'
  const afterLabel = await scanGmailInbox({ ...options, previousCache: upgrade.nextCache })
  const cached = await scanGmailInbox({ ...options, previousCache: afterLabel.nextCache })
  const [candidate] = cached.candidates
  assert({
    given: 'an existing thread that changes labels after a cache upgrade',
    should: 'preserve the dismissal key, exclude the owner’s earlier turn, and serve both later messages from cache',
    actual: {
      reads: [upgrade.threadsChecked, afterLabel.threadsChecked, cached.threadsChecked],
      version: candidate.version,
      summaries: candidate.unanswered.map((message) => message.summary),
    },
    expected: {
      reads: [1, 1, 0],
      version: oldVersion,
      summaries: ['Could you review the schedule?', 'Next month is fine.'],
    },
  })
})

test('scanGmailInbox scans unlabeled inbox threads, filters noise, caches by historyId, and auto-clears replies', async () => {
  const now = Instant.from('2025-03-15T16:00:00Z')
  const getThreadCalls: string[] = []
  let t1History = 'h100'
  let t1Replied = false
  let t1Archived = false

  const client: GmailInboxClient = {
    listAccounts: async () => ['sam@example.com'],
    listThreads: async () => [
      ...(!t1Archived ? [{ id: 't1', historyId: t1History, snippet: 'Can we move Thursday?' }] : []),
      { id: 't2', historyId: 'h200', snippet: 'Your receipt is ready' },
      { id: 't3', historyId: 'h300', snippet: 'Cold pitch from stranger' },
      { id: 't4', historyId: 'h400', snippet: 'Thanks for replying earlier' },
    ],
    getThread: async (_account, threadId, format) => {
      getThreadCalls.push(`${threadId}:${format}`)
      if (threadId === 't1') {
        const msgs = [
          mockGmailMessage({
            id: 'm1',
            threadId: 't1',
            isoDate: '2025-03-14T15:00:00Z',
            subject: 'Atlas board deck',
            from: { name: 'Jane Doe', address: 'jane@example.com' },
            bodyText: 'Can you review slide 4 before tomorrow?',
          }),
        ]
        if (t1Replied) {
          msgs.push(
            mockGmailMessage({
              id: 'm1b',
              threadId: 't1',
              isoDate: '2025-03-15T15:00:00Z',
              subject: 'Re: Atlas board deck',
              from: { name: 'Sam Owner', address: 'sam@example.com' },
              labelIds: ['INBOX', 'SENT'],
              bodyText: 'Looks great, approved.',
            }),
          )
        }
        return msgs
      }
      if (threadId === 't2') {
        return [
          mockGmailMessage({
            id: 'm2',
            threadId: 't2',
            isoDate: '2025-03-15T10:00:00Z',
            subject: 'Monthly receipt',
            from: { name: 'Billing', address: 'no-reply@billing.example.com' },
          }),
        ]
      }
      if (threadId === 't3') {
        return [
          mockGmailMessage({
            id: 'm3',
            threadId: 't3',
            isoDate: '2025-03-15T11:00:00Z',
            subject: 'Quick intro',
            from: { name: 'Unknown Cold Sender', address: 'stranger@cold.example.com' },
          }),
        ]
      }
      // t4: unknown sender, BUT owner already participated in the thread -> kept!
      return [
        mockGmailMessage({
          id: 'm4a',
          threadId: 't4',
          isoDate: '2025-03-14T10:00:00Z',
          subject: 'Venue contract',
          from: { name: 'Sam Owner', address: 'sam@example.com' },
          labelIds: ['SENT'],
          bodyText: 'Please send the updated terms.',
        }),
        mockGmailMessage({
          id: 'm4b',
          threadId: 't4',
          isoDate: '2025-03-15T12:00:00Z',
          subject: 'Re: Venue contract',
          from: { name: 'New Vendor', address: 'vendor@venue.example.com' },
          bodyText: 'Attached — can you confirm the headcount?',
        }),
      ]
    },
  }

  const scoreLookup = (name: string) => (name.toLowerCase() === 'jane doe' ? 300 : 0)

  const pass1 = await scanGmailInbox({
    client,
    previousCache: {},
    now,
    timezone: 'UTC',
    ownerNames: ['Sam Owner'],
    ownerAddresses: ['sam@example.com'],
    senderLookup: { scoreLookup },
  })

  assert({
    given: 'four inbox threads (known contact, noreply, cold stranger, active vendor thread)',
    should: 'admit only the known contact and the thread the owner participated in, with Gmail deep links',
    actual: pass1.candidates.map((c) => ({
      id: c.id,
      sender: c.senderName,
      summary: c.summary,
      link: c.target?.medium === 'Email' ? c.target.link : null,
    })),
    expected: [
      {
        id: 'Email:sam@example.com:t1',
        sender: 'Jane Doe',
        summary: 'Atlas board deck',
        link: 'https://mail.google.com/mail/?authuser=sam%40example.com#all/t1',
      },
      {
        id: 'Email:sam@example.com:t4',
        sender: 'New Vendor',
        summary: 'Venue contract',
        link: 'https://mail.google.com/mail/?authuser=sam%40example.com#all/t4',
      },
    ],
  })

  // Pass 2: identical historyIds -> zero getThread calls!
  getThreadCalls.length = 0
  const pass2 = await scanGmailInbox({
    client,
    previousCache: pass1.nextCache,
    now,
    timezone: 'UTC',
    ownerNames: ['Sam Owner'],
    ownerAddresses: ['sam@example.com'],
    senderLookup: { scoreLookup },
  })

  assert({
    given: 'a second scan with unchanged thread historyIds',
    should: 'reuse cached inbox threads with zero getThread API calls',
    actual: [pass2.threadsChecked, getThreadCalls.length, pass2.candidates.length],
    expected: [0, 0, 2],
  })

  // Pass 3: owner replies to t1 (historyId bumps) -> t1 auto-clears!
  t1Replied = true
  t1History = 'h101'
  const pass3 = await scanGmailInbox({
    client,
    previousCache: pass2.nextCache,
    now,
    timezone: 'UTC',
    ownerNames: ['Sam Owner'],
    ownerAddresses: ['sam@example.com'],
    senderLookup: { scoreLookup },
  })

  assert({
    given: 'owner replies to t1 in Gmail',
    should: 're-check only t1 and auto-clear it from candidates',
    actual: [pass3.threadsChecked, pass3.candidates.map((c) => c.id)],
    expected: [1, ['Email:sam@example.com:t4']],
  })
})
