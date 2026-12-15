import { spyOn } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { draftWorkstream, proposeWorkstream, WorkstreamReviewSchema, type WorkstreamReview } from './ai.ts'
import { DecisionAssessmentSchema } from './decisionPolicy.ts'
import { runWorkstream, scanWorkstreams } from './runner.ts'
import { WorkstreamStore } from './store.ts'
import { ActivitySchema, ReportingSchema, SkySchema, WorkstreamError, type WorkstreamRecord } from './types.ts'

const NOW = '2025-03-15 09:00'
const review = (changes: Partial<WorkstreamReview> = {}): WorkstreamReview => ({
  summary: 'Prepared a first approach; the scope decision remains with the owner.',
  understanding: 'The pilot scope still needs confirmation.',
  unknowns: ['The agreed pilot scope.'],
  outcomeSuggestion: '',
  activities: [],
  decisions: [],
  relationships: [],
  suggestions: [],
  subworkstreams: [],
  artifact: null,
  communication: null,
  waitingFor: 'Owner confirmation of scope.',
  nextCheckMinutes: 1440,
  ...changes,
})

async function fixture(
  run: (store: WorkstreamStore, work: WorkstreamRecord, root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-run-'))
  const content = path.join(root, 'state', 'content')
  const store = new WorkstreamStore(
    path.join(content, 'workstreams'),
    path.join(root, 'state'),
    root,
    undefined,
    content,
  )
  try {
    const work = await store.create({ title: 'Atlas pilot', outcome: 'Complete a useful pilot.' }, NOW)
    await run(store, work, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function current(store: WorkstreamStore, id: string): Promise<WorkstreamRecord> {
  const work = await store.get(id)
  if (!work) throw new Error('Fixture workstream missing')
  return work
}

async function enable(store: WorkstreamStore, work: WorkstreamRecord, settings = {}): Promise<WorkstreamRecord> {
  return store.configureSky(work.id, SkySchema.parse({ mode: 'assist', ...settings }), work.revision)
}

test('manual assistance prepares real local work without creating standing authority', async () => {
  await fixture(async (store, work) => {
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      propose: async () =>
        review({
          artifact: { title: 'Pilot outline', body: 'A first draft with scope still to confirm.', activityId: '' },
        }),
    })
    const saved = await current(store, work.id)
    const artifact = await store.readArtifact(work.id, result.artifactIds[0])
    const subsequent = await runWorkstream({
      store,
      id: work.id,
      now: '2025-03-15T09:05',
      trigger: 'scheduled',
      propose: async () => {
        throw new Error('No standing grant')
      },
    })
    assert({
      given: 'one manual request on a human-driven workstream',
      should: 'persist a draft and actual run while leaving future execution off',
      actual: [
        result.status,
        saved.artifacts.length,
        artifact.content.includes('scope still to confirm'),
        (await store.getGrant(work.id)).mode,
        subsequent.status,
      ],
      expected: ['completed', 1, true, 'off', 'nothing'],
    })
  })
})

test('runner reads linked workstream content from state alongside ordinary notebook sources', async () => {
  await fixture(async (store, initial, root) => {
    await writeFile(path.join(root, 'source.md'), 'Notebook evidence for the pilot.')
    const peer = await store.create({ title: 'Pilot scope', notes: 'The scope is confirmed.' }, NOW)
    const work = await store.put(
      {
        ...initial,
        sources: [
          { id: 'note', path: 'source.md', label: 'Pilot note', sensitive: false },
          { id: 'scope', path: peer.path, label: 'Pilot scope', sensitive: false },
        ],
      },
      initial.revision,
    )
    let received: { id: string; content: string; error?: string }[] = []
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      propose: async (context) => {
        received = context.sources as typeof received
        return review()
      },
    })
    assert({
      given: 'a source in the notebook and a linked workstream in separate state content',
      should: 'supply both actual sources to Sky without treating the moved work as missing',
      actual: [
        result.status,
        received.map((source) => [
          source.id,
          Boolean(source.error),
          source.content.includes(source.id === 'note' ? 'Notebook evidence' : 'scope is confirmed'),
        ]),
      ],
      expected: [
        'completed',
        [
          ['note', false, true],
          ['scope', false, true],
        ],
      ],
    })
  })
})

