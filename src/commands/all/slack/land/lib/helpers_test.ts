import * as path from 'node:path'
import type { AgentSlackMessage } from '#commands/all/slack/cli/lib/agent-slack/types.ts'
import type { SlackCaptureFile } from '#commands/all/slack/lib/voiceFiles.ts'
import { justBefore } from '#commands/all/slack/pull/lib/ts.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { toCaptureMessages } from './convert.ts'
import { type ConversationReader, readConversation } from './feed.ts'
import { messageLink } from './links.ts'
import { LAND_RUNS_KEPT, parseLandState, readLandState, serializeLandState, writeLandState } from './state.ts'

test('messageLink builds archive/thread links and justBefore steps back one microsecond', () => {
  assert({
    given: 'root/reply archive links and Slack timestamps with/without micros',
    should: 'build canonical archive links and step timestamps back by one microsecond',
    actual: {
      links: [
        messageLink('https://atlas.slack.com', 'C0ATLAS0001', '1760000000.000100'),
        messageLink('https://atlas.slack.com/', 'C0ATLAS0001', '1760000100.000200', '1760000000.000100'),
        messageLink('https://atlas.slack.com', 'C0ATLAS0001', '1760000000.000100', '1760000000.000100'),
      ],
      before: [justBefore('1760000000.000100'), justBefore('1760000000.000000'), justBefore('1760000000')],
    },
    expected: {
      links: [
        'https://atlas.slack.com/archives/C0ATLAS0001/p1760000000000100',
        'https://atlas.slack.com/archives/C0ATLAS0001/p1760000100000200?thread_ts=1760000000.000100&cid=C0ATLAS0001',
        'https://atlas.slack.com/archives/C0ATLAS0001/p1760000000000100',
      ],
      before: ['1760000000.000099', '1759999999.999999', '1759999999.999999'],
    },
  })
})

