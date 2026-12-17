import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { dayActionDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { Instant, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createNeedsResponseHost } from './store.ts'
import type { NeedsResponseScreen } from './types.ts'

const review = 'Can you review the Atlas schedule before noon?'
const travel = 'Can you approve the travel budget next month?'
const reminder = 'Any update on the schedule?'
const approval = 'Travel budget approved.'
const reviewed = 'I reviewed the schedule and left comments.'

async function conversation(run: (chat: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-request-'))
  try {
    await run(await fixture(root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function fixture(root: string) {
  const today = new PlainDate('2025-03-15')
  const dir = path.join(root, 'time', dayActionDir('message', today))
  await mkdir(dir, { recursive: true })
  const link = 'https://example.slack.com/archives/D1/p1742029200000100'
  let content = `---\nmedium: Slack\nfrom: Jane Doe\nlink: ${link}\ntz: UTC\n---\n\n## Conversation\n`
  let seq = 0
  const send = async (time: string, text: string, who = 'Jane Doe') => {
    const anchor = `D1-1742029200-000${++seq}00`
    content += `\n<a id="message-slack-${anchor}"></a>\n\n### ${today} ${time} - **${who}**\n\n${text}\n`
    await writeFile(path.join(dir, '09-00_Slack_Jane.md'), content)
  }
  const calls = { grouped: 0, assessed: [] as string[][] }
  let unavailable = false
  const screen: NeedsResponseScreen = {
    version: () => 'test',
    group: async ({ unanswered, replies = [] }) => {
      calls.grouped++
      if (unavailable) return null
      return {
        parents: unanswered.map(({ body }, i) => (body === reminder ? 0 : i)),
        answers: unanswered.map(({ body }) => {
          const answer = replies.findIndex((reply) =>
            body === reminder
              ? reply.body === 'Thanks for the reminder.'
              : reply.body === (body === travel ? approval : reviewed),
          )
          return answer < 0 ? null : answer
        }),
      }
    },
    assess: async ({ candidate }) => {
      calls.assessed.push(candidate.unanswered.map((message) => message.body))
      const first = candidate.unanswered[0]
      return {
        needsResponse: first.body.startsWith('FYI') ? 0.1 : 0.9,
        ownerAddressed: 1,
        urgency: first.body === review ? 'high' : 'low',
        requestVersion: first.version,
      }
    },
  }
  const start = (useScreen = screen) =>
    createNeedsResponseHost({
      stateDir: path.join(root, 'state'),
      markdownBaseDir: root,
      timeDir: path.join(root, 'time'),
      getOwnerNames: async () => ['Sam Owner'],
      getSenderLookup: () => ({ scoreLookup: () => 10 }),
      getTimezone: () => 'UTC',
      today: () => today,
      now: () => Instant.from('2025-03-15T15:00:00Z'),
      createScreen: async () => useScreen,
    })
  return {
    send,
    start,
    link,
    calls,
    setUnavailable: (value: boolean) => {
      unavailable = value
    },
  }
}

test('a second request leaves the original row, link, urgency and wait intact', async () => {
  await conversation(async ({ send, start, link, calls }) => {
    const host = start()
    await send('09:00', review)
    await host.scan()
    const [first] = (await host.list()).items
    await send('14:30', travel)
    await host.scan()
    const [second, original] = (await host.list()).items
    assert({
      given: 'two independent questions from the same sender',
      should: 'rank and link both independently and reuse the unchanged screen',
      actual: {
        original,
        different: first.id !== second.id,
        first: [first.summary, first.urgency, first.points, first.href],
        second: [second.summary, second.urgency, second.points, second.href],
        calls,
      },
      expected: {
        original: first,
        different: true,
        first: [review, 'high', 60, link],
        second: [travel, 'low', 100, link.replace('0100', '0200')],
        calls: { grouped: 1, assessed: [[review], [travel]] },
      },
    })
    const checked = await host.dismiss(second.id, second.version, 'responded')
    const restarted = start()
    await restarted.scan()
    const afterScan = await restarted.list()
    const score = await restarted.score()
    const undone = await restarted.undismiss(second.id)
    const dismissed = await restarted.dismiss(first.id, first.version)
    await restarted.scan()
    assert({
      given: 'a tick on the newer question, a restart, Undo and an X on the older one',
      should: 'change only the chosen request, its points and the reply count',
      actual: [
        checked.items,
        checked.todayPoints,
        score.today.replies,
        afterScan.items,
        undone.items,
        undone.todayPoints,
        dismissed.items,
        (await restarted.list()).items,
        calls.grouped,
      ],
      expected: [[first], 100, 1, [first], [second, first], 0, [second], [second], 1],
    })
  })
})

test('an interleaved reminder stays with its request and a sent reply clears only its own request', async () => {
  await conversation(async ({ send, start, calls, setUnavailable }) => {
    const host = start()
    await send('09:00', review)
    await send('14:30', travel)
    await host.scan()
    const [second, first] = (await host.list()).items
    await send('14:35', reminder)
    setUnavailable(true)
    await host.scan()
    const offline = await host.list()
    setUnavailable(false)
    await host.scan()
    const afterReminder = await host.list()
    const updated = afterReminder.items[1]
    assert({
      given: 'a follow-up to the first question arriving during a screening outage',
      should: 'keep both while offline, then move only the first timestamp without restarting its clock',
      actual: [
        offline.items,
        afterReminder.items[0],
        updated.id,
        updated.href,
        updated.points,
        updated.receivedLocal,
        calls.assessed.at(-1),
      ],
      expected: [[second, first], second, first.id, first.href, 60, '2025-03-15 14:35', [review, reminder]],
    })
    await send('14:40', approval, 'Sam Owner')
    await send('14:41', 'Thanks for the reminder.', 'Sam Owner')
    await host.scan()
    await start().scan()
    const partial = await host.list()
    await send('14:50', reviewed, 'Sam Owner')
    await host.scan()
    await host.scan()
    assert({
      given: 'a reply about travel, acknowledgment of a reminder and later a separate reply about the schedule',
      should: 'retain the schedule until answered and credit each exactly once at its own reply time',
      actual: [partial.items, partial.todayPoints, (await host.list()).items, (await host.score()).today],
      expected: [[updated], 100, [], { points: 160, replies: 2, quick: 1 }],
    })
  })
})

test('a conversation-level check followed by a delayed capture of the reply leaves an independent request open', async () => {
  await conversation(async ({ send, start }) => {
    await send('09:00', review)
    await send('14:30', travel)
    const old = start({
      version: () => 'old',
      assess: async ({ candidate }) => ({
        needsResponse: 1,
        ownerAddressed: 1,
        requestVersion: candidate.version,
      }),
    })
    await old.scan()
    const [combined] = (await old.list()).items
    await old.dismiss(combined.id, combined.version, 'responded')
    await send('14:59', approval, 'Sam Owner')
    await old.scan()
    const before = await old.list()
    const host = start()
    await host.scan()
    await host.scan()
    const after = await host.list()
    assert({
      given: 'the old scanner already removed both questions and credited the one reply',
      should: 'recover the overlooked question with its own wait and leave the previous credit alone',
      actual: [
        before.items,
        after.items.map((item) => [item.summary, item.points]),
        after.todayPoints,
        (await host.score()).today.replies,
      ],
      expected: [[], [[review, 60]], before.todayPoints, 1],
    })
  })
})

test('a correction, two checks in the same minute, and a new question are scoped to their own rows', async () => {
  await conversation(async ({ send, start }) => {
    const host = start()
    await send('14:30', review)
    await send('14:30', 'FYI, I still need your travel decision.')
    await host.scan()
    const [first] = (await host.list()).items
    const [missed] = await host.missed()
    await host.addMissed(missed.id, missed.version)
    await host.scan()
    const corrected = await host.list()
    await host.dismiss(first.id, first.version, 'responded')
    const both = await host.dismiss(missed.id, missed.version, 'responded')
    const score = await host.score()
    const undo = await host.undismiss(first.id)
    await send('14:50', 'Where should we hold the workshop?')
    await start().scan()
    const after = await host.list()
    assert({
      given: 'two requests with the same minute and sender, then a third request on a separate topic',
      should:
        'keep the correction independent, count two answers, and restore only the undone row alongside the new one',
      actual: [
        corrected.items.length,
        both.items,
        both.todayPoints,
        score.today.replies,
        undo.items,
        undo.todayPoints,
        after.items.map((item) => item.summary),
        await host.missed(),
      ],
      expected: [2, [], 200, 2, [first], 100, ['Where should we hold the workshop?', review], []],
    })
  })
})

test('a check that arrives during grouping stays on its own request', async () => {
  await conversation(async ({ send, start }) => {
    const host = start()
    await send('09:00', review)
    await host.scan()
    const [first] = (await host.list()).items
    await send('14:30', travel)
    const scanning = start({
      version: () => 'test',
      group: async () => {
        await host.dismiss(first.id, first.version, 'responded')
        return { parents: [0, 1], answers: [null, null] }
      },
      assess: async () => ({ needsResponse: 1, ownerAddressed: 1 }),
    })
    await scanning.scan()
    await host.scan()
    const after = await host.list()
    assert({
      given: 'the first checkbox is clicked while an independent request is being grouped',
      should: 'retain that action without hiding the new request or resetting the old wait',
      actual: [after.items.map((item) => item.summary), after.todayPoints],
      expected: [[travel], 60],
    })
  })
})