test('Sky retains exact relationship meaning and prerequisite activity identities for review', async () => {
  await fixture(async (store, initial) => {
    const target = await store.create(
      { title: 'Atlas scope', activities: [ActivitySchema.parse({ id: 'approve', title: 'Approve scope' })] },
      NOW,
    )
    const work = await store.put(
      { ...initial, activities: [ActivitySchema.parse({ id: 'launch', title: 'Start pilot' })] },
      initial.revision,
    )
    const run = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      propose: async () =>
        review({
          relationships: [
            { workstreamId: target.id, kind: 'contributes', reason: 'Supports the pilot outcome.' },
            {
              workstreamId: target.id,
              kind: 'prerequisite',
              reason: 'Scope is required before the pilot starts.',
              activityId: 'launch',
              requiredActivityId: 'approve',
              requiredResult: 'The pilot scope is approved.',
            },
          ],
        }),
    })
    const saved = await current(store, work.id)
    assert({
      given: 'Sky proposes contribution and one precise prerequisite without authority to apply either',
      should: 'preserve the review metadata and leave accepted work and eligibility unchanged',
      actual: [
        run.status,
        saved.proposals.map(({ relationKind, targetId, activityId, requiredActivityId, requiredResult }) => ({
          relationKind,
          targetId,
          activityId,
          requiredActivityId,
          requiredResult,
        })),
        saved.relations.length,
        saved.activities[0].requires.length,
      ],
      expected: [
        'completed',
        [
          {
            relationKind: 'contributes',
            targetId: target.id,
            activityId: undefined,
            requiredActivityId: undefined,
            requiredResult: undefined,
          },
          {
            relationKind: 'prerequisite',
            targetId: target.id,
            activityId: 'launch',
            requiredActivityId: 'approve',
            requiredResult: 'The pilot scope is approved.',
          },
        ],
        0,
        0,
      ],
    })
  })
})

test('incoming contributions wake Sky when their recorded timing or results change', async () => {
  await fixture(async (store, initial) => {
    const target = await enable(store, initial)
    let contributor = await store.create(
      {
        title: 'Atlas support',
        due: '2025-03-20',
        relations: [{ targetId: target.id, kind: 'contributes', reason: 'Prepares support for the pilot.' }],
        activities: [ActivitySchema.parse({ id: 'support', title: 'Prepare support' })],
      },
      NOW,
    )
    const contexts: unknown[] = []
    const propose = async (context: Record<string, unknown>) => {
      contexts.push(context.relatedWork)
      return review({ waitingFor: '' })
    }
    const first = await runWorkstream({ store, id: target.id, now: NOW, trigger: 'scheduled', propose })
    const unchanged = await runWorkstream({
      store,
      id: target.id,
      now: '2025-03-15T09:05',
      trigger: 'scheduled',
      propose,
    })
    contributor = await store.put(
      {
        ...contributor,
        due: '2025-03-24',
        activities: contributor.activities.map((activity) => ({
          ...activity,
          state: 'done',
          result: 'Support outline is ready.',
        })),
      },
      contributor.revision,
    )
    const changed = await runWorkstream({
      store,
      id: target.id,
      now: '2025-03-15T09:10',
      trigger: 'scheduled',
      propose,
    })
    const related = (
      contexts[1] as { id: string; due: string; relations: unknown[]; activities: { result: string }[] }[]
    )[0]
    assert({
      given: 'another workstream contributes to this outcome and then changes its timing and result',
      should: 'observe incoming work, skip unchanged scans, and review the recorded change before the normal cadence',
      actual: [
        first.status,
        unchanged.status,
        changed.status,
        contexts.length,
        related.id,
        related.due,
        related.relations,
        related.activities[0].result,
      ],
      expected: [
        'completed',
        'nothing',
        'completed',
        2,
        contributor.id,
        '2025-03-24',
        contributor.relations,
        'Support outline is ready.',
      ],
    })
  })
})

test('scheduled reviews coalesce their own writes but wake when selected context changes', async () => {
  await fixture(async (store, initial, root) => {
    await writeFile(path.join(root, 'source.md'), 'The pilot has one open scope question.')
    const work = await enable(
      store,
      await store.put(
        { ...initial, sources: [{ id: 'source', path: 'source.md', label: 'Pilot discussion', sensitive: false }] },
        initial.revision,
      ),
    )
    let calls = 0
    const propose = async () => {
      calls++
      return review({ artifact: { title: 'Scope draft', body: 'Scope remains provisional.', activityId: '' } })
    }
    const first = await runWorkstream({ store, id: work.id, now: NOW, trigger: 'scheduled', propose })
    const second = await runWorkstream({ store, id: work.id, now: '2025-03-15T09:05', trigger: 'scheduled', propose })
    await writeFile(path.join(root, 'source.md'), 'The owner approved the pilot scope.')
    const third = await runWorkstream({ store, id: work.id, now: '2025-03-15T09:10', trigger: 'scheduled', propose })
    assert({
      given: 'unchanged context followed by a new saved result',
      should: 'skip self-generated writes and review the new source once',
      actual: [first.status, second.status, third.status, calls],
      expected: ['completed', 'nothing', 'completed', 2],
    })
  })
})

