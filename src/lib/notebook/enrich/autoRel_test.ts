import { OPUS } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { mergeRel, proposeRel, subsetOf, textWindows, unionSubjects } from './autoRel.ts'
import { normalizeEntityName } from './resolve.ts'
import { selectRel } from './select.ts'

test('comprehensive rel reads past twelve windows and retains more than twelve subjects and two links', async () => {
  const refs = Array.from({ length: 20 }, (_, i) => `Atlas Partner ${String(i).padStart(2, '0')}`)
  const body = 'Opening context. '.repeat(6500) + refs.join('\n')
  let selectedBody = ''
  let comprehensiveExtraction = true
  const proposal = await proposeRel(
    { body },
    { mediums: ['recap'], comprehensive: true },
    {
      buildIndex: async () => ({
        candidates: refs.map((ref) => ({ ref, kind: 'org' as const, norm: normalizeEntityName(ref) })),
        canResolve: (ref) => refs.includes(ref),
      }),
      fetchScores: async () => new Map(),
      loadCorpus: async () => ({ records: [] }),
      extract: async (req) => {
        comprehensiveExtraction &&= req.comprehensive === true
        return {
          subjects: { people: [], orgs: refs.filter((ref) => req.body.includes(ref)), projects: [], places: [] },
        }
      },
      select: async (req, role) => {
        selectedBody = req.body
        return selectRel(req, role, {
          ask: async () => ({ rel: [...refs, refs[0], 'Invented Partner'] }),
          report: async () => {},
        })
      },
    },
  )
  assert({
    given: 'a whole-day digest whose twenty subjects occur after the ordinary extraction budget',
    should: 'read the complete text and retain every real link exactly once',
    actual: { rel: proposal.rel, whole: selectedBody === body, comprehensiveExtraction },
    expected: { rel: refs, whole: true, comprehensiveExtraction: true },
  })
})

test('a company extracted only under its formal name is offered when the text or its summary uses the short one', async () => {
  const offeredFor = async (input: { summary?: string; body: string }) => {
    let offered: string[] = []
    await proposeRel(
      { ...input, to: '#legal' },
      { mediums: ['slack'] },
      {
        buildIndex: async () => ({
          candidates: [{ ref: 'Acme', kind: 'org' as const, norm: normalizeEntityName('Acme') }],
          canResolve: () => true,
        }),
        fetchScores: async () => new Map(),
        loadCorpus: async () => ({ records: [] }),
        extract: async () => ({ subjects: { people: [], orgs: ['Acme Global'], projects: [], places: [] } }),
        select: async (req) => {
          offered = req.candidates.map((c) => c.ref)
          return { rel: offered }
        },
      },
    )
    return offered
  }
  assert({
    given: 'the short name by itself in the body, only in the summary, and nowhere',
    should: 'offer the profile in the first two cases and nothing in the third',
    actual: [
      await offeredFor({ body: 'Acme Global (ACMG) won a ruling. The decision covers the Acme program.' }),
      await offeredFor({ summary: 'Acme ruling erases a fine', body: 'Acme Global (ACMG) won a ruling.' }),
      await offeredFor({ body: 'Acme Global (ACMG) won a ruling.' }),
    ],
    expected: [['Acme'], ['Acme'], []],
  })
})

test('mergeRel keeps existing refs first and verbatim', () => {
  assert({
    given: 'pipeline refs and a fresh proposal',
    should: 'append the proposal after them',
    actual: mergeRel(['Jane Doe', 'Acme Corp'], ['projects/Atlas-Rollout']),
    expected: ['Jane Doe', 'Acme Corp', 'projects/Atlas-Rollout'],
  })
})

test('mergeRel drops proposals already present, however they are spelled', () => {
  assert({
    given: 'a proposal matching an existing ref under normalization',
    should: 'keep the existing spelling and add nothing',
    actual: mergeRel(['projects/Atlas-Rollout'], ['projects/atlas rollout', 'Acme Corp']),
    expected: ['projects/Atlas-Rollout', 'Acme Corp'],
  })
  assert({
    given: 'a proposal repeated within itself',
    should: 'add it once',
    actual: mergeRel([], ['Jane Doe', 'jane doe']),
    expected: ['Jane Doe'],
  })
})

test('mergeRel handles either side being absent', () => {
  assert({
    given: 'only proposals',
    should: 'use them',
    actual: mergeRel(undefined, ['Jane Doe']),
    expected: ['Jane Doe'],
  })
  assert({
    given: 'only existing refs',
    should: 'leave them untouched',
    actual: mergeRel(['Jane Doe'], undefined),
    expected: ['Jane Doe'],
  })
  assert({
    given: 'nothing on either side',
    should: 'stay undefined',
    actual: mergeRel(undefined, undefined),
    expected: undefined,
  })
})

