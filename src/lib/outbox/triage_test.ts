import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import type { VoiceDraftInput, VoiceWriter } from '#lib/writingVoice/types.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { resolveTimeRef } from '#shared/nbfs/timeRef.ts'
import { assert, test } from '#test'
import { OutboxReview } from './review.ts'
import { scanOutbox } from './scan.ts'
import { SavedMessages } from './sources.ts'
import { OutboxStore } from './store.ts'
import { createReplyComposer, createTriage } from './triage.ts'
import { OutboxError, type ComposeReply, type Conversation, type DraftProposal, type OutboxRecord } from './types.ts'

const TODAY = '2025-03-15'
const NOW = `${TODAY} 12:00`
const conversation: Conversation = {
  key: 'sample',
  version: 'v1',
  medium: 'Slack',
  target: null,
  limitations: [],
  sources: [
    {
      ref: `${TODAY}/actions/messages/slack_Atlas.md`,
      hash: 'v1',
      from: 'Alex Example',
      to: 'Jane Doe',
      body: '## 2025-03-15 09:00 - **Jane Doe**\nCan you clarify that feedback?',
    },
  ],
}
const reply: DraftProposal = {
  action: 'draft',
  title: 'Clarify the pilot feedback',
  situation: 'Jane asked about the pilot feedback.',
  reasoning: 'A concise clarification resolves the question.',
  questions: [],
  recommendation: '',
  replyOptions: [],
  draft: 'I meant the first-run instructions. The rest looks good to me.',
}
const item: OutboxRecord = {
  id: 'a'.repeat(32),
  revision: 'v1',
  created: TODAY,
  updated: TODAY,
  status: 'needs_review',
  conversation,
  title: reply.title,
  situation: reply.situation,
  reasoning: reply.reasoning,
  questions: [],
  originalDraft: reply.draft,
  draft: reply.draft,
  edited: false,
  stale: false,
  reviews: [],
  native: null,
  placementError: null,
}
function modelFor(object: DraftProposal) {
  const { reasoning, ...proposal } = object
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text: JSON.stringify({ ...proposal, explanation: reasoning }) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })
}

test('Outbox requests a user-facing explanation and retains its established saved reasoning field', async () => {
  const { reasoning, ...proposal } = reply
  const schemas: Record<string, unknown>[] = []
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      const properties =
        options.responseFormat?.type === 'json' && options.responseFormat.schema
          ? ((options.responseFormat.schema as { properties?: Record<string, unknown> }).properties ?? {})
          : {}
      schemas.push(properties)
      if (Object.hasOwn(properties, 'reasoning'))
        return {
          content: [],
          finishReason: { unified: 'content-filter', raw: 'refusal' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 0, text: 0, reasoning: 0 },
          },
          warnings: [],
        }
      return {
        content: [{ type: 'text', text: JSON.stringify({ ...proposal, explanation: reasoning }) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      }
    },
  })
  const providerOptions = { anthropic: { effort: 'high', thinking: { type: 'adaptive' } } }
  const resolved = { model, providerOptions, maxOutputTokens: 16_000, maxRetries: 0 }

  const composed = await createReplyComposer(
    '',
    () => resolved,
  )({
    item,
    draft: reply.draft,
    instruction: 'Make it shorter.',
    preferences: '',
    examples: [],
  })
  const proposed = await createTriage(
    '',
    () => resolved,
  )({
    conversation,
    today: TODAY,
    now: TODAY,
    preferences: '',
    examples: [],
  })
  assert({
    given: 'the composer and scanner request an explanation for the owner',
    should:
      'request explanation instead of reasoning on the wire, preserve the stored reasoning contract, and forward resolved model options',
    actual: [
      [composed, proposed].map((result) => [result.draft, result.reasoning, Object.hasOwn(result, 'explanation')]),
      schemas.map((properties) => [Object.hasOwn(properties, 'explanation'), Object.hasOwn(properties, 'reasoning')]),
      model.doGenerateCalls.map((call) => [call.providerOptions, call.maxOutputTokens]),
    ],
    expected: [
      [
        [reply.draft, reply.reasoning, false],
        [reply.draft, reply.reasoning, false],
      ],
      [
        [true, false],
        [true, false],
      ],
      [
        [providerOptions, 16_000],
        [providerOptions, 16_000],
      ],
    ],
  })
})

