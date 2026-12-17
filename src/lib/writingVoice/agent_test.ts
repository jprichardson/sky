import { APICallError, RetryError, type Tool } from 'ai'
import { assert, test } from '#test'
import { AUTO_COMPACT_LESSONS } from './agent.ts'
import { parseEditId } from './draftEdits.ts'
import { failure, intelligence, SAMPLE, voiceFixture } from './testHelpers.ts'
import { createWritingVoiceTools, WRITING_VOICE_CHAT_INSTRUCTIONS } from './tools.ts'

test('Drafts read current recipient priorities without learning them as owner rules', async () => {
  const seen: Array<string | undefined> = []
  const recipients: string[] = []
  let priority = 'Inferred: Values recoverability (“what is our fallback?”)'
  const f = await voiceFixture(
    {
      draft: async (input) => {
        seen.push(input.recipientPriorities)
        return { draft: input.meaning }
      },
    },
    async (recipient) => {
      recipients.push(recipient)
      if (recipient === 'Unknown') throw new Error('Notebook unavailable')
      return priority
    },
  )
  try {
    const input = { recipient: 'Jane Doe', meaning: 'The release is ready.' }
    await f.voice.draft(input)
    priority = 'Stated: Values recoverability (“recoverability matters most”)'
    await f.voice.draft({ ...input, instruction: 'Shorten it.' })
    await f.voice.draft({ ...input, recipient: 'Unknown' })
    await f.voice.draft({ meaning: 'A general announcement.' })
    assert({
      given: 'a known recipient, a profile correction, an unavailable notebook, and a general audience',
      should:
        'use fresh priorities on revision, keep drafting when no context is available, and keep recipient data out of the guide',
      actual: [seen, recipients, (await f.store.rules()).text.includes('recoverability')],
      expected: [
        ['Inferred: Values recoverability (“what is our fallback?”)', priority, undefined, undefined],
        ['Jane Doe', 'Jane Doe', 'Unknown'],
        false,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('The writing agent asks one grounded question and learns only from the chosen answer', async () => {
  const seen: string[] = []
  const f = await voiceFixture({
    learn: async (example) => {
      seen.push(example.answer!)
      return intelligence.learn(example)
    },
  })
  try {
    const example = await f.edited()
    const learned = await f.learning.answer(example.id, example.revision, { option: 1 })
    await f.voice.idle()
    const version = (await f.drafts.require(parseEditId(example.id).draftId)).versions[1]!
    assert({
      given: 'two suggested reasons and the second selected',
      should: 'save the question, chosen explanation, and scoped lesson together on the edited version',
      actual: [example.question!.options.length, version.question, version.answer, version.lesson, seen],
      expected: [
        2,
        example.question,
        'This recipient already knows the context.',
        learned.lesson,
        ['This recipient already knows the context.'],
      ],
    })
    assert({
      given: 'a stale answer revision',
      should: 'preserve the settled answer',
      actual: (await failure(f.learning.answer(example.id, example.revision, { option: 0 }))).includes('changed'),
      expected: true,
    })
  } finally {
    await f.dispose()
  }
})

test('A failed learning call preserves the owner’s custom answer and can resume', async () => {
  let fail = true
  const f = await voiceFixture({
    learn: async (example) => {
      if (fail) throw new Error('Model unavailable')
      return intelligence.learn(example)
    },
  })
  try {
    const example = await f.edited()
    const answer = 'Only for brief project updates. Keep introductions in letters.'
    const interrupted = await f.learning.answer(example.id, example.revision, { text: answer })
    fail = false
    const learned = await f.learning.prepare(example.id)
    assert({
      given: 'custom feedback followed by a model outage',
      should: 'persist the exact feedback and retry without asking again',
      actual: [interrupted.answer, interrupted.error, learned.lesson?.text, learned.error],
      expected: [answer, 'Model unavailable', answer, undefined],
    })
  } finally {
    await f.dispose()
  }
})

test('Invented change excerpts never become a learning question', async () => {
  const f = await voiceFixture({
    question: async (example) => ({
      ...(await intelligence.question(example)),
      before: 'Words never present in this draft.',
    }),
  })
  try {
    const example = await f.edited()
    assert({
      given: 'a model question about text that was not changed',
      should: 'retain the pair for retry without presenting invented evidence',
      actual: [example.question, Boolean(example.error), (await f.learning.edits()).length],
      expected: [undefined, true, 1],
    })
  } finally {
    await f.dispose()
  }
})

test('Every draft loads current shared rules and confirmed lessons, including within the same chat', async () => {
  const inputs: Parameters<typeof intelligence.draft>[0][] = []
  const f = await voiceFixture({
    draft: async (input) => {
      inputs.push(input)
      return { draft: input.meaning }
    },
  })
  try {
    await f.voice.draft({ meaning: 'The draft is ready.', medium: 'Email' })
    const example = await f.edited()
    await f.learning.answer(example.id, example.revision, { option: 0 })
    await f.voice.idle()
    await f.edited({ ...SAMPLE, source: 'chat:unconfirmed' })
    // Sky's own wording is never evidence: a draft it revised, which the owner has not accepted, teaches nothing.
    const untouched = await f.drafts.start({ meaning: 'A reply.', medium: 'Email' }, 'A reply.', 'chat:sky-only')
    await f.drafts.revise(untouched.id, 1, 'A warmer reply.', 'sky', 'Make it warmer.')
    const rules = await f.store.rules()
    await f.store.saveRules('Use straight quotation marks.\n', rules.revision)
    await f.voice.draft({ meaning: 'The draft is ready.', medium: 'Email' })
    assert({
      given: 'a rule edit and a confirmed lesson between drafts, beside an unanswered edit and a draft only Sky wrote',
      should: 'use both immediately, and learn from nothing the owner did not confirm',
      actual: [
        inputs[1].rules.trim(),
        inputs[1].lessons.length,
        inputs[1].examples.length,
        inputs[1].examples[0].answer,
      ],
      expected: ['Use straight quotation marks.', 1, 1, 'I prefer stating the point directly in emails.'],
    })
  } finally {
    await f.dispose()
  }
})

test('Confirmed lessons fold into the rules automatically after the learning threshold', async () => {
  const f = await voiceFixture()
  try {
    for (let i = 0; i < AUTO_COMPACT_LESSONS; i++) {
      const example = await f.edited({ ...SAMPLE, source: `chat:sample-${i}` })
      await f.learning.answer(example.id, example.revision, { option: 0 })
      await f.voice.idle()
    }
    const status = await f.voice.status()
    const folded = await Promise.all(
      (await f.drafts.ids()).map(async (id) => (await f.drafts.require(id)).versions[1]!.folded),
    )
    assert({
      given: 'eight confirmed lessons',
      should: 'save them in the rules, stop reading them from the drafts, and keep every draft',
      actual: [
        status.edits.length,
        status.rules.folding,
        status.rules.text.includes('I prefer stating the point directly in emails.'),
        status.compactionError,
        folded,
      ],
      expected: [0, [], true, null, Array(AUTO_COMPACT_LESSONS).fill(true)],
    })
  } finally {
    await f.dispose()
  }
})

test('The shared chat tool captures and asks without choosing an answer for the owner', async () => {
  let questions = 0
  const f = await voiceFixture()
  try {
    const tools = createWritingVoiceTools(f.drafts, {
      source: 'chat:tool',
      onQuestion: async () => {
        questions++
        return undefined
      },
    })
    const tool = tools.me_voice as Tool
    assert({
      given: 'the existing me_voice tool ID',
      should: 'introduce Ghostwriter consistently to the chat model',
      actual: [
        typeof tool.description === 'string' && tool.description.startsWith('Ghostwriter drafts'),
        WRITING_VOICE_CHAT_INSTRUCTIONS.includes("Ghostwriter is the owner's personal drafting agent."),
      ],
      expected: [true, true],
    })
    const result = (await tool.execute!(
      { ...SAMPLE, action: 'learn' },
      { toolCallId: 'sample-call', messages: [], context: undefined },
    )) as { success: boolean }
    const pending = (await f.learning.edits())[0]!
    assert({
      given: 'the user leaves the question unanswered',
      should: 'save the edit as one draft with its question pending and infer no answer',
      actual: [
        result.success,
        questions,
        (await f.drafts.require(parseEditId(pending.id).draftId)).source,
        Boolean(pending.question),
        pending.answer,
      ],
      expected: [true, 1, 'chat:tool', true, undefined],
    })
  } finally {
    await f.dispose()
  }
})

test('The shared chat tool names the provider when its model API fails', async () => {
  const f = await voiceFixture({
    draft: async () => {
      throw new RetryError({
        message: 'Failed after 3 attempts',
        reason: 'maxRetriesExceeded',
        errors: [
          new APICallError({
            message: 'Overloaded',
            url: 'https://api.anthropic.com/v1/messages',
            requestBodyValues: {},
            statusCode: 529,
            responseBody: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
          }),
        ],
      })
    },
  })
  try {
    const tool = createWritingVoiceTools(f.drafts, { source: 'chat:tool' }).me_voice as Tool
    const result = await tool.execute!(
      { action: 'draft', meaning: 'The draft is ready.', medium: 'Email', recipient: 'Jane Doe' },
      { toolCallId: 'sample-call', messages: [], context: undefined },
    )
    assert({
      given: 'a draft whose model call Anthropic still refused after the SDK retried',
      should: 'tell the chat model it was an Anthropic API error, with the reason Anthropic gave',
      actual: result,
      expected: { success: false, error: 'Anthropic API error (529): Overloaded' },
    })
  } finally {
    await f.dispose()
  }
})

test('starting a new draft needs meaning, even when a revision instruction is present', async () => {
  let generated = 0
  const f = await voiceFixture({
    draft: async () => {
      generated++
      return { draft: 'Sample message.' }
    },
  })
  try {
    const tool = createWritingVoiceTools(f.drafts, { source: 'terminal' }).me_voice as Tool
    const call = { toolCallId: 'sample-call', messages: [], context: undefined }
    const input = { action: 'draft', newDraft: true, instruction: 'Keep it brief.' }
    const missing = await tool.execute!(input, call)
    const blank = await tool.execute!({ ...input, meaning: '   ' }, call)
    const expected = {
      success: false,
      error: 'Supply what the new message should say in meaning, or select a draft to revise.',
    }
    assert({
      given: 'a new message without source text or intended meaning',
      should: 'explain how to supply the missing content before invoking the writer',
      actual: [missing, blank, generated],
      expected: [expected, expected, 0],
    })
  } finally {
    await f.dispose()
  }
})

test('terminal chat keeps the available words after a failed correction and waits for the owner to retry', async () => {
  let attempts = 0
  const fixture = await voiceFixture({
    draft: async () => {
      attempts++
      if (attempts === 2) throw new Error('Writer unavailable.')
      return { draft: attempts === 1 ? SAMPLE.original : SAMPLE.revised }
    },
  })
  try {
    const turn = () => (createWritingVoiceTools(fixture.drafts, { source: 'terminal' }).me_voice as Tool).execute!
    const call = { toolCallId: 'sample-call', messages: [], context: undefined }
    const write = turn()
    await write({ action: 'draft', meaning: SAMPLE.original }, call)
    const edit = { action: 'draft', original: SAMPLE.original, instruction: 'Open directly with the update.' }
    await write(edit, call)
    const correction = { ...edit, unmetRequirement: 'The requested direct opening is missing.' }
    const failed = await write(correction, call)
    const repeated = await write(correction, call)
    const afterRetry = (await turn()(edit, call)) as { draft: string }
    const available = {
      success: false,
      error: 'Writer unavailable.',
      draft: SAMPLE.original,
      outstandingEdit: edit.instruction,
    }
    assert({
      given: 'a completed draft, an unnecessary second pass, and then a failed correction to the opening',
      should: 'return the same failed edit until the next turn, when the owner can retry it',
      actual: [failed, repeated, afterRetry.draft, attempts],
      expected: [available, available, SAMPLE.revised, 3],
    })
  } finally {
    await fixture.dispose()
  }
})
