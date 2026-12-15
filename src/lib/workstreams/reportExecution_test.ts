import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { SavedMessages } from '#lib/outbox/sources.ts'
import { OutboxStore } from '#lib/outbox/store.ts'
import { assert, test } from '#test'
import {
  createReportDelivery,
  type DispatchReportInput,
  type ReportDeliveryGrant,
  type ReportDeliveryRecord,
} from './delivery.ts'
import { createWorkstreamOutbox } from './outbox.ts'
import { runWorkstream, type RunWorkstreamOptions } from './runner.ts'
import { WorkstreamStore } from './store.ts'
import { ReportingSchema, SkySchema, type WorkstreamSource } from './types.ts'

const NOW = '2025-03-15 09:00'

async function fixture(
  run: (input: {
    store: WorkstreamStore
    delivery: ReturnType<typeof createReportDelivery>
    id: string
    clock: (at: string) => void
    sent: string[]
  }) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-report-execution-'))
  try {
    let now = NOW
    const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root)
    const outboxStore = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'outbox-state'))
    const sources = new SavedMessages(root, { Slack: [], Email: [] })
    const outbox = createWorkstreamOutbox({ workstreams: store, store: outboxStore, sources, now: () => now })
    const sent: string[] = []
    const delivery = createReportDelivery({
      store,
      outbox,
      outboxStore,
      now: () => now,
      transport: {
        send: async (record, authorize) => {
          await authorize()
          sent.push(record.id)
          return { medium: 'slack', id: record.id, url: `https://example.com/sent/${record.id}` }
        },
      },
    })
    await writeFile(path.join(root, 'update.md'), 'The invited pilot scope has been prepared.')
    let work = await store.create(
      {
        title: 'Atlas pilot',
        sources: [{ id: 'update', path: 'update.md', label: 'Pilot progress', sensitive: false }],
        reporting: [
          ReportingSchema.parse({
            id: 'reviewers',
            audience: 'Pilot reviewers',
            medium: 'slack',
            permittedSourceIds: ['update'],
            cadenceDays: 7,
          }),
        ],
      },
      now,
    )
    work = await store.configureSky(work.id, SkySchema.parse({ mode: 'drive' }), work.revision)
    const grant = await delivery.grant(work.id, 'reviewers')
    await delivery.configure({
      workstreamId: work.id,
      reportingId: 'reviewers',
      revision: work.revision,
      grantRevision: grant.revision,
      settings: {
        mode: 'send',
        target: { medium: 'slack', workspace: 'https://example.slack.com', channelId: 'C01234567' },
        maxPerDay: 1,
      },
    })
    await run({
      store,
      delivery,
      id: work.id,
      sent,
      clock: (at) => {
        now = at
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function coverageFixture(run: (input: { root: string; store: WorkstreamStore }) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-report-coverage-'))
  try {
    await run({ root, store: new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root) })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function numberedSources(root: string, count: number, prefix: string): Promise<WorkstreamSource[]> {
  const sources: WorkstreamSource[] = []
  for (let index = 0; index < count; index++) {
    const id = `source-${index}`
    await writeFile(path.join(root, `${id}.md`), `${prefix} ${index}.`)
    sources.push({ id, path: `${id}.md`, label: id, sensitive: false })
  }
  return sources
}

async function createCoverageWorkstream(
  store: WorkstreamStore,
  sources: WorkstreamSource[],
  permittedSourceIds: string[],
) {
  const work = await store.create(
    {
      title: 'Atlas launch',
      sources,
      reporting: [
        ReportingSchema.parse({
          id: 'team',
          audience: 'Launch team',
          medium: 'email',
          permittedSourceIds,
        }),
      ],
    },
    NOW,
  )
  return store.configureSky(work.id, SkySchema.parse({ mode: 'drive' }), work.revision)
}

function observedDelivery(observed: DispatchReportInput[]): NonNullable<RunWorkstreamOptions['reportDelivery']> {
  return {
    grant: async (workstreamId, reportingId): Promise<ReportDeliveryGrant> => ({
      workstreamId,
      reportingId,
      mode: 'review',
      target: { medium: 'email', account: 'owner@example.com', to: ['jane@example.com'] },
      maxPerDay: 1,
      revision: 'permission',
      scopeVersion: 'policy',
      scopeCurrent: true,
      updated: NOW,
    }),
    // This test double observes the runner's deterministic coverage checks independently of provider I/O.
    sourceVersions: async (work, policy) =>
      Object.fromEntries(
        work.sources
          .filter((source) => policy.permittedSourceIds.includes(source.id))
          .map((source) => [source.id, 'snapshot']),
      ),
    reconcilePending: async () => [],
    dispatch: async (input): Promise<ReportDeliveryRecord> => {
      observed.push(input)
      return {
        id: input.artifactId,
        workstreamId: input.workstreamId,
        reportingId: input.reportingId,
        artifactId: input.artifactId,
        activityId: 'report-activity',
        status: 'review',
        created: NOW,
        updated: NOW,
        title: 'Atlas update',
        body: 'Prepared report',
        artifactVersion: 'artifact',
        policyVersion: 'policy',
        sourceVersions: input.expectedSourceVersions ?? {},
        attachments: [],
        blockers: input.missingInputs ?? [],
        revision: 'delivery',
      }
    },
  }
}

test('scheduled reporting delivers recurring audience updates and preserves provider receipts', async () => {
  await fixture(async ({ store, delivery, id, sent, clock }) => {
    let reports = 0
    const report = async () => {
      reports++
      return { title: 'Pilot update', body: 'The invited pilot scope has been prepared.', missingInputs: [] }
    }
    const first = await runWorkstream({
      store,
      id,
      now: NOW,
      trigger: 'scheduled',
      reportDelivery: delivery,
      report,
    })
    clock('2025-03-15 09:05')
    const second = await runWorkstream({
      store,
      id,
      now: '2025-03-15 09:05',
      trigger: 'scheduled',
      reportDelivery: delivery,
      report,
    })
    clock('2025-03-22 09:00')
    const third = await runWorkstream({
      store,
      id,
      now: '2025-03-22 09:00',
      trigger: 'scheduled',
      reportDelivery: delivery,
      report,
    })
    const records = (await delivery.list(id)).deliveries
    assert({
      given: 'a reporting cadence with explicit destination and standing delivery authority',
      should: 'deliver once per due report and retain actual provider receipts',
      actual: [
        first.status,
        second.status,
        third.status,
        reports,
        sent.length,
        new Set(sent).size,
        records.map((record) => record.status),
      ],
      expected: ['completed', 'nothing', 'completed', 2, 2, 2, ['sent', 'sent']],
    })
  })
})

test('a persisted report resumes delivery after a gap between artifact commit and dispatch', async () => {
  await fixture(async ({ store, delivery, id, sent, clock }) => {
    let reports = 0
    const report = async () => {
      reports++
      return { title: 'Pilot update', body: 'The invited pilot scope has been prepared.', missingInputs: [] }
    }
    const interrupted = {
      ...delivery,
      dispatch: async () => {
        throw new Error('Simulated stop before the delivery ledger was created.')
      },
    }
    await runWorkstream({
      store,
      id,
      now: NOW,
      trigger: 'scheduled',
      reportDelivery: interrupted,
      report,
    })
    clock('2025-03-15 09:05')
    const after = await runWorkstream({
      store,
      id,
      now: '2025-03-15 09:05',
      trigger: 'scheduled',
      reportDelivery: delivery,
      report,
      propose: async () => {
        throw new Error('Recovery must use the saved report without another model call.')
      },
    })
    const records = (await delivery.list(id)).deliveries
    assert({
      given: 'a report committed before interruption and the next scheduled wake-up',
      should: 'reuse the prepared artifact and deliver that intent once',
      actual: [reports, sent.length, records[0]?.status, (await store.get(id))!.artifacts.length, after.status],
      expected: [1, 1, 'sent', 1, 'completed'],
    })
  })
})

test('new recording and presentation links let the owner regenerate and deliver a previously incomplete report', async () => {
  await fixture(async ({ store, delivery, id, sent, clock }) => {
    let work = (await store.get(id))!
    work = await store.put(
      { ...work, reporting: work.reporting.map((policy) => ({ ...policy, artifacts: ['Recording', 'Presentation'] })) },
      work.revision,
    )
    const grant = await delivery.grant(id, 'reviewers')
    await delivery.configure({
      workstreamId: id,
      reportingId: 'reviewers',
      revision: work.revision,
      grantRevision: grant.revision,
      settings: { mode: 'send', target: grant.target, maxPerDay: 1 },
    })
    await runWorkstream({
      store,
      id,
      now: NOW,
      trigger: 'scheduled',
      reportDelivery: delivery,
      report: async () => ({
        title: 'Pilot update',
        body: 'The pilot scope is ready.',
        missingInputs: ['The recording and presentation links are still needed.'],
      }),
    })
    const first = (await delivery.list(id)).deliveries[0]!
    work = (await store.get(id))!
    const nextDue = work.reporting[0]!.nextDueAt
    work = await store.put(
      {
        ...work,
        reporting: work.reporting.map((policy) => ({
          ...policy,
          attachments: [
            { name: 'Recording', url: 'https://example.com/recording' },
            { name: 'Presentation', url: 'https://example.com/presentation' },
          ],
        })),
      },
      work.revision,
    )
    clock('2025-03-15 09:20')
    const refreshed = await runWorkstream({
      store,
      id,
      now: '2025-03-15 09:20',
      reportingId: 'reviewers',
      reportDelivery: delivery,
      report: async (context) => {
        const policy = context.reporting as { attachments: unknown[] }
        assert({
          given: 'new supplied artifact links',
          should: 'reassess the report using both actual links',
          actual: policy.attachments.length,
          expected: 2,
        })
        return {
          title: 'Complete pilot update',
          body: 'The pilot scope is ready. The recording and presentation are included.',
          missingInputs: [],
        }
      },
    })
    const fresh = (await delivery.list(id)).deliveries.find((record) => record.artifactId === refreshed.artifactIds[0])!
    assert({
      given: 'a blocked report refreshed after the actual missing inputs arrive',
      should: 'deliver the new complete report without bypassing factual checks or shifting its cadence',
      actual: [
        first.status,
        first.blockers.some((reason) => reason.startsWith('Missing input:')),
        fresh.blockers,
        fresh.status,
        sent.length,
        (await store.get(id))!.reporting[0]!.nextDueAt === nextDue,
      ],
      expected: ['review', true, [], 'sent', 1, true],
    })
  })
})

test('an audience source after the general twenty-source window still reaches the reporting model', async () =>
  coverageFixture(async ({ root, store }) => {
    const sources = await numberedSources(root, 22, 'Atlas context')
    const work = await createCoverageWorkstream(store, sources, ['source-21'])
    const dispatched: DispatchReportInput[] = []
    let supplied: { id: string; content: string }[] = []
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      trigger: 'scheduled',
      reportDelivery: observedDelivery(dispatched),
      report: async (context) => {
        supplied = context.sources as typeof supplied
        return { title: 'Atlas update', body: 'Atlas context 21.', missingInputs: [] }
      },
    })
    assert({
      given: 'an audience selecting only the twenty-second general workstream source',
      should:
        'apply audience selection before context limits and supply that actual source without missing-context blockers',
      actual: [result.status, supplied.map((source) => source.id), supplied[0]?.content, dispatched[0]?.missingInputs],
      expected: ['completed', ['source-21'], 'Atlas context 21.', []],
    })
  }))

test('report source truncation and unavailable content create deterministic factual blockers', async () =>
  coverageFixture(async ({ root, store }) => {
    await writeFile(path.join(root, 'long.md'), 'Atlas context. '.repeat(1500))
    const work = await createCoverageWorkstream(
      store,
      [
        { id: 'long', path: 'long.md', label: 'Long brief', sensitive: false },
        { id: 'missing', path: 'missing.md', label: 'Missing brief', sensitive: false },
      ],
      ['long', 'missing'],
    )
    const dispatched: DispatchReportInput[] = []
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      trigger: 'scheduled',
      reportDelivery: observedDelivery(dispatched),
      report: async () => ({
        title: 'Atlas update',
        body: 'The model omitted its own missing-input warnings.',
        missingInputs: [],
      }),
    })
    const artifact = await store.readArtifact(work.id, result.artifactIds[0])
    assert({
      given: 'a model that claims no missing inputs despite truncated and unavailable selected sources',
      should: 'persist independent missing-context blockers in the artifact and pass them to delivery',
      actual: [
        result.status,
        dispatched[0]?.missingInputs?.some((value) => value.includes('Long brief') && value.includes('incomplete')),
        dispatched[0]?.missingInputs?.some((value) => value.includes('Missing brief') && value.includes('unavailable')),
        artifact.content.includes('Inputs still needed'),
      ],
      expected: ['completed', true, true, true],
    })
  }))

test('more than twenty audience-selected sources retain omitted-source blockers', async () =>
  coverageFixture(async ({ root, store }) => {
    const sources = await numberedSources(root, 21, 'Atlas source')
    const work = await createCoverageWorkstream(
      store,
      sources,
      sources.map((source) => source.id),
    )
    const dispatched: DispatchReportInput[] = []
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      trigger: 'scheduled',
      reportDelivery: observedDelivery(dispatched),
      report: async () => ({ title: 'Atlas update', body: 'Prepared from the supplied context.', missingInputs: [] }),
    })
    assert({
      given: 'an audience selecting more sources than one reporting model can receive',
      should: 'retain an explicit blocker for the omitted selected source',
      actual: [
        result.status,
        dispatched[0]?.missingInputs?.some((value) => value.includes('source-20') && value.includes('context limit')),
      ],
      expected: ['completed', true],
    })
  }))