function sentTo(model: MockLanguageModelV4) {
  const user = model.doGenerateCalls[0].prompt.find((message) => message.role === 'user')!
  return JSON.parse(
    user.content
      .filter((content) => content.type === 'text')
      .map((content) => content.text)
      .join(''),
  )
}

test('Outbox uses the shared writer for new and revised replies while leaving unresolved decisions to the owner', async () => {
  const requests: VoiceDraftInput[] = []
  const write: VoiceWriter = async (input) => {
    requests.push(input)
    return { draft: 'The first-run instructions need work. Everything else looks good.', rulesRevision: 'rules-v2' }
  }
  const model = modelFor(reply)
  const triageInput = {
    conversation,
    today: TODAY,
    now: TODAY,
    preferences: 'Keep it direct.',
    examples: [{ original: 'Old wording.', final: 'An unconfirmed edit.', at: TODAY, sourceVersion: 'old' }],
  }
  const proposed = await createTriage('---\nname: Alex Example\n---', () => ({ model }), write)(triageInput)
  const composed = await createReplyComposer(
    '',
    () => ({ model }),
    write,
  )({
    item: { ...item, recipient: 'Jane Doe' },
    draft: 'My unsaved edit.',
    instruction: 'Shorten the introduction.',
    preferences: triageInput.preferences,
    examples: triageInput.examples,
  })
  const decision = await createTriage(
    '',
    () => ({ model: modelFor({ ...reply, action: 'decision', questions: ['Which scope do you prefer?'] }) }),
    write,
  )(triageInput)
  assert({
    given: 'the shared writing agent is connected to Outbox',
    should: 'present its wording, carry the owner’s revision direction, and avoid inventing answers to decisions',
    actual: [
      proposed.draft,
      composed.draft,
      requests.map(({ meaning, medium, instruction, recipient }) => ({ meaning, medium, instruction, recipient })),
      sentTo(model).examples,
      decision.draft,
    ],
    expected: [
      'The first-run instructions need work. Everything else looks good.',
      'The first-run instructions need work. Everything else looks good.',
      [
        { meaning: reply.draft, medium: 'Slack', instruction: undefined, recipient: 'Jane Doe' },
        { meaning: reply.draft, medium: 'Slack', instruction: 'Shorten the introduction.', recipient: 'Jane Doe' },
      ],
      [],
      '',
    ],
  })
})

test('Outbox preserves the model’s proposed reply instead of replacing it with an empty draft', async () => {
  const model = modelFor(reply)
  const result = await createTriage('I am Alex Example.', () => ({ model }))({
    conversation,
    today: TODAY,
    now: `${TODAY} 14:00`,
    preferences: 'Keep it brief.',
    examples: [],
  })
  const input = sentTo(model)
  assert({
    given: 'the SDK produces a grounded draft from a captured conversation',
    should: 'retain the reply and supply the date and actual message body in one call',
    actual: [
      result.draft,
      model.doGenerateCalls.length,
      input.today,
      input.triggerSources,
      input.conversation.sources[0].body,
    ],
    expected: [reply.draft, 1, TODAY, [conversation.sources[0].ref], conversation.sources[0].body],
  })
})

test('Outbox keeps an unresolved choice explicit and strips an inconsistent draft', async () => {
  const choice = {
    ...reply,
    action: 'decision' as const,
    questions: ['Which scope do you prefer?'],
    recommendation: 'Start with the smaller pilot to validate the flow.',
    replyOptions: [
      { label: 'Use the smaller pilot', instruction: 'Choose the smaller pilot scope and explain that briefly.' },
    ],
    draft: 'An unsupported choice must not enter the reply.',
  }
  const model = modelFor(choice)
  const result = await createTriage('', () => ({ model }))({
    conversation,
    today: TODAY,
    now: TODAY,
    preferences: '',
    examples: [],
  })
  assert({
    given: 'a decision still requires an owner choice',
    should: 'offer the choice without pretending the owner made it',
    actual: [result.draft, result.replyOptions, result.questions],
    expected: ['', choice.replyOptions, choice.questions],
  })
})