test('human edits and authority revocation discard a model proposal before any local artifact', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(store, initial)
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      propose: async () => {
        const fresh = await current(store, work.id)
        await store.configureSky(work.id, SkySchema.parse({ mode: 'off' }), fresh.revision)
        return review({ artifact: { title: 'Obsolete draft', body: 'Must not be written.', activityId: '' } })
      },
    })
    assert({
      given: 'the owner revokes responsibility while Sky is thinking',
      should: 'retain the revocation and discard obsolete work',
      actual: [result.status, (await current(store, work.id)).artifacts.length, (await store.getGrant(work.id)).mode],
      expected: ['failed', 0, 'off'],
    })
  })
})

test('saved-source changes during generation reject stale drafts', async () => {
  await fixture(async (store, initial, root) => {
    await writeFile(path.join(root, 'source.md'), 'Draft scope A.')
    const work = await store.put(
      { ...initial, sources: [{ id: 'source', path: 'source.md', label: '', sensitive: false }] },
      initial.revision,
    )
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      propose: async () => {
        await writeFile(path.join(root, 'source.md'), 'The owner changed the scope to B.')
        return review({ artifact: { title: 'Draft A', body: 'Based on obsolete scope A.', activityId: '' } })
      },
    })
    assert({
      given: 'a selected source changes before the effect boundary',
      should: 'discard the obsolete artifact',
      actual: [result.status, (await current(store, work.id)).artifacts.length],
      expected: ['failed', 0],
    })
  })
})

test('prerequisites block only the affected Sky activity and peer results wake the dependent workstream', async () => {
  await fixture(async (store, initial) => {
    const approval = ActivitySchema.parse({ id: 'approval', title: 'Approve scope', kind: 'decision' })
    const other = await store.create({ title: 'Pilot approvals', activities: [approval] }, NOW)
    const blocked = ActivitySchema.parse({
      id: 'blocked',
      title: 'Prepare the final plan',
      executor: 'sky',
      requires: [{ workstreamId: other.id, activityId: approval.id, result: 'Approved scope' }],
    })
    const independent = ActivitySchema.parse({ id: 'independent', title: 'Assemble known questions', executor: 'sky' })
    const work = await enable(
      store,
      await store.put({ ...initial, activities: [blocked, independent] }, initial.revision),
    )
    const eligible: unknown[] = []
    const propose = async (context: Record<string, unknown>) => {
      eligible.push(context.eligibleActivityIds)
      return review()
    }
    await runWorkstream({ store, id: work.id, now: NOW, trigger: 'scheduled', propose })
    const freshOther = await current(store, other.id)
    await store.put(
      {
        ...freshOther,
        activities: freshOther.activities.map((activity) => ({
          ...activity,
          state: 'done',
          result: 'Owner approved scope.',
        })),
      },
      freshOther.revision,
    )
    const second = await runWorkstream({ store, id: work.id, now: '2025-03-15T09:05', trigger: 'scheduled', propose })
    assert({
      given: 'one blocked activity and an independent activity, followed by prerequisite approval',
      should: 'advance independent work and promptly revisit newly eligible work',
      actual: [eligible, second.status],
      expected: [[['independent'], ['blocked', 'independent']], 'completed'],
    })
  })
})

test('reports receive only audience-permitted sources and record preparation rather than delivery', async () => {
  await fixture(async (store, initial, root) => {
    await writeFile(path.join(root, 'public.md'), 'The pilot started.')
    await writeFile(path.join(root, 'private.md'), 'Sensitive compensation figure.')
    const work = await enable(
      store,
      await store.put(
        {
          ...initial,
          understanding: 'Sensitive compensation figure.',
          sources: [
            { id: 'public', path: 'public.md', label: '', sensitive: false },
            { id: 'private', path: 'private.md', label: '', sensitive: true },
          ],
          reporting: [
            ReportingSchema.parse({
              id: 'team',
              audience: 'Pilot team',
              permittedSourceIds: ['public', 'private'],
              allowSensitive: false,
              artifacts: ['presentation', 'video'],
            }),
          ],
        },
        initial.revision,
      ),
    )
    let contextText = ''
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      trigger: 'scheduled',
      report: async (context) => {
        contextText = JSON.stringify(context)
        return {
          title: 'Pilot update',
          body: 'The pilot started. Presentation outline: progress and next steps.',
          missingInputs: ['Record the video and add its link.'],
        }
      },
      propose: async () => {
        throw new Error('Reports must not receive general review context')
      },
    })
    const saved = await current(store, work.id)
    const artifact = await store.readArtifact(work.id, result.artifactIds[0])
    assert({
      given: 'a summary audience that excludes sensitive sources',
      should: 'filter before generation and preserve the missing video input',
      actual: [
        contextText.includes('Sensitive compensation'),
        contextText.includes('The pilot started.'),
        saved.reporting[0].lastPreparedAt,
        saved.artifacts[0].kind,
        artifact.content.includes('Record the video'),
      ],
      expected: [false, true, NOW, 'report', true],
    })
  })
})