test('subsetOf keeps candidates in candidate order, matched loosely, deduped', () => {
  const candidates = ['Jane Doe', 'Acme Corp', 'projects/Atlas-Rollout']

  assert({
    given: 'a reply in a different order and casing, with an invention',
    should: 'keep only real candidates, in candidate order',
    actual: subsetOf(['acme corp', 'JANE DOE', 'Nonsense Inc', 'jane doe'], candidates),
    expected: ['Jane Doe', 'Acme Corp'],
  })
  assert({ given: 'an empty reply', should: 'keep nothing', actual: subsetOf([], candidates), expected: [] })
})

test('textWindows covers the whole text in overlapping windows and leaves a short text whole', () => {
  const text = 'x'.repeat(20_000)
  const windows = textWindows(text, 8000, 500)
  assert({
    given: 'a 20k-character text with an 8k window and 500 overlap',
    should: 'start each window 7,500 after the last and reach the end',
    actual: { count: windows.length, sizes: windows.map((w) => w.length), whole: textWindows('short', 8000) },
    expected: { count: 3, sizes: [8000, 8000, 5000], whole: ['short'] },
  })
})

test('unionSubjects merges windows, dropping respellings and keeping the first', () => {
  const empty = { people: [], orgs: [], projects: [], places: [] }
  const union = unionSubjects([
    { ...empty, orgs: ['Acme Labs'], people: ['Jane Doe'] },
    { ...empty, orgs: ['acme labs', 'Widget Co'], people: ['Jane  Doe', 'John Doe'] },
  ])
  assert({
    given: 'two windows naming the same organization and person in different spellings',
    should: 'keep each once, as first written, in order of appearance',
    actual: { orgs: union.orgs, people: union.people },
    expected: { orgs: ['Acme Labs', 'Widget Co'], people: ['Jane Doe', 'John Doe'] },
  })
})

test('proposeRel reads a subject named only at the end of a long conversation', async () => {
  const late = 'Acme Labs'
  const body = `${'User: What should the launch plan cover?\n\nAI: The demo, the pricing page, and the announcement. '.repeat(120)}AI: The payments partner is ${late}; they sign next week and own settlement.`
  const windowsRead: string[] = []
  let selectBody = ''
  let selectCandidates: string[] = []
  const proposal = await proposeRel(
    { from: 'JP', summary: 'Launch plan', body },
    { mediums: ['chat'], kind: 'AI chat conversation' },
    {
      buildIndex: async () => ({
        candidates: [{ ref: late, kind: 'org', norm: normalizeEntityName(late), label: late }],
        canResolve: (raw) => normalizeEntityName(raw) === normalizeEntityName(late),
      }),
      fetchScores: async () => new Map(),
      loadCorpus: async () => ({ records: [] }),
      extract: async (req) => {
        windowsRead.push(req.body)
        return {
          subjects: { people: [], orgs: req.body.includes(late) ? [late] : [], projects: [], places: [] },
        }
      },
      select: async (req) => {
        selectBody = req.body
        selectCandidates = req.candidates.map((c) => c.ref)
        return { rel: [late] }
      },
    },
  )
  assert({
    given: 'a 12k-character conversation whose organization appears only in its last sentence',
    should: 'read every window, show the selector the whole conversation, and propose it',
    actual: {
      windows: windowsRead.length > 1,
      lastWindowNamesIt: windowsRead.at(-1)?.includes(late),
      candidates: selectCandidates,
      selectorSawIt: selectBody === body,
      rel: proposal.rel,
    },
    expected: { windows: true, lastWindowNamesIt: true, candidates: [late], selectorSawIt: true, rel: [late] },
  })
})

test('proposeRel finds the names on Opus', async () => {
  const models: unknown[] = []
  const services = {
    buildIndex: async () => ({ candidates: [], canResolve: () => false }),
    fetchScores: async () => new Map(),
    loadCorpus: async () => ({ records: [] }),
    extract: async (_req: unknown, model: unknown) => {
      models.push(model)
      return { subjects: { people: [], orgs: [], projects: [], places: [] } }
    },
    select: async () => ({ rel: [] }),
  }
  await proposeRel({ body: 'A short note.' }, { mediums: ['message'] }, services as never)
  assert({
    given: 'a capture of any medium',
    should: 'extract on the model the selection uses',
    actual: models,
    expected: [OPUS],
  })
})