test('Outbox drafting receives the owner’s direction and working text, with bounded style examples', async () => {
  const model = modelFor(reply)
  const result = await createReplyComposer('I am Alex Example.', () => ({ model }))({
    item,
    draft: 'My unsaved edit.',
    instruction: 'Make it shorter.',
    preferences: 'Keep it direct.',
    examples: Array.from({ length: 6 }, () => ({
      original: 'a'.repeat(2000),
      final: 'b'.repeat(2000),
      at: TODAY,
      sourceVersion: 'old',
    })),
  })
  const input = sentTo(model)
  assert({
    given: 'a user asks Sky to revise an unsaved edit',
    should: 'include that text and direction without loading full reports as examples',
    actual: [
      result.draft,
      input.currentDraft,
      input.ownerInstruction,
      input.ownerContext,
      input.examples.length,
      input.examples[0].original.length,
    ],
    expected: [reply.draft, 'My unsaved edit.', 'Make it shorter.', 'I am Alex Example.', 4, 1500],
  })
})

const composeProposal: DraftProposal = {
  action: 'draft',
  title: 'Confirm the update',
  situation: 'Jane asks whether the update arrived.',
  reasoning: 'A direct question needs a reply.',
  questions: [],
  draft: 'Thanks, Jane. I have the update.',
}

async function composeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-compose-test-'))
  const store = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'state'))
  const sources = new SavedMessages(root, { Slack: [], Email: [] })
  const file = path.join(root, resolveTimeRef(`${TODAY}/actions/messages/slack_Atlas.md`))
  await mkdir(path.dirname(file), { recursive: true })
  const write = (body: string) =>
    writeFile(
      file,
      new Document(
        {
          from: 'Jane Doe',
          to: 'Alex Example',
          medium: 'Slack',
          link: 'https://atlas.slack.com/archives/C012ABCDEF/p1700000000000100',
        },
        body,
      ).toMarkdown(),
    )
  await write('Did the update arrive?')
  await scanOutbox({ store, sources, today: TODAY, now: NOW, propose: async () => composeProposal })
  const saved = (await store.list())[0]
  const review = (compose: ComposeReply, context?: OutboxReview['currentContext']) =>
    new OutboxReview(
      store,
      sources,
      async () => {
        throw new Error('Revision must never place a native draft')
      },
      () => NOW,
      undefined,
      context,
      compose,
    )
  return { store, item: saved, write, review, clean: () => rm(root, { recursive: true, force: true }) }
}

async function errorOf(run: () => Promise<unknown>): Promise<{ message: string; status: number | undefined }> {
  try {
    await run()
    return { message: '', status: undefined }
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : String(error),
      status: error instanceof OutboxError ? error.status : undefined,
    }
  }
}

test('Revision saves working text and direction before the model runs and retains both after failure', async () => {
  const f = await composeFixture()
  const started = Promise.withResolvers<void>()
  const nextReply = Promise.withResolvers<DraftProposal>()
  try {
    let calls = 0
    const review = f.review(async () => {
      calls++
      if (calls > 1) return { ...composeProposal, draft: 'I have the update, thanks.' }
      started.resolve()
      return nextReply.promise
    })
    const result = errorOf(() => review.compose(f.item.id, f.item.revision, 'My working reply.', '  Shorter.  '))
    await started.promise
    const pending = (await f.store.get(f.item.id))!
    assert({
      given: 'the model has started but has not returned',
      should: 'already have saved the working reply and trimmed direction without approving it',
      actual: [
        pending.draft,
        pending.replyDirections,
        pending.edited,
        pending.status,
        pending.originalDraft,
        pending.native,
        pending.reviews,
      ],
      expected: [
        'My working reply.',
        [{ at: NOW, text: 'Shorter.', sourceVersion: f.item.conversation.version }],
        true,
        'needs_review',
        f.item.originalDraft,
        null,
        [],
      ],
    })
    nextReply.reject(new Error('Model unavailable'))
    const error = await result
    const failed = (await f.store.get(f.item.id))!
    assert({
      given: 'the model fails after saving',
      should: 'retain the saved draft and instruction for recovery',
      actual: [error.message, failed.revision, failed.draft, failed.replyDirections],
      expected: ['Model unavailable', pending.revision, pending.draft, pending.replyDirections],
    })
    const stale = await errorOf(() => review.compose(f.item.id, f.item.revision, 'Old browser text.', 'Warmer.'))
    assert({
      given: 'a retry still carries the original browser revision',
      should: 'reject it before model work and leave the saved input intact',
      actual: [stale.status, calls, (await f.store.get(f.item.id))?.revision],
      expected: [409, 1, pending.revision],
    })
    const retried = await review.compose(failed.id, failed.revision, failed.draft, 'Shorter.')
    assert({
      given: 'the editor reloads the saved revision and retries',
      should: 'save the generated reply using the new revision',
      actual: [retried.draft, retried.status, retried.originalDraft, calls],
      expected: ['I have the update, thanks.', 'needs_review', f.item.originalDraft, 2],
    })
  } finally {
    nextReply.resolve(composeProposal)
    await f.clean()
  }
})