test('paused work and cumulative effort limits prevent new model work', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(store, initial, { maxRunsTotal: 1 })
    let calls = 0
    const propose = async () => {
      calls++
      return review()
    }
    await runWorkstream({ store, id: work.id, now: NOW, propose })
    const exhausted = await runWorkstream({ store, id: work.id, now: '2025-03-15T10:00', propose })
    const fresh = await current(store, work.id)
    await store.put({ ...fresh, state: 'paused' }, fresh.revision)
    const paused = await runWorkstream({ store, id: work.id, now: '2025-03-15T11:00', propose })
    assert({
      given: 'an exhausted budget and then a paused lifecycle',
      should: 'preserve both boundaries without another model call',
      actual: [
        calls,
        exhausted.status,
        exhausted.summary.includes('effort limit'),
        paused.status,
        paused.summary.includes('paused'),
      ],
      expected: [1, 'nothing', true, 'nothing', true],
    })
  })
})

test('interrupted attempts are reconciled and require owner review before scheduled retry', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(store, initial)
    await store.putRun({
      id: 'interrupted-attempt',
      workstreamId: work.id,
      status: 'running',
      trigger: 'scheduled',
      started: NOW,
      summary: 'Preparing a draft',
      artifactIds: [],
    })
    const result = await runWorkstream({
      store,
      id: work.id,
      now: '2025-03-15T09:05',
      trigger: 'scheduled',
      propose: async () => {
        throw new Error('Must reconcile first')
      },
    })
    assert({
      given: 'a process stopped before confirming its local effects',
      should: 'record interruption without blindly repeating it',
      actual: [result.status, (await store.runs(work.id))[0].status],
      expected: ['nothing', 'interrupted'],
    })
  })
})

test('automatic review does not multiply actions or silently replace the accepted outcome', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(store, initial)
    const proposal = review({
      outcomeSuggestion: 'A different finish line.',
      decisions: [{ question: 'Which scope?', context: 'Two options remain.', recommendation: 'Start small.' }],
      activities: [
        { title: 'Prepare a scoped brief', description: '', executor: 'sky' },
        { title: 'Collect feedback', description: '', executor: 'human' },
      ],
      subworkstreams: [
        { title: 'Pilot launch', outcome: 'Launch the pilot.', reason: 'The launch needs its own coordination.' },
      ],
    })
    await runWorkstream({ store, id: work.id, now: NOW, propose: async () => proposal })
    const saved = await current(store, work.id)
    assert({
      given: 'a model suggests more work and a changed outcome',
      should: 'add at most two activities and keep the outcome change reviewable',
      actual: [saved.activities.length, saved.outcome, saved.proposals.map((item) => item.kind)],
      expected: [2, 'Complete a useful pilot.', ['outcome', 'subworkstream']],
    })
  })
})

test('a new deadline day wakes work even before a long review cadence', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(store, await store.put({ ...initial, due: '2025-03-16' }, initial.revision), {
      reviewEveryHours: 72,
    })
    let calls = 0
    const propose = async () => {
      calls++
      return review({ nextCheckMinutes: 4320 })
    }
    await runWorkstream({ store, id: work.id, now: NOW, trigger: 'scheduled', propose })
    await runWorkstream({ store, id: work.id, now: '2025-03-16T00:05', trigger: 'scheduled', propose })
    assert({
      given: 'a deadline arrives before the next periodic review',
      should: 'wake Sky for the changed timing condition',
      actual: calls,
      expected: 2,
    })
  })
})

test('a damaged checkpoint is surfaced instead of resetting and replaying work', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(store, initial)
    await mkdir(store.stateDir, { recursive: true })
    await writeFile(path.join(store.stateDir, `${work.id}.review.json`), '{broken')
    const result = await scanWorkstreams({
      store,
      now: NOW,
      propose: async () => {
        throw new Error('Must not silently reset')
      },
    })
    assert({
      given: 'a damaged deduplication checkpoint',
      should: 'surface the repair need without writing a new model result',
      actual: [result.outcome, result.failed, (await store.runs(work.id)).length],
      expected: ['failed', 1, 0],
    })
  })
})