test('proposeRel never offers the owner or their own company', async () => {
  let offered: string[] = []
  const proposal = await proposeRel(
    { body: 'Jane Doe and Alex Poe planned how Atlas will work with Beacon.', to: '#launch' },
    { mediums: ['slack'] },
    {
      buildIndex: async () => ({
        candidates: ['Jane Doe', 'Alex Poe', 'Atlas', 'Beacon'].map((ref) => ({
          ref,
          kind: ref.includes(' ') ? 'person' : 'org',
          norm: ref.toLowerCase(),
        })),
        canResolve: () => true,
      }),
      fetchScores: async () => new Map(),
      // Earlier captures carry the link too; history must not bring it back.
      loadCorpus: async () => ({
        records: [
          { path: 'a.md', date: '2031-03-01', medium: 'slack', to: '#launch', tags: [], rel: ['Atlas'], body: '' },
        ],
      }),
      extract: async () => ({
        subjects: { people: ['Jane Doe', 'Alex Poe'], orgs: ['Atlas', 'Beacon'], projects: [], places: [] },
      }),
      select: async (request: { candidates: { ref: string }[] }) => {
        offered = request.candidates.map((candidate) => candidate.ref)
        return { rel: offered }
      },
      owner: async () => new Set(['jane doe', 'atlas']),
    } as never,
  )
  assert({
    given: 'a conversation about the owner, their company, a colleague and another company',
    should: 'offer and link only the colleague and the other company',
    actual: { offered, rel: proposal.rel },
    expected: { offered: ['Alex Poe', 'Beacon'], rel: ['Alex Poe', 'Beacon'] },
  })
})

test('proposeRel offers the namesake on the records the text was read with, not the top score', async () => {
  const namesakes = ['Michael Torres', 'Michael Vance']
  let offered: string[] = []
  const proposal = await proposeRel(
    {
      from: 'Jane',
      summary: "Michael's point in yesterday's review",
      body: "User: What did you make of Michael's point in yesterday's review?",
      contextNames: ['Michael Vance', 'Jane Doe'],
    },
    { mediums: ['chat'], kind: 'AI chat conversation' },
    {
      buildIndex: async () => ({
        candidates: namesakes.map((ref) => ({ ref, kind: 'person' as const, norm: normalizeEntityName(ref) })),
        canResolve: () => true,
      }),
      fetchScores: async () =>
        new Map([
          ['michael torres', 75],
          ['michael vance', 15],
        ]),
      loadCorpus: async () => ({ records: [] }),
      extract: async () => ({ subjects: { people: ['Michael'], orgs: [], projects: [], places: [] } }),
      select: async (req) => {
        offered = req.candidates.map((c) => c.ref)
        return { rel: offered }
      },
    },
  )
  assert({
    given: 'a bare first name whose top-scored namesake is 5× the other, and a record the chat read naming the other',
    should: 'offer and propose the namesake on the record',
    actual: { offered, rel: proposal.rel },
    expected: { offered: ['Michael Vance'], rel: ['Michael Vance'] },
  })
})

test('rel reads the whole text and keeps every pick past two', async () => {
  const refs = ['Atlas Partner 01', 'Atlas Partner 02', 'Atlas Partner 03']
  const body = 'Opening context. '.repeat(600) + refs.join('\n')
  let selectedBody = ''
  let everyName = true
  const proposal = await proposeRel(
    { body },
    { mediums: ['message'], kind: 'Slack conversation' },
    {
      buildIndex: async () => ({
        candidates: refs.map((ref) => ({ ref, kind: 'org' as const, norm: normalizeEntityName(ref) })),
        canResolve: (ref) => refs.includes(ref),
      }),
      fetchScores: async () => new Map(),
      loadCorpus: async () => ({ records: [] }),
      extract: async (req) => {
        everyName &&= req.comprehensive === true
        return {
          subjects: { people: [], orgs: refs.filter((ref) => req.body.includes(ref)), projects: [], places: [] },
        }
      },
      select: async (req, model) => {
        selectedBody = req.body
        return selectRel(req, model, { ask: async () => ({ rel: refs }), report: async () => {} })
      },
    },
  )
  assert({
    given: "a conversation about three organizations, named past the extractor's first window",
    should: 'ask for every name, show the selector the whole text, and keep all three',
    actual: { rel: proposal.rel, whole: selectedBody === body, everyName },
    expected: { rel: refs, whole: true, everyName: true },
  })
})
