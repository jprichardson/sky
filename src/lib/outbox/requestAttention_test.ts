import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { sampleOutboxItem } from '#lib/writingVoice/testHelpers.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { AnalysisCache } from './analysisCache.ts'
import { attentionQueue, awaitingAttention } from './attentionQueue.ts'
import { loadOwnerInitiatives } from './ownerInitiatives.ts'
import { requestUnits } from './requestAnalysis.ts'
import { createRequestAttention, type OwnerInitiative } from './requestAttention.ts'
import { requestNeedsReply, type RequestRecord } from './requestTypes.ts'
import { createTriage } from './triage.ts'
import type { Conversation, OutboxRecord } from './types.ts'

const PROFILE = '---\nname: Alex Example\n---\nI lead Example Company.'
const REF = '2025-03-15/actions/messages/slack_Atlas.md'
const conversation = (body: string): Conversation => ({
  key: 'atlas',
  version: 'v1',
  medium: 'Slack',
  sources: [{ ref: REF, hash: 'v1', from: 'Jane Doe', to: '#engineering', body }],
  target: null,
  limitations: [],
})
const message = (author: string, body: string) => `## 2025-03-15 09:00 - **${author}**\n${body}`

function candidate(conversation: Conversation, quote: string): RequestRecord {
  const unit = requestUnits(conversation).find((unit) => unit.text.includes(quote))!
  return {
    id: 'a'.repeat(32),
    summary: quote,
    origin: { kind: 'message', ref: REF, message: unit.message, at: unit.at, quote },
    status: 'uncertain',
    context: '',
    explanation: 'The old reader did not establish ownership.',
    evidence: [],
    resolution: null,
    present: true,
    reports: [],
  }
}

async function fixture(respond: (input: any) => any, initiatives: OwnerInitiative[] = []) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-attention-test-'))
  const calls: any[] = []
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const user = prompt.find((message) => message.role === 'user')!
      const input = JSON.parse(
        user.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join(''),
      )
      calls.push(input)
      return {
        content: [{ type: 'text', text: JSON.stringify(respond(input)) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      }
    },
  })
  const resolve = () => ({ model, maxRetries: 0 })
  return {
    calls,
    resolve,
    cache: new AnalysisCache(root, 'atlas'),
    attention: createRequestAttention({ ownerContext: PROFILE, initiatives, today: '2025-03-15', model: resolve }),
    propose: createTriage(PROFILE, resolve),
    clean: () => rm(root, { recursive: true, force: true }),
  }
}

test('Unproven ownership and waiting on another person produce no Outbox question or draft', async () => {
  const outcomes: unknown[] = []
  for (const action of ['none', 'waiting']) {
    const f = await fixture((input) => {
      if (!input.candidate) throw new Error('An irrelevant candidate must never reach reply planning.')
      return {
        id: input.candidate.id,
        action,
        basis: 'none',
        explanation:
          action === 'none'
            ? 'This is a broad call for testers, not a request to you.'
            : 'Jane owns the next response.',
        evidence: [],
        initiative: null,
      }
    })
    try {
      const quote = 'Could anyone test the retry fix?'
      const saved = conversation(message('Jane Doe', quote))
      const requests = await f.attention.assess(saved, [candidate(saved, quote)], f.cache)
      const proposal = await f.propose({
        conversation: saved,
        requests,
        requestCache: f.cache,
        today: '2025-03-15',
        now: '2025-03-15 12:00',
        preferences: '',
        examples: [],
      })
      outcomes.push([
        action,
        requests[0].status,
        requestNeedsReply(requests[0]),
        proposal.action,
        proposal.questions,
        proposal.draft,
        f.calls.length,
      ])
    } finally {
      await f.clean()
    }
  }
  assert({
    given: 'the earlier reader labeled ownership uncertain',
    should: 'keep absent ownership and someone else’s turn out of the review queue',
    actual: outcomes,
    expected: [
      ['none', 'uncertain', false, 'ignore', [], '', 1],
      ['waiting', 'uncertain', false, 'ignore', [], '', 1],
    ],
  })
})