test('communication preparation is a local reviewed intent with stable identity and source revisions', async () => {
  await fixture(async (store, initial, root) => {
    await writeFile(path.join(root, 'source.md'), 'Jane Doe requested a pilot update.')
    const activity = ActivitySchema.parse({ id: 'reply', title: 'Prepare the pilot update', executor: 'sky' })
    const work = await store.put(
      {
        ...initial,
        activities: [activity],
        sources: [{ id: 'source', path: 'source.md', label: '', sensitive: false }],
      },
      initial.revision,
    )
    let captured: Record<string, unknown> = {}
    const result = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      propose: async () =>
        review({
          communication: {
            activityId: 'reply',
            title: 'Pilot update',
            draft: 'The scope is awaiting confirmation.',
            medium: 'Email',
            destination: 'jane@example.com',
            sourceRef: '',
          },
        }),
      prepareCommunication: async (input) => {
        captured = input
        const latest = await current(store, work.id)
        const saved = await store.put(
          { ...latest, activities: latest.activities.map((item) => ({ ...item, outboxId: 'local-review' })) },
          latest.revision,
        )
        return { workstream: saved, item: { id: 'local-review' } }
      },
    })
    const sourceText = await readFile(path.join(root, 'source.md'), 'utf8')
    assert({
      given: 'a model prepares an authorized activity communication',
      should: 'use a stable local intent with original sources, without claiming sending',
      actual: [
        result.status,
        captured.intentId,
        captured.allowManual,
        Object.keys(captured.expectedSourceVersions as object),
        result.summary.includes('has not been sent'),
        sourceText.includes('Jane Doe'),
      ],
      expected: ['completed', 'activity-reply', true, ['source'], true, true],
    })
  })
})

test('failure attention stays visible without waking itself or repeating identical status writes', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(store, initial)
    let calls = 0
    const propose = async () => {
      calls++
      throw new Error('The model is unavailable.')
    }
    const first = await runWorkstream({ store, id: work.id, now: NOW, trigger: 'scheduled', propose })
    const afterFailure = await current(store, work.id)
    const second = await runWorkstream({ store, id: work.id, now: '2025-03-15 09:05', trigger: 'scheduled', propose })
    const afterQuietCheck = await current(store, work.id)
    assert({
      given: 'a scheduled model failure followed by the next scan',
      should: 'show the issue and back off without rewriting the card',
      actual: [
        first.status,
        second.status,
        calls,
        afterFailure.sky.error?.includes('model is unavailable'),
        afterFailure.revision === afterQuietCheck.revision,
      ],
      expected: ['failed', 'nothing', 1, true, true],
    })
  })
})

test('an explicitly permitted workstream source can supply a report without a self-trigger loop', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(
      store,
      await store.put(
        {
          ...initial,
          sources: [{ id: 'own-work', path: initial.path, label: 'Current work', sensitive: false }],
          reporting: [ReportingSchema.parse({ id: 'owner', audience: 'Owner', permittedSourceIds: ['own-work'] })],
        },
        initial.revision,
      ),
    )
    let supplied = ''
    await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      trigger: 'scheduled',
      report: async (context) => {
        supplied = JSON.stringify(context.sources)
        return { title: 'Pilot update', body: 'The pilot outcome remains the target.', missingInputs: [] }
      },
    })
    const next = await runWorkstream({
      store,
      id: work.id,
      now: '2025-03-15 09:05',
      trigger: 'scheduled',
      propose: async () => {
        throw new Error('Own report must not retrigger review')
      },
    })
    assert({
      given: 'a reporting policy explicitly permits the workstream itself',
      should: 'include meaningful work facts and ignore reporting bookkeeping as a wake-up',
      actual: [supplied.includes('Complete a useful pilot.'), supplied.includes('lastReviewedAt'), next.status],
      expected: [true, false, 'nothing'],
    })
  })
})

test('Sky does not execute proposed activities or parent pointers to sub-workstreams', async () => {
  await fixture(async (store, initial) => {
    const child = await store.create({ title: 'Pilot launch', parentId: initial.id }, NOW)
    const work = await enable(
      store,
      await store.put(
        {
          ...initial,
          activities: [
            ActivitySchema.parse({ id: 'proposal', title: 'Unaccepted action', executor: 'sky', state: 'proposed' }),
            ActivitySchema.parse({
              id: 'child-pointer',
              title: 'Launch work',
              executor: 'sky',
              subworkstreamId: child.id,
            }),
            ActivitySchema.parse({ id: 'ready', title: 'Prepare questions', executor: 'sky' }),
          ],
        },
        initial.revision,
      ),
    )
    let seen: unknown
    await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      propose: async (context) => {
        seen = context.eligibleActivityIds
        return review()
      },
    })
    assert({
      given: 'unaccepted and promoted work beside a ready Sky action',
      should: 'execute only the accepted canonical activity',
      actual: seen,
      expected: ['ready'],
    })
  })
})

