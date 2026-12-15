import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { hash } from '#lib/outbox/files.ts'
import { reconcileFollowups } from '#lib/outbox/followups.ts'
import { dayRange } from '#lib/outbox/range.ts'
import { OutboxReview } from '#lib/outbox/review.ts'
import { SavedMessages } from '#lib/outbox/sources.ts'
import { OutboxStore } from '#lib/outbox/store.ts'
import { OutboxError, type OutboxRecord, type ScanProgress } from '#lib/outbox/types.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { resolveTimeRef } from '#shared/nbfs/timeRef.ts'
import { assert, test } from '#test'
import { createTestScanExecution } from '../../../test/scanExecution.ts'
import { holding } from '../../activity.ts'
import { createReloadGate, RELOAD_EXIT_CODE } from '../../reload.ts'
import { createOutboxRoutes, type OutboxRoutesOptions } from './mod.ts'
import { createScanJob } from './scanJob.ts'

function harness(overrides: Partial<OutboxRoutesOptions> = {}) {
  const actions: string[] = []
  const item: OutboxRecord = {
    id: 'a'.repeat(32),
    revision: 'version',
    created: '2025-03-15 12:00',
    updated: '2025-03-15 12:00',
    status: 'needs_review',
    conversation: { key: 'sample', version: 'source-v1', medium: 'Slack', sources: [], target: null, limitations: [] },
    title: 'Confirm the update',
    situation: 'A direct request.',
    reasoning: 'A reply is needed.',
    questions: [],
    draft: 'Got it.',
    originalDraft: 'Got it.',
    edited: false,
    stale: false,
    reviews: [],
    native: null,
    placementError: null,
  }
  const host: OutboxRoutesOptions = {
    report: async () => ({
      items: [],
      done: [item],
      preferences: { text: '', revision: 'v1' },
      automation: null,
      lastScan: null,
    }),
    setup: async () => {
      actions.push('setup')
      return {}
    },
    scan: async () => {
      actions.push('scan')
      return { outcome: 'nothing', message: 'No new or changed conversations to check.' }
    },
    save: async () => {
      actions.push('save')
      return item
    },
    dismiss: async () => {
      actions.push('dismiss')
      return item
    },
    approve: async (_id: string, _revision: string, draft: string) => {
      actions.push(draft)
      return item
    },
    preferences: async () => {
      actions.push('preferences')
    },
    ...overrides,
  }
  return { app: createOutboxRoutes(host), actions, item }
}

