import { spyOn } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { JSONSchema7 } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import * as models from '#shared/ai/models.ts'
import { ALL_LAYOUTS } from '#shared/nbfs/layout/registry.ts'
import { assert, test } from '#test'
import { PlainDate, Week } from '#universal/dates/nbdt/mod.ts'
import { WorkstreamReviewSchema } from './ai.ts'
import { captureWorkstream, resolveCapture, type CaptureContext } from './capture.ts'
import { loadCaptureContext } from './captureContext.ts'
import { resolveCaptureHorizon } from './captureTiming.ts'
import {
  CAPTURE_HORIZON_CHOICES,
  CaptureResponseSchema,
  type CaptureHorizon,
  type CaptureRequest,
} from './captureTypes.ts'
import { workstreamGenerationSchema } from './generationSchema.ts'

const today = new PlainDate('2025-03-15')
const intent = 'Help Atlas expand the pilot.'
const context: CaptureContext = {
  sources: [
    {
      id: 'source-1',
      path: 'time/pilot-notes.md',
      label: 'Pilot notes',
      content: 'Atlas has two customers evaluating the existing pilot.',
    },
  ],
  limited: false,
}
const proposal = {
  title: 'Expand the Atlas pilot',
  outcome: 'Bring more customers into the pilot.',
  understanding: 'Two customers are evaluating the existing pilot.',
  horizon: null,
  horizonEvidence: null,
  situationKnown: true,
  question: null,
  sourceIds: ['source-1'],
}
const publicSituationQuestion = { field: 'situation', prompt: 'Where are things today?', choices: [] }
const situationQuestion = { ...publicSituationQuestion, basis: 'missing-context', evidence: '' }

test('capture preserves broad owner wording and title scope even when the model imports a source target', () => {
  const original = '  Raise funding for Atlas.\nKeep the target open for now.  '
  const model = {
    ...proposal,
    title: 'Raise $8M for Atlas by Friday',
    outcome: 'Raise $8M for Atlas by Friday.',
    understanding: 'A prior planning note mentions an $8M target.',
    horizon: 'this-week',
    horizonEvidence: 'Raise $8M for Atlas by Friday.',
  }
  const result = resolveCapture({ intent: original, answers: [] }, model, {
    ...context,
    sources: [{ ...context.sources[0]!, content: 'Raise $8M for Atlas by Friday.' }],
  })
  assert({
    given: 'a broad intention and a model response that imports an amount and date from old notes',
    should: 'keep the owner’s exact outcome and title scope while exposing alternate wording only as a suggestion',
    actual: [
      result.outcome,
      result.title,
      result.suggestedOutcome,
      result.horizon,
      result.question?.field,
      result.understanding,
    ],
    expected: [original.trim(), 'Raise funding for Atlas.', model.outcome, null, 'timing', model.understanding],
  })
})

test('explicit owner targets and later clarifications are preserved without automatic replacement', () => {
  const original = 'Raise $2M for Atlas over the next three months.'
  const unchanged = resolveCapture(
    { intent: original, answers: [] },
    { ...proposal, outcome: original, horizon: 'few-months', horizonEvidence: 'over the next three months' },
    context,
  )
  const clarified = resolveCapture(
    {
      intent: 'Raise funding for Atlas.',
      horizon: 'few-months',
      answers: [{ field: 'outcome', question: 'What funding target do you want?', answer: 'We want to raise $2M.' }],
    },
    { ...proposal, outcome: 'Raise $2M for Atlas.' },
    context,
  )
  const whitespace = resolveCapture(
    { intent: 'Raise funding\nfor Atlas.', answers: [] },
    { ...proposal, outcome: 'Raise funding for Atlas.' },
    context,
  )
  assert({
    given: 'an explicit target, a later clarification, and a formatting-only rewrite',
    should: 'retain original intent and represent substantive clarified wording as a separate choice',
    actual: [
      unchanged.outcome,
      unchanged.title,
      unchanged.suggestedOutcome,
      unchanged.horizon,
      clarified.outcome,
      clarified.suggestedOutcome,
      whitespace.outcome,
      whitespace.suggestedOutcome,
    ],
    expected: [
      original,
      original,
      null,
      'few-months',
      'Raise funding for Atlas.',
      'Raise $2M for Atlas.',
      'Raise funding\nfor Atlas.',
      null,
    ],
  })
})

test('long owner intentions remain intact through intake and older response fixtures remain compatible', () => {
  const firstLine = 'x'.repeat(159) + '🚀'
  const original = `${firstLine}\n${'Preserve the scope and conditions exactly. '.repeat(100)}`.trim()
  const result = resolveCapture({ intent: original, answers: [] }, { ...proposal, outcome: null }, context)
  const { suggestedOutcome: _suggestion, ...olderResponse } = result
  assert({
    given: 'an intention longer than a workstream outcome field and a host without the new suggestion field',
    should:
      'preserve all owner text for review, cap the title without breaking a character, and accept the older response',
    actual: [
      result.outcome,
      result.title,
      result.suggestedOutcome,
      CaptureResponseSchema.safeParse(olderResponse).success,
    ],
    expected: [original, 'x'.repeat(159), null, true],
  })
})
const timedRequest: CaptureRequest = { intent, horizon: 'few-weeks', answers: [] }

