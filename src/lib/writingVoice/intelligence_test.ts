import { spyOn } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { createAnthropic } from '@ai-sdk/anthropic'
import { generateText, NoObjectGeneratedError, Output } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import { assert, test } from '#test'
import { WritingVoice } from './agent.ts'
import { reviseDraft } from './draftChanges.ts'
import { WritingDraftStore } from './drafts.ts'
import { createVoiceIntelligence } from './intelligence.ts'
import { WritingVoiceStore } from './store.ts'
import { failure, voiceFixture } from './testHelpers.ts'
import { createWritingVoiceTools } from './tools.ts'
import { EditSchema, QuestionSchema } from './types.ts'

const example = EditSchema.parse({
  id: 'Sample-Draft:2',
  source: 'settings',
  medium: 'Email',
  original: 'I wanted to let you know the Atlas draft is ready.',
  revised: 'The Atlas draft is ready.',
  created: '2025-03-15',
  updated: '2025-03-15',
})
const question = {
  before: 'I wanted to let you know',
  after: 'The Atlas draft is ready.',
  question: 'Why did you remove the introduction?',
  options: ['I prefer direct updates.', 'This recipient already has the context.'],
}

test('the draft deadline and the chat Stop both cancel the provider request', async () => {
  const deadline = new AbortController()
  const timeout = spyOn(AbortSignal, 'timeout').mockImplementation(() => deadline.signal)
  let started = Promise.withResolvers<void>()
  const model = new MockLanguageModelV4({
    doGenerate: async ({ abortSignal }) => {
      started.resolve()
      abortSignal!.throwIfAborted()
      return new Promise<never>((_resolve, reject) => {
        abortSignal!.addEventListener('abort', () => reject(abortSignal!.reason), { once: true })
      })
    },
  })
  const writer = createVoiceIntelligence(() => ({ model, maxRetries: 0 }))
  const fixture = await voiceFixture({ draft: writer.draft })
  try {
    const tool = createWritingVoiceTools(fixture.drafts, { source: 'chat:sample' }).me_voice as {
      execute(input: unknown, call: { abortSignal: AbortSignal }): Promise<{ success: boolean; error?: string }>
    }
    const stop = new AbortController()
    const pending = tool.execute({ action: 'draft', meaning: 'Draft an update.' }, { abortSignal: stop.signal })
    await started.promise
    stop.abort(new Error('Stopped by owner.'))
    const stopped = await pending

    started = Promise.withResolvers<void>()
    const timed = failure(writer.draft({ meaning: 'Draft an update.', rules: '', lessons: [], examples: [] }))
    await started.promise
    deadline.abort(new DOMException('Deadline elapsed.', 'TimeoutError'))
    const timedMessage = await timed
    // The elapsed deadline also ends the learning request immediately.
    await failure(writer.question(example))
    assert({
      given: 'a stopped chat tool, a writer reaching its deadline, and a learning question',
      should: 'abort both draft calls at the provider and keep the shorter learning deadline',
      actual: [stopped.success, stopped.error, timedMessage, timeout.mock.calls.map(([ms]) => ms)],
      expected: [false, 'Stopped by owner.', 'Ghostwriter timed out after four minutes.', [240_000, 240_000, 120_000]],
    })
  } finally {
    timeout.mockRestore()
    await fixture.dispose()
  }
})

function hasUnsupportedArray(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false
  if (Array.isArray(schema)) return schema.some(hasUnsupportedArray)
  const value = schema as Record<string, unknown>
  if (Object.hasOwn(value, 'prefixItems')) return true
  if (value.type === 'array' && (!value.items || typeof value.items !== 'object' || Array.isArray(value.items)))
    return true
  return Object.values(value).some(hasUnsupportedArray)
}