test('landing state round-trips cursors as strings, drops incomplete runs, and trims history', async () => {
  const run = { at: '2026-10-20 09:14', threads: 2, conversations: 1, docs: 3, known: 4, errors: 0, seconds: 12 }
  const state = { feedCursor: '1760000000.000100', ownCursor: '1760000050.000000', runs: [run] }
  const serialized = serializeLandState(state)
  const many = { runs: Array.from({ length: LAND_RUNS_KEPT + 2 }, (_, i) => ({ ...run, docs: i })) }
  const file = path.join(await makeTempDir({ prefix: 'sky-slack-land-' }), 'land.yaml')
  await writeLandState(file, state)

  assert({
    given: 'serialized state, missing/malformed YAML, oversized run history, and disk persistence',
    should: 'quote number-like cursors, drop runs missing timestamps, cap run count, and round-trip on disk',
    actual: {
      roundTrip: parseLandState(serialized),
      quoted: /['"]1760000000\.000100['"]/.test(serialized),
      edgeCases: [
        parseLandState(undefined),
        parseLandState("feedCursor: '1'\n"),
        parseLandState('runs:\n  - docs: 3\n  - at: 2026-10-20 09:14\n    docs: 2\n'),
      ],
      keptDocs: parseLandState(serializeLandState(many)).runs.map((entry) => entry.docs),
      fromDisk: await readLandState(file),
    },
    expected: {
      roundTrip: state,
      quoted: true,
      edgeCases: [
        { runs: [] },
        { feedCursor: '1', runs: [] },
        { runs: [{ at: '2026-10-20 09:14', threads: 0, conversations: 0, docs: 2, known: 0, errors: 0, seconds: 0 }] },
      ],
      keptDocs: Array.from({ length: LAND_RUNS_KEPT }, (_, i) => i),
      fromDisk: state,
    },
  })
})

test('toCaptureMessages names people, keeps times in the notebook zone, and carries files through enrichment', async () => {
  const messages: AgentSlackMessage[] = [
    { channel_id: 'D0ATLAS0001', ts: '1760000000.000100', author: { user_id: 'U0JANE' }, content: 'Hi @U0JOE' },
    {
      channel_id: 'D0ATLAS0001',
      ts: '1760000100.000200',
      author: { user_id: 'U0JOE' },
      content: 'A memo',
      files: [{ name: 'memo.m4a', mimetype: 'audio/mp4', path: '/tmp/F0MEMO01.m4a' }],
    },
    { channel_id: 'D0ATLAS0001', ts: '1760000200.000300', author: { bot_id: 'B0BOT' }, content: 'Build passed' },
  ]
  const enriched: string[] = []
  const actual = await toCaptureMessages(messages, {
    workspace: 'https://atlas.slack.com',
    timezone: 'UTC',
    names: {
      users: new Map([
        ['U0JANE', 'Jane Doe'],
        ['U0JOE', 'Joe Bloggs'],
      ]),
      channels: new Map(),
      usergroups: new Map(),
    },
    enrich: async (files) => {
      enriched.push(...files.map((file) => file.id ?? '?'))
      return files.map(
        (file): SlackCaptureFile => ({
          ...file,
          voiceMemo: { workspaceUrl: 'https://atlas.slack.com' },
          mode: 'hosted',
        }),
      )
    },
  })
  assert({
    given: 'a mention, a message with a voice memo, and a bot',
    should: 'resolve names, enrich the file once by id, and name bots by id',
    actual: [
      enriched,
      actual.map((message) => [message.timeLabel, message.userName ?? message.userId, message.text]),
      actual[1].files?.map((file) => [file.id, Boolean(file.voiceMemo), file.mode, file.sourceUrl]),
      actual[2].userId,
    ],
    expected: [
      ['F0MEMO01'],
      [
        ['2025-10-09 08:53', 'Jane Doe', 'Hi @Joe Bloggs'],
        ['2025-10-09 08:55', 'Joe Bloggs', 'A memo'],
        ['2025-10-09 08:56', 'bot B0BOT', 'Build passed'],
      ],
      [['F0MEMO01', true, 'hosted', 'https://atlas.slack.com/archives/D0ATLAS0001/p1760000100000200']],
      undefined,
    ],
  })
})

test('readConversation fetches new replies under older named threads, skips deleted threads, and surfaces other errors', async () => {
  const msg = (ts: string, extra: Partial<AgentSlackMessage> = {}): AgentSlackMessage => ({
    channel_id: 'D0JANE',
    ts,
    ...extra,
  })
  const CURSOR = '1759900000.000100'
  const makeReader = (
    threads: Record<string, AgentSlackMessage[] | Error>,
  ): ConversationReader & { reads: string[] } => {
    const reads: string[] = []
    return {
      reads,
      history: async (oldest) => {
        reads.push(`history ${oldest}`)
        return [
          msg('1759900100.000100', { thread_ts: '1759900100.000100', latest_reply: '1759900200.000100' }),
          msg('1759900300.000100'),
        ]
      },
      thread: async (root) => {
        reads.push(`thread ${root}`)
        const thread = threads[root]
        if (thread instanceof Error) throw thread
        return thread ?? []
      },
    }
  }

  const slack = makeReader({
    '1759900100.000100': [msg('1759900100.000100'), msg('1759900200.000100')],
    '1759800000.000100': [msg('1759800000.000100'), msg('1759850000.000100'), msg('1759900400.000100')],
  })
  const fetched = await readConversation(slack, CURSOR, ['1759800000.000100'])
  const gone = await readConversation(
    makeReader({
      '1759900100.000100': [msg('1759900200.000100')],
      '1759800000.000100': new Error('agent-slack message list --thread-ts failed: thread_not_found'),
    }),
    CURSOR,
    ['1759800000.000100'],
  )
  const limited = await readConversation(
    makeReader({ '1759800000.000100': new Error('agent-slack message list --thread-ts failed: ratelimited') }),
    CURSOR,
    ['1759800000.000100'],
  ).catch((error: Error) => error.message)

  assert({
    given: 'new messages, older named threads, a deleted thread, and a rate-limited thread',
    should: 'read each thread once oldest-first, skip deleted threads, and propagate other failures',
    actual: {
      reads: slack.reads,
      fetched: fetched.map((m) => m.ts),
      gone: gone.map((m) => m.ts),
      limited,
    },
    expected: {
      reads: [`history ${CURSOR}`, 'thread 1759900100.000100', 'thread 1759800000.000100'],
      fetched: ['1759900100.000100', '1759900200.000100', '1759900300.000100', '1759900400.000100'],
      gone: ['1759900100.000100', '1759900200.000100', '1759900300.000100'],
      limited: 'agent-slack message list --thread-ts failed: ratelimited',
    },
  })
})