test('known context skips repetitive status questions while missing timing comes first', () => {
  const known = resolveCapture(timedRequest, { ...proposal, question: situationQuestion }, context)
  const unknown = resolveCapture(
    { intent, answers: [] },
    { ...proposal, horizon: null, situationKnown: false, question: situationQuestion },
    context,
  )
  assert({
    given: 'useful current notebook context and an intention whose timing is sometimes unspecified',
    should: 'acknowledge known facts and ask only timing first when it is missing',
    actual: [known.question, known.understanding, unknown.horizon, unknown.question],
    expected: [
      null,
      proposal.understanding,
      null,
      { field: 'timing', prompt: 'What time frame do you have in mind?', choices: CAPTURE_HORIZON_CHOICES },
    ],
  })
})

test('notebook completion dates cannot select timing or route an untimed intention into the week', () => {
  const source = { ...context.sources[0]!, content: 'Complete the pilot rollout this week.' }
  const result = resolveCapture(
    { intent, answers: [] },
    { ...proposal, horizon: 'this-week', horizonEvidence: source.content },
    { ...context, sources: [source] },
  )
  assert({
    given: 'an untimed user intention and a model treating a current week plan as a completion deadline',
    should: 'leave timing unset and ask the owner instead of offering weekly capture',
    actual: [result.horizon, result.horizonLabel, result.question?.field],
    expected: [null, 'Timing not set', 'timing'],
  })
})

test('the owner controls timing and a weekly outcome ends intake immediately', () => {
  const owner = resolveCapture({ intent, horizon: 'longer-term', answers: [] }, proposal, context)
  const weekly = resolveCapture(
    { intent, horizon: 'this-week', answers: [] },
    { ...proposal, situationKnown: false, question: situationQuestion },
    context,
  )
  const answer = resolveCapture(
    { intent, answers: [{ field: 'timing', question: 'When?', answer: 'This week' }] },
    { ...proposal, question: situationQuestion },
    context,
  )
  const unsure = resolveCapture(
    { intent, answers: [{ field: 'timing', question: 'When?', answer: 'I don’t know yet.' }] },
    proposal,
    context,
  )
  assert({
    given: 'explicit timing that differs from model inference, including an uncertain answer',
    should: 'respect the owner and finish immediately for this week without asking a workstream questionnaire',
    actual: [
      owner.horizon,
      weekly.horizon,
      weekly.question,
      answer.horizon,
      answer.question,
      unsure.horizon,
      unsure.question,
    ],
    expected: ['longer-term', 'this-week', null, 'this-week', null, 'unsure', null],
  })
})

test('broad answers count as answers and three clarifications is a hard maximum', () => {
  const answered: CaptureRequest['answers'] = [
    {
      field: 'outcome',
      question: 'What would help?',
      answer: 'I just want it to grow; I do not know the exact target.',
    },
  ]
  const result = resolveCapture(
    { ...timedRequest, answers: answered },
    {
      ...proposal,
      question: {
        field: 'outcome',
        prompt: 'What exact measurable target?',
        choices: [],
        basis: 'missing-context',
        evidence: '',
      },
    },
    context,
  )
  const capped = resolveCapture(
    { intent, answers: [...answered, ...answered, ...answered] },
    { ...proposal, horizon: null, question: situationQuestion },
    context,
  )
  const missingSituation = resolveCapture(
    { intent, horizon: 'unsure', answers: [] },
    { ...proposal, situationKnown: false, understanding: '', sourceIds: [], question: situationQuestion },
    { sources: [], limited: false },
  )
  assert({
    given: 'a broad outcome answer, three prior answers, and a fresh notebook without known context',
    should: 'avoid demanding precision, enforce the cap and allow one useful situation question when context is absent',
    actual: [result.question, capped.question, missingSituation.question],
    expected: [null, null, publicSituationQuestion],
  })
})

test('capture returns only consulted source metadata and preserves limited coverage', () => {
  const result = resolveCapture(
    { intent, answers: [] },
    { ...proposal, sourceIds: ['invented', 'source-1', 'source-1'] },
    { ...context, limited: true },
  )
  assert({
    given: 'model source IDs containing an unknown reference and a duplicate',
    should: 'return verified metadata once without echoing source contents or inventing paths',
    actual: [result.sources, result.contextLimited],
    expected: [[{ id: 'source-1', path: 'time/pilot-notes.md', label: 'Pilot notes' }], true],
  })
})

