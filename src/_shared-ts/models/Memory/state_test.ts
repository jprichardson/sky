import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { exists, walk } from '#shared/fs/mod.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { assert, test } from '#test'
import { loadMemories, memoryRevision } from './mod.ts'
import { MemoryState, resolveMemoryCitation, type MemoryInterpretation } from './state.ts'

const text = 'For this Atlas report, start with the schedule risk. The rest is private.'
const turns: ConversationMessage[] = [
  { role: 'assistant', when: '2031-03-10 25:15', content: 'Start with the changelog.' },
  { role: 'user', when: '2031-03-10 25:16', content: text },
]
const span = { chat: 'chat-1', turn: 1, start: text.indexOf('start'), end: text.indexOf('.') }
const candidate: MemoryInterpretation = {
  claim: 'atlas-risks',
  proposal: {
    kind: 'preference',
    summary: 'Lead with risks',
    body: 'Describe the release risks first.',
    scope: { purposes: ['draft'], project: 'Atlas' },
  },
  model: 'fixture',
  policyVersion: '1',
  signal: 'choice',
  relation: 'supports',
}

async function fixture(run: (state: MemoryState, root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-memory-state-'))
  try {
    await run(new MemoryState(path.join(root, 'data', 'state')), root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('evidence stays private, deduplicates retries and resolves only against the owning turn', async () => {
  await fixture(async (state, root) => {
    const other = new MemoryState(path.join(root, 'agent', 'state'))
    const retries = await Promise.all([state.record(span, turns, candidate), state.record(span, turns, candidate)])
    const repeated = await state.record(span, turns, { ...candidate, model: 'second-model' })
    const [first] = await state.observations()
    const { source } = first
    const changed = [turns[0], { ...turns[1], content: text + ' More context.' }]
    const contents: string[] = []
    for await (const file of walk(state.dir, { includeDirs: false })) contents.push(await readFile(file.path, 'utf8'))
    assert({
      given: 'concurrent retries, a later model, a changed transcript and a separate notebook',
      should: 'keep one private record with its original producer, with no copy of the user span or other turns',
      actual: [
        retries.filter((item) => item.added).length,
        repeated.added,
        repeated.record.interpretation.model,
        contents.length,
        contents.join('').includes('schedule risk'),
        contents.join('').includes('changelog'),
        contents.join('').includes('rest is private'),
        (await other.observations()).length,
        await exists(other.dir),
        (await loadMemories(root)).length,
        source.when,
        resolveMemoryCitation(source, span.chat, turns),
        resolveMemoryCitation(source, span.chat, changed),
        resolveMemoryCitation(source, 'other', turns),
        resolveMemoryCitation(source, span.chat, []),
      ],
      expected: [
        1,
        false,
        'fixture',
        1,
        false,
        false,
        false,
        0,
        false,
        0,
        '2031-03-10 25:16',
        'start with the schedule risk',
        undefined,
        undefined,
        undefined,
      ],
    })
  })
})

test('independent claims, supporting events and exceptions retain separate identities', async () => {
  await fixture(async (state) => {
    await state.record(span, turns, candidate)
    await state.record(span, turns, { ...candidate, claim: 'other-claim' })
    await state.record({ ...span, chat: 'chat-2' }, turns, {
      ...candidate,
      relation: 'contradicts',
      signal: 'correction',
      revision: memoryRevision('A previous note.'),
    })
    assert({
      given: 'a single span relevant to two claims and a contrary event from a different chat',
      should: 'retain both sides for the original claim and allow independent lookup by claim',
      actual: [
        (await state.observations(candidate.claim)).map((item) => item.interpretation.relation).sort(),
        (await state.observations()).length,
      ],
      expected: [['contradicts', 'supports'], 3],
    })
  })
})

test('invalid observations never reach disk', async () => {
  await fixture(async (state) => {
    const outcomes = await Promise.allSettled([
      state.record({ ...span, turn: 0, start: 0, end: 5 }, turns, candidate),
      state.record({ ...span, turn: 2 }, turns, candidate),
      state.record({ ...span, end: text.length + 1 }, turns, candidate),
      state.record(span, turns, { ...candidate, proposal: undefined }),
      state.record(span, turns, { ...candidate, quote: text } as MemoryInterpretation),
    ])
    assert({
      given: 'assistant prose, missing or invalid spans, a missing proposal and unexpected transcript text',
      should: 'refuse every write without creating the private directory',
      actual: [outcomes.filter((result) => result.status === 'rejected').length, await exists(state.dir)],
      expected: [5, false],
    })
  })
})

test('archived revisions are exact, isolated, immutable and checked against the current file', async () => {
  await fixture(async (state, root) => {
    const file = path.join(root, 'atlas.md')
    const raw = '---\nkind: lesson\n---\n\nCheck the schedule first.\n'
    await writeFile(file, raw)
    const [entry] = await loadMemories(root)
    await state.preserve(entry)
    await state.preserve(entry)
    await writeFile(file, 'A later correction.\n')
    const [stale] = await Promise.allSettled([state.preserve(entry)])
    assert({
      given: 'a repeated archival request followed by a hand edit',
      should: 'preserve the prior version exactly and refuse to archive new text under its old identity',
      actual: [
        stale.status,
        await state.revision(entry.slug, entry.revision),
        await readFile(file, 'utf8'),
        (await loadMemories(root)).length,
      ],
      expected: ['rejected', raw, 'A later correction.\n', 1],
    })
  })
})
