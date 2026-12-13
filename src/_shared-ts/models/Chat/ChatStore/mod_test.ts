import { copyFile, mkdir, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir, writeTextFile } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import type { ContextTurnLog } from '../document/ContextLog/mod.ts'
import { conversationKey } from '../document/history.ts'
import ChatDocument, { type ChatParent, setUserSpeakerLabel } from '../document/mod.ts'
import type { ConversationMessage } from '../type.d.ts'
import { chatLogDirOf, writeChatLog } from './logFile.ts'
import { ancestorsOf, listDayChats, loadResumeSession } from './mod.ts'
import { turnCuts } from './recovery.ts'

setUserSpeakerLabel('Jane')

const CHATS_DIR = path.join(import.meta.dirname!, 'fixtures', 'ai-chats')

test('listDayChats - lists a day newest first, markdown only, branches from the folders beside their parents', async () => {
  const rows = await listDayChats(CHATS_DIR)

  assert({
    given: 'a day directory holding three transcripts and one text file',
    should: 'return the transcripts newest first with their listing fields',
    actual: rows.map((r) => ({
      name: path.basename(r.path),
      time: r.time,
      summary: r.summary,
      exchanges: r.exchanges,
    })),
    expected: [
      {
        name: '16-45_Vendor-Landscape-Review.md',
        time: '16:45',
        summary: 'Vendor Landscape Review',
        exchanges: 1,
      },
      {
        name: '14-15_Nimbus-Escrow-Timeline.md',
        time: '14:15',
        summary: 'Nimbus Escrow Timeline',
        exchanges: 1,
      },
      {
        name: '10-05_Board-Prep-Instead.md',
        time: '10:05',
        summary: 'Board Prep Instead',
        exchanges: 1,
      },
      {
        name: '09-30_Atlas-Launch-Planning.md',
        time: '09:30',
        summary: 'Atlas Launch Planning',
        exchanges: 2,
      },
    ],
  })

  assert({
    given: 'a listing row',
    should: 'carry an absolute path a host can open without rejoining',
    actual: rows.every((r) => path.isAbsolute(r.path)),
    expected: true,
  })
})

test('listDayChats - a day with no chats is empty, not an error', async () => {
  assert({
    given: 'a chats directory that does not exist',
    should: 'return no rows',
    actual: await listDayChats(path.join(import.meta.dirname!, 'fixtures', 'no-such-day')),
    expected: [],
  })
})