test('known situations can surface a grounded specific gap or conflict without a broad status interview', () => {
  const quote = 'two customers evaluating the existing pilot'
  const question = {
    field: 'situation',
    prompt: 'What do those customers need to validate before the pilot expands?',
    choices: [],
  }
  const gap = resolveCapture(
    timedRequest,
    { ...proposal, question: { ...question, basis: 'specific-gap', evidence: quote } },
    context,
  )
  const invented = resolveCapture(
    timedRequest,
    { ...proposal, question: { ...question, basis: 'specific-gap', evidence: 'The pilot was rejected.' } },
    context,
  )
  const uncited = resolveCapture(
    timedRequest,
    { ...proposal, sourceIds: ['invented-source'], question: { ...question, basis: 'specific-gap', evidence: quote } },
    context,
  )
  const conflictingContext = {
    ...context,
    sources: [
      { ...context.sources[0]!, content: 'Legal records approval; operations still lists approval as pending.' },
    ],
  }
  const conflictQuestion = {
    field: 'situation',
    prompt: 'Is approval complete, or does operations still need something?',
    choices: [],
  }
  const conflict = resolveCapture(
    timedRequest,
    {
      ...proposal,
      question: { ...conflictQuestion, basis: 'conflict', evidence: conflictingContext.sources[0]!.content },
    },
    conflictingContext,
  )
  assert({
    given: 'useful context containing a consequential gap or conflicting state',
    should: 'allow a specific evidence-backed question and suppress questions grounded in invented or uncited facts',
    actual: [gap.question, invented.question, uncited.question, conflict.question],
    expected: [question, null, null, conflictQuestion],
  })
})

test('capture rejects unusable or expanded model output', () => {
  const candidates = [
    { ...proposal, title: '' },
    { ...proposal, outcome: 'x'.repeat(501) },
    { ...proposal, understanding: 'x'.repeat(281) },
    { ...proposal, question: { field: 'timing', prompt: 'A repeated question?', choices: [] } },
    { ...proposal, tasks: ['An unsolicited plan'] },
  ]
  assert({
    given: 'missing content, excessive prose, a model timing question or an unsolicited task list',
    should: 'reject the response before showing it as a usable starting point',
    actual: candidates.map((value) => {
      try {
        resolveCapture({ intent, answers: [] }, value, context)
        return false
      } catch {
        return true
      }
    }),
    expected: [true, true, true, true, true],
  })
})

test('every specific gap or conflict requires evidence regardless of field or known situation', () => {
  const question = { prompt: 'What changed?', choices: [], evidence: 'The board rejected the pilot.' }
  const outcome = resolveCapture(
    timedRequest,
    { ...proposal, question: { ...question, field: 'outcome', basis: 'specific-gap' } },
    context,
  )
  const situation = resolveCapture(
    timedRequest,
    { ...proposal, situationKnown: false, question: { ...question, field: 'situation', basis: 'conflict' } },
    { sources: [], limited: false },
  )
  const broad = resolveCapture(
    timedRequest,
    { ...proposal, situationKnown: false, question: situationQuestion },
    { sources: [], limited: false },
  )
  assert({
    given:
      'an unsupported outcome gap, an unsupported conflict in an unknown situation, and a broad missing-context question',
    should: 'suppress every unsupported specific claim while allowing useful ordinary clarification',
    actual: [outcome.question, situation.question, broad.question],
    expected: [null, null, publicSituationQuestion],
  })
})

function modelReturning(value: unknown) {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text: JSON.stringify(value) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })
}

test('conversational capture uses a short request-local profile and the grounded notebook context', async () => {
  const profile = models.defineProfile({
    provider: 'cerebras',
    model: 'qwen-3.8-27b',
    options: { reasoningEffort: 'high' },
  })
  const model = modelReturning(proposal)
  const selected = spyOn(models, 'getProfile').mockReturnValue(profile)
  const resolved = spyOn(models, 'resolveProfile').mockReturnValue({ model })
  try {
    const input: CaptureRequest = {
      intent,
      horizon: 'few-months',
      answers: [
        { field: 'situation', question: 'Where are things today?', answer: 'The pilot now has three customers.' },
      ],
    }
    const result = await captureWorkstream(input, context, today)
    const call = model.doGenerateCalls[0]!
    const instructions = call.prompt.find((entry) => entry.role === 'system')?.content ?? ''
    const userMessage = call.prompt
      .find((entry) => entry.role === 'user')
      ?.content.find((entry) => entry.type === 'text')
    assert({
      given: 'a configured fast profile, saved context and a newer user answer',
      should:
        'use shared resolution with a small output budget and pass the actual current context with grounding instructions',
      actual: [
        selected.mock.calls[0],
        resolved.mock.calls[0],
        profile.options?.reasoningEffort,
        result.horizon,
        userMessage?.type === 'text' ? JSON.parse(userMessage.text) : null,
        typeof instructions === 'string' && instructions.includes('Never guess a company type from its name.'),
        typeof instructions === 'string' && instructions.includes('Later answers override older notebook notes.'),
      ],
      expected: [
        ['default-cerebras-qwen-3.8'],
        [
          { ...profile, options: { reasoningEffort: 'none' } },
          { maxRetries: 0, maxOutputTokens: 1400 },
        ],
        'high',
        'few-months',
        { ...input, today: today.ymd, sources: context.sources, contextLimited: false },
        true,
        true,
      ],
    })
    const alternative = models.defineProfile({
      provider: 'anthropic',
      model: 'configured-model',
      options: { effort: 'low' },
    })
    selected.mockReturnValue(alternative)
    await captureWorkstream(input, context, today)
    assert({
      given: 'an explicit replacement provider in the named profile',
      should: 'preserve its settings instead of applying Cerebras options',
      actual: resolved.mock.calls[1]?.[0],
      expected: alternative,
    })
  } finally {
    selected.mockRestore()
    resolved.mockRestore()
  }
})

