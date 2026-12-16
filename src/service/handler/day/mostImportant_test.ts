import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { MIDraftInput, MostImportantAI } from '#lib/mostImportant/types.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { frames, type Frame } from '../../../web/client/chat/turnStream.ts'
import { holding } from '../../activity.ts'
import { createReloadGate, RELOAD_EXIT_CODE } from '../../reload.ts'
import { createDayRoutes } from './mod.ts'
import type { MISessionView } from './mostImportantSession.ts'

const DAY = new PlainDate('2030-06-17')
const DRAFT = {
  summary: 'Send Atlas proposal for feedback',
  dueBy: '',
  body: '## Why this matters\n\nJane needs a concrete proposal.\n\n## Done when\n\n- Proposal sent.\n',
}

test('automatic reload waits for open creation sessions and the final in-flight model request', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-mi-reload-'))
  const finish = Promise.withResolvers<void>()
  const codes: number[] = []
  const gate = createReloadGate({
    root,
    watch: false,
    graceMs: 5,
    exit: (code) => codes.push(code),
    log: { info: () => {}, warn: () => {} },
  })
  const ai: MostImportantAI = {
    suggest: async () => {
      await finish.promise
      return { contextSummary: '', suggestions: [] }
    },
    question: async () => null,
    draft: async () => DRAFT,
  }
  const app = createDayRoutes({
    markdownBaseDir: root,
    timeDir: path.join(root, 'time'),
    today: () => DAY,
    mostImportant: ai,
  })
  const sessions = [crypto.randomUUID(), crypto.randomUUID()]
  const activity = (id: string, active: boolean) =>
    app.request(`/${DAY.ymd}/mi/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, active }),
    })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  try {
    for (const id of sessions) await activity(id, true)
    gate.request('source changed')
    await settle()
    const betweenQuestions = [...codes]
    await activity(sessions[0], false)
    await settle()
    const otherTab = [...codes]
    const response = await app.request(`/${DAY.ymd}/mi/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: '{}',
    })
    await activity(sessions[1], false)
    await settle()
    const generating = [...codes]
    finish.resolve()
    await response.text()
    await settle()
    assert({
      given: 'a pending reload while two creation dialogs are open, then both close during model work',
      should: 'wait across questions, respect the other tab, and restart only when the last request finishes',
      actual: { betweenQuestions, otherTab, generating, after: codes, holding: gate.status().holding },
      expected: { betweenQuestions: [], otherTab: [], generating: [], after: [RELOAD_EXIT_CODE], holding: [] },
    })
    const stale = await (await activity(sessions[0], true)).json()
    const outOfOrder = crypto.randomUUID()
    sessions.push(outOfOrder)
    await activity(outOfOrder, false)
    const lateStart = await (await activity(outOfOrder, true)).json()
    const fresh = crypto.randomUUID()
    sessions.push(fresh)
    const reopened = await (await activity(fresh, true)).json()
    const heldAfterReopen = gate.status().holding
    await activity(fresh, false)
    assert({
      given: 'a late renewal after release, an out-of-order start after release, and a fresh creation session',
      should: 'ignore both stale activations and still hold for the fresh session',
      actual: { stale, lateStart, reopened, heldAfterReopen, cleared: gate.status().holding },
      expected: {
        stale: { active: false },
        lateStart: { active: false },
        reopened: { active: true },
        heldAfterReopen: ['creating a most important'],
        cleared: [],
      },
    })
  } finally {
    finish.resolve()
    for (const id of sessions) await activity(id, false)
    gate.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('MI progress reaches the browser before the result, and streaming failures stay explicit', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-mi-progress-'))
  const finish = Promise.withResolvers<void>()
  const ai: MostImportantAI = {
    suggest: async (_day, _input, progress) => {
      progress?.({ stage: 'context' })
      progress?.({ stage: 'thinking', documents: 12 })
      await finish.promise
      progress?.({ stage: 'writing' })
      return {
        contextSummary: 'A clear next step.',
        suggestions: [{ summary: 'Review Atlas', reason: 'Unblock the proposal.' }],
      }
    },
    question: async () => null,
    draft: async (_day, _input, progress) => {
      progress?.({ stage: 'thinking', documents: 12 })
      throw new Error('The model is unavailable. Try again.')
    },
  }
  const timeDir = path.join(root, 'time')
  const app = createDayRoutes({ markdownBaseDir: root, timeDir, today: () => DAY, mostImportant: ai })
  const request = (action: string, body: unknown) =>
    app.request(`/${DAY.ymd}/mi/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
    })
  try {
    const response = await request('suggest', {})
    const stream = frames(response, 1000)
    const early = [await stream.next(), await stream.next(), await stream.next()]
    assert({
      given: 'the suggestion model has not returned yet',
      should: 'already expose real context and thinking stages',
      actual: early.map((item) => item.value),
      expected: [
        { event: 'started', data: {} },
        { event: 'progress', data: { stage: 'context' } },
        { event: 'progress', data: { stage: 'thinking', documents: 12 } },
      ],
    })
    finish.resolve()
    const completed: string[] = []
    for await (const frame of stream) completed.push(frame.event)
    const failed: Frame[] = []
    for await (const frame of frames(await request('draft', { statement: 'Review Atlas', answers: [] }), 1000))
      failed.push(frame)
    assert({
      given: 'a successful streamed shortlist followed by a failed draft request',
      should: 'finish with one result or a useful error, without saving a day',
      actual: {
        completed,
        failure: failed.at(-1),
        saved: await readFile(path.join(timeDir, dayFile(DAY)), 'utf8').catch(() => null),
      },
      expected: {
        completed: ['progress', 'result'],
        failure: { event: 'error', data: { error: 'The model is unavailable. Try again.' } },
        saved: null,
      },
    })
  } finally {
    finish.resolve()
    await rm(root, { recursive: true, force: true })
  }
})

test('MI routes keep generation unsaved, carry answers and edits into refinement, then accept once', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-mi-routes-'))
  const inputs: MIDraftInput[] = []
  const ai: MostImportantAI = {
    suggest: async () => ({ contextSummary: 'Start with your own priority.', suggestions: [] }),
    question: async (_day, input) =>
      input.answers.length ? null : 'Should Jane review the pricing or the whole proposal?',
    draft: async (_day, input) => {
      inputs.push(input)
      return { ...DRAFT, ...input.previous }
    },
  }
  const timeDir = path.join(root, 'time')
  const app = createDayRoutes({
    markdownBaseDir: root,
    timeDir,
    today: () => DAY,
    mostImportant: ai,
    files: { markdownBaseDir: root, timeDir, userDataDir: path.join(root, 'state') },
  })
  const post = (action: string, body: unknown, origin?: string) =>
    app.request(`/${DAY.ymd}/mi/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify(body),
    })
  try {
    const suggestions = await (await post('suggest', {})).json()
    const interview = {
      statement: 'Get Atlas ready',
      answers: [
        {
          question: 'Should Jane review the pricing or the whole proposal?',
          answer: 'Just pricing; the rest is already agreed.',
        },
      ],
    }
    await post('draft', interview)
    const edited = { ...DRAFT, body: DRAFT.body + '\n## Scope\n\nPricing only.\n' }
    await post('draft', { ...interview, previous: edited, feedback: 'Explain why early feedback will help.' })
    const before = await readFile(path.join(timeDir, dayFile(DAY)), 'utf8').catch(() => null)
    const request = { draft: edited, requestId: crypto.randomUUID() }
    const accepted = (await (await post('save', request)).json()) as {
      saved: { file: string }
      view: { record: { mostImportant: Array<{ raw: string; time: string | null }> } }
    }
    const retry = (await (await post('save', request)).json()) as typeof accepted
    const item = accepted.view.record.mostImportant[0]
    const toggled = await app.request(`/${DAY.ymd}/item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list: 'Most Important', raw: item.raw, done: true }),
    })
    const saved = await readFile(path.join(timeDir, path.dirname(dayFile(DAY)), accepted.saved.file), 'utf8')
    assert({
      given: 'a new notebook, interview, refinement, acceptance retry, and day checkbox',
      should: 'save only the final document and synchronize completion',
      actual: {
        suggestions,
        unsaved: before === null,
        answers: inputs[0].answers,
        previous: inputs[1].previous,
        one: retry.view.record.mostImportant.length,
        same: accepted.saved.file === retry.saved.file,
        time: item.time,
        toggleStatus: toggled.status,
        complete: saved.includes('complete: true'),
        scope: saved.includes('Pricing only.'),
        transcript: saved.includes(interview.answers[0].answer),
      },
      expected: {
        suggestions: { contextSummary: 'Start with your own priority.', suggestions: [] },
        unsaved: true,
        answers: interview.answers,
        previous: { ...edited, body: edited.body.trim() },
        one: 1,
        same: true,
        time: null,
        toggleStatus: 200,
        complete: true,
        scope: true,
        transcript: false,
      },
    })
    await writeFile(
      path.join(timeDir, dayFile(DAY)),
      (await readFile(path.join(timeDir, dayFile(DAY)), 'utf8')).replace('---\n', '---\nended: 18:00\n'),
    )
    await writeFile(daySummaryPath(path.join(timeDir, dayFile(DAY))), '# Summary\n')
    const ended = await post('save', { draft: DRAFT, requestId: crypto.randomUUID() })
    const crossSite = await post('draft', interview, 'https://example.com')
    const malformed = await post('save', {
      draft: { ...DRAFT, summary: 'Title\n## Another task' },
      requestId: crypto.randomUUID(),
    })
    assert({
      given: 'a summarized day, a foreign origin, and a multiline title',
      should: 'refuse the writes',
      actual: [ended.status, crossSite.status, malformed.status],
      expected: [409, 403, 400],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('MI session exposes live jobs across disconnects, auto-drafts when question returns null, and clears on discard', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-mi-session-'))
  const finishSuggest = Promise.withResolvers<void>()
  const finishQuestion = Promise.withResolvers<void>()
  const finishDraft = Promise.withResolvers<void>()
  let suggestCalls = 0
  const ai: MostImportantAI = {
    suggest: async (_day, _options, progress) => {
      suggestCalls += 1
      progress?.({ stage: 'context' })
      progress?.({ stage: 'thinking', documents: 16 })
      await finishSuggest.promise
      return {
        contextSummary: 'Atlas is waiting on review.',
        suggestions: [{ summary: 'Send Atlas proposal for feedback', reason: 'Unblock Jane today.' }],
      }
    },
    question: async (_day, _input, progress) => {
      progress?.({ stage: 'thinking', documents: 16 })
      await finishQuestion.promise
      return null
    },
    draft: async (_day, _input, progress) => {
      progress?.({ stage: 'writing' })
      await finishDraft.promise
      return DRAFT
    },
  }
  const timeDir = path.join(root, 'time')
  const app = createDayRoutes({ markdownBaseDir: root, timeDir, today: () => DAY, mostImportant: ai })
  const readSession = async () => (await (await app.request(`/${DAY.ymd}/mi/session`)).json()) as MISessionView
  const post = (action: string, body: unknown, accept?: string) =>
    app.request(`/${DAY.ymd}/mi/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(accept ? { Accept: accept } : {}) },
      body: JSON.stringify(body),
    })
  try {
    const initial = await readSession()
    const streamResponse = await post('suggest', {}, 'text/event-stream')
    const reader = streamResponse.body!.getReader()
    await reader.read()
    // A second identical suggest while the first is in flight attaches instead of firing a duplicate model call.
    const duplicate = await post('suggest', {}, 'text/event-stream')
    const dupReader = duplicate.body!.getReader()
    await dupReader.read()
    const whileRunning = await readSession()
    // Simulate navigating away or reloading mid-request.
    await reader.cancel()
    await dupReader.cancel()
    finishSuggest.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const afterSuggest = await readSession()

    const questionResponse = await post(
      'question',
      { statement: 'Send Atlas proposal for feedback', answers: [], autoDraft: true },
      'text/event-stream',
    )
    const questionReader = questionResponse.body!.getReader()
    await questionReader.read()
    await questionReader.cancel()
    await new Promise((resolve) => setTimeout(resolve, 10))
    finishQuestion.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const whileAutoDrafting = await readSession()
    finishDraft.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const afterAutoDraft = await readSession()

    // A stale client edit must not clobber the finished draft, while a current revision updates it.
    await post('state', {
      draft: { ...afterAutoDraft.draft!, statement: 'Stale overwrite' },
      baseRevision: 1,
    })
    const afterStaleEdit = await readSession()
    await post('state', {
      draft: { ...afterAutoDraft.draft!, draft: { ...DRAFT, summary: 'Updated Atlas summary' } },
      baseRevision: afterAutoDraft.revision,
    })
    const afterCurrentEdit = await readSession()

    const leaseId = crypto.randomUUID()
    await post('activity', { id: leaseId, active: true })
    const heldBeforeDiscard = holding().includes('creating a most important')
    await post('discard', {})
    const afterDiscard = await readSession()
    const heldAfterDiscard = holding().includes('creating a most important')
    const staleRenewal = (await (await post('activity', { id: leaseId, active: true })).json()) as { active: boolean }

    assert({
      given:
        'disconnected SSE requests, duplicate suggest, auto-draft handoff, state sync, activity lease, and discard',
      should: 'preserve running progress and results on the service and clear both draft and open leases on discard',
      actual: {
        initialActive: initial.active,
        initialRevision: initial.revision,
        suggestCalls,
        runningAction: whileRunning.running?.action,
        runningStage: whileRunning.running?.progress?.stage,
        runningDocs: whileRunning.running?.progress?.documents,
        suggestionsAfterDisconnect: afterSuggest.draft?.suggestions.map((s) => s.summary),
        autoDraftAction: whileAutoDrafting.running?.action,
        autoDraftStep: afterAutoDraft.draft?.step,
        autoDraftTitle: afterAutoDraft.draft?.draft?.summary,
        staleIgnored: afterStaleEdit.draft?.statement !== 'Stale overwrite',
        currentApplied: afterCurrentEdit.draft?.draft?.summary,
        heldBeforeDiscard,
        heldAfterDiscard,
        staleRenewalActive: staleRenewal.active,
        discardedActive: afterDiscard.active,
        discardedCleared: afterDiscard.cleared,
      },
      expected: {
        initialActive: false,
        initialRevision: 0,
        suggestCalls: 1,
        runningAction: 'suggest',
        runningStage: 'thinking',
        runningDocs: 16,
        suggestionsAfterDisconnect: ['Send Atlas proposal for feedback'],
        autoDraftAction: 'draft',
        autoDraftStep: 'review',
        autoDraftTitle: DRAFT.summary,
        staleIgnored: true,
        currentApplied: 'Updated Atlas summary',
        heldBeforeDiscard: true,
        heldAfterDiscard: false,
        staleRenewalActive: false,
        discardedActive: false,
        discardedCleared: true,
      },
    })
  } finally {
    finishSuggest.resolve()
    finishQuestion.resolve()
    finishDraft.resolve()
    await rm(root, { recursive: true, force: true })
  }
})