test('a repeated preparation reuses the existing local artifact', async () => {
  await fixture(async (store, initial) => {
    const proposal = review({ artifact: { title: 'Pilot outline', body: 'One existing preparation.', activityId: '' } })
    await runWorkstream({ store, id: initial.id, now: NOW, propose: async () => proposal })
    let previous: unknown
    const repeated = await runWorkstream({
      store,
      id: initial.id,
      now: '2025-03-15 10:00',
      propose: async (context) => {
        previous = context.previousArtifacts
        return proposal
      },
    })
    assert({
      given: 'another invocation returns the same draft',
      should: 'read prior results and avoid multiplying identical artifacts',
      actual: [
        (await current(store, initial.id)).artifacts.length,
        repeated.artifactIds.length,
        JSON.stringify(previous).includes('One existing preparation.'),
      ],
      expected: [1, 0, true],
    })
  })
})

test('parallel invocations coalesce before a second model starts', async () => {
  await fixture(async (store, initial) => {
    let enter!: () => void
    let finish!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const released = new Promise<void>((resolve) => {
      finish = resolve
    })
    const first = runWorkstream({
      store,
      id: initial.id,
      now: NOW,
      propose: async () => {
        enter()
        await released
        return review()
      },
    })
    await entered
    const second = await runWorkstream({
      store,
      id: initial.id,
      now: NOW,
      propose: async () => {
        throw new Error('Must not start a second model')
      },
    })
    finish()
    const completed = await first
    assert({
      given: 'a second manual request arrives during model work',
      should: 'coalesce it using the shared runner lease',
      actual: [completed.status, second.status, second.summary.includes('already working')],
      expected: ['completed', 'nothing', true],
    })
  })
})

test('linked Outbox status and captured replies wake Sky without claiming sending or acceptance', async () => {
  await fixture(async (store, initial) => {
    const work = await enable(
      store,
      await store.put(
        {
          ...initial,
          activities: [
            ActivitySchema.parse({
              id: 'reply',
              title: 'Pilot scope request',
              executor: 'sky',
              state: 'waiting',
              outboxId: 'pending-draft',
              waitingFor: 'Review in Outbox.',
            }),
          ],
        },
        initial.revision,
      ),
    )
    let snapshot = {
      id: 'pending-draft',
      status: 'needs_review',
      version: 'review-v1',
      sources: [] as { body: string }[],
    }
    const readCommunications = async () => [snapshot]
    const seen: string[] = []
    const propose = async (context: Record<string, unknown>) => {
      seen.push(JSON.stringify(context.communications))
      return review()
    }
    await runWorkstream({ store, id: work.id, now: NOW, trigger: 'scheduled', readCommunications, propose })
    const unchanged = await runWorkstream({
      store,
      id: work.id,
      now: '2025-03-15 09:05',
      trigger: 'scheduled',
      readCommunications,
      propose,
    })
    snapshot = { ...snapshot, status: 'ready', version: 'native-draft-v2' }
    await runWorkstream({
      store,
      id: work.id,
      now: '2025-03-15 09:10',
      trigger: 'scheduled',
      readCommunications,
      propose,
    })
    snapshot = { ...snapshot, version: 'capture-v3', sources: [{ body: 'Please revise the pilot scope.' }] }
    await runWorkstream({
      store,
      id: work.id,
      now: '2025-03-15 09:15',
      trigger: 'scheduled',
      readCommunications,
      propose,
    })
    const saved = await current(store, work.id)
    assert({
      given: 'a pending draft becomes native-ready and later receives a captured response',
      should: 'reassess each new fact without inventing sending, acceptance, or completion',
      actual: [
        unchanged.status,
        seen.length,
        seen[1].includes('ready'),
        seen[2].includes('Please revise'),
        saved.activities[0].state,
        saved.state,
        saved.activities[0].outboxId,
      ],
      expected: ['nothing', 3, true, true, 'waiting', 'active', 'pending-draft'],
    })
  })
})

function completion(
  text: string,
  finishReason: 'stop' | 'length' | 'content-filter' = 'stop',
): LanguageModelV4GenerateResult {
  return {
    content: [{ type: 'text', text }],
    finishReason: { unified: finishReason, raw: finishReason },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  }
}

async function withMockModels(run: (resolved: ReturnType<typeof spyOn>) => Promise<void>): Promise<void> {
  const selected = spyOn(models, 'getProfile').mockReturnValue({ provider: 'openai', model: 'test-model' })
  const resolved = spyOn(models, 'resolveProfile')
  try {
    await run(resolved)
  } finally {
    resolved.mockRestore()
    selected.mockRestore()
  }
}