test('capture aborts before model work and reports invalid responses without inventing success', async () => {
  const selected = spyOn(models, 'getProfile').mockReturnValue({ provider: 'cerebras', model: 'qwen-3.8-27b' })
  const resolved = spyOn(models, 'resolveProfile').mockReturnValue({
    model: modelReturning({ ...proposal, title: '' }),
  })
  try {
    const controller = new AbortController()
    const reason = new DOMException('Canceled intake', 'AbortError')
    controller.abort(reason)
    const canceled = await captureWorkstream({ intent, answers: [] }, context, today, controller.signal).catch(
      (error: unknown) => error,
    )
    const before = resolved.mock.calls.length
    const invalid = await captureWorkstream({ intent, answers: [] }, context, today).catch((error: unknown) => error)
    assert({
      given: 'a canceled request and a model response missing its title',
      should: 'propagate cancellation without a call and report the failed response as unavailable',
      actual: [
        canceled === reason,
        before,
        (invalid as { status?: number }).status,
        invalid instanceof Error && invalid.message.includes('has not been saved'),
      ],
      expected: [true, 0, 503, true],
    })
  } finally {
    selected.mockRestore()
    resolved.mockRestore()
  }
})

test('canceling an in-flight capture reaches the model request', async () => {
  const controller = new AbortController()
  let started: () => void = () => {}
  const modelStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  const model = new MockLanguageModelV4({
    doGenerate: ({ abortSignal }) => {
      started()
      return new Promise<never>((_resolve, reject) => {
        abortSignal!.addEventListener('abort', () => reject(abortSignal!.reason), { once: true })
      })
    },
  })
  const selected = spyOn(models, 'getProfile').mockReturnValue({ provider: 'cerebras', model: 'qwen-3.8-27b' })
  const resolved = spyOn(models, 'resolveProfile').mockReturnValue({ model })
  try {
    const pending = captureWorkstream({ intent, answers: [] }, context, today, controller.signal)
    await modelStarted
    controller.abort(new DOMException('Canceled intake', 'AbortError'))
    const error = await pending.catch((failure: unknown) => failure)
    assert({
      given: 'a user canceling while the model is reviewing their intention',
      should: 'abort the provider request and return no starting point',
      actual: [model.doGenerateCalls[0]?.abortSignal?.aborted, error instanceof Error && error.name === 'AbortError'],
      expected: [true, true],
    })
  } finally {
    controller.abort()
    selected.mockRestore()
    resolved.mockRestore()
  }
})

const CONTEXT_TODAY = new PlainDate('2025-03-12')
const layout = ALL_LAYOUTS[0]!

async function createContextFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-capture-context-'))
  const write = async (relative: string, content: string) => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true })
    await writeFile(path.join(root, relative), content)
    return relative
  }
  return {
    root,
    write,
    day: (date: PlainDate) => path.join('time', layout.dayFile(date)),
    week: (date: PlainDate, name = 'week.md') => path.join('time', layout.weekDir(Week.of(date).startInYear), name),
    options: { notebookDir: root, timeDir: path.join(root, 'time'), today: CONTEXT_TODAY, intent: 'Launch Atlas' },
    clean: () => rm(root, { recursive: true, force: true }),
  }
}

async function withContextFixture(
  run: (f: Awaited<ReturnType<typeof createContextFixture>>) => Promise<void>,
): Promise<void> {
  const f = await createContextFixture()
  try {
    await run(f)
  } finally {
    await f.clean()
  }
}

test('capture context works for an empty or not-yet-created notebook', () =>
  withContextFixture(async (f) => {
    assert({
      given: 'a notebook without any day, week, or relationship files',
      should: 'return an empty evidence set without claiming retrieval failed',
      actual: await loadCaptureContext(f.options),
      expected: { sources: [], limited: false },
    })
    assert({
      given: 'a notebook directory that does not exist yet',
      should: 'allow the capture conversation to start without history',
      actual: await loadCaptureContext({ ...f.options, notebookDir: path.join(f.root, 'missing') }),
      expected: { sources: [], limited: false },
    })
  }))