test('listDayChats includes branches nested more than one folder deep', async () => {
  const dir = await makeTempDir({ prefix: 'sky-chat-depth-' })
  try {
    const nested = path.join(dir, '09-00_Atlas', '10-00_Board')
    await mkdir(nested, { recursive: true })
    const file = path.join(nested, '11-00_Budget.md')
    await copyFile(path.join(CHATS_DIR, '09-30_Atlas-Launch-Planning', '10-05_Board-Prep-Instead.md'), file)
    assert({
      given: 'a saved chat inside a branch’s own folder',
      should: 'include it in the day’s list with its recorded parent',
      actual: (await listDayChats(dir)).map((row) => [row.path, row.parent]),
      expected: [[file, { chat: 'ai-chats/09-30_Atlas-Launch-Planning.md', turn: 1 }]],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('loadResumeSession - carries the frontmatter the save path must preserve', async () => {
  const session = await loadResumeSession(path.join(CHATS_DIR, '09-30_Atlas-Launch-Planning.md'))

  assert({
    given: 'a saved transcript with created, summary, rel, and tags',
    should: 'carry each forward verbatim for the write-back',
    actual: {
      created: session.created,
      summary: session.summary,
      rel: session.rel,
      tags: session.tags,
      frontmatterHealthy: session.frontmatterHealthy,
    },
    expected: {
      created: '2026-01-26',
      summary: 'Atlas Launch Planning',
      rel: ['projects/Atlas/Roadmap.md'],
      tags: ['Atlas/Launch'],
      frontmatterHealthy: true,
    },
  })

  assert({
    given: 'a two-exchange transcript',
    should: 'reseed the conversation in order',
    actual: session.state.conversation.map((m) => m.role),
    expected: ['user', 'assistant', 'user', 'assistant'],
  })

  assert({
    given: 'a stamped transcript whose second exchange happened the next day',
    should: 'reseed every turn with the stamp the file recorded, not the reading time',
    actual: session.state.conversation.map((m) => m.when),
    expected: ['2026-01-26 09:30', '2026-01-26 09:31', '2026-01-27 08:12', '2026-01-27 08:13'],
  })

  assert({
    given: 'a transcript whose context log recorded a universe and a later diff',
    should: 'restore the recorded universe rather than re-deriving it',
    actual: session.state.universePaths,
    expected: ['goals/2026.md', 'projects/Atlas/Roadmap.md', 'decisions/2026-01_Atlas-Tooling.md'],
  })

  assert({
    given: 'a log whose last turn evolved to two queries',
    should: 'resume from the query set in effect at that turn',
    actual: { queries: session.state.queries.length, lastTurn: session.state.lastTurn },
    expected: { queries: 2, lastTurn: 2 },
  })
})

test('loadResumeSession - malformed turns: marks the file unsafe to overwrite', async () => {
  const session = await loadResumeSession(path.join(CHATS_DIR, '16-45_Vendor-Landscape-Review.md'))

  assert({
    given: 'a transcript whose turns: folded the rel and tags keys into one scalar',
    should: 'report unhealthy frontmatter so the save path refuses the rewrite',
    actual: session.frontmatterHealthy,
    expected: false,
  })

  assert({
    given: 'the same transcript',
    should: 'still load its conversation so the session can continue read-only',
    actual: session.state.conversation.length,
    expected: 2,
  })
})

test('loadResumeSession - a transcript without created leaves the stamp to the caller', async () => {
  const session = await loadResumeSession(path.join(CHATS_DIR, '14-15_Nimbus-Escrow-Timeline.md'))

  assert({
    given: 'a transcript with no created key',
    should: 'report null rather than inventing a date inside the store',
    actual: session.created,
    expected: null,
  })
})

test('loadResumeSession - a pre-log transcript resumes with no recorded context', async () => {
  const session = await loadResumeSession(path.join(CHATS_DIR, '14-15_Nimbus-Escrow-Timeline.md'))

  assert({
    given: 'a transcript saved before the context log existed',
    should: 'restore the conversation with an empty context log, the signal to gather fresh',
    actual: {
      conversation: session.state.conversation.length,
      contextLog: session.state.contextLog.length,
      universePaths: session.state.universePaths.length,
      lastTurn: session.state.lastTurn,
    },
    expected: { conversation: 2, contextLog: 0, universePaths: 0, lastTurn: 0 },
  })

  assert({
    given: 'the same transcript, old enough to predate turn stamps too (unstamped `### **Jane**` headings)',
    should: 'still reseed both turns, unstamped',
    actual: session.state.conversation.map((m) => m.when),
    expected: [undefined, undefined],
  })
})

test('listDayChats - a branch row carries its parent key; a chat that began on its own carries none', async () => {
  const rows = await listDayChats(CHATS_DIR)
  assert({
    given: 'the day with one branch filed beside its parent',
    should: 'mark the branch with its parent and turn, and nothing else',
    actual: rows.map((r) => [path.basename(r.path), r.parent]),
    expected: [
      ['16-45_Vendor-Landscape-Review.md', null],
      ['14-15_Nimbus-Escrow-Timeline.md', null],
      ['10-05_Board-Prep-Instead.md', { chat: 'ai-chats/09-30_Atlas-Launch-Planning.md', turn: 1 }],
      ['09-30_Atlas-Launch-Planning.md', null],
    ],
  })
})

test("loadResumeSession - a branch loads as the whole thread: its parent's prefix, then its own turns", async () => {
  const branch = path.join(CHATS_DIR, '09-30_Atlas-Launch-Planning', '10-05_Board-Prep-Instead.md')
  const whole = await loadResumeSession(branch, { baseDir: path.dirname(CHATS_DIR) })
  const alone = await loadResumeSession(branch)
  const snapshot = await loadResumeSession(branch, { baseDir: path.dirname(CHATS_DIR), snapshot: true })

  assert({
    given: 'a branch left after turn 1 of a two-turn parent, loaded with, without, and as a snapshot',
    should:
      'join the first exchange to its own with the parent among its ancestors; stand alone without a root; count from the key as a snapshot',
    actual: {
      roles: whole.state.conversation.map((m) => m.role),
      inherited: whole.inherited,
      turns: whole.state.contextLog.map((e) => e.turn),
      ownMessages: whole.own.conversation.length,
      ancestors: whole.ancestors.map((a) => path.basename(a)),
      parent: whole.parent,
      aloneInherited: alone.inherited,
      aloneMessages: alone.state.conversation.length,
      snapshotInherited: snapshot.inherited,
    },
    expected: {
      roles: ['user', 'assistant', 'user', 'assistant'],
      inherited: 2,
      turns: [1, 2],
      ownMessages: 2,
      ancestors: ['09-30_Atlas-Launch-Planning.md'],
      parent: { chat: 'ai-chats/09-30_Atlas-Launch-Planning.md', turn: 1 },
      aloneInherited: 0,
      aloneMessages: 2,
      snapshotInherited: 2,
    },
  })
})

test('ancestorsOf - walks the parent keys up, nearest first, and stops where a file is missing', async () => {
  const branch = path.join(CHATS_DIR, '09-30_Atlas-Launch-Planning', '10-05_Board-Prep-Instead.md')
  const root = path.join(CHATS_DIR, '09-30_Atlas-Launch-Planning.md')
  assert({
    given: 'a branch and its root',
    should: 'name the root above the branch and nothing above the root',
    actual: {
      branch: (await ancestorsOf(branch, path.dirname(CHATS_DIR))).map((a) => path.basename(a)),
      root: await ancestorsOf(root, path.dirname(CHATS_DIR)),
    },
    expected: { branch: ['09-30_Atlas-Launch-Planning.md'], root: [] },
  })
})

// ---------------------------------------------------------------------------
// A saved chat's log file
// ---------------------------------------------------------------------------

/** A temp notebook whose chats keep their logs under a state folder beside it. */
async function notebookWithLogs() {
  const root = await makeTempDir({ prefix: 'sky-chatstore-logs-' })
  const baseDir = path.join(root, 'notebook')
  const home = { baseDir, chatLogDir: chatLogDirOf(path.join(root, 'state', 'ai', 'chats')) }
  const chatsDir = path.join(baseDir, 'time/2026/W05/01-27/actions/ai-chats')
  /** Write a transcript that holds its conversation alone, as a save does. */
  const transcript = async (
    relative: string,
    summary: string,
    messages: ConversationMessage[],
    parent?: ChatParent,
  ): Promise<string> => {
    const file = path.join(chatsDir, relative)
    await mkdir(path.dirname(file), { recursive: true })
    const doc = ChatDocument.create({ summary, messages, created: '2026-01-27', updated: '2026-01-27', parent })
    await writeTextFile(file, doc.toMarkdown())
    return file
  }
  return { root, baseDir, home, transcript }
}

const OPENING: ConversationMessage[] = [
  { role: 'user', content: 'What should I focus on for the Atlas launch?', when: '2026-01-27 09:30' },
  { role: 'assistant', content: 'The demo script and the pricing page copy.', when: '2026-01-27 09:31' },
]

test('loadResumeSession - a saved chat reads its recorded context from its log file', async () => {
  const { root, baseDir, home, transcript } = await notebookWithLogs()
  try {
    const file = await transcript('09-30_Atlas-Launch-Planning.md', 'Atlas Launch Planning', OPENING)
    const log: ContextTurnLog[] = [
      {
        turn: 1,
        queries: ['{ chats { path } }'],
        universe: [{ path: 'projects/Atlas/Roadmap.md', tokens: 1400, score: 7.5 }],
      },
    ]
    await writeChatLog(file, home, log, {
      session: {
        version: 1,
        historyKey: conversationKey(OPENING),
        modelMessages: [{ role: 'user', content: 'What should I focus on for the Atlas launch?' }],
      },
    })
    const read = async (options: Parameters<typeof loadResumeSession>[1]) => {
      const { state, recovery } = await loadResumeSession(file, options)
      return {
        messages: state.conversation.length,
        lastTurn: state.lastTurn,
        queries: state.queries,
        universe: state.universePaths,
        modelHistory: state.modelMessages?.length ?? 0,
        recovered: recovery !== undefined,
      }
    }

    assert({
      given: 'a transcript that holds its conversation alone, with its log in a file under the log folder',
      should: 'load the recorded context and the model history from the log file',
      actual: await read(home),
      expected: {
        messages: 2,
        lastTurn: 1,
        queries: ['{ chats { path } }'],
        universe: ['projects/Atlas/Roadmap.md'],
        modelHistory: 1,
        recovered: true,
      },
    })

    assert({
      given: 'the same transcript loaded without the log folder',
      should: 'load as its conversation alone, the signal to gather context afresh',
      actual: await read({ baseDir }),
      expected: { messages: 2, lastTurn: 0, queries: [], universe: [], modelHistory: 0, recovered: false },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('loadResumeSession - tool limits follow the matching replies through filing', async () => {
  const { root, home, transcript } = await notebookWithLogs()
  try {
    const turns: ConversationMessage[] = [
      OPENING[0]!,
      { ...OPENING[1]!, cutShort: 'steps', stepLimit: 12 },
      { role: 'user', content: 'Check the delivery dates.' },
      { role: 'assistant', content: 'The reports omit delivery dates.', cutShort: 'repetition' },
      { role: 'user', content: 'Check the archive too.' },
      { role: 'assistant', content: 'The archive has the same reports.', cutShort: 'stalled' },
    ]
    const file = await transcript('09-30_Atlas.md', 'Atlas', turns)
    const session = { version: 1 as const, historyKey: conversationKey(turns), turnCuts: turnCuts(turns) }
    await writeChatLog(file, home, [], { session })
    const loaded = await loadResumeSession(file, home)
    assert({
      given: 'a filed chat with different reasons for ending tool use',
      should: 'restore each reason and the original step limit separately from the answer text',
      actual: loaded.state.conversation,
      expected: turns,
    })
    await writeChatLog(file, home, [], { session: { ...session, historyKey: conversationKey(OPENING) } })
    assert({
      given: 'a log from a different revision of the conversation',
      should: 'leave the replies free of stale limit notices',
      actual: turnCuts((await loadResumeSession(file, home)).state.conversation),
      expected: undefined,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('loadResumeSession - notebook read tracking rejects invalid paths and a log ahead of the transcript', async () => {
  const { root, home, transcript } = await notebookWithLogs()
  try {
    const file = await transcript('09-30_Atlas.md', 'Atlas', OPENING)
    const read = { path: 'projects/Atlas/Brief.md', turn: 1 }
    await writeChatLog(file, home, [], {
      session: {
        version: 1,
        historyKey: conversationKey(OPENING),
        notebookReads: [
          read,
          { path: '../Outside.md', turn: 1 },
          { path: '/outside/Private.md', turn: 1 },
          { path: 'Atlas.pdf', turn: 1 },
          { path: 'people/Jane-Doe.md', turn: 0 },
        ],
      },
    })
    const loaded = await loadResumeSession(file, home)
    assert({
      given: 'read tracking containing a verified notebook path alongside invalid paths and turn numbers',
      should: 'restore only valid notebook Markdown sources',
      actual: loaded.state.notebookReads,
      expected: [read],
    })
    await writeChatLog(file, home, [], {
      session: {
        version: 1,
        historyKey: conversationKey([...OPENING, { role: 'user', content: 'An unfiled question.' }]),
        notebookReads: [read, { path: 'people/Jane-Doe.md', turn: 2 }],
      },
    })
    assert({
      given: 'a save whose log was written but whose newer conversation never reached the transcript',
      should: 'leave its read tracking unrestored with the rest of that mismatched continuation',
      actual: (await loadResumeSession(file, home)).state.notebookReads,
      expected: undefined,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("loadResumeSession - a branch joins its parent's log file to its own", async () => {
  const { root, baseDir, home, transcript } = await notebookWithLogs()
  try {
    const parent = await transcript('09-30_Atlas-Launch-Planning.md', 'Atlas Launch Planning', [
      ...OPENING,
      { role: 'user', content: 'Draft the announcement outline.', when: '2026-01-27 09:40' },
      { role: 'assistant', content: 'Intro, demo, pricing, call to action.', when: '2026-01-27 09:41' },
    ])
    await writeChatLog(parent, home, [
      { turn: 1, queries: ['atlas'], universe: [{ path: 'projects/Atlas/Roadmap.md', tokens: 1400, score: 7.5 }] },
      { turn: 2, queries: ['atlas', 'announcement'], diff: [{ path: 'projects/Atlas/Announcement.md', tokens: 300 }] },
    ])
    const branch = await transcript(
      '09-30_Atlas-Launch-Planning/10-05_Board-Prep-Instead.md',
      'Board Prep Instead',
      [
        { role: 'user', content: 'Let us do the board prep instead.', when: '2026-01-27 10:05' },
        { role: 'assistant', content: 'The one-pager and the hiring update.', when: '2026-01-27 10:06' },
      ],
      { chat: path.relative(baseDir, parent), turn: 1 },
    )
    await writeChatLog(branch, home, [
      { turn: 2, queries: ['board'], diff: [{ path: 'projects/Board/Pack.md', tokens: 40 }] },
    ])
    const loaded = await loadResumeSession(branch, home)

    assert({
      given: 'a branch left after turn 1, its parent and itself each with a log file',
      should: "join the parent's entries through that turn to its own, and leave the parent's later turn out",
      actual: {
        inherited: loaded.inherited,
        messages: loaded.state.conversation.length,
        turns: loaded.state.contextLog.map((entry) => [entry.turn, entry.queries.join(' ')]),
        universe: loaded.state.universePaths,
        own: loaded.own.contextLog.map((entry) => entry.turn),
      },
      expected: {
        inherited: 2,
        messages: 4,
        turns: [
          [1, 'atlas'],
          [2, 'board'],
        ],
        universe: ['projects/Atlas/Roadmap.md', 'projects/Board/Pack.md'],
        own: [2],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