test('Owner requests require grounded address, participation, commitment or initiative evidence', async () => {
  const outcomes: unknown[] = []
  for (const mode of [
    'no-basis',
    'no-evidence',
    'wrong-person',
    'false-participation',
    'unknown-initiative',
    'invented-quote',
    'direct',
    'participation',
    'initiative',
  ]) {
    const initiatives = [
      {
        ref: 'projects/open/Atlas/_project/overview.md',
        title: 'Atlas pilot',
        context: 'Alex chooses the pilot scope and approves the release budget.',
      },
    ]
    const f = await fixture((input) => {
      const quote = input.candidate.origin
      const owner = input.conversation.sources.find((source: any) => source.ownerAuthored)
      return {
        id: input.candidate.id,
        action: 'reply',
        basis:
          mode === 'no-basis'
            ? 'none'
            : mode === 'false-participation' || mode === 'participation'
              ? 'active_exchange'
              : mode.includes('initiative')
                ? 'initiative_decision'
                : 'direct_request',
        explanation: 'The pilot scope needs your decision.',
        evidence:
          mode === 'no-evidence'
            ? []
            : mode === 'invented-quote'
              ? [{ ...quote, quote: 'An invented tag.' }]
              : mode === 'participation'
                ? [quote, { ref: owner.ref, message: owner.message, quote: 'Bring me the pilot alternatives.' }]
                : [quote],
        initiative:
          mode === 'unknown-initiative'
            ? 'projects/open/Unknown/_project/overview.md'
            : mode === 'initiative'
              ? initiatives[0].ref
              : null,
      }
    }, initiatives)
    try {
      const quote =
        mode === 'wrong-person' ? '@Sam, can you choose the pilot scope?' : '@Alex, can you choose the pilot scope?'
      const saved = conversation(
        message('Alex Example', 'Bring me the pilot alternatives.') + '\n\n' + message('Jane Doe', quote),
      )
      let accepted = false
      try {
        accepted = requestNeedsReply((await f.attention.assess(saved, [candidate(saved, quote)], f.cache))[0])
      } catch {
        /* Invalid model evidence cannot publish an item. */
      }
      outcomes.push([mode, accepted])
    } finally {
      await f.clean()
    }
  }
  assert({
    given: 'structured relevance claims, including plausible but unsupported ownership',
    should: 'accept only verified connections and retain a real owner decision despite an uncertain earlier label',
    actual: outcomes,
    expected: [
      ['no-basis', false],
      ['no-evidence', false],
      ['wrong-person', false],
      ['false-participation', false],
      ['unknown-initiative', false],
      ['invented-quote', false],
      ['direct', true],
      ['participation', true],
      ['initiative', true],
    ],
  })
})

test('An invalid quote gets one correction attempt and only the verified result is reusable', async () => {
  const f = await fixture((input) => ({
    id: input.candidate.id,
    action: 'reply',
    basis: 'direct_request',
    explanation: 'Jane directly requests your scope decision.',
    evidence: [
      {
        ...input.candidate.origin,
        quote: input.correction ? input.candidate.origin.quote : '@Alex, choose the changed scope.',
      },
    ],
    initiative: null,
  }))
  try {
    const quote = '@Alex, can you choose the pilot scope?'
    const saved = conversation(message('Jane Doe', quote))
    const records = [candidate(saved, quote)]
    const first = await f.attention.assess(saved, records, f.cache)
    const repeated = await f.attention.assess(saved, records, f.cache)
    assert({
      given: 'a plausible model answer that misquotes its evidence on the first attempt',
      should: 'request an exact correction and reuse only the grounded result on retry',
      actual: [f.calls.length, requestNeedsReply(first[0]), first[0].attention?.evidence[0].quote, repeated],
      expected: [2, true, quote, first],
    })
  } finally {
    await f.clean()
  }
})

test('Initiative changes recheck attention while unchanged relevance uses its validated receipt', async () => {
  const f = await fixture((input) => ({
    id: input.candidate.id,
    action: 'none',
    basis: 'none',
    explanation: 'No personal obligation is established.',
    evidence: [],
    initiative: null,
  }))
  try {
    const quote = 'The Atlas pilot is waiting for a scope decision.'
    const saved = conversation(message('Jane Doe', quote))
    const records = [candidate(saved, quote)]
    const first = await f.attention.assess(saved, records, f.cache)
    const repeated = await f.attention.assess(saved, records, f.cache)
    assert({
      given: 'an unchanged request and owner context',
      should: 'reuse the attention decision without asking the model or owner again',
      actual: [f.calls.length, repeated],
      expected: [1, first],
    })
    const changed = createRequestAttention({
      ownerContext: PROFILE,
      today: '2025-03-15',
      model: f.resolve,
      initiatives: [{ ref: 'workstreams/Atlas', title: 'Atlas pilot', context: 'Alex chooses the pilot scope.' }],
    })
    await changed.assess(saved, records, f.cache)
    assert({
      given: 'a newly declared active initiative that could establish ownership',
      should: 'invalidate the prior attention decision and the completed scan fingerprint',
      actual: [f.calls.length, (await changed.version()) !== (await f.attention.version())],
      expected: [2, true],
    })
  } finally {
    await f.clean()
  }
})