test('capture finds recent day records and weekly plans, summaries, and check-ins with stable provenance', () =>
  withContextFixture(async (f) => {
    const contents = new Map<string, string>([
      [
        await f.write(f.day(CONTEXT_TODAY), 'Atlas is waiting for the pilot agreement.'),
        'Atlas is waiting for the pilot agreement.',
      ],
      [
        await f.write(f.week(CONTEXT_TODAY), 'Plan: launch Atlas after customer approval.'),
        'Plan: launch Atlas after customer approval.',
      ],
      [
        await f.write(f.week(CONTEXT_TODAY, 'summary.md'), 'Atlas: approval is still outstanding.'),
        'Atlas: approval is still outstanding.',
      ],
      [
        await f.write(f.week(CONTEXT_TODAY, 'checkins.md'), 'Atlas: the customer meeting moved to Friday.'),
        'Atlas: the customer meeting moved to Friday.',
      ],
    ])
    const summary = path.join('time', layout.dayDir(CONTEXT_TODAY.addDays(-1)), 'summary.md')
    contents.set(await f.write(summary, 'The Atlas demo went well.'), 'The Atlas demo went well.')
    await f.write(f.day(CONTEXT_TODAY.addDays(-2)), 'Water the garden and buy groceries.')
    const result = await loadCaptureContext(f.options)
    const again = await loadCaptureContext(f.options)
    assert({
      given: 'relevant plans and lived records mixed with unrelated day files',
      should: 'return actual text and dated source labels, excluding the unrelated historical record',
      actual: {
        contents: result.sources.map((source) => [source.path, source.content]).sort(),
        relative: result.sources.every((source) => !path.isAbsolute(source.path)),
        dated: result.sources.every((source) => source.label.startsWith('2025-03-')),
        stable: again.sources.map((source) => source.id),
        limited: result.limited,
      },
      expected: {
        contents: [...contents].sort(),
        relative: true,
        dated: true,
        stable: result.sources.map((source) => source.id),
        limited: false,
      },
    })
  }))

test('capture favors fresh evidence and excludes records outside the initial lookback', () =>
  withContextFixture(async (f) => {
    const fresh = await f.write(f.day(CONTEXT_TODAY), 'Atlas: the committee approved the agreement.')
    const old = await f.write(f.day(CONTEXT_TODAY.addDays(-20)), 'Atlas: the committee has not approved the agreement.')
    await f.write(f.day(CONTEXT_TODAY.addDays(-35)), 'Atlas: obsolete launch plans.')
    const result = await loadCaptureContext(f.options)
    assert({
      given: 'two contradictory dated updates and one record beyond the day lookback',
      should: 'provide both recent versions with fresh evidence first, without calling a plan completed',
      actual: result.sources.map((source) => source.path),
      expected: [fresh, old],
    })
  }))

test('capture uses a small current planning baseline when the intention has no lexical matches', () =>
  withContextFixture(async (f) => {
    const plan = await f.write(f.week(CONTEXT_TODAY), 'Focus: customer onboarding and retention.')
    const checkin = await f.write(
      f.week(CONTEXT_TODAY, 'checkins.md'),
      'Customer onboarding is waiting for support input.',
    )
    await f.write(f.week(CONTEXT_TODAY, 'summary.md'), 'Customer feedback was discussed.')
    await f.write(f.day(CONTEXT_TODAY.addDays(-1)), 'A grocery shopping list.')
    const result = await loadCaptureContext(f.options)
    assert({
      given: 'a new intention with different wording from the existing notebook',
      should: 'carry the current plan and check-in as orientation without filling the context with unrelated days',
      actual: result.sources.map((source) => source.path),
      expected: [plan, checkin],
    })
  }))

test('capture resolves named and explicitly linked relationship profiles without loading unrelated people', () =>
  withContextFixture(async (f) => {
    const day = await f.write(
      f.day(CONTEXT_TODAY),
      'Atlas launch: Jane Doe owns the pilot. [Partner contact](/rel/partners/contact.md) has the agreement.',
    )
    const jane = await f.write(
      'people/2025/ja/Jane-Doe.md',
      '---\nname: Jane Doe\n---\nJane coordinates pilot approvals.',
    )
    const atlas = await f.write('orgs/Atlas.md', '# Atlas\nSoftware company preparing its first enterprise pilot.')
    const contact = await f.write('rel/partners/contact.md', '# Taylor Quinn\nPilot procurement contact.')
    await f.write('people/2025/sa/Sam-Rivera.md', '# Sam Rivera\nUnrelated relationship.')
    const result = await loadCaptureContext(f.options)
    assert({
      given: 'an organization in the intention, a person in the day record, and a relative relationship link',
      should: 'include their profiles as context without making them stakeholders or reading every person',
      actual: result.sources.map((source) => source.path).sort(),
      expected: [day, jane, atlas, contact].sort(),
    })
  }))

