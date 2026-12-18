import { spyOn } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import * as slack from '#commands/all/slack/read/lib/readThread.ts'
import { sampleRequest, replyDay } from '#lib/needsResponse/replyTestHelpers.ts'
import { voiceFixture } from '#lib/writingVoice/testHelpers.ts'
import { assert, test } from '#test'
import { gatherReplyContext } from './replyContext.ts'

type Sources = Parameters<typeof gatherReplyContext>[1]

function sources(baseDir: string): Sources {
  return {
    config: { DIR_AI_MEMORY: path.join(baseDir, 'ai/memory'), FILE_ABOUT_ME: path.join(baseDir, 'about.md') },
    gmail: {
      listAccounts: async () => [],
      listThreads: async () => [],
      getThread: async () => [],
    },
    liveChats: () => [
      {
        id: 'labels',
        title: 'Atlas wording',
        source: '/chat/source/labels',
        busy: false,
        inherited: 0,
        turns: [{ role: 'user', content: 'Keep the new launch description short.' }],
      },
    ],
    timezone: 'UTC',
    notebook: {
      today: replyDay,
      days: 7,
      summaryBaseline: true,
      maxTokens: 25_000,
      baseDir,
      fetchContext: async () => [],
      logError: async () => {},
      producers: {
        produceInitialQuery: async () => ({ ok: true, value: { paths: [] } }),
        evolveQueries: async () => {
          throw new Error('Unexpected follow-up')
        },
        executeQuery: async () => {
          throw new Error('Unexpected query')
        },
      },
    },
  }
}

test('reviewed replies use Chat retrieval, preferences, saved and open chats, and the pinned Slack thread', async () => {
  const f = await voiceFixture()
  const called = spyOn(slack, 'readSlackThread').mockResolvedValue({
    channelId: 'C0SAMPLE01',
    threadId: 'sample',
    threadTs: '1739447467.000123',
    workspace: 'https://atlas.slack.com',
    timezone: 'UTC',
    link: 'sample',
    complete: true,
    messages: [
      {
        ts: '1739447467.000123',
        time: '10:02',
        author: 'Jane',
        text: 'I’m revising our public launch page.',
        link: 'sample',
      },
    ],
  })
  try {
    const src = sources(f.root)
    const chat = 'time/2031/W12/03-19/actions/ai-chats/09-00_Atlas-Launch-Plan.md'
    const doc = path.join(f.root, chat)
    await mkdir(path.dirname(doc), { recursive: true })
    await mkdir(src.config.DIR_AI_MEMORY, { recursive: true })
    await writeFile(src.config.FILE_ABOUT_ME, 'I lead the Atlas team.')
    await writeFile(
      path.join(src.config.DIR_AI_MEMORY, 'voice.md'),
      '---\nkind: preference\n---\nUse a direct opening.',
    )
    await writeFile(
      doc,
      '# Atlas launch plan\n\n## Summary\n\nThe launch brief is about Atlas.\n\n## Conversation\n\n### 2031-03-19 09:00 - **Jane**\n\nCall it a preview during the pilot.',
    )
    let question = ''
    src.notebook.producers.produceInitialQuery = async (input) => {
      question = input
      return { ok: true, value: { paths: [doc] } }
    }
    const link = 'https://atlas.slack.com/messages/C0SAMPLE01/p1739447467000124?thread_ts=1739447467.000123'
    const request = {
      ...sampleRequest(),
      source: 'Slack',
      medium: 'Slack' as const,
      kind: 'thread' as const,
      target: { medium: 'Slack' as const, link },
    }
    request.context!.messages[0].body = 'How should I describe the Atlas launch?'
    const { background, tools } = await gatherReplyContext(request, src, new AbortController().signal)
    const read = tools.read_chat.execute
    const previous = await read({ path: chat })
    const open = await read({ path: '/thread/labels' })
    const missing = await read({ path: chat.replace('Atlas', 'Other') })
    assert({
      given: 'a public wording question and a related saved discussion',
      should: 'search for the sender and question, read the exact thread and resolve only chats in scope',
      actual: [
        question.includes('Jane Doe'),
        question.includes('describe the Atlas launch'),
        called.mock.calls[0]?.[0].target,
        background.includes('I lead the Atlas team.'),
        background.includes('Use a direct opening.'),
        background.includes('public launch page'),
        background.includes('Atlas launch plan'),
        background.includes('during the pilot'),
        Object.keys(tools).sort(),
        previous.success && previous.text.includes('during the pilot'),
        open.success && open.text.includes('launch description short'),
        missing.success,
      ],
      expected: [
        true,
        true,
        { channelId: 'C0SAMPLE01', ts: '1739447467.000123', workspace: 'https://atlas.slack.com' },
        true,
        true,
        true,
        true,
        false,
        ['find_chats', 'read_chat'],
        true,
        true,
        false,
      ],
    })
  } finally {
    called.mockRestore()
    await f.dispose()
  }
})

test('reply context leaves Gmail drafts out, reports incomplete reads and honors cancellation', async () => {
  const f = await voiceFixture()
  try {
    const src = sources(f.root)
    src.notebook.producers.produceInitialQuery = async () => ({ ok: false, message: 'Offline' })
    src.gmail.getThread = async (_account, threadId, format) => {
      if (threadId !== 'abc12' || format !== 'full') throw new Error('Unexpected thread')
      return [
        { id: 'faabc12', threadId, labelIds: ['INBOX'], attachments: [], bodyText: 'Latest published brief' },
        { id: 'd1', threadId, labelIds: ['DRAFT'], attachments: [], bodyText: 'Private unsent wording' },
      ]
    }
    const { background } = await gatherReplyContext(sampleRequest(), src, new AbortController().signal)
    src.gmail.getThread = async () => {
      throw new Error('Offline')
    }
    const offline = await gatherReplyContext(sampleRequest(), src, new AbortController().signal)
    const signal = AbortSignal.abort()
    const stopped = await gatherReplyContext(sampleRequest(), src, signal).catch((error) => error === signal.reason)
    assert({
      given: 'a missing notebook query, a Gmail draft and an offline thread',
      should: 'distinguish the evidence available for review from unavailable context and stop when asked',
      actual: [
        background.includes('Latest published brief'),
        background.includes('Private unsent wording'),
        background.includes('Notebook search was incomplete'),
        offline.background.includes('No live thread was read'),
        stopped,
      ],
      expected: [true, false, true, true, true],
    })
  } finally {
    await f.dispose()
  }
})