test('Outbox revision startup holds reload until the worker is registered and always releases afterward', async () => {
  for (const fails of [false, true]) {
    const { item } = harness()
    const codes: number[] = []
    const gate = createReloadGate({
      root: '/nowhere',
      watch: false,
      exit: (code) => codes.push(code),
      log: { info: () => {}, warn: () => {} },
      debounceMs: 1,
      graceMs: 1,
    })
    let entered!: () => void
    const entering = new Promise<void>((resolve) => {
      entered = resolve
    })
    let finish!: () => void
    const handoff = new Promise<void>((resolve) => {
      finish = resolve
    })
    const { app } = harness({
      compose: async () => {
        entered()
        await handoff
        if (fails) throw new Error('Could not save the revision inputs.')
        return { ...item, composition: { id: 'synthetic-job', status: 'running', revision: item.revision } }
      },
    })
    const response = app.request(`/item/${item.id}/compose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: item.revision, draft: item.draft, instruction: 'Make it clearer.' }),
    })
    try {
      await entering
      gate.request('source changed')
      await new Promise((resolve) => setTimeout(resolve, 20))
      const during = { exits: [...codes], held: holding().includes('outbox revision startup') }
      finish()
      const accepted = await response
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert({
        given: fails
          ? 'revision startup fails during a pending reload'
          : 'a revision worker is being registered during a pending reload',
        should: 'protect the short handoff and release the restart gate afterward',
        actual: [during, accepted.status, holding().includes('outbox revision startup'), codes],
        expected: [{ exits: [], held: true }, fails ? 400 : 202, false, [RELOAD_EXIT_CODE]],
      })
    } finally {
      finish()
      await response
      gate.close()
    }
  }
})

test('Outbox check startup defers automatic reload until the worker handoff succeeds or fails', async () => {
  for (const fails of [false, true]) {
    const codes: number[] = []
    const gate = createReloadGate({
      root: '/nowhere',
      watch: false,
      exit: (code) => codes.push(code),
      log: { info: () => {}, warn: () => {} },
      debounceMs: 1,
      graceMs: 1,
    })
    let entered!: () => void
    const entering = new Promise<void>((resolve) => {
      entered = resolve
    })
    let finish!: () => void
    const handoff = new Promise<void>((resolve) => {
      finish = resolve
    })
    const { app } = harness({
      scan: async () => {
        entered()
        await handoff
        if (fails) throw new Error('Could not start the check worker.')
        return { outcome: 'nothing', running: true }
      },
    })
    const response = app.request('/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    try {
      await entering
      gate.request('source changed')
      await new Promise((resolve) => setTimeout(resolve, 20))
      const during = { exits: [...codes], held: holding().includes('outbox check startup') }
      finish()
      const accepted = await response
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert({
        given: fails
          ? 'worker startup fails while a reload is pending'
          : 'worker registration is pending during a source change',
        should: 'defer restart through handoff and always release it afterward',
        actual: [during, accepted.status, holding().includes('outbox check startup'), codes],
        expected: [{ exits: [], held: true }, fails ? 400 : 202, false, [RELOAD_EXIT_CODE]],
      })
    } finally {
      finish()
      await response
      gate.close()
    }
  }
})

test('Outbox routes require a same-origin explicit approval with nonempty revision', async () => {
  const { app, actions } = harness()
  const url = `/item/${'a'.repeat(32)}/approve`
  const body = JSON.stringify({ revision: 'v1', draft: 'Got it, thanks.' })
  const foreign = await app.request(url, {
    method: 'POST',
    headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' },
    body,
  })
  const form = await app.request(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body })
  const invalid = await app.request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ draft: 'Got it.' }),
  })
  const approved = await app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  assert({
    given: 'foreign, form, malformed, and explicit review requests',
    should: 'only hand the explicit valid approval to the native draft path',
    actual: { statuses: [foreign.status, form.status, invalid.status, approved.status], actions },
    expected: { statuses: [403, 400, 400, 200], actions: ['Got it, thanks.'] },
  })
})

test('Outbox reads never place drafts or enable automation', async () => {
  const { app, actions, item } = harness()
  const response = await app.request('/status')
  const report = await response.json()
  assert({
    given: 'opening the Outbox page',
    should: 'only read status, including the finished items',
    actual: [response.status, actions, report.done.map((entry: { id: string }) => entry.id)],
    expected: [200, [], [item.id]],
  })
})

test('Outbox Check now returns a quiet result instead of an empty success', async () => {
  const { app, actions } = harness()
  const response = await app.request('/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert({
    given: 'a check with no new messages',
    should: 'return the explanation for the browser to show',
    actual: { status: response.status, result: await response.json(), actions },
    expected: {
      status: 200,
      result: { outcome: 'nothing', message: 'No new or changed conversations to check.' },
      actions: ['scan'],
    },
  })
})

test('Outbox validates the selected dates, times, and range revision before starting a check', async () => {
  const { app, actions } = harness()
  const valid = { start: '2025-03-14T08:30', end: '2025-03-15T17:45' }
  const requests = [
    { range: { ...valid, start: '2025-02-30T08:30' }, revision: 'v1' },
    { range: { start: valid.end, end: valid.start }, revision: 'v1' },
    { range: valid },
    { range: valid, revision: 'v1' },
  ]
  const statuses: number[] = []
  for (const data of requests)
    statuses.push(
      (
        await app.request('/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
      ).status,
    )
  assert({
    given: 'invalid, reversed, unversioned, and valid selected ranges',
    should: 'start only the valid revisioned request',
    actual: [statuses, actions],
    expected: [[400, 400, 400, 200], ['scan']],
  })
})

test('Outbox follow-up routes guard preflight, retry failed follow-up drafts, and retain archived parent context', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-followups-route-'))
  try {
    const now = '2025-03-15 14:00'
    const reply = 'I’ll ask Casey Example to share the weekly update in the channel.'
    const followup = 'Casey, please share the weekly update in the channel so the group can see it.'
    const store = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'state'))
    const sources = new SavedMessages(root, { Slack: [], Email: [] })
    const ref = '2025-03-15/actions/messages/slack_Atlas.md'
    const file = path.join(root, resolveTimeRef(ref))
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(
      file,
      new Document(
        {
          from: 'Jane Doe',
          to: 'Alex Example',
          medium: 'Slack',
          link: 'https://atlas.slack.com/archives/C012ABCDEF/p1700000000000100',
        },
        'Can the group see the weekly update?',
      ).toMarkdown(),
    )
    const conversation = (await sources.conversation(ref))!
    const parent = await store.put(
      {
        id: hash(conversation.key).slice(0, 32),
        created: now,
        updated: now,
        status: 'needs_review',
        conversation,
        title: 'Reply to Jane about the weekly update',
        situation: 'Jane asked to share the weekly update with the group.',
        reasoning: 'A reply is needed.',
        questions: [],
        originalDraft: 'I’ll ask Morgan Example to share it.',
        draft: 'I’ll ask Morgan Example to share it.',
        edited: false,
        stale: false,
        reviews: [],
        native: null,
        placementError: null,
      },
      null,
    )
    let nativeWrites = 0
    let refusePreflight = true
    const planned: string[] = []
    let followupRun: Promise<unknown> | undefined
    const review = new OutboxReview(
      store,
      sources,
      async () => {
        nativeWrites++
        return { id: 'native-draft', url: 'https://example.com/draft' }
      },
      () => now,
      async () => {
        if (refusePreflight) {
          refusePreflight = false
          throw new OutboxError('An existing Slack draft needs review before this reply can be saved.')
        }
      },
      undefined,
      undefined,
      async ({ reply: approvedReply }) => {
        planned.push(approvedReply)
        if (planned.length === 1) throw new Error('The follow-up model could not finish. Try again.')
        return [
          {
            recipient: 'Casey Example',
            commitment: reply,
            title: 'Ask Casey to share the weekly update',
            situation: 'Your reply to Jane calls for a separate message to Casey.',
            draft: followup,
          },
        ]
      },
    )
    const app = createOutboxRoutes({
      report: async () => {
        for (const item of await store.list()) await reconcileFollowups(store, item)
        return {
          items: (await store.list()).filter((item) => item.status !== 'dismissed'),
          done: [],
          preferences: await store.preferences(),
          automation: { name: 'outbox', status: 'paused' },
          lastScan: null,
        }
      },
      setup: async () => ({}),
      scan: async () => ({ outcome: 'nothing' }),
      get: (id) => store.get(id),
      save: (id, revision, draft) => review.save(id, revision, draft),
      approve: async (id, revision, draft, changes) => {
        const item = await review.approve(id, revision, draft, changes)
        followupRun = review.completeFollowups(id)
        return item
      },
      retryFollowups: async (id, revision) => {
        const item = await review.retryFollowups(id, revision)
        followupRun = review.completeFollowups(id)
        return item
      },
      dismiss: (id, revision) => review.dismiss(id, revision),
      reportSent: (id, revision, evidence) => review.reportSent(id, revision, evidence),
      preferences: (text, revision) => store.savePreferences(text, revision),
    })
    const post = (route: string, body: unknown, method = 'POST') =>
      app.request(route, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

    const blocked = await post(`/item/${parent.id}/approve`, { revision: parent.revision, draft: reply })
    const blockedBody = (await blocked.json()) as { message: string }
    const preflightCounts = [nativeWrites, planned.length]

    const approved = await post(`/item/${parent.id}/approve`, { revision: parent.revision, draft: reply })
    const approvedItem = (await approved.json()) as OutboxRecord
    await followupRun
    const afterFailure = (await (await app.request(`/item/${parent.id}`)).json()) as OutboxRecord

    const retried = await post(`/item/${parent.id}/followups`, { revision: afterFailure.revision })
    await followupRun
    const report = (await (await app.request('/status')).json()) as { items: OutboxRecord[] }
    const afterRetry = (await (await app.request(`/item/${parent.id}`)).json()) as OutboxRecord
    const child = report.items.find((entry) => entry.followupOf?.id === parent.id)!

    const editedChild = await post(
      `/item/${child.id}`,
      { revision: child.revision, draft: 'Casey, please put the weekly update in the shared channel.' },
      'PUT',
    )
    const sent = await post(`/item/${parent.id}/sent`, {
      revision: afterRetry.revision,
      evidence: 'Sent the approved reply in Slack just now.',
    })
    const archivedParent = (await (await app.request(`/item/${parent.id}`)).json()) as OutboxRecord
    const persistedChild = (await store.get(child.id))!

    assert({
      given: 'a Slack preflight refusal, failed follow-up generation, retry, follow-up edit, and parent sent report',
      should:
        'block writes on preflight failure, retry follow-ups cleanly, preserve follow-up edits, and keep archived parent readable',
      actual: {
        blocked: [blocked.status, blockedBody.message, preflightCounts],
        approved: [approved.status, approvedItem.status, afterFailure.followupStatus],
        retried: [
          retried.status,
          afterRetry.followupStatus,
          child.draft,
          child.followupOf?.id,
          child.followupOf?.reply,
        ],
        final: [
          editedChild.status,
          sent.status,
          persistedChild.draft,
          archivedParent.delivery?.evidence,
          (await store.list()).length,
          planned,
          nativeWrites,
        ],
      },
      expected: {
        blocked: [400, 'An existing Slack draft needs review before this reply can be saved.', [0, 0]],
        approved: [200, 'ready', 'failed'],
        retried: [200, 'complete', followup, parent.id, reply],
        final: [
          200,
          200,
          'Casey, please put the weekly update in the shared channel.',
          'Sent the approved reply in Slack just now.',
          2,
          [reply, reply],
          1,
        ],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Outbox scan routes persist custom ranges, reconnect across hosts, and recover range revisions after lost responses', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-check-route-'))
  try {
    const store = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'state'))
    const selectedRange = { start: '2025-03-14T08:30', end: '2025-03-15T17:45' }
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    let markStarted!: () => void
    const firstStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    let calls = 0
    let progress: ScanProgress | null = null
    const execution = createTestScanExecution(
      async () => {
        calls++
        progress = {
          id: `example-check-${calls}`,
          date: '2025-03-15',
          range: (await store.scanRange('2025-03-15')).value,
          at: '2025-03-15 12:00',
          owner: 1,
          status: 'running',
          outcome: 'nothing',
          considered: 12,
          total: 12,
          completed: 6,
          prepared: 0,
          ignored: 6,
          stale: 0,
          failed: 0,
          pending: 6,
          checks: [
            {
              key: 'sample',
              version: 'v1',
              refs: [],
              medium: 'Slack',
              title: 'Atlas update received',
              disposition: 'ignored',
              reason: 'Jane acknowledged the completed update; no question remains.',
              model: 'test-model',
            },
          ],
        }
        if (calls === 1) {
          markStarted()
          await hold
        }
        progress = { ...progress, status: 'complete', outcome: 'acted', completed: 12, ignored: 12, pending: 0 }
        return { outcome: 'acted', message: 'Checked 12 of 12 saved conversations. The selected range is checked.' }
      },
      async () => progress,
    )
    let job = createScanJob(execution, async () => progress)
    const app = createOutboxRoutes({
      report: async () => ({
        items: [],
        done: [],
        preferences: { text: '', revision: 'v1' },
        automation: { name: 'outbox', status: 'paused' },
        lastScan: null,
        check: await job.status(),
        search: await store.scanRange('2025-03-15'),
        today: '2025-03-15',
        modelLabel: 'Fable 5.2 · High',
      }),
      scan: async (selection) => {
        if (selection) await store.saveScanRange(selection.range, selection.revision, '2025-03-15')
        return job.start()
      },
      setup: async () => ({}),
      save: async () => {
        throw new Error('Unused')
      },
      approve: async () => {
        throw new Error('Unused')
      },
      dismiss: async () => {
        throw new Error('Unused')
      },
      preferences: async () => {},
    })
    const initial = (await (await app.request('/status')).json()) as {
      search: { value: { start: string; end: string }; revision: string }
    }
    const started = await app.request('/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: selectedRange, revision: initial.search.revision }),
    })
    await firstStarted
    // Simulate server restart / new host connecting to the same running check
    job = createScanJob(execution, async () => progress)
    const mid = (await (await app.request('/status')).json()) as {
      check: { running: boolean; progress: ScanProgress | null }
      search: { value: { start: string; end: string }; revision: string }
    }
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const done = (await (await app.request('/status')).json()) as {
      check: { running: boolean; progress: ScanProgress | null; result: { message?: string } | null }
      modelLabel: string
    }

    // Save Today's range (simulating a dropped 202 response), then verify stale revision conflicts while recovered revision succeeds
    const today = dayRange('2025-03-15')
    const dropped = await app.request('/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: today, revision: mid.search.revision }),
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const stale = await app.request('/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: today, revision: mid.search.revision }),
    })
    const recovered = (await (await app.request('/status')).json()) as {
      search: { value: { start: string; end: string }; revision: string }
    }
    const retried = await app.request('/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: recovered.search.value, revision: recovered.search.revision }),
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert({
      given: 'a custom scan range across a host reconnect and a subsequent lost acceptance response',
      should:
        'return 202, keep persisted progress and skip reasons, reject stale revisions, and accept the recovered revision',
      actual: {
        started: started.status,
        mid: [mid.check.running, mid.check.progress?.completed, mid.search.value],
        done: [
          done.check.running,
          done.check.progress?.checks[0]?.reason,
          done.modelLabel,
          done.check.result?.message?.includes('The selected range is checked.'),
        ],
        recovery: [dropped.status, stale.status, recovered.search.value, retried.status, calls],
      },
      expected: {
        started: 202,
        mid: [true, 6, selectedRange],
        done: [false, 'Jane acknowledged the completed update; no question remains.', 'Fable 5.2 · High', true],
        recovery: [202, 409, today, 202, 3],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
