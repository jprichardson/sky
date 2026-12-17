import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { dayActionDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { Instant, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { resolveNeedsResponseSlackPermalink } from './slackPermalink.ts'
import { createNeedsResponseHost } from './store.ts'
import type { NeedsResponseScreen } from './types.ts'

test('a request survives a flexible follow-up, cache reuse and a manual correction, until the owner replies', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-nr-exchange-'))
  try {
    const today = new PlainDate('2025-03-15')
    const dir = path.join(root, 'time', dayActionDir('message', today))
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, '10-00_WhatsApp_Jane.md')
    const request = 'Let’s try the new hiking trail next month.'
    const message = (time: string, text: string, who = 'Jane Doe') => `## ${today} ${time} - **${who}**\n\n${text}\n\n`
    const start =
      '---\nmedium: WhatsApp\nfrom: Jane Doe\nchat: "!trail"\naccount: whatsapp\ntz: UTC\n---\n\n' +
      message('10:00', 'Did you see the forecast?') +
      message('10:05', 'Yes, sunny!', 'Sam Owner')
    const followUp = message('10:20', 'No hurry.')
    await writeFile(file, start + followUp)
    const calls: { bodies: string[]; examples?: string[] }[] = []
    let policy = 'v1'
    const screen: NeedsResponseScreen = {
      version: () => policy,
      assess: async ({ candidate, examples }) => {
        const bodies = candidate.unanswered.map((turn) => turn.body)
        calls.push({ bodies, examples })
        return {
          needsResponse: policy === 'v1' && bodies.includes(request) ? 0.85 : 0.2,
          ownerAddressed: 1,
          urgency: 'low',
          requestVersion: candidate.unanswered[0].version,
        }
      },
    }
    const createHost = () =>
      createNeedsResponseHost({
        stateDir: path.join(root, 'state'),
        markdownBaseDir: root,
        timeDir: path.join(root, 'time'),
        getOwnerNames: async () => ['Sam Owner'],
        getSenderLookup: () => ({}),
        getTimezone: () => 'UTC',
        now: () => Instant.from('2025-03-15T12:00:00Z'),
        today: () => today,
        createScreen: async () => screen,
      })
    const host = createHost()
    await host.scan()
    const [onlyFollowUp] = await host.missed()
    // A late capture fills in the request while the latest message stays identical.
    const exchange = start + message('10:20', request) + followUp
    await writeFile(file, exchange)
    await host.scan()
    await host.scan()
    const [listed] = (await host.list()).items
    assert({
      given: 'a request captured late and a timing qualifier after the owner’s last reply',
      should: 're-screen once, quote the request, preserve the newest identity and keep the usual points',
      actual: [calls.map((call) => call.bodies), listed.version, listed.summary, listed.urgency, listed.points],
      expected: [[['No hurry.'], [request, 'No hurry.']], onlyFollowUp.version, request, 'low', 80],
    })

    policy = 'v2'
    await host.scan()
    const [missed] = await host.missed()
    const stale = await host.addMissed(missed.id, 'obsolete')
    const added = await host.addMissed(missed.id, missed.version)
    await host.addMissed(missed.id, missed.version)
    const reopened = createHost()
    await reopened.scan()
    assert({
      given: 'an outdated choice, then two clicks adding the same skipped version and a fresh host',
      should: 'accept the current choice once and retain it across a cached negative screen',
      actual: [
        stale,
        added?.items.length,
        (await reopened.list()).items.map((item) => item.summary),
        await reopened.missed(),
      ],
      expected: [null, 1, [request], []],
    })

    await writeFile(file, exchange + message('10:30', 'Saturday works.', 'Sam Owner') + message('10:31', 'Thanks!'))
    await reopened.scan()
    const afterReply = await reopened.list()
    assert({
      given: 'the owner replies and receives an acknowledgment',
      should: 'retire the manual override, share one example separately, and screen only the new message',
      actual: [afterReply.items, calls.at(-1), await reopened.addMissed(missed.id, missed.version)],
      expected: [[], { bodies: ['Thanks!'], examples: [request] }, null],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('NeedsResponseHost screens, ranks by available points then sender score, restores dismissed items and expires old waits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-nr-store-'))
  try {
    const today = new PlainDate('2025-03-15')
    const twoDaysAgo = today.addDays(-2)
    const grid = 'https://atlas.enterprise.slack.com'
    let now = Instant.from('2025-03-15T16:00:00Z')

    const writeMsg = async (day: PlainDate, file: string, content: string) => {
      const full = path.join(root, 'time', dayActionDir('message', day), file)
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, content)
      return full
    }

    // A high-scoring contact with 20 points left to earn.
    await writeMsg(
      twoDaysAgo,
      '10-00_Slack_Jane.md',
      `---
medium: Slack
from: Jane Doe
link: https://example.slack.com/archives/D1/p1741860000000100
tz: UTC
---

## 2025-03-13 10:00 - Jane Doe

Can you sign off on the budget?
`,
    )

    // A lower-scoring contact with 80 points left to earn.
    const alexFile = await writeMsg(
      today,
      '14-00_Slack_Alex.md',
      `---
medium: Slack
from: Alex Rivera
link: ${grid}/archives/D2/p1742047200000100
tz: UTC
---

## 2025-03-15 14:00 - Alex Rivera

Quick question about Monday's agenda?
`,
    )

    // FYI message that Jev rejects
    await writeMsg(
      today,
      '13-00_Slack_Maya.md',
      `---
medium: Slack
from: Maya Lin
link: https://example.slack.com/archives/D3/p1742043600000100
tz: UTC
---

## 2025-03-15 13:00 - Maya Lin

Sounds good, thanks!
`,
    )

    // An iMessage from an unscored Mac Contact also worth 80 points.
    await writeMsg(
      today,
      '14-30_iMessage_Casey.md',
      `---
medium: iMessage
from: Casey Arden
to: Sam Owner
previous: 01/actions/messages/10-00_iMessage_Casey.md
chat: "!imsg-casey"
account: imessage
tz: UTC
---

## 2025-03-15 14:30 - **Casey Arden**

Are you open to a quick call this week?
`,
    )

    // Unregistered stranger (raw phone number, score 0, no profile, owner didn't participate -> never sent to Jev)
    await writeMsg(
      today,
      '12-00_iMessage_Stranger.md',
      `---
medium: iMessage
from: +1-555-888-7777
chat: "!stranger-1"
account: imessage
tz: UTC
---

## 2025-03-15 12:00 — **+1-555-888-7777**

Hello are you looking to sell your property?
`,
    )

    const screenedSenders: string[] = []
    const alexExchanges: string[][] = []
    const slackRequests: { method: string; params: Record<string, unknown> }[] = []
    let slackMessages: { ts: string; thread_ts: string }[] = []
    const scores = new Map<string, number>([
      ['jane doe', 500],
      ['alex rivera', 40],
      ['maya lin', 200],
    ])

    const host = createNeedsResponseHost({
      stateDir: path.join(root, 'state', 'needs-response'),
      markdownBaseDir: root,
      timeDir: path.join(root, 'time'),
      getOwnerNames: async () => ['Sam Owner', 'Sam'],
      getSenderLookup: () => ({
        scoreLookup: (name) => scores.get(name.toLowerCase()) ?? 0,
        macContacts: {
          resolve: () => null,
          hasContactName: (name) => name.toLowerCase() === 'casey arden',
        },
      }),
      getTimezone: () => 'UTC',
      now: () => now,
      today: () => today,
      resolveSlackPermalink: (workspace, channel, ts) =>
        resolveNeedsResponseSlackPermalink(workspace, channel, ts, async (method, params) => {
          slackRequests.push({ method, params })
          return { messages: slackMessages }
        }),
      createScreen: async () => ({
        version: () => 'test-screen-v1',
        assess: async ({ candidate }) => {
          screenedSenders.push(candidate.senderName)
          if (candidate.senderName === 'Alex Rivera') alexExchanges.push(candidate.unanswered.map((turn) => turn.body))
          if (candidate.senderName === 'Maya Lin') {
            return { needsResponse: 0.05, ownerAddressed: 0.9 }
          }
          return { needsResponse: 0.9, ownerAddressed: 0.95 }
        },
      }),
    })

    const report1 = await host.scan()
    const list1 = await host.list()

    assert({
      given: 'five captured conversations (two scored, one Mac Contact iMessage, one FYI, one raw-number stranger)',
      should: 'skip the stranger, filter out the FYI, and rank the two 80-point replies by sender score ahead of Jane',
      actual: {
        screenedCount: report1.screened,
        screenedSenders: screenedSenders.sort(),
        listed: list1.items.map(({ sender, points, personScore, inMacContacts }) => [
          sender,
          points,
          personScore,
          Boolean(inMacContacts),
        ]),
      },
      expected: {
        screenedCount: 4,
        screenedSenders: ['Alex Rivera', 'Casey Arden', 'Jane Doe', 'Maya Lin'],
        listed: [
          ['Alex Rivera', 80, 40, false],
          ['Casey Arden', 80, 0, true],
          ['Jane Doe', 20, 500, false],
        ],
      },
    })

    // Dismiss Alex -> disappears; undismiss -> returns; dismiss again -> disappears.
    const alex = list1.items.find((item) => item.sender === 'Alex Rivera')!
    const afterDismiss = await host.dismiss(alex.id, alex.version)
    const afterUndo = await host.undismiss(alex.id)
    await host.dismiss(alex.id, alex.version)

    assert({
      given: 'dismissing and undoing an item',
      should: 'hide it immediately on dismiss and restore its rank on undo',
      actual: [afterDismiss.items.map((i) => i.sender), afterUndo.items.map((i) => i.sender)],
      expected: [
        ['Casey Arden', 'Jane Doe'],
        ['Alex Rivera', 'Casey Arden', 'Jane Doe'],
      ],
    })

    // Alex sends a NEW follow-up message -> version changes -> resurfaces automatically!
    await writeFile(
      alexFile,
      `---
medium: Slack
from: Alex Rivera
link: ${grid}/archives/D2/p1742047200000100
tz: UTC
---

## Conversation

### 2025-03-15 14:00 - Alex Rivera

Quick question about Monday's agenda?

<a id="message-slack-D2-1742052600-000200"></a>

### 2025-03-15 15:30 - Alex Rivera

Bumping this — need an answer before 5pm!
`,
    )
    const report2 = await host.scan()
    const list2 = await host.list()
    const replyLink = `${grid}/messages/D2/p1742052600000200`

    assert({
      given: 'the owner dismissed the original request before a follow-up',
      should: 'keep the cleared request outside the new exchange',
      actual: alexExchanges.at(-1),
      expected: ['Bumping this — need an answer before 5pm!'],
    })

    assert({
      given: 'a previously dismissed sender follows up with a new message',
      should: 're-screen only the changed thread, resurface it, and use the browser link while Slack has no record',
      actual: [report2.screened, list2.items.map((i) => i.sender), list2.items.find((i) => i.id === alex.id)?.href],
      expected: [1, ['Alex Rivera', 'Casey Arden', 'Jane Doe'], `${replyLink}?skip_today=1`],
    })

    slackMessages = [{ ts: '1742052600.000200', thread_ts: '1742047200.000100' }]
    await host.scan()
    await host.scan()
    assert({
      given: 'Slack returns the exact Enterprise Grid reply and its parent after a retry',
      should: 'expose the browser link with thread context and reuse it on later scans',
      actual: {
        href: (await host.list()).items.find((i) => i.id === alex.id)?.href,
        requests: slackRequests,
      },
      expected: {
        href: `${replyLink}?thread_ts=1742047200.000100&skip_today=1`,
        requests: Array.from({ length: 2 }, () => ({
          method: 'conversations.replies',
          params: { channel: 'D2', ts: '1742052600.000200', limit: 1 },
        })),
      },
    })

    // Advance clock past 7 days for Jane (received 2025-03-13 10:00 -> expires 2025-03-20 10:00).
    now = Instant.from('2025-03-20T12:00:00Z')
    const afterExpiry = await host.list()

    assert({
      given: 'clock moves past 7 days from Jane’s message while Casey and Alex are still within 7 days',
      should: 'expire Jane automatically while keeping Casey and Alex visible',
      actual: afterExpiry.items.map((i) => i.sender),
      expected: ['Alex Rivera', 'Casey Arden'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('NeedsResponseHost scores replies: a tick or a reply earns the message, a follow-up keeps the clock, the X earns nothing', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-nr-score-'))
  try {
    const today = new PlainDate('2025-03-15')
    let now = Instant.from('2025-03-15T09:30:00Z')
    let day = today

    const slackDm = (channel: string, turns: Array<[time: string, who: string, text: string]>) =>
      `---\nmedium: Slack\nfrom: ${turns[0][1]}\nlink: https://example.slack.com/archives/${channel}/p1742029200000100\ntz: UTC\n---\n\n` +
      turns.map(([time, who, text]) => `## 2025-03-15 ${time} - ${who}\n\n${text}\n`).join('\n')
    const write = async (file: string, content: string) => {
      const full = path.join(root, 'time', dayActionDir('message', today), file)
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, content)
    }

    await write('09-00_Slack_Jane.md', slackDm('D1', [['09:00', 'Jane Doe', 'Can you sign off on the budget?']]))
    await write('09-10_Slack_Alex.md', slackDm('D2', [['09:10', 'Alex Rivera', 'Which day works for the review?']]))
    await write('09-25_Slack_Pat.md', slackDm('D4', [['09:25', 'Pat Kim', 'Did you see the Atlas notes?']]))
    await write('09-26_Slack_Lee.md', slackDm('D6', [['09:26', 'Lee Wong', 'Can we move Thursday?']]))
    const casey = (turns: string) =>
      `---\nmedium: iMessage\nfrom: Casey Arden\nto: Sam Owner\nchat: "!imsg-casey"\naccount: imessage\ntz: UTC\n---\n\n${turns}`
    await write('09-20_iMessage_Casey.md', casey('## 2025-03-15 09:20 - **Casey Arden**\n\nAre you free for a call?\n'))

    const scores = new Map<string, number>([
      ['jane doe', 500],
      ['alex rivera', 40],
      ['pat kim', 30],
      ['lee wong', 20],
    ])
    const host = createNeedsResponseHost({
      stateDir: path.join(root, 'state', 'needs-response'),
      markdownBaseDir: root,
      timeDir: path.join(root, 'time'),
      getOwnerNames: async () => ['Sam Owner', 'Sam'],
      getSenderLookup: () => ({ scoreLookup: (name) => scores.get(name.toLowerCase()) ?? 0 }),
      getTimezone: () => 'UTC',
      now: () => now,
      today: () => day,
      createScreen: async () => ({
        version: () => 'test-screen-v1',
        assess: async () => ({ needsResponse: 0.9, ownerAddressed: 0.95 }),
      }),
    })
    const bySender = (items: Awaited<ReturnType<typeof host.list>>['items'], sender: string) =>
      items.find((item) => item.sender === sender)!

    await host.scan()
    const first = await host.list()

    assert({
      given: 'five fresh messages, none answered',
      should: 'be worth 100 each, with under an hour waited and nothing earned yet',
      actual: {
        points: first.items.map((item) => item.points),
        fresh: first.items.every((item) => item.ageHours < 1),
        todayPoints: first.todayPoints,
      },
      expected: { points: [100, 100, 100, 100, 100], fresh: true, todayPoints: 0 },
    })

    now = Instant.from('2025-03-15T10:05:00Z')
    assert({
      given: 'only the highest-scoring sender’s message has crossed the first point drop since the scan',
      should: 'move it below every 100-point reply on the next list read',
      actual: (await host.list()).items.map(({ sender, points }) => [sender, points]),
      expected: [
        ['Alex Rivera', 100],
        ['Pat Kim', 100],
        ['Lee Wong', 100],
        ['Casey Arden', 100],
        ['Jane Doe', 80],
      ],
    })

    // Alex follows up in the afternoon: the message changes, the wait does not start over.
    await write(
      '09-10_Slack_Alex.md',
      slackDm('D2', [
        ['09:10', 'Alex Rivera', 'Which day works for the review?'],
        ['14:45', 'Alex Rivera', 'Any update on this?'],
      ]),
    )
    now = Instant.from('2025-03-15T15:00:00Z')
    await host.scan()
    const afterFollowUp = await host.list()
    const alex = bySender(afterFollowUp.items, 'Alex Rivera')

    assert({
      given: 'a follow-up from the sender five and a half hours in',
      should: 'keep the clock running from the first message, now past the 1-hour and 4-hour marks',
      actual: {
        receivedAt: alex.receivedAt,
        ageHours: alex.ageHours,
        points: alex.points,
        dropsInMinutes: alex.dropsInMinutes,
      },
      expected: {
        receivedAt: '2025-03-15T14:45:00Z',
        ageHours: 5.8,
        points: 60,
        dropsInMinutes: 370,
      },
    })

    // The tick earns what the message is worth now; Undo takes it back; the X earns nothing.
    const jane = bySender(afterFollowUp.items, 'Jane Doe')
    const ticked = await host.dismiss(jane.id, jane.version, 'responded')
    const undone = await host.undismiss(jane.id)
    const tickedAgain = await host.dismiss(jane.id, jane.version, 'responded')
    const pat = bySender(afterFollowUp.items, 'Pat Kim')
    const crossed = await host.dismiss(pat.id, pat.version)

    assert({
      given: 'a tick six hours in, an Undo, the tick again, then another message cleared with the X',
      should: 'earn 60 for the tick, return to 0 on Undo, earn 60 again, and add nothing for the X',
      actual: [ticked.todayPoints, undone.todayPoints, tickedAgain.todayPoints, crossed.todayPoints],
      expected: [60, 0, 60, 60],
    })

    // Sky finds two replies in the conversations themselves: one to a listed message, one that never reached the list.
    await write(
      '09-20_iMessage_Casey.md',
      casey(
        '## 2025-03-15 09:20 - **Casey Arden**\n\nAre you free for a call?\n\n## 2025-03-15 10:00 - **Sam Owner**\n\nYes, calling at 11.\n',
      ),
    )
    await write(
      '15-00_Slack_Maya.md',
      slackDm('D5', [
        ['15:00', 'Maya Lin', 'Lunch tomorrow?'],
        ['15:05', 'Sam Owner', 'Yes!'],
        ['15:06', 'Maya Lin', 'Noon?'],
        ['15:07', 'Sam Owner', 'Perfect.'],
      ]),
    )
    now = Instant.from('2025-03-15T15:10:00Z')
    await host.scan()
    const afterReplies = await host.list()

    assert({
      given: 'a reply sent 40 minutes after a listed message, and a quick back-and-forth Sky never listed',
      should: 'take the answered message off the list and earn 100 for each conversation, once',
      actual: {
        waiting: afterReplies.items.map((item) => item.sender).sort(),
        todayPoints: afterReplies.todayPoints,
        weekPoints: afterReplies.weekPoints,
      },
      expected: { waiting: ['Alex Rivera', 'Lee Wong'], todayPoints: 260, weekPoints: 260 },
    })

    // Alex gets an answer late in the evening: more than 12 hours after the first message.
    await write(
      '09-10_Slack_Alex.md',
      slackDm('D2', [
        ['09:10', 'Alex Rivera', 'Which day works for the review?'],
        ['14:45', 'Alex Rivera', 'Any update on this?'],
        ['21:30', 'Sam Owner', 'Tuesday works.'],
      ]),
    )
    now = Instant.from('2025-03-15T21:40:00Z')
    await host.scan()
    const score = await host.score()

    assert({
      given: 'a reply 12 hours and 20 minutes after the first message',
      should: 'earn 40 from the first message, and add the day up with no cap',
      actual: { today: score.today, week: score.week, waits: score.waits, days: score.days.length },
      expected: {
        today: { points: 300, replies: 4, quick: 2 },
        week: { points: 300, replies: 4 },
        waits: [2, 0, 1, 1, 0, 0],
        days: 30,
      },
    })

    // A week on, Lee never got a reply. Pat was cleared with the X, so Pat is not counted as ignored.
    now = Instant.from('2025-03-22T10:00:00Z')
    day = new PlainDate('2025-03-22')
    await host.scan()
    const weekLater = await host.score()
    const listWeekLater = await host.list()

    assert({
      given: 'seven days with no reply to one message, and another that was cleared with the X',
      should: 'record only the unanswered one as no reply, worth nothing, with the old points out of the last 7 days',
      actual: {
        waits: weekLater.waits,
        today: weekLater.today.points,
        list: [listWeekLater.todayPoints, listWeekLater.weekPoints],
      },
      expected: { waits: [0, 0, 0, 0, 0, 1], today: 0, list: [0, 0] },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('NeedsResponseHost counts a reply for the notebook day that is still open past midnight', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-nr-openday-'))
  try {
    const openDay = new PlainDate('2025-03-15')
    // Half past midnight on the calendar, and the notebook is still on the 15th.
    const now = Instant.from('2025-03-16T00:30:00Z')
    const full = path.join(root, 'time', dayActionDir('message', openDay), '23-50_Slack_Jane.md')
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(
      full,
      `---\nmedium: Slack\nfrom: Jane Doe\nlink: https://example.slack.com/archives/D1/p1742029200000100\ntz: UTC\n---\n\n## 2025-03-15 23:50 - Jane Doe\n\nStill up? Can you confirm the Atlas date?\n`,
    )

    const host = createNeedsResponseHost({
      stateDir: path.join(root, 'state', 'needs-response'),
      markdownBaseDir: root,
      timeDir: path.join(root, 'time'),
      getOwnerNames: async () => ['Sam Owner', 'Sam'],
      getSenderLookup: () => ({ scoreLookup: () => 100 }),
      getTimezone: () => 'UTC',
      getDayOf: () => () => openDay.ymd,
      now: () => now,
      today: () => openDay,
      createScreen: async () => ({
        version: () => 'test-screen-v1',
        assess: async () => ({ needsResponse: 0.9, ownerAddressed: 0.95 }),
      }),
    })

    await host.scan()
    const [jane] = (await host.list()).items
    const ticked = await host.dismiss(jane.id, jane.version, 'responded')
    const score = await host.score()

    assert({
      given: 'a tick at half past midnight while the notebook day is still the day before',
      should: 'count the points for the open day, which is the last of the 30 days shown',
      actual: {
        todayPoints: ticked.todayPoints,
        today: score.today,
        lastDay: score.days.at(-1),
      },
      expected: {
        todayPoints: 100,
        today: { points: 100, replies: 1, quick: 1 },
        lastDay: { date: '2025-03-15', points: 100, replies: 1 },
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('NeedsResponseHost asks again only about the conversations whose screen version changed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-nr-versions-'))
  try {
    const today = new PlainDate('2025-03-15')
    const dir = path.join(root, 'time', dayActionDir('message', today))
    await mkdir(dir, { recursive: true })
    await writeFile(
      path.join(dir, '10-00_Slack_Jane.md'),
      `---
medium: Slack
from: Jane Doe
link: https://example.slack.com/archives/D1/p1742032800000100
tz: UTC
---

## 2025-03-15 10:00 - Jane Doe

Can you sign off on the budget?
`,
    )
    await writeFile(
      path.join(dir, '11-00_Slack_Atlas.md'),
      `---
medium: Slack
from: Alex Rivera
channel: atlas
link: https://example.slack.com/archives/C1/p1742032800000200
tz: UTC
---

## 2025-03-15 10:00 - Sam Owner

Where are we on the launch?

## 2025-03-15 11:00 - Alex Rivera

Can you confirm the date?
`,
    )

    let oneToOneVersion = 'one-to-one-v1'
    const asked: string[] = []
    const host = createNeedsResponseHost({
      stateDir: path.join(root, 'state', 'needs-response'),
      markdownBaseDir: root,
      timeDir: path.join(root, 'time'),
      getOwnerNames: async () => ['Sam Owner', 'Sam'],
      getSenderLookup: () => ({ scoreLookup: () => 100 }),
      getTimezone: () => 'UTC',
      now: () => Instant.from('2025-03-15T12:00:00Z'),
      today: () => today,
      createScreen: async () => ({
        version: (candidate) => (candidate.kind === 'dm' ? oneToOneVersion : 'everything-else-v1'),
        assess: async ({ candidate }) => {
          asked.push(`${candidate.kind}:${candidate.senderName}`)
          return { needsResponse: 0.9, ownerAddressed: 0.95 }
        },
      }),
    })

    await host.scan()
    await host.scan()
    const first = [...asked].sort()
    oneToOneVersion = 'one-to-one-v2'
    await host.scan()

    assert({
      given: 'a one-to-one message and a channel thread, then a new screen version for one-to-one conversations only',
      should: 'ask about each once, then ask again only about the one-to-one message',
      actual: { first, afterTheChange: asked.slice(first.length) },
      expected: { first: ['dm:Jane Doe', 'thread:Alex Rivera'], afterTheChange: ['dm:Jane Doe'] },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the list says which messages came in today, and the day turns full once each of its messages had an answer in time', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-nr-moon-'))
  try {
    const monday = new PlainDate('2025-03-17')
    const tuesday = monday.addDays(1)
    const starts: Record<string, string> = {
      [monday.ymd]: '2025-03-17T08:00:00Z',
      [tuesday.ymd]: '2025-03-18T03:40:00Z',
    }
    let today = monday
    let now = '2025-03-17T12:00:00Z'
    let leftAt: number | null = null

    // One direct chat with one request in it, and the owner's reply when there is one.
    const chat = async (name: string, day: PlainDate, time: string, reply?: string) => {
      const dir = path.join(root, 'time', dayActionDir('message', day))
      await mkdir(dir, { recursive: true })
      const turn = (at: string, who: string, text: string) => `## ${day} ${at} - **${who}**\n\n${text}\n\n`
      await writeFile(
        path.join(dir, `${time.replace(':', '-')}_WhatsApp_${name}.md`),
        `---\nmedium: WhatsApp\nfrom: ${name} Doe\nchat: "!${name}"\naccount: whatsapp\ntz: UTC\n---\n\n` +
          turn(time, `${name} Doe`, 'Can you send the plan?') +
          (reply ? turn(reply, 'Sam Owner', 'Sent.') : ''),
      )
    }
    const host = createNeedsResponseHost({
      stateDir: path.join(root, 'state'),
      markdownBaseDir: root,
      timeDir: path.join(root, 'time'),
      getOwnerNames: async () => ['Sam Owner'],
      getSenderLookup: () => ({ macContacts: { resolve: () => null, hasContactName: () => true } }),
      getTimezone: () => 'UTC',
      getDays: async () => ({
        startOf: (date) => (starts[date] && date <= today.ymd ? Instant.from(starts[date]).epochMilliseconds : null),
        leftAt: (date) => (date === monday.ymd ? leftAt : null),
      }),
      now: () => Instant.from(now),
      today: () => today,
      createScreen: async () => ({
        version: () => 'v1',
        assess: async () => ({ needsResponse: 0.9, ownerAddressed: 1 }),
      }),
    })
    const shape = async () => {
      const { items, tonight } = await host.list()
      return [items.map((item) => [item.sender, Boolean(item.today)]).sort(), tonight?.answered]
    }

    await chat('Casey', monday.addDays(-1), '09:00')
    await chat('Jane', monday, '10:00')
    await host.scan()
    const noon = await shape()
    const jane = (await host.list()).items.find((item) => item.sender === 'Jane Doe')!
    await host.dismiss(jane.id, jane.version, 'responded')
    const ticked = await shape()
    await host.undismiss(jane.id)
    const undone = await shape()
    await host.dismiss(jane.id, jane.version, 'responded')
    assert({
      given: 'a message from the day before and one from today, then a tick, Undo, and the tick again',
      should: 'mark only today’s, and count its answer for as long as the tick stands',
      actual: [noon, ticked, undone],
      expected: [
        [
          [
            ['Casey Doe', false],
            ['Jane Doe', true],
          ],
          0,
        ],
        [[['Casey Doe', false]], 1],
        [
          [
            ['Casey Doe', false],
            ['Jane Doe', true],
          ],
          0,
        ],
      ],
    })

    // Alex writes in the evening, the owner leaves, and Tuesday begins on its own in the night.
    await chat('Alex', monday, '22:00')
    now = '2025-03-17T22:30:00Z'
    await host.scan()
    leftAt = Instant.from('2025-03-17T22:40:00Z').epochMilliseconds
    today = tuesday
    now = '2025-03-18T03:45:00Z'
    await host.scan()
    const overnight = [await host.moon(monday.ymd), await shape()]
    // The reply went out from a phone at 23:10, and only now does the conversation reach the Mac.
    await chat('Alex', monday, '22:00', '23:10')
    now = '2025-03-18T07:00:00Z'
    await host.scan()
    assert({
      given: 'a late reply from a phone that Sky finds the next morning',
      should: 'leave the day short at first, then make it full and the month’s moon',
      actual: {
        overnight,
        morning: await host.moon(monday.ymd),
        tonight: (await host.list()).tonight,
        before: await host.moon('2025-03-16'),
      },
      expected: {
        overnight: [
          null,
          [
            [
              ['Alex Doe', false],
              ['Casey Doe', false],
            ],
            0,
          ],
        ],
        morning: { answered: 2, earlier: [] },
        tonight: {
          day: tuesday.ymd,
          answered: 0,
          moons: [{ month: '2025-03', day: monday.ymd, answered: 2 }],
          since: '2025-03',
        },
        before: null,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