test('capture reads registered legacy layouts and clipped week buckets', () =>
  withContextFixture(async (f) => {
    const date = new PlainDate('2027-01-02')
    const oldLayout = ALL_LAYOUTS.at(-1)!
    const day = await f.write(path.join('time', oldLayout.dayFile(date)), 'Atlas: launch is ready.')
    const current = await f.write(f.week(date), 'Atlas: finish the pilot this week.')
    const previous = await f.write(f.week(new PlainDate('2026-12-31')), 'Atlas: approval was received last year.')
    const result = await loadCaptureContext({ ...f.options, today: date })
    assert({
      given: 'a legacy day layout and weekly files on both sides of a year boundary',
      should: 'use nbfs layout and Week semantics without assuming an ISO year or current config',
      actual: result.sources.map((source) => source.path).sort(),
      expected: [day, current, previous].sort(),
    })
  }))

test('capture bounds source count and text while retaining the latest part of a large append-only file', () =>
  withContextFixture(async (f) => {
    for (let age = 0; age < 12; age++)
      await f.write(f.day(CONTEXT_TODAY.addDays(-age)), 'Atlas: the pilot is underway.')
    const large = await f.write(
      f.week(CONTEXT_TODAY, 'checkins.md'),
      `Atlas: launch plan.\n${'Historical unrelated note.\n'.repeat(6000)}\nAtlas launch: approval received; proceed with the pilot.`,
    )
    const result = await loadCaptureContext(f.options)
    assert({
      given: 'many matching records and a large check-in file with a recent update at its end',
      should: 'report incomplete coverage, bound context size, and retain the latest matching update',
      actual: {
        limited: result.limited,
        countBounded: result.sources.length <= 12,
        sizeBounded: result.sources.reduce((sum, source) => sum + source.content.length, 0) <= 24_000,
        perSourceBounded: result.sources.every((source) => source.content.length <= 4000),
        latest: result.sources.find((source) => source.path === large)?.content.includes('approval received'),
      },
      expected: { limited: true, countBounded: true, sizeBounded: true, perSourceBounded: true, latest: true },
    })
  }))

test('capture rejects symlink files, symlink directories, and configured roots outside the notebook', () =>
  withContextFixture(async (f) =>
    withContextFixture(async (outside) => {
      const outsideDay = await outside.write(outside.day(CONTEXT_TODAY), 'Atlas: this must not escape into context.')
      await mkdir(path.dirname(path.join(f.root, f.day(CONTEXT_TODAY))), { recursive: true })
      await symlink(path.join(outside.root, outsideDay), path.join(f.root, f.day(CONTEXT_TODAY)))
      await outside.write('people/Atlas.md', 'External relationship content.')
      await symlink(path.join(outside.root, 'people'), path.join(f.root, 'people'))
      await f.write(f.week(CONTEXT_TODAY), 'Atlas: [source](/rel/../../outside.md).')
      const result = await loadCaptureContext(f.options)
      const external = await loadCaptureContext({
        ...f.options,
        timeDir: path.join(outside.root, 'time'),
        relDir: path.join(outside.root, 'people'),
      })
      assert({
        given: 'a symlinked day, a symlinked people directory, and outside-root directory options',
        should: 'exclude external contents and disclose incomplete coverage',
        actual: {
          local: result.sources.map((source) => source.path),
          limited: result.limited,
          external,
        },
        expected: { local: [f.week(CONTEXT_TODAY)], limited: true, external: { sources: [], limited: true } },
      })
    }),
  ))

test('capture respects cancellation before reading the notebook', () =>
  withContextFixture(async (f) => {
    const controller = new AbortController()
    controller.abort()
    const error = await loadCaptureContext(f.options, controller.signal).then(
      () => null,
      (failure: unknown) => failure,
    )
    assert({
      given: 'a capture dismissed before context retrieval starts',
      should: 'propagate cancellation so no stale interview result is produced',
      actual: error instanceof Error && error.name === 'AbortError',
      expected: true,
    })
  }))

const bareRequest = (value: string): CaptureRequest => ({ intent: value, answers: [] })