test('malformed, truncated and locally invalid review outputs get one fresh generation before any proposal returns', async () => {
  await withMockModels(async (resolved) => {
    const valid = review()
    for (const invalid of [
      completion('{"activities":[}'),
      completion('{"activities":[', 'length'),
      completion(JSON.stringify({ ...valid, nextCheckMinutes: 1 })),
      completion(JSON.stringify(valid), 'length'),
    ]) {
      const model = new MockLanguageModelV4({ doGenerate: [invalid, completion(JSON.stringify(valid))] })
      resolved.mockReturnValue({ model })
      const signal = AbortSignal.timeout(60_000)
      const result = await proposeWorkstream({ outcome: 'Prepare the Atlas pilot.' }, signal)
      assert({
        given: `a response finishing as ${invalid.finishReason.unified} that is invalid or incomplete`,
        should: 'discard it and return only the validated retry under the same deadline',
        actual: [
          result,
          model.doGenerateCalls.length,
          model.doGenerateCalls.map((call) => call.abortSignal === signal),
          JSON.stringify(model.doGenerateCalls[1]!.prompt).includes('Regenerate a compact complete result'),
          model.doGenerateCalls[0]!.prompt.find((message) => message.role === 'user')?.content,
        ],
        expected: [valid, 2, [true, true], true, [{ type: 'text', text: '{"outcome":"Prepare the Atlas pilot."}' }]],
      })
    }
  })
})

test('repeated invalid output stops after two calls with a useful error instead of raw JSON or model content', async () => {
  await withMockModels(async (resolved) => {
    for (const reason of ['stop', 'length'] as const) {
      const model = new MockLanguageModelV4({ doGenerate: completion('{"private-source-fragment":[', reason) })
      resolved.mockReturnValue({ model })
      const error = await proposeWorkstream({}).catch((error: unknown) => error)
      assert({
        given: `two unusable responses with finish reason ${reason}`,
        should: 'stop regeneration and explain whether the response was invalid or cut off',
        actual: [
          model.doGenerateCalls.length,
          error instanceof WorkstreamError && error.status,
          error instanceof Error && error.message,
        ],
        expected: [
          2,
          503,
          reason === 'length'
            ? 'Sky’s response was cut off twice. Try again with a smaller next step.'
            : 'Sky could not produce a usable project response after retrying. Try again.',
        ],
      })
    }
  })
})

test('provider errors, refusal and cancellation are not retried as malformed output', async () => {
  await withMockModels(async (resolved) => {
    const providerError = new Error('Provider unavailable')
    const providerModel = new MockLanguageModelV4({
      doGenerate: () => {
        throw providerError
      },
    })
    resolved.mockReturnValue({ model: providerModel })
    const failure = await proposeWorkstream({}).catch((error: unknown) => error)

    const refusalModel = new MockLanguageModelV4({ doGenerate: completion('', 'content-filter') })
    resolved.mockReturnValue({ model: refusalModel })
    const refusal = await proposeWorkstream({}).catch((error: unknown) => error)

    const controller = new AbortController()
    const cancelled = new Error('The owner cancelled this attempt.')
    const abortModel = new MockLanguageModelV4({
      doGenerate: async () => {
        controller.abort(cancelled)
        return completion('{"activities":[', 'length')
      },
    })
    resolved.mockReturnValue({ model: abortModel })
    const abort = await proposeWorkstream({}, controller.signal).catch((error: unknown) => error)
    assert({
      given: 'a provider outage, a filtered response and a cancelled malformed response',
      should: 'preserve failure or cancellation and avoid another generation',
      actual: [
        failure === providerError,
        refusal instanceof WorkstreamError,
        abort === cancelled,
        [providerModel, refusalModel, abortModel].map((model) => model.doGenerateCalls.length),
      ],
      expected: [true, true, true, [1, 1, 1]],
    })
  })
})

test('initial capture rejects invalid model output before returning a proposal', async () => {
  await withMockModels(async (resolved) => {
    const invalidDraft = {
      title: 'Prepare the Atlas pilot',
      outcome: '',
      understanding: 'The owner wants a clear starting point.',
      unknowns: ['Which customers should participate?'],
      activities: [],
      decisions: [],
      relationships: [],
      suggestions: [],
      subworkstreams: [],
    }
    resolved.mockReturnValue({
      model: new MockLanguageModelV4({ doGenerate: completion(JSON.stringify(invalidDraft)) }),
    })
    const error = await draftWorkstream({ objective: 'Prepare the Atlas pilot.' }).then(
      () => null,
      (failure: unknown) => failure,
    )
    assert({
      given: 'a fast model response whose outcome is missing',
      should: 'retain local schema validation instead of accepting an unusable proposal',
      actual: error instanceof Error && error.name === 'ZodError',
      expected: true,
    })
  })
})