test('Revision saves the owner input even when source freshness prevents model work', async () => {
  const f = await composeFixture()
  try {
    await f.write('The request has changed. Please check the revised update.')
    let calls = 0
    const review = f.review(async () => {
      calls++
      return composeProposal
    })
    const error = await errorOf(() =>
      review.compose(f.item.id, f.item.revision, 'My latest wording.', 'Make it brief.'),
    )
    const saved = (await f.store.get(f.item.id))!
    assert({
      given: 'new source messages arrived before the owner asks for revision',
      should: 'save the working input and refreshed source but require review before writing',
      actual: [
        error.status,
        calls,
        saved.draft,
        saved.replyDirections?.at(-1)?.text,
        saved.replyDirections?.at(-1)?.sourceVersion,
        saved.conversation.version !== f.item.conversation.version,
        saved.stale,
      ],
      expected: [409, 0, 'My latest wording.', 'Make it brief.', f.item.conversation.version, true, true],
    })
    const retried = await review.compose(saved.id, saved.revision, saved.draft, 'Make it brief.', true)
    assert({
      given: 'the owner reviews the refreshed source and retries',
      should: 'allow revision with the saved working text',
      actual: [retried.draft, calls],
      expected: [composeProposal.draft, 1],
    })
  } finally {
    await f.clean()
  }
})

test('Revision saves owner input before checking changed workstream context', async () => {
  const f = await composeFixture()
  try {
    const linked = await f.store.put(
      {
        ...f.item,
        workstreams: [
          { workstreamId: 'atlas', title: 'Atlas', context: 'Original scope', contextVersion: 'v1', decisionIds: [] },
        ],
      },
      f.item.revision,
    )
    let calls = 0
    const review = f.review(
      async () => {
        calls++
        return composeProposal
      },
      async (links) => links.map((link) => ({ ...link, context: 'Updated scope', contextVersion: 'v2' })),
    )
    const error = await errorOf(() => review.compose(linked.id, linked.revision, 'My scope reply.', 'Use fewer words.'))
    const saved = (await f.store.get(linked.id))!
    assert({
      given: 'linked work changed before a revision request',
      should: 'retain the draft and direction while marking the context for review',
      actual: [
        error.status,
        calls,
        saved.draft,
        saved.replyDirections?.at(-1)?.text,
        saved.stale,
        saved.workstreams?.[0].contextVersion,
      ],
      expected: [409, 0, 'My scope reply.', 'Use fewer words.', true, 'v2'],
    })
  } finally {
    await f.clean()
  }
})

test('A newer human edit survives both model completion and source changes', async () => {
  const f = await composeFixture()
  try {
    const review = f.review(async () => {
      const saved = (await f.store.get(f.item.id))!
      await f.store.put({ ...saved, draft: 'The newer human edit.' }, saved.revision)
      await f.write('Another message arrived while the model was writing.')
      return { ...composeProposal, draft: 'An obsolete model reply.' }
    })
    const error = await errorOf(() => review.compose(f.item.id, f.item.revision, 'The submitted reply.', 'Shorter.'))
    const saved = (await f.store.get(f.item.id))!
    assert({
      given: 'another editor saves and source messages change while Sky is writing',
      should: 'reject all obsolete writes and preserve the newer human text and submitted direction',
      actual: [error.status, saved.draft, saved.replyDirections?.at(-1)?.text],
      expected: [409, 'The newer human edit.', 'Shorter.'],
    })
  } finally {
    await f.clean()
  }
})