test('completion horizons require the owner’s actual forward-looking timing and a matching bucket', () => {
  const cases: { intent: string; horizon: CaptureHorizon; quote: string; expected: CaptureHorizon | null }[] = [
    { intent: 'Grow Atlas.', horizon: 'this-week', quote: 'Finish by Friday', expected: null },
    { intent: 'Grow Atlas.', horizon: 'few-months', quote: 'Grow Atlas', expected: null },
    {
      intent: 'Raise $2M for Atlas over the next three months.',
      horizon: 'few-months',
      quote: 'over the next three months',
      expected: 'few-months',
    },
    {
      intent: 'Raise $2M for Atlas over the next three months.',
      horizon: 'few-months',
      quote: 'Raise $2M for Atlas over the next three months.',
      expected: 'few-months',
    },
    {
      intent: 'Raise $2M for Atlas over the next three months.',
      horizon: 'this-week',
      quote: 'three months',
      expected: null,
    },
    {
      intent: 'Finish the pilot within a few weeks.',
      horizon: 'few-weeks',
      quote: 'a few weeks',
      expected: 'few-weeks',
    },
    { intent: 'Finish the pilot this week.', horizon: 'this-week', quote: 'this week', expected: 'this-week' },
    {
      intent: 'Build the partner network over the longer term.',
      horizon: 'longer-term',
      quote: 'longer term',
      expected: 'longer-term',
    },
    {
      intent: 'Complete the platform transition within one year.',
      horizon: 'longer-term',
      quote: 'one year',
      expected: 'longer-term',
    },
    { intent: 'Finish the pilot by 2025-05-01.', horizon: 'few-months', quote: 'by 2025-05-01', expected: null },
  ]
  assert({
    given: 'plain intentions, a source-only deadline quote, explicit durations and mismatched model buckets',
    should: 'accept only verifiable current user timing and ask when the date or intent cannot safely be mapped',
    actual: cases.map((entry) => resolveCaptureHorizon(bareRequest(entry.intent), entry.horizon, entry.quote)),
    expected: cases.map((entry) => entry.expected),
  })
})

test('a model cannot prune history, conditions, negation, cadence or kickoff from its quoted timing', () => {
  const clauses = [
    'Start the pilot this week.',
    'Kick off the pilot this week.',
    'Work on the pilot this week.',
    'Focus on finishing the pilot this week.',
    'Do not finish the pilot this week.',
    'Maybe finish the pilot this week.',
    'If approval arrives, finish the pilot this week.',
    'We planned to finish the pilot this week.',
    'The pilot was supposed to finish this week.',
    'The team suggested finishing the pilot this week.',
    'Raise funding for Atlas. Prepare investor slides this week.',
    'Raise funding for Atlas and prepare investor slides this week.',
    'Raise funding for Atlas. My notes say finish this week.',
    'My notes say finish this week.',
  ]
  const durations = [
    'We discussed the pilot three months ago.',
    'We started the pilot over the last three months.',
    'Send an update every three months.',
    'If approved, finish over the next three months.',
    'We could finish within three months.',
    'Finish the pilot after three months of approval processing.',
    'Create a three-month roadmap.',
    'Meet Jane in three months to discuss the rollout.',
    'Finish the platform refresh and meet Jane in three months to discuss the rollout.',
    'Complete the platform refresh. Meet Jane in three months to discuss the rollout.',
  ]
  assert({
    given: 'temporal fragments taken out of noncommittal, historical or differently scoped user statements',
    should: 'preserve the qualifying context and refuse to infer a completion horizon',
    actual: [
      ...clauses.map((value) => resolveCaptureHorizon(bareRequest(value), 'this-week', 'this week')),
      ...durations.map((value) =>
        resolveCaptureHorizon(
          bareRequest(value),
          'few-months',
          value.includes('three-month') ? 'three-month' : 'three months',
        ),
      ),
    ],
    expected: Array(clauses.length + durations.length).fill(null),
  })
})

test('explicit owner selections and valid uncertainty take precedence over model guesses', () => {
  const choice: CaptureRequest = {
    intent: 'Expand Atlas.',
    horizon: 'longer-term',
    answers: [{ field: 'timing', question: 'When?', answer: 'This week' }],
  }
  const cases: { answer: string; model: CaptureHorizon | null; quote: string; expected: CaptureHorizon }[] = [
    { answer: 'This week', model: 'few-months', quote: 'three months', expected: 'this-week' },
    { answer: 'few-weeks', model: null, quote: '', expected: 'few-weeks' },
    { answer: 'Not sure', model: 'this-week', quote: 'this week', expected: 'unsure' },
    { answer: 'I don’t know yet.', model: 'few-months', quote: 'three months', expected: 'unsure' },
    { answer: 'Three months', model: 'few-months', quote: 'Three months', expected: 'few-months' },
    { answer: 'After the approvals arrive', model: 'this-week', quote: 'this week', expected: 'unsure' },
  ]
  assert({
    given: 'an explicit selection or an answer to the timing question',
    should: 'respect that choice and treat uncertain or unmappable answers as valid without repeating the question',
    actual: [
      resolveCaptureHorizon(choice, 'few-months', 'three months'),
      ...cases.map((entry) =>
        resolveCaptureHorizon(
          { intent: 'Expand Atlas.', answers: [{ field: 'timing', question: 'When?', answer: entry.answer }] },
          entry.model,
          entry.quote,
        ),
      ),
    ],
    expected: ['longer-term', ...cases.map((entry) => entry.expected)],
  })
})