test('ongoing Sky work decides within authority and completes the newly unblocked deliverable', async () => {
  await fixture(async (store, _initial, root) => {
    await writeFile(path.join(root, 'feedback.md'), 'Jane recommends an invited cohort. Start with existing customers.')
    let work = await store.create(
      {
        id: 'atlas',
        title: 'Launch the Atlas pilot',
        sources: [
          { id: 'feedback', path: 'feedback.md', label: 'Customer input', sensitive: false, stakeholderIds: ['jane'] },
        ],
        stakeholders: [{ id: 'jane', name: 'Jane Doe', role: 'Contributor', contact: '' }],
        activities: [
          ActivitySchema.parse({ id: 'choose', title: 'Choose the pilot cohort', kind: 'decision', executor: 'sky' }),
          ActivitySchema.parse({
            id: 'scope',
            title: 'Prepare the pilot scope',
            executor: 'sky',
            requires: [{ workstreamId: 'atlas', activityId: 'choose', result: 'Chosen cohort' }],
          }),
        ],
      },
      NOW,
    )
    work = await enable(store, work, {
      mode: 'drive',
      decisionPolicies: {
        choose: {
          mode: 'delegate',
          instruction: 'Choose among the agreed pilot cohorts using customer input.',
          options: [{ id: 'invited', label: 'Invited existing customers' }],
          requiredSourceIds: ['feedback'],
          requiredStakeholderIds: ['jane'],
        },
      },
      actionPolicies: {
        scope: {
          mode: 'deliverable',
          successCriteria: 'Describe the chosen cohort and a learning target.',
          requiredSourceIds: ['feedback'],
        },
      },
    })
    const first = await runWorkstream({
      store,
      id: work.id,
      now: NOW,
      trigger: 'scheduled',
      propose: async (context) => {
        assert({
          given: 'an unresolved prerequisite',
          should: 'keep the downstream action ineligible',
          actual: context.eligibleActivityIds,
          expected: [],
        })
        return WorkstreamReviewSchema.parse(
          review({
            summary: 'Continue the agreed pilot work.',
            understanding: 'Customer input supports an invited cohort.',
            unknowns: [],
            waitingFor: '',
            decisionAssessments: [
              DecisionAssessmentSchema.parse({
                activityId: 'choose',
                choiceId: 'invited',
                recommendation: 'Use invited existing customers.',
                rationale: 'The supplied contributor input supports learning with an invited cohort.',
                confidence: 0.95,
                options: [
                  {
                    id: 'invited',
                    label: 'Invited existing customers',
                    advantages: ['Focused learning'],
                    disadvantages: ['Limited reach'],
                  },
                ],
                evidence: [{ sourceId: 'feedback', quote: 'Start with existing customers.' }],
                assumptionIds: [],
                stakeholderEvidence: [
                  { stakeholderId: 'jane', sourceId: 'feedback', quote: 'Jane recommends an invited cohort.' },
                ],
                risks: ['The cohort may not represent all customers.'],
                contradictions: [],
                requiresHuman: false,
                escalationReason: '',
              }),
            ],
          }),
        )
      },
    })
    const afterDecision = await current(store, work.id)
    const second = await runWorkstream({
      store,
      id: work.id,
      now: '2025-03-15 09:15',
      trigger: 'scheduled',
      propose: async (context) => {
        assert({
          given: 'a decision resolved within the exact delegated authority',
          should: 'make its downstream action eligible without a manual nudge',
          actual: context.eligibleActivityIds,
          expected: ['scope'],
        })
        return WorkstreamReviewSchema.parse(
          review({
            summary: 'Continue the agreed pilot work.',
            understanding: 'Customer input supports an invited cohort.',
            unknowns: [],
            waitingFor: '',
            artifact: {
              activityId: 'scope',
              title: 'Pilot scope',
              body: 'Invite existing customers. Measure whether they reach the first useful result.',
            },
          }),
        )
      },
      verifyAction: async () => ({
        satisfied: true,
        rationale: 'The document specifies the agreed cohort and measurable learning target.',
        artifactEvidence: ['Invite existing customers.', 'Measure whether they reach the first useful result.'],
        sourceEvidence: [{ sourceId: 'feedback', quote: 'Start with existing customers.' }],
        missingInputs: [],
        requiresExternalResult: false,
      }),
    })
    const final = await current(store, work.id)
    assert({
      given: 'two scheduled turns under explicit decision and deliverable authority',
      should: 'retain the decision evidence and complete the real local deliverable',
      actual: [
        first.status,
        afterDecision.activities[0].state,
        afterDecision.activities[0].decisionResolution?.actor,
        afterDecision.activities[0].decisionResolution?.stakeholderEvidence[0].stakeholderId,
        second.status,
        final.activities[1].state,
        final.activities[1].actionVerification?.outcome,
        final.artifacts.length,
      ],
      expected: ['completed', 'done', 'sky', 'jane', 'completed', 'done', 'accepted', 1],
    })
  })
})
