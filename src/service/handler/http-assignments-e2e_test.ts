import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { MockLanguageModelV4 } from 'ai/test'
import { AgentChat, AssignmentReport } from '#lib/agents/assignments.ts'
import { createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import * as assets from '#lib/agents/image.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { planWorkstreamDay } from '#lib/workstreams/day.ts'
import { runWorkstream, scanWorkstreams, type RunWorkstreamOptions } from '#lib/workstreams/runner.ts'
import { setupWorkstreams } from '#lib/workstreams/setup.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import { SkySchema, type WorkstreamRun } from '#lib/workstreams/types.ts'
import * as models from '#shared/ai/models.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'

const today = '2026-01-12'
const now = today + ' 09:00'
const name = 'Atlas'
const brief = 'Draft the announcement for the new library. Include its opening date.'
const question = 'Which date has been confirmed?'
const answer = 'The library opens on 2026-02-01.'
const endpoint = '/agents/_api/atlas/assignments'
const chat = '/agents/_api/atlas/chat'
const message = (text: string, item?: { id: string; revision: string }) => ({
  requestId: randomUUID(),
  text,
  replyTo: item && { id: item.id, revision: item.revision },
})
const advice = 'I would lead with the opening date.'
const conversation = [
  { intent: 'reply', reply: advice, title: '', due: '', sources: [] },
  {
    intent: 'assign',
    reply: 'I’ll prepare the announcement for review.',
    title: 'Library opening',
    due: '2026-01-20',
    sources: [],
  },
  { intent: 'revise', reply: 'I’ll use the confirmed date.', title: '', due: '', sources: [] },
]
const handoff = () => ({
  action: 'assign',
  requestId: randomUUID(),
  title: 'Library opening',
  brief,
  due: '2026-01-20',
})

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-assignment-'))
  const timeDir = path.join(root, 'time')
  const profile = path.join(root, 'me/about.md')
  await mkdir(path.dirname(profile))
  await writeFile(profile, 'Prepare sourced announcements and flag missing facts.')
  await writeFile(path.join(root, 'config.jsonc'), JSON.stringify({ agent: { name, role: pressRelations.role } }))
  const agents = createAgentsHost({
    DIR_SKY_LOCAL: root,
    agentRoots: () => {
      throw new Error('Unexpected nested delegation')
    },
  })
  const store = new WorkstreamStore(
    path.join(root, 'content/workstreams'),
    path.join(root, 'state'),
    root,
    () => today,
    path.join(root, 'content'),
  )
  const runs: Promise<WorkstreamRun>[] = []
  const calls: Record<string, unknown>[] = []
  const execution: Pick<RunWorkstreamOptions, 'draft' | 'verifyAction'> = {
    draft: async (context) => {
      calls.push(context)
      return context.feedback
        ? { summary: 'Draft prepared', draft: answer, question: '' }
        : { summary: 'Need one fact.', draft: '', question }
    },
    verifyAction: async () => ({
      satisfied: true,
      rationale: 'The draft uses the supplied date.',
      artifactEvidence: [answer],
      sourceEvidence: [],
      missingInputs: [],
      requiresExternalResult: false,
    }),
  }
  const switches = { paused: false }
  const guest = createTestHttpApp([timeDir], {
    agents,
    workstreams: {
      store,
      now: () => now,
      identityTime: () => now,
      today: () => today,
      setup: () => setupWorkstreams(path.join(root, 'automations'), store.stateDir, today),
      automation: async () => ({ name: 'workstreams', status: switches.paused ? 'paused' : 'active' }),
      draft: async () => {
        throw new Error('Do not use the general capture prompt')
      },
      run: (id, request, trigger) => {
        const run = runWorkstream({ store, id, trigger, request, now, ...execution })
        runs.push(run)
        return run
      },
      planDay: (id, activityId, day, revision) =>
        planWorkstreamDay({ store, timeDir, now: () => now }, id, activityId, day, revision),
    },
  })
  const server = serve({ fetch: guest.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No guest address')
  const agent: AgentSummary = {
    ...pressRelations,
    name,
    key: 'atlas',
    port: address.port,
    status: 'running',
    message: 'Ready',
    timezone: 'UTC',
  }
  const host: AgentsHost = {
    ...agents,
    identity: () => undefined,
    list: async () => ({ agents: [agent], available: true, timezone: 'UTC' }),
    assignmentPort: async (key) => {
      if (key !== agent.key) throw new Error('Invalid key')
      return agent.port
    },
  }
  const owner = createTestHttpApp([path.join(root, 'owner/time')], { agents: host })
  const send = (input: unknown, origin = 'http://localhost', route = endpoint) =>
    owner.request('http://localhost' + route, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  const get = async (id: string) => {
    await Promise.all(runs)
    const res = await owner.request('http://localhost' + endpoint + '?id=' + encodeURIComponent(id))
    return AssignmentReport.parse(await res.json()).selected!
  }
  const close = async () => {
    await Promise.allSettled(runs)
    if ('closeAllConnections' in server) server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
  const say = (input: unknown) => send(input, 'http://localhost', chat)
  const history = async (query = '') =>
    AgentChat.parse(await (await owner.request('http://localhost' + chat + query)).json())
  return {
    guest,
    owner,
    root,
    store,
    send,
    say,
    history,
    get,
    close,
    calls,
    runs,
    execution,
    timeDir,
    profile,
    switches,
    agent,
  }
}

test('an owner can hand off a brief once, answer a question, and approve exactly one private draft', async () => {
  const { owner, guest, store, send, get, close, calls, timeDir, profile } = await fixture()
  try {
    await store.create({ title: 'Unrelated project', intent: 'Other private work' }, now)
    const input = handoff()
    const foreign = await send(input, 'https://example.org')
    const override = await send({ ...input, url: 'https://example.org', publish: true })
    const reverse = await guest.request('http://localhost' + endpoint)
    const self = await owner.request('http://localhost/agents/_api/_self/assignments')
    assert({
      given: 'a third-party site, undeclared authority, reverse delegation and a personal recipient',
      should: 'reject each before starting work',
      actual: [foreign.status, override.status, reverse.status, self.status, calls.length],
      expected: [403, 400, 403, 404, 0],
    })
    const submitted = await send(input)
    const receipt = AssignmentReport.parse(await submitted.json())
    const id = receipt.selected!.id
    const pending = await get(id)
    const repeated = AssignmentReport.parse(await (await send(input)).json())
    const changed = await send({ ...input, brief: 'Different brief' })
    const day = await readFile(path.join(timeDir, dayFile(new PlainDate(today))), 'utf8')
    const project = (await store.get(id))!
    assert({
      given: 'one handoff, a repeated transport request and unrelated guest data',
      should: 'scope the model input, link one Today activity, install the scan and wait for missing facts',
      actual: [
        receipt.items.length,
        pending.status,
        pending.summary,
        repeated.selected?.id,
        changed.status,
        calls.length,
        calls[0]?.brief,
        JSON.stringify(calls).includes('Other private work'),
        day.includes('/workstreams/' + id + '?activity=draft'),
        (await readFile(path.join(store.stateDir, 'automations/workstreams.md'), 'utf8')).includes('workstreams:scan'),
        project.due,
        project.activities[0].executor,
      ],
      expected: [1, 'waiting', question, id, 409, 1, brief, false, true, true, input.due, 'sky'],
    })
    await writeFile(profile, 'A new role for future assignments')
    const reply = await send({ action: 'revise', id, revision: pending.revision, feedback: answer })
    const ready = await get(id)
    const duplicate = await send({ action: 'revise', id, revision: pending.revision, feedback: answer })
    const stale = await send({ action: 'approve', id, revision: pending.revision })
    const quiet = await scanWorkstreams({
      store,
      now: '2026-01-13 09:00',
      draft: async () => {
        throw new Error('Already delivered')
      },
    })
    assert({
      given: 'new facts, an edited role and stale owner actions',
      should: 'finish under the original role and wait quietly for human review',
      actual: [
        reply.status,
        ready.status,
        ready.draft.trim(),
        calls.length,
        calls[1]?.profile === calls[0]?.profile,
        duplicate.status,
        stale.status,
        quiet.skipped,
        quiet.failed,
      ],
      expected: [200, 'review', answer, 2, true, 409, 409, 2, 0],
    })
    const approve = { action: 'approve', id, revision: ready.revision }
    const accepted = await send(approve)
    const done = await get(id)
    const saved = (await store.get(id))!
    const artifact = path.join(store.contentRoot, saved.artifacts[0].path)
    await writeFile(artifact, (await readFile(artifact, 'utf8')) + '\n\nA new claim.')
    const edited = await get(id)
    assert({
      given: 'an approval and a subsequent change in the draft file',
      should: 'record completion, keep publication separate and invalidate approval for the new text',
      actual: [
        accepted.status,
        done.status,
        saved.state,
        saved.activities[0].state,
        saved.reporting.length,
        edited.status,
        (await send(approve)).status,
      ],
      expected: [200, 'approved', 'completed', 'done', 0, 'review', 409],
    })
  } finally {
    await close()
  }
})

test('scheduled assignments honor pauses, recover without a browser, and never reinstate revoked permission', async () => {
  const { store, send, get, close, switches, execution, runs } = await fixture()
  try {
    switches.paused = true
    const input = handoff()
    const accepted = AssignmentReport.parse(await (await send(input)).json()).selected!
    switches.paused = false
    const id = accepted.id
    const recovered = new WorkstreamStore(store.dir, store.stateDir, store.notebookRoot, store.today, store.contentRoot)
    const scan = await scanWorkstreams({ store: recovered, now, ...execution })
    const waiting = await get(id)
    await recovered.configureSky(id, SkySchema.parse({ mode: 'off' }), (await recovered.get(id))!.revision)
    await send(input)
    const grant = await store.getGrant(id)
    assert({
      given: 'a paused system automation, a fresh project store and a lost response after revocation',
      should: 'defer the work, run from disk and preserve the off setting',
      actual: [accepted.status, runs.length, scan.reviewed, waiting.status, grant.mode],
      expected: ['paused', 0, 1, 'waiting', 'off'],
    })
  } finally {
    await close()
  }
})

test(
  {
    name: 'Agents opens in direct chat and keeps the same work and review in sync across navigation',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, close, calls } = await fixture()
    const { select } = simulatedModel(
      { ...conversation[0], reply: advice + ' ![image](https://example.org/image.png)' },
      conversation[1],
      conversation[2],
    )
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1390, height: 910 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = 'http://127.0.0.1:' + address.port
      await page.goto(base + '/agents/atlas')
      const main = page.locator('.sky-agents')
      const agentChat = page.getByRole('region', { name: 'Chat with Atlas' })
      const editor = agentChat.getByRole('textbox', { name: 'Message Atlas' })
      const tabs = main.getByRole('navigation', { name: 'Atlas' })
      const ask = async (text: string) => {
        await editor.click()
        await page.keyboard.type(text)
        await page.keyboard.press('Enter')
      }
      await editor.waitFor()
      const initial = await page.title()
      await ask('How would you position a library opening?')
      await agentChat.getByText(advice, { exact: false }).waitFor()
      assert({
        given: 'an ordinary question in the main composer and a reply with a remote image',
        should: 'stay in the conversation without loading guest content or starting a project',
        actual: [
          initial,
          calls.length,
          await agentChat.locator('img').count(),
          await main.getByText('Assign work').count(),
        ],
        expected: ['sky · Chat · Atlas · Agents', 0, 0, 0],
      })
      await ask(brief)
      await agentChat.getByText(question, { exact: true }).waitFor()
      await tabs.getByRole('button', { name: 'Work' }).click()
      const row = main.getByRole('button', { name: /Library opening/ })
      await row.click()
      const work = page.getByRole('region', { name: 'Work with Atlas' })
      await work.getByText(question, { exact: true }).waitFor()
      const detail = page.url()
      const title = await page.title()
      await page.goBack()
      await row.waitFor()
      const back = await page.title()
      await page.goForward()
      await work.getByText(question, { exact: true }).waitFor()
      await page.reload()
      await work.getByText(question, { exact: true }).waitFor()
      const direct = await page.title()
      await tabs.getByRole('button', { name: 'Profile' }).click()
      await main.getByText('Starting brief').waitFor()
      const profile = await page.title()
      await tabs.getByRole('button', { name: 'Chat' }).click()
      await agentChat.getByText(question, { exact: true }).waitFor()
      await ask(answer)
      const approve = agentChat.getByRole('button', { name: 'Approve draft' })
      await approve.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await approve.waitFor()
      const mobile = await main.evaluate((e) => e.scrollWidth <= e.clientWidth)
      const fits = await editor.evaluate((e) => e.getBoundingClientRect().bottom <= window.innerHeight)
      await approve.click()
      await agentChat.getByText('Approved', { exact: true }).waitFor()
      await tabs.getByRole('button', { name: 'Work' }).click()
      await row.getByText('Approved', { exact: true }).waitFor()
      await row.click()
      await work.getByText('Approved draft', { exact: true }).waitFor()
      assert({
        given: 'a request and answer in chat, plus one review after a narrow direct reload',
        should: 'retain a single project, show the approval in Work, and keep titles and navigation current',
        actual: [
          detail.includes('?assignment='),
          page.url() === detail,
          title,
          back,
          direct,
          profile,
          await page.title(),
          mobile,
          fits,
          calls.length,
          errors,
        ],
        expected: [
          true,
          true,
          'sky · Library opening · Atlas · Agents',
          'sky · Work · Atlas · Agents',
          'sky · Library opening · Atlas · Agents',
          'sky · Profile · Atlas · Agents',
          'sky · Library opening · Atlas · Agents',
          true,
          true,
          2,
          [],
        ],
      })
    } finally {
      select.mockRestore()
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test('a canceled assignment cannot commit a late model result or launch again on a retry', async () => {
  const { store, send, get, close, runs, execution } = await fixture()
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  try {
    execution.draft = async () => {
      started.resolve()
      await finish.promise
      return { summary: 'Finished', draft: answer, question: '' }
    }
    const input = handoff()
    const receipt = AssignmentReport.parse(await (await send(input)).json()).selected!
    await started.promise
    const canceled = await send({ id: receipt.id, revision: receipt.revision, action: 'cancel' })
    finish.resolve()
    const after = await get(receipt.id)
    await send(input)
    assert({
      given: 'an owner canceling while drafting is underway and a repeated submission',
      should: 'preserve cancellation, discard the stale result and avoid new work',
      actual: [canceled.status, after.status, runs.length, (await store.get(receipt.id))?.artifacts.length],
      expected: [200, 'canceled', 1, 0],
    })
  } finally {
    finish.resolve()
    await close()
  }
})

test('a failed attempt can be retried and a failed quality check triggers an unattended revision', async () => {
  const { store, send, get, close, execution } = await fixture()
  try {
    let attempts = 0
    execution.draft = async (context) => {
      if (++attempts === 1) throw new Error('Synthetic provider failure')
      if (attempts === 2) return { summary: 'Initial draft', draft: 'The library is opening.', question: '' }
      if (context.qualityCheck !== 'Include the date.') throw new Error('Expected feedback from verification')
      return { summary: 'Revised', draft: answer, question: '' }
    }
    const verify = execution.verifyAction!
    execution.verifyAction = async (context, signal) =>
      attempts > 2
        ? verify(context, signal)
        : {
            satisfied: false,
            rationale: 'Include the date.',
            artifactEvidence: ['The library is opening.'],
            sourceEvidence: [],
            missingInputs: [],
            requiresExternalResult: false,
          }
    const receipt = AssignmentReport.parse(
      await (await send({ ...handoff(), brief: brief + ' ' + answer })).json(),
    ).selected!
    const failed = await get(receipt.id)
    await send({ action: 'retry', id: receipt.id, revision: failed.revision })
    const queued = await get(receipt.id)
    const early = await scanWorkstreams({ store, now: '2026-01-12 09:05', ...execution })
    const later = await scanWorkstreams({ store, now: '2026-01-12 09:20', ...execution })
    const ready = await get(receipt.id)
    assert({
      given: 'an unavailable provider followed by an incomplete draft',
      should: 'expose the failure, honor the next check and prepare a revision for its owner',
      actual: [
        failed.status,
        failed.summary.includes('Synthetic provider failure'),
        queued.status,
        early.skipped,
        later.reviewed,
        ready.status,
        attempts,
        ready.draft.trim(),
      ],
      expected: ['failed', false, 'queued', 1, 1, 'review', 3, answer],
    })
  } finally {
    await close()
  }
})

test('a missing recipient or a mismatched VM cannot receive the assignment', async () => {
  const { send, root, close, runs } = await fixture()
  try {
    await writeFile(
      path.join(root, 'config.jsonc'),
      JSON.stringify({ agent: { name: 'Studio', role: pressRelations.role } }),
    )
    const mismatch = await send(handoff())
    await writeFile(path.join(root, 'config.jsonc'), '{}')
    const absent = await send(handoff())
    assert({
      given: 'a different agent and a personal installation on the registered port',
      should: 'fail the identity check before delivering any work',
      actual: [mismatch.status, absent.status, runs.length],
      expected: [409, 409, 0],
    })
  } finally {
    await close()
  }
})

function simulatedModel(...results: unknown[]) {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text' as const, text: JSON.stringify(results.shift()) }],
      finishReason: { unified: 'stop' as const, raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  })
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  return { model, select }
}

test('the normal drafting and verification prompts use the guest model and only this assignment', async () => {
  const { send, get, store, close, execution } = await fixture()
  const { model, select } = simulatedModel(
    { draft: answer, summary: 'Opening confirmed.', question: '' },
    {
      satisfied: true,
      artifactEvidence: [answer],
      sourceEvidence: [{ sourceId: 'brief', quote: answer }],
      rationale: 'The date matches the brief.',
      missingInputs: [],
      requiresExternalResult: false,
    },
  )
  try {
    delete execution.draft
    delete execution.verifyAction
    await store.create({ title: 'Unrelated guest project', intent: 'Unrelated document' }, now)
    const submitted = AssignmentReport.parse(
      await (await send({ ...handoff(), brief: brief + ' ' + answer })).json(),
    ).selected!
    const item = await get(submitted.id)
    const prompts = model.doGenerateCalls.map((call) => JSON.stringify(call.prompt))
    assert({
      given: 'the actual generation pipeline with a simulated model at the provider boundary',
      should: 'draft, verify the supplied evidence and keep unrelated context out of both prompts',
      actual: [
        item.status,
        select.mock.calls.map((call) => call[0]),
        prompts.map((text) => [text.includes(brief), text.includes('Unrelated guest project')]),
      ],
      expected: [
        'review',
        ['balanced', 'balanced'],
        [
          [true, false],
          [true, false],
        ],
      ],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('a direct conversation delegates only actual work and treats the project as the source of truth', async () => {
  const { store, say, history, get, send, close, calls } = await fixture()
  const { model, select } = simulatedModel(
    conversation[0],
    { ...conversation[1], sources: [1] },
    conversation[0],
    conversation[2],
    conversation[0],
  )
  try {
    await store.create({ title: 'Unrelated guest project', intent: 'Private note' }, now)
    const first = message('Our library is opening. How would you position it?')
    const adviceOnly = AgentChat.parse(await (await say(first)).json())
    const replay = await say(first)
    const changed = await say({ ...first, text: 'Something else' })
    assert({
      given: 'a conversation, repeated delivery, and attempted reuse of its request identifier',
      should: 'answer once and leave projects untouched',
      actual: [
        adviceOnly.turns[0].reply,
        adviceOnly.items.length,
        replay.status,
        changed.status,
        model.doGenerateCalls.length,
        calls.length,
        (await store.list()).length,
      ],
      expected: [advice, 0, 200, 409, 1, 0, 1],
    })
    const create = message(brief)
    const committed = AgentChat.parse(await (await say(create)).json())
    const id = committed.turns[1].workId!
    const waiting = await get(id)
    await say(create)
    const stillWaiting = AgentChat.parse(await (await say(message('Why this angle?', waiting))).json())
    const revise = message(answer, waiting)
    const accepted = await say(revise)
    const review = await get(id)
    const repeated = await say(revise)
    const stale = await say(message('Different date', waiting))
    await say(message('Looks good. Can you publish?', review))
    const confirmed = await history()
    const approval = await send({ action: 'approve', id, revision: review.revision })
    const done = await history()
    const prompts = model.doGenerateCalls.map((call) => JSON.stringify(call.prompt))
    assert({
      given: 'a request referring to prior owner text, a question, feedback, stale input and conversational approval',
      should: 'keep one project, use original sources, and wait for explicit versioned approval',
      actual: [
        waiting.brief,
        waiting.due,
        stillWaiting.selected?.status,
        accepted.status,
        repeated.status,
        stale.status,
        confirmed.selected?.status,
        confirmed.selected?.feedback,
        confirmed.items.length,
        confirmed.turns[3].question,
        confirmed.turns[3].workId,
        calls.length,
        calls[1].clarifications,
        approval.status,
        done.selected?.status,
        prompts.length,
        prompts.some((text) => text.includes('Unrelated guest project')),
        prompts[0].includes('Prepare sourced announcements'),
        prompts[1].includes(first.text),
        prompts[3].includes(question),
        select.mock.calls.every(([role]) => role === 'balanced'),
      ],
      expected: [
        first.text + '\n\n' + brief,
        '2026-01-20',
        'waiting',
        200,
        200,
        409,
        'review',
        answer,
        1,
        question,
        id,
        2,
        [{ question, answer }],
        200,
        'approved',
        5,
        false,
        true,
        true,
        true,
        true,
      ],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('the chat bridge rejects extra authority, reverse requests, a different recipient and model-supplied approval', async () => {
  const { guest, owner, root, store, say, send, close } = await fixture()
  const fake = { ...conversation[0], intent: 'approve', id: 'Atlas' }
  const { model, select } = simulatedModel(fake, fake)
  try {
    const input = message('Can you help?')
    const foreign = await send(input, 'https://example.org', chat)
    const extra = await say({ ...input, action: 'approve', url: 'https://example.org', context: ['private'] })
    const reverse = await guest.request('http://localhost' + chat)
    const self = await owner.request('http://localhost/agents/_api/_self/chat')
    const invalid = await say(input)
    const prior = model.doGenerateCalls.length
    await writeFile(
      path.join(root, 'config.jsonc'),
      JSON.stringify({ agent: { name: 'Studio', role: pressRelations.role } }),
    )
    const mismatch = await say(message(brief))
    assert({
      given: 'invalid input, an invalid structured reply, and a changed VM identity',
      should: 'reject the requests without accepting work or disclosing any message to the wrong guest',
      actual: [
        foreign.status,
        extra.status,
        reverse.status,
        self.status,
        invalid.status,
        mismatch.status,
        prior > 0,
        model.doGenerateCalls.length === prior,
        (await store.list()).length,
      ],
      expected: [403, 400, 403, 404, 409, 409, true, true, 0],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('an interrupted chat receipt recovers the exact handoff without reinterpreting it or appending feedback twice', async () => {
  const { store, say, history, get, calls, close } = await fixture()
  const { model, select } = simulatedModel(conversation[1], conversation[2])
  const list = spyOn(store, 'list')
  try {
    const input = message(brief)
    // Interrupt the report built after each project write, before the conversation stores its receipt.
    list.mockRejectedValueOnce(new Error('Interrupted report'))
    const lost = await say(input)
    const first = AgentChat.parse(await (await say(input)).json())
    const id = first.selected!.id
    const waiting = await get(id)
    const response = message(answer, waiting)
    list.mockRejectedValueOnce(new Error('Interrupted report'))
    const lostFeedback = await say(response)
    await get(id)
    const restored = await say(response)
    const recovered = await history()
    assert({
      given: 'a new draft and its answer interrupted between project and conversation persistence',
      should: 'keep one project and two turns and execute each command once',
      actual: [
        lost.status,
        lostFeedback.status,
        restored.status,
        recovered.turns.map((item) => item.workId),
        recovered.items.length,
        recovered.selected?.feedback,
        model.doGenerateCalls.length,
        calls.length,
      ],
      expected: [409, 409, 200, [id, id], 1, answer, 2, 2],
    })
  } finally {
    list.mockRestore()
    select.mockRestore()
    await close()
  }
})

test('the agent conversation pages through old messages while the model only receives recent turns', async () => {
  const { store, say, history, close } = await fixture()
  const { model, select } = simulatedModel(...Array(21).fill(conversation[0]))
  try {
    for (let i = 0; i < 21; i++) await say(message('Idea number ' + i + '?'))
    const latest = await history()
    const earlier = await history('?before=' + latest.before)
    const lastPrompt = JSON.stringify(model.doGenerateCalls.at(-1)?.prompt)
    assert({
      given: 'a conversation longer than the latest page',
      should: 'keep earlier messages available without prompting with the entire history or creating projects',
      actual: [
        latest.turns.length,
        latest.turns[0].text,
        earlier.turns.map((turn) => turn.text),
        earlier.before,
        lastPrompt.includes('Idea number 0?'),
        lastPrompt.includes('Idea number 19?'),
        (await store.list()).length,
      ],
      expected: [20, 'Idea number 1?', ['Idea number 0?'], undefined, false, true, 0],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('agent chat, private drafting and the independent check can cite a shared transcript', async () => {
  const { say, get, store, close, execution } = await fixture()
  const excerpt = {
    id: 'shared-0123456789abcdef',
    version: 'a'.repeat(64),
    title: 'Library meeting',
    content: '00:15 ' + answer,
    truncated: false,
  }
  const { model, select } = simulatedModel(
    conversation[1],
    { draft: answer, summary: 'Opening confirmed.', question: '' },
    {
      satisfied: true,
      artifactEvidence: [answer],
      sourceEvidence: [{ sourceId: excerpt.id, quote: answer }],
      rationale: 'The date matches the transcript.',
      missingInputs: [],
      requiresExternalResult: false,
    },
  )
  try {
    store.sharedSources = async (q) => (q.includes('library') ? [excerpt] : [])
    delete execution.draft
    delete execution.verifyAction
    const sent = AgentChat.parse(await (await say(message(brief))).json())
    const item = await get(sent.turns[0].workId!)
    assert({
      given: 'a shared document matching the owner’s brief',
      should: 'use the same cited excerpt for the conversation, draft and evidence check',
      actual: [item.status, model.doGenerateCalls.map((c) => JSON.stringify(c.prompt).includes(excerpt.content))],
      expected: ['review', [true, true, true]],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('a request for an image renders once and returns only the agent’s private PNG', async () => {
  const { say, history, store, owner, guest, close } = await fixture()
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const shot = {
    intent: 'image',
    title: 'Paper Boat',
    reply: 'I’ll illustrate the boat.',
    imagePrompt: 'A blue paper boat',
    sources: [],
    due: '',
  }
  const { select } = simulatedModel(shot, { ...shot, intent: 'edit-image', imagePrompt: 'Make it red' })
  const tasks: assets.ImageTask[] = []
  const base = assets.imageJob(randomUUID())
  const job = spyOn(assets, 'imageJob').mockImplementation(() => ({
    ...base,
    start: async (input) => {
      tasks.push(input)
      await writeFile(await assets.imagePath(input.root, input.id), png, { flag: 'wx' })
      return { id: randomUUID(), owner: 1, status: 'complete' as const, input }
    },
  }))
  try {
    const input = message('Create one private illustration of the boat.')
    const first = await say(input)
    const repeated = await say(input)
    const edit = await say(message('Make the boat red.'))
    const report = await history()
    const route = 'http://localhost' + chat + '/' + input.requestId + '/image'
    const image = await owner.request(route)
    const reverse = await guest.request(route)
    const other = await owner.request(route.replace(input.requestId, randomUUID()))
    assert({
      given: 'generation, replay, and a follow-up edit in the direct conversation',
      should: 'reuse the first render as the sole reference, keep both versions and avoid a new assignment',
      actual: [
        first.status,
        repeated.status,
        edit.status,
        tasks.length,
        tasks[0]?.id !== tasks[1]?.id,
        tasks[1]?.reference === tasks[0]?.id,
        report.turns.map((t) => t.image?.status),
        report.items.length,
        JSON.stringify(report).includes('imagePrompt'),
        image.status,
        image.headers.get('content-type'),
        Buffer.from(await image.arrayBuffer()).equals(png),
        reverse.status,
        other.status,
      ],
      expected: [200, 200, 200, 2, true, true, ['ready', 'ready'], 0, false, 200, 'image/png', true, 404, 404],
    })
    await writeFile(await assets.imagePath(store.contentRoot, tasks[0].id), '<script>alert(1)</script>')
    assert({
      given: 'a damaged asset replaced with active content',
      should: 'never serve it to the owner',
      actual: (await owner.request(route)).status,
      expected: 404,
    })
  } finally {
    select.mockRestore()
    job.mockRestore()
    await close()
  }
})