test('the latest timing answer replaces older timing and mixed context needs clarification', () => {
  const updated: CaptureRequest = {
    intent: 'Finish the pilot within three months.',
    answers: [{ field: 'timing', question: 'When?', answer: 'Within two weeks.' }],
  }
  const unknown: CaptureRequest = {
    ...updated,
    answers: [{ field: 'timing', question: 'When?', answer: 'It depends on approval.' }],
  }
  assert({
    given: 'a later timing correction, a later uncertain answer, and a new commitment after a historical sentence',
    should: 'use the latest answer rather than cherry-pick timing from old or ambiguously scoped context',
    actual: [
      resolveCaptureHorizon(updated, 'few-months', 'three months'),
      resolveCaptureHorizon(updated, 'few-weeks', 'two weeks'),
      resolveCaptureHorizon(unknown, 'few-months', 'three months'),
      resolveCaptureHorizon(
        bareRequest('The pilot started last year. Finish the evaluation within three months.'),
        'few-months',
        'three months',
      ),
    ],
    expected: ['unsure', 'few-weeks', 'unsure', null],
  })
})

test('model grammars omit large size constraints while local validation and field structure stay exact', async () => {
  const validator = z.object({
    body: z.string().min(1).max(24000),
    options: z.array(z.enum(['small', 'large'])).max(2),
    maximum: z.number().max(10),
  })
  const schema = await workstreamGenerationSchema(validator).jsonSchema
  const properties = schema.properties as Record<string, Record<string, unknown>>
  assert({
    given: 'a model schema with large text bounds and a property named like a JSON Schema keyword',
    should: 'reduce grammar expansion without discarding fields, enums or local bounds',
    actual: [
      properties.body.maxLength,
      properties.options.maxItems,
      properties.maximum.type,
      (properties.options.items as { enum: string[] }).enum,
      validator.safeParse({ body: 'x', options: ['small', 'large', 'small'], maximum: 1 }).success,
    ],
    expected: [undefined, undefined, 'number', ['small', 'large'], false],
  })
})

test('strict provider schemas make optional fields nullable while preserving domain optionality and nulls', async () => {
  const validator = z.object({
    coordination: z
      .object({
        people: z.array(z.object({ name: z.string(), contact: z.string().optional() })).optional(),
        note: z.string().nullable().optional(),
      })
      .optional(),
    artifact: z
      .object({
        body: z
          .string()
          .min(1)
          .refine((body) => body.startsWith('# ')),
      })
      .nullable(),
  })
  const schema = workstreamGenerationSchema(validator)
  const wire = await schema.jsonSchema
  const coordination = wire.properties!.coordination as JSONSchema7
  const inner = coordination.anyOf![0] as JSONSchema7
  const value = { coordination: { people: [{ name: 'Jane Doe', contact: null }], note: null }, artifact: null }
  const result = await schema.validate!(value)
  const absent = await schema.validate!({ coordination: null, artifact: null })
  assert({
    given: 'a strict transport schema and nested optional fields represented as null',
    should: 'require all transport fields, restore optional omissions and retain legitimate nulls',
    actual: [
      wire.required,
      wire.additionalProperties,
      inner.required,
      inner.additionalProperties,
      result,
      absent,
      value.coordination.people[0]!.contact,
    ],
    expected: [
      ['coordination', 'artifact'],
      false,
      ['people', 'note'],
      false,
      { success: true, value: { coordination: { people: [{ name: 'Jane Doe' }], note: null }, artifact: null } },
      { success: true, value: { artifact: null } },
      null,
    ],
  })
  const invalid = await schema.validate!({ coordination: null, artifact: { body: '' } })
  const unrefined = await schema.validate!({ coordination: null, artifact: { body: 'Missing a heading.' } })
  assert({
    given: 'a required artifact with an empty body after provider-only constraints were relaxed',
    should: 'still fail the original local validation',
    actual: [invalid.success, unrefined.success],
    expected: [false, false],
  })
})

test('the complete review schema stays structural and strict at every nested object', async () => {
  const wire = await workstreamGenerationSchema(WorkstreamReviewSchema).jsonSchema
  const issues: string[] = []
  let objects = 0
  const inspect = (schema: JSONSchema7, schemaPath: string) => {
    if (schema.properties) {
      objects += 1
      if (schema.additionalProperties !== false) issues.push(`${schemaPath}: additional properties`)
      if (Object.keys(schema.properties).some((name) => !schema.required?.includes(name)))
        issues.push(`${schemaPath}: optional property`)
      for (const [name, child] of Object.entries(schema.properties)) {
        if (typeof child === 'object') inspect(child, `${schemaPath}.${name}`)
      }
    }
    for (const child of schema.anyOf ?? []) if (typeof child === 'object') inspect(child, `${schemaPath}.anyOf`)
    if (schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items))
      inspect(schema.items, `${schemaPath}[]`)
    if (schema.maxLength !== undefined || schema.maxItems !== undefined || schema.pattern !== undefined)
      issues.push(`${schemaPath}: local bound`)
  }
  inspect(wire, 'review')
  assert({
    given: 'the composite review shape, including optional decision policies, coordination and relationships',
    should: 'produce closed structural objects without compiled size constraints',
    actual: [issues, objects > 10],
    expected: [[], true],
  })
})