test('Unverified scanner output cannot appear as a confirmed owner decision while a scan is still running', () => {
  const legacy: OutboxRecord = { ...sampleOutboxItem(), origin: 'conversation', revision: 'legacy' }
  const requestId = 'b'.repeat(32)
  const verified: OutboxRecord = {
    ...legacy,
    id: 'b'.repeat(32),
    requestIds: [requestId],
    requestAnalysis: { version: 'verified', sourceVersion: 'source', updated: '2025-03-15 12:00', units: 1 },
    requests: [
      {
        id: requestId,
        summary: 'Choose the Atlas pilot scope',
        status: 'open',
        present: true,
        explanation: 'Jane directly asked Alex to decide.',
        context: '',
        origin: {
          kind: 'message',
          ref: '2025-03-15/actions/messages/slack_Atlas.md',
          message: 'message',
          at: '2025-03-15 09:00',
          quote: '@Alex, choose the pilot scope.',
        },
        evidence: [],
        resolution: null,
        reports: [],
        attention: {
          action: 'reply',
          basis: 'direct_request',
          explanation: 'Jane needs your scope decision.',
          evidence: [
            {
              kind: 'message',
              ref: '2025-03-15/actions/messages/slack_Atlas.md',
              message: 'message',
              at: '2025-03-15 09:00',
              quote: '@Alex, choose the pilot scope.',
            },
          ],
        },
      },
    ],
  }
  const queue = attentionQueue([legacy, verified])
  assert({
    given: 'an earlier unverified judgment and a freshly verified direct request',
    should: 'keep the earlier result accessible separately and publish only the confirmed obligation',
    actual: [queue.items.map((item) => item.id), queue.awaitingCheck.map((item) => item.id)],
    expected: [[verified.id], [legacy.id]],
  })
  assert({
    given: 'a human-edited draft, an approved native draft, or an explicitly prepared follow-up',
    should: 'preserve that work in the main queue without demanding scanner evidence',
    actual: [
      awaitingAttention({ ...legacy, edited: true }),
      awaitingAttention({ ...legacy, native: { id: 'native', url: 'https://example.com/draft' } }),
      awaitingAttention({ ...legacy, origin: 'followup' }),
    ],
    expected: [false, false, false],
  })
})

test('Only current declared initiatives provide owner context, with migrated workstreams taking precedence', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-initiatives-test-'))
  const config = { DIR_BASE: root, DIR_STATE: path.join(root, 'state'), DIR_PROJECTS: path.join(root, 'projects') }
  const write = async (file: string, yaml: Record<string, unknown>, body = '') => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, new Document(yaml, body).toMarkdown())
  }
  try {
    assert({
      given: 'an empty notebook',
      should: 'allow checking without initiatives',
      actual: await loadOwnerInitiatives(config),
      expected: [],
    })
    await write(
      path.join(config.DIR_PROJECTS, 'open', 'Atlas', '_project', 'overview.md'),
      { name: 'Atlas', status: 'open' },
      'Alex chooses the pilot scope.',
    )
    await write(path.join(config.DIR_PROJECTS, 'open', 'Closed', '_project', 'overview.md'), {
      name: 'Closed',
      status: 'closed',
    })
    const legacy = path.join(root, 'workstreams')
    const current = workstreamStoragePaths(config).dir
    await write(path.join(legacy, 'Pilot', 'workstream.md'), {
      id: 'Pilot',
      title: 'Old pilot',
      state: 'active',
      intent: 'Old scope.',
    })
    await write(path.join(current, 'Pilot', 'workstream.md'), {
      id: 'Pilot',
      title: 'Pilot',
      state: 'active',
      intent: 'Approve the pilot.',
      outcome: 'A chosen scope.',
    })
    await write(path.join(legacy, 'Paused', 'workstream.md'), { id: 'Paused', title: 'Old paused', state: 'active' })
    await write(path.join(current, 'Paused', 'workstream.md'), { id: 'Paused', title: 'Paused', state: 'paused' })
    await write(path.join(current, 'Deleted', 'workstream.md'), {
      id: 'Deleted',
      state: 'active',
      deletion: { at: '2025-03-15' },
    })
    await write(path.join(current, 'Pilot', 'artifacts', 'Sample', 'workstream.md'), { id: 'Sample', state: 'active' })
    await write(path.join(current, 'Atlas', 'workstream.md'), {
      id: 'Atlas',
      project: 'Atlas',
      title: 'Atlas',
      state: 'active',
      outcome: 'Alex chooses the pilot scope.',
    })
    assert({
      given:
        'open and closed projects, the work saved for an open project, and migrated, paused, deleted and embedded workstreams',
      should: 'supply only active project and canonical workstream intent without duplicate or historical context',
      actual: await loadOwnerInitiatives(config),
      expected: [
        { ref: 'projects/open/Atlas/_project/overview.md', title: 'Atlas', context: 'Alex chooses the pilot scope.' },
        { ref: 'workstreams/Pilot', title: 'Pilot', context: 'Approve the pilot.\nA chosen scope.' },
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