test('persisted MI sessions survive service restarts and surface active creations on other days', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-mi-persist-'))
  const timeDir = path.join(root, 'time')
  const userDataDir = path.join(root, 'state')
  const otherDay = DAY.addDays(-1)
  const holdSuggest = Promise.withResolvers<void>()
  const makeApp = (ai: MostImportantAI) =>
    createDayRoutes({
      markdownBaseDir: root,
      timeDir,
      today: () => DAY,
      mostImportant: ai,
      files: { markdownBaseDir: root, timeDir, userDataDir },
    })
  const firstAi: MostImportantAI = {
    suggest: async () => ({
      contextSummary: 'Atlas is the top priority.',
      suggestions: [{ summary: 'Send Atlas proposal for feedback', reason: 'Unblock Jane.' }],
    }),
    question: async () => null,
    draft: async () => {
      await holdSuggest.promise
      return DRAFT
    },
  }
  const app1 = makeApp(firstAi)
  try {
    // 1. Completed suggestions survive a fresh service instance (simulated restart).
    await app1.request(`/${DAY.ymd}/mi/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    const app2 = makeApp(firstAi)
    const afterRestart = (await (await app2.request(`/${DAY.ymd}/mi/session`)).json()) as MISessionView

    // 2. A running job on another day appears in Today's `otherActive`, and a restart mid-job surfaces a resumable error.
    const stream = await app2.request(`/${otherDay.ymd}/mi/draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ statement: 'Review Widget scope', answers: [] }),
    })
    const reader = stream.body!.getReader()
    await reader.read()
    const todaySeeingOther = (await (await app2.request(`/${DAY.ymd}/mi/session`)).json()) as MISessionView
    await reader.cancel()
    await new Promise((resolve) => setTimeout(resolve, 25))

    const app3 = makeApp(firstAi)
    const interruptedAfterRestart = (await (await app3.request(`/${otherDay.ymd}/mi/session`)).json()) as MISessionView

    // 3. Discarding removes persisted state so it stays gone across the next restart.
    await app3.request(`/${DAY.ymd}/mi/discard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    const app4 = makeApp(firstAi)
    const afterDiscardRestart = (await (await app4.request(`/${DAY.ymd}/mi/session`)).json()) as MISessionView

    assert({
      given: 'saved suggestions, a mid-flight request on another day, and a discard across simulated restarts',
      should:
        'recover drafts and interrupted work after restart, expose other active days, and stay clear after discard',
      actual: {
        restartedSuggestions: afterRestart.draft?.suggestions.map((s) => s.summary),
        otherActive: todaySeeingOther.otherActive,
        interruptedActive: interruptedAfterRestart.active,
        interruptedError: interruptedAfterRestart.error,
        interruptedStatement: interruptedAfterRestart.draft?.statement,
        interruptedReadyToDraft: interruptedAfterRestart.readyToDraft,
        afterDiscardActive: afterDiscardRestart.active,
      },
      expected: {
        restartedSuggestions: ['Send Atlas proposal for feedback'],
        otherActive: [{ ymd: otherDay.ymd, running: true, subject: 'Review Widget scope' }],
        interruptedActive: true,
        interruptedError: 'Sky restarted while writing your draft. Try again.',
        interruptedStatement: 'Review Widget scope',
        interruptedReadyToDraft: true,
        afterDiscardActive: false,
      },
    })
  } finally {
    holdSuggest.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await rm(root, { recursive: true, force: true })
  }
})