test('Every writing-voice operation uses arrays accepted by the Anthropic structured-output endpoint', async () => {
  const rejected: boolean[] = []
  let response: unknown = question
  const schemaError = "Array types must be specified with a single object schema for 'items'."
  const provider = createAnthropic({
    apiKey: 'test-api-key',
    fetch: (async (_input, init) => {
      const request = JSON.parse(String(init?.body))
      const invalid = hasUnsupportedArray(request.output_config.format.schema)
      rejected.push(invalid)
      if (invalid)
        return Response.json(
          { type: 'error', error: { type: 'invalid_request_error', message: schemaError } },
          { status: 400 },
        )
      return Response.json({
        id: 'msg_synthetic',
        type: 'message',
        role: 'assistant',
        model: request.model,
        content: [{ type: 'text', text: JSON.stringify(response) }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 20 },
      })
    }) as typeof fetch,
  })
  const resolved = { model: provider('claude-fable-5-2'), maxRetries: 0 }
  let legacyError = ''
  try {
    await generateText({
      ...resolved,
      output: Output.object({ schema: QuestionSchema.extend({ options: z.tuple([z.string(), z.string()]) }) }),
      prompt: 'Ask about the supplied writing example.',
    })
  } catch (error) {
    legacyError = (error as Error).message
  }
  assert({
    given: 'the actual provider adapter serializes the former tuple schema',
    should: 'reproduce the provider rejection before any question can be generated',
    actual: [rejected, legacyError],
    expected: [[true], schemaError],
  })

  const writer = createVoiceIntelligence(() => resolved)
  const generatedQuestion = await writer.question(example)
  const answered = { ...example, question: generatedQuestion, answer: question.options[0] }
  const lesson = { scope: 'Status updates', text: 'Open directly with the update.' }
  response = lesson
  const generatedLesson = await writer.learn(answered)
  const compaction = { lessons: [{ ...lesson, examples: [example.id] }], covered: [] }
  response = compaction
  const generatedCompaction = await writer.compact('', [{ ...answered, lesson: generatedLesson }])
  response = { draft: 'The Atlas draft is ready.' }
  const generatedDraft = await writer.draft({
    meaning: 'The Atlas draft is ready.',
    rules: '',
    lessons: [generatedLesson],
    examples: [answered],
  })
  assert({
    given: 'the production question, lesson, compaction, and draft schemas pass through the provider adapter',
    should: 'return usable results with two choices and no unsupported arrays, including nested compaction arrays',
    actual: [rejected, generatedQuestion, generatedLesson, generatedCompaction, generatedDraft.draft],
    expected: [[true, false, false, false, false], question, lesson, compaction, 'The Atlas draft is ready.'],
  })
})

test('An invalid number of answer choices or an empty choice cannot enter a generated learning question', async () => {
  const options = [[], ['One choice'], ['One', 'Two', 'Three'], ['One', '   ']]
  for (const choices of options) {
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: JSON.stringify({ ...question, options: choices }) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      },
    })
    let failure: unknown
    try {
      await createVoiceIntelligence(() => ({ model })).question(example)
    } catch (error) {
      failure = error
    }
    assert({
      given: `a model response with invalid choices: ${JSON.stringify(choices)}`,
      should: 'reject the response during SDK validation before offering it to the owner',
      actual: NoObjectGeneratedError.isInstance(failure),
      expected: true,
    })
  }
})

test('A saved draft whose edit carries two answer choices remains readable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-voice-schema-'))
  try {
    const voice = new WritingVoice(new WritingVoiceStore(root, path.join(root, 'state')))
    const drafts = new WritingDraftStore(voice, undefined, async () => 'Atlas Draft')
    const shown = drafts.initial({ meaning: example.original, medium: 'Email' }, example.original, 'settings', 'shown')
    reviseDraft(shown, example.revised, 'you', '2025-03-15')
    Object.assign(shown.versions[1]!, { explanation: undefined, question, answer: question.options[1] })
    const saved = await drafts.adopt(shown)
    const loaded = (await drafts.require(saved.id)).versions[1]!
    assert({
      given: 'a draft file whose edited version holds the ordinary two-element answer array',
      should: 'load both choices and the owner’s answer',
      actual: [loaded.question, loaded.answer],
      expected: [question, question.options[1]],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('The voice model receives writing rules as instructions and only returns the structured draft', async () => {
  const model = new MockLanguageModelV4({
    modelId: 'gemini-4-neon',
    provider: 'google.generative-ai',
    doGenerate: {
      content: [{ type: 'text', text: JSON.stringify({ draft: 'The draft is ready.' }) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })
  const writer = createVoiceIntelligence(() => ({
    model,
    providerOptions: { google: { thinkingConfig: { thinkingLevel: 'low' }, unrelated: 'private' } },
  }))
  const draft = await writer.draft({
    meaning: 'The draft is ready.',
    medium: 'Email',
    rules: 'Use a direct opening.',
    lessons: [],
    examples: [],
  })
  const call = model.doGenerateCalls[0]
  const system = call.prompt.find((message) => message.role === 'system')!
  const user = call.prompt.find((message) => message.role === 'user')!
  const input = JSON.parse(
    user.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join(''),
  )
  assert({
    given: 'the real structured model adapter with a scripted model',
    should: 'pass system instructions and current rules while exposing no action tools',
    actual: [draft, system.content.length > 0, input.rules, call.tools?.length ?? 0],
    expected: [
      { draft: 'The draft is ready.', agentModel: { model: 'gemini-4-neon', effort: 'low' } },
      true,
      'Use a direct opening.',
      0,
    ],
  })
})
