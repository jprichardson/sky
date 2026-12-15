import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { assert, test } from '#test'
import { calendarInstant } from '#universal/dates/nbdt/mod.ts'
import { availabilityOf } from './availability.ts'
import { CalendarScheduler } from './CalendarScheduler.ts'
import { calendarConference } from './conference.ts'
import { parseMeetingSchema } from './parse.ts'
import type { CalendarFields, CalendarSchedulerHost } from './types.ts'

const FIELDS: CalendarFields = {
  title: 'Atlas kickoff',
  date: '2030-05-03',
  time: '15:00',
  timezone: 'America/New_York',
  duration: 30,
  account: 'organizer@example.com',
  guests: [{ name: 'Jane Doe', email: 'jane@example.com' }],
  description: 'Discuss the launch.',
}
const NOW = '2030-05-01T12:00:00Z'

async function fixture(run: (host: CalendarSchedulerHost, sent: CalendarFields[]) => Promise<void>) {
  const dir = await mkdtemp('/tmp/sky-calendar-scheduler-')
  const sent: CalendarFields[] = []
  try {
    await run(
      {
        dir,
        setup: async () => ({ accounts: [FIELDS.account], date: '2030-05-01', timezone: FIELDS.timezone }),
        people: async () => [],
        parse: async () => ({
          fields: structuredClone(FIELDS),
          invitees: [{ query: 'Jane Doe', candidates: [], selected: { ...FIELDS.guests[0]! } }],
          assumptions: ['Assuming 30 minutes.'],
          questions: [],
          unsupported: [],
        }),
        availability: async (timing) => availabilityOf(timing, [{ label: 'Work', events: [] }], [], NOW),
        create: async (fields, hooks) => {
          await hooks.beforeSave()
          await hooks.saving()
          sent.push(structuredClone(fields))
          return {
            title: fields.title,
            calendarUrl: 'https://example.com/calendar',
            zoomUrl: 'https://example.com/zoom',
          }
        },
      },
      sent,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const schedulerFor = (host: CalendarSchedulerHost) => new CalendarScheduler(host, { now: () => NOW })

async function finished(scheduler: CalendarScheduler, id: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const job = await scheduler.get(id)
    if (job && job.state !== 'creating') return job
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Calendar test job did not finish.')
}

test('a prepared calendar invitation survives restart and sends the reviewed fields exactly once', async () =>
  fixture(async (host, sent) => {
    const scheduler = schedulerFor(host)
    const prepared = await scheduler.prepare({ request: 'Meet Jane tomorrow at 3pm' })
    assert({
      given: 'a complete natural-language request',
      should: 'prepare a persistent draft without creating an event',
      actual: [prepared.status, !!prepared.draftId, prepared.fields, sent.length],
      expected: ['ready', true, FIELDS, 0],
    })
    prepared.fields.time = '17:00'
    host.parse = async () => {
      throw new Error('Sending must not reinterpret the request.')
    }
    let holds = 0
    let releases = 0
    const restarted = new CalendarScheduler(host, {
      now: () => NOW,
      hold: () => {
        holds++
        return () => {
          releases++
        }
      },
    })
    const id = prepared.draftId!
    await Promise.all([restarted.send(id), restarted.send(id)])
    const result = await finished(restarted, id)
    const later = new CalendarScheduler(host, { now: () => '2031-05-01T12:00:00Z' })
    const retried = await later.send(id)
    assert({
      given: 'concurrent sends, a modified returned object, and a retry after the event has passed',
      should: 'send the saved invitation once and retain its receipt without parsing again',
      actual: [sent, result.state, retried.state, holds, releases],
      expected: [[FIELDS], 'created', 'created', 1, 1],
    })
  }))

test('calendar preparation returns unresolved contacts and accounts without a sendable draft', async () =>
  fixture(async (host, sent) => {
    const parse = host.parse
    host.setup = async () => ({
      accounts: ['work@example.com', 'personal@example.com'],
      date: '2030-05-01',
      timezone: FIELDS.timezone,
    })
    host.parse = async (...args) => ({
      ...(await parse(...args)),
      invitees: [
        {
          query: 'Jane',
          selected: null,
          candidates: [
            { id: 'jane', name: 'Jane Doe', hint: 'Atlas', emails: ['jane@example.com', 'jane.work@example.com'] },
          ],
        },
      ],
    })
    const prepared = await schedulerFor(host).prepare({ request: 'Meet Jane at 3pm' })
    assert({
      given: 'multiple organizer accounts and a guest with two email addresses',
      should: 'return the choices without guessing or saving a draft',
      actual: [
        prepared.status,
        prepared.draftId,
        prepared.fields.guests,
        prepared.questions.length,
        prepared.accounts,
        await readdir(host.dir),
        sent,
      ],
      expected: ['needs_input', undefined, [], 2, ['work@example.com', 'personal@example.com'], [], []],
    })
  }))

test('organizer aliases are removed before choosing an email, sending and recovering older drafts', async () =>
  fixture(async (host, sent) => {
    const alias = { name: 'Organizer', email: 'work@example.org' }
    const original = { ...FIELDS, guests: [alias, ...FIELDS.guests] }
    const scheduler = schedulerFor(host)
    const legacy = await scheduler.review({ fields: original })
    const create = host.create
    host.create = async () => {
      throw new Error('The guest list changed before Save.')
    }
    await scheduler.send(legacy.draftId!)
    const failed = await finished(scheduler, legacy.draftId!)
    host.create = create
    const setup = await host.setup()
    host.setup = async () => ({
      ...setup,
      organizers: { [FIELDS.account]: { personId: 'organizer', emails: [FIELDS.account, alias.email] } },
    })
    const parse = host.parse
    host.parse = async (...args) => {
      const draft = await parse(...args)
      draft.invitees.unshift({ query: 'Organizer', personId: 'organizer', candidates: [], selected: null })
      return draft
    }
    const prepared = await scheduler.prepare({ request: 'Book the kickoff with the organizer and Jane.' })
    const recovered = await scheduler.retryReview(legacy.draftId!)
    const approval = await scheduler.approval(legacy.draftId!, 'schedule')
    await scheduler.retry({ draftId: recovered.id, attemptId: failed.attemptId, reviewKey: recovered.reviewKey })
    const retried = await finished(scheduler, recovered.id)
    const receipt = await scheduler.approval(recovered.id, 'schedule')
    const request = { id: crypto.randomUUID(), fields: original, reviewKey: recovered.reviewKey }
    await scheduler.create(request)
    await finished(scheduler, request.id)
    const replay = await schedulerFor(host).create(request)
    assert({
      given: 'a recognized organizer with several addresses and an earlier failed invitation containing their alias',
      should: 'skip their email choice, keep the other guest on recovery and reuse a receipt for a repeated submission',
      actual: [
        prepared.status,
        prepared.questions,
        prepared.invitees.length,
        recovered.fields,
        approval.draft?.fields,
        retried.state,
        receipt.draft?.fields,
        replay.state,
        sent,
      ],
      expected: ['ready', [], 1, FIELDS, FIELDS, 'created', FIELDS, 'created', [FIELDS, FIELDS]],
    })
  }))

test('calendar preparation respects account overrides and the default timezone supplied to interpretation', async () =>
  fixture(async (host) => {
    const parse = host.parse
    let timezone = ''
    host.setup = async () => ({
      accounts: ['work@example.com', 'personal@example.com'],
      date: '2030-05-01',
      timezone: FIELDS.timezone,
    })
    host.parse = async (...args) => {
      timezone = args[1]
      return parse(...args)
    }
    const prepared = await schedulerFor(host).prepare({
      request: 'Meet Jane at 3pm New York time',
      account: 'WORK',
      timezone: 'Europe/Paris',
    })
    assert({
      given: 'an account fragment, default zone and explicit zone in the interpreted request',
      should: 'select the unique account and retain the explicit time zone from the request',
      actual: [prepared.status, prepared.fields.account, timezone, prepared.fields.timezone],
      expected: ['ready', 'work@example.com', 'Europe/Paris', 'America/New_York'],
    })
  }))

test('missing times, past times and unsupported recurrence cannot produce a sendable draft', async () =>
  fixture(async (host, sent) => {
    const parse = host.parse
    const statuses: string[] = []
    const ids: (string | undefined)[] = []
    for (const change of ['missing-time', 'past-time', 'recurrence']) {
      host.parse = async (...args) => {
        const draft = await parse(...args)
        if (change === 'missing-time') draft.fields.time = ''
        if (change === 'past-time') draft.fields.date = '2030-04-01'
        if (change === 'recurrence') draft.unsupported = ['Skipping selected dates in a series is unsupported.']
        return draft
      }
      const prepared = await schedulerFor(host).prepare({ request: 'A meeting request' })
      statuses.push(prepared.status)
      ids.push(prepared.draftId)
    }
    assert({
      given: 'requests that cannot yet become invitations',
      should: 'return questions or unsupported requirements without granting send IDs',
      actual: [statuses, ids.every((id) => id === undefined), sent.length],
      expected: [['needs_input', 'needs_input', 'unsupported'], true, 0],
    })
  }))

test('solo blocks prepare and create without asking for guests or adding conferencing', async () =>
  fixture(async (host, sent) => {
    const parse = host.parse
    for (const organizerOnly of [false, true]) {
      host.parse = async (...args) => ({
        ...(await parse(...args)),
        fields: { ...FIELDS, title: 'Focus time', duration: 120, guests: [] },
        invitees: organizerOnly
          ? [{ query: 'myself', candidates: [], selected: { name: 'Organizer', email: FIELDS.account } }]
          : [],
      })
      const scheduler = schedulerFor(host)
      const prepared = await scheduler.prepare({ request: 'Block off 3–5pm tomorrow for focus time' })
      const approval = await scheduler.approval(prepared.draftId!, 'schedule')
      assert({
        given: organizerOnly ? 'only the organizer in the parsed guest list' : 'a request with no invitees',
        should: 'prepare the full time block and describe creation without invitations or Zoom',
        actual: [
          prepared.status,
          prepared.questions,
          prepared.fields.guests,
          prepared.fields.duration,
          calendarConference(prepared.fields),
          approval.summary.includes('Create this event on your calendar.'),
          approval.summary.includes('Video conferencing: None'),
          approval.summary.includes('send invitations'),
        ],
        expected: ['ready', [], [], 120, 'none', true, true, false],
      })
      await scheduler.send(prepared.draftId!)
      const result = await finished(scheduler, prepared.draftId!)
      await schedulerFor(host).send(prepared.draftId!)
      assert({
        given: 'a saved solo draft and a retry after restarting the scheduler',
        should: 'create once and preserve its exact guest-free fields',
        actual: [result.state, sent.length, sent.at(-1)],
        expected: ['created', organizerOnly ? 2 : 1, prepared.fields],
      })
    }
  }))

test('conferencing is an independent choice from guests and survives exact review and sending', async () =>
  fixture(async (host, sent) => {
    const scheduler = schedulerFor(host)
    for (const fields of [
      { ...FIELDS, conference: 'none' as const },
      { ...FIELDS, guests: [], conference: 'zoom' as const },
    ]) {
      const prepared = await scheduler.review({ fields })
      await scheduler.send(prepared.draftId!)
      assert({
        given: fields.guests.length ? 'guests with no conferencing' : 'a solo event explicitly requesting Zoom',
        should: 'create the reviewed event without forcing the conference choice from the guest count',
        actual: [(await finished(scheduler, prepared.draftId!)).state, sent.at(-1)],
        expected: ['created', fields],
      })
    }
  }))

test('sending a calendar draft rechecks conflicts, and a new preparation can review the changed calendar', async () =>
  fixture(async (host, sent) => {
    const scheduler = schedulerFor(host)
    const first = await scheduler.prepare({ request: 'Meet Jane tomorrow at 3pm' })
    host.availability = async (timing) => availabilityOf(timing, [], ['Could not check Work.'], NOW)
    await scheduler.send(first.draftId!)
    const rejected = await finished(scheduler, first.draftId!)
    const second = await scheduler.prepare({ request: 'Meet Jane tomorrow at 3pm' })
    assert({
      given: 'a calendar check that became incomplete after review',
      should: 'stop the old draft and include the new warning in a fresh review',
      actual: [
        rejected.state,
        sent.length,
        second.status,
        second.availability?.warnings,
        first.draftId !== second.draftId,
      ],
      expected: ['failed', 0, 'ready', ['Could not check Work.'], true],
    })
    await scheduler.send(second.draftId!)
    assert({
      given: 'the same warning accepted by sending the freshly prepared draft',
      should: 'allow the reviewed invitation to proceed',
      actual: [(await finished(scheduler, second.draftId!)).state, sent.length],
      expected: ['created', 1],
    })
  }))

test('a calendar draft with an uncertain save is never sent again', async () =>
  fixture(async (host, sent) => {
    host.create = async (fields, hooks) => {
      await hooks.saving()
      sent.push(fields)
      throw new Error('Lost the Calendar response after Save.')
    }
    const scheduler = schedulerFor(host)
    const prepared = await scheduler.prepare({ request: 'Meet Jane tomorrow at 3pm' })
    await scheduler.send(prepared.draftId!)
    const job = await finished(scheduler, prepared.draftId!)
    const retried = await schedulerFor(host).send(prepared.draftId!)
    const refused = await Promise.all([
      scheduler.retryReview(prepared.draftId!).then(
        () => false,
        () => true,
      ),
      scheduler
        .retry({ draftId: prepared.draftId, attemptId: job.attemptId, reviewKey: prepared.availability!.reviewKey })
        .then(
          () => false,
          () => true,
        ),
    ])
    assert({
      given: 'a failed readback after the invitation may have been saved',
      should: 'keep the uncertain receipt through retry and restart',
      actual: [job.state, retried.state, sent.length, job.retryable, refused],
      expected: ['uncertain', 'uncertain', 1, false, [true, true]],
    })
  }))

test('explicit retries retain the human-edited series across reloads and competing retry requests', async () =>
  fixture(async (host, sent) => {
    const scheduler = schedulerFor(host)
    const original = await scheduler.prepare({ request: 'Meet Jane for Atlas planning.' })
    const edited: CalendarFields = {
      ...FIELDS,
      title: 'Atlas launch review',
      time: '16:15',
      duration: 45,
      guests: [{ name: 'Jane Doe', email: 'jane.work@example.com' }],
      description: 'Review the revised launch proposal.',
      conference: 'none',
      recurrence: { frequency: 'weekly', interval: 2, ends: { type: 'after', count: 8 } },
    }
    const reviewed = await scheduler.review({ fields: edited, assumptions: [] })
    const id = reviewed.draftId!
    host.parse = async () => {
      throw new Error('Recovery must not reinterpret old conversation text.')
    }
    const create = host.create
    let attempts = 0
    host.create = async (...args) => {
      attempts++
      if (attempts === 1) throw new Error('Sign in to the calendar browser.')
      return create(...args)
    }
    await scheduler.send(id)
    const failed = await finished(scheduler, id)
    const retryTime = '2030-05-01T13:00:00Z'
    const restarted = new CalendarScheduler(host, { now: () => retryTime })
    await restarted.send(id)
    const recovery = await restarted.retryReview(id)
    assert({
      given: 'a browser sign-in failure, a restart and the original unedited draft still on disk',
      should: 'retain the exact edited series without saving or parsing again',
      actual: [
        failed.fields,
        failed.retryable,
        recovery.fields,
        recovery.id,
        attempts,
        sent.length,
        original.draftId !== id,
        failed.finishedAt,
        recovery.job?.finishedAt,
      ],
      expected: [edited, true, edited, id, 1, 0, true, calendarInstant(NOW), calendarInstant(NOW)],
    })
    const input = { draftId: id, attemptId: recovery.job!.attemptId, reviewKey: recovery.reviewKey }
    await Promise.all(Array.from({ length: 6 }, () => restarted.retry(input)))
    const created = await finished(restarted, id)
    const later = schedulerFor(host)
    const duplicate = await later.retry(input)
    const receipt = await later.send(id)
    const approval = await later.approval(id, 'schedule')
    assert({
      given: 'concurrent explicit retries, repeated network delivery and another restart',
      should: 'create exactly one edited series, keep the original card ID and return the same receipt thereafter',
      actual: [
        attempts,
        sent,
        created.state,
        duplicate.state,
        receipt.state,
        created.id,
        created.attemptId !== id,
        approval.draft?.fields,
        created.finishedAt,
        duplicate.finishedAt,
      ],
      expected: [
        2,
        [edited],
        'created',
        'created',
        'created',
        id,
        true,
        edited,
        calendarInstant(retryTime),
        calendarInstant(retryTime),
      ],
    })
  }))

test('legacy failure receipts keep their recorded time across reads without rewriting or retrying', async () =>
  fixture(async (host) => {
    let attempts = 0
    host.create = async () => {
      attempts++
      throw new Error('The test provider stopped before Save.')
    }
    const scheduler = schedulerFor(host)
    const prepared = await scheduler.prepare({ request: 'Schedule Atlas planning.' })
    const id = prepared.draftId!
    await scheduler.send(id)
    await finished(scheduler, id)
    const file = `${host.dir}/${id}.json`
    const old = JSON.parse(await readFile(file, 'utf8'))
    delete old.finishedAt
    const legacy = JSON.stringify(old)
    await writeFile(file, legacy)
    const recordedAt = Math.floor((await stat(file)).mtimeMs)
    const reloaded = schedulerFor(host)
    assert({
      given: 'a saved failure from before completion timestamps were stored',
      should: 'use its original receipt time on every read, leaving the receipt and send count unchanged',
      actual: [
        (await reloaded.get(id))?.finishedAt,
        (await reloaded.get(id))?.finishedAt,
        await readFile(file, 'utf8'),
        attempts,
      ],
      expected: [recordedAt, recordedAt, legacy, 1],
    })
  }))

test('retry requires fresh availability review and checks it again immediately before Save', async () =>
  fixture(async (host, sent) => {
    const scheduler = schedulerFor(host)
    const prepared = await scheduler.review({ fields: FIELDS })
    const create = host.create
    host.create = async () => {
      throw new Error('Browser unavailable.')
    }
    await scheduler.send(prepared.draftId!)
    await finished(scheduler, prepared.draftId!)
    const review = await scheduler.retryReview(prepared.draftId!)
    const input = { draftId: review.id, attemptId: review.job!.attemptId, reviewKey: review.reviewKey }
    host.availability = async (timing) => availabilityOf(timing, [], ['Could not check Work.'], NOW)
    const stale = await scheduler.retry(input).then(
      () => '',
      (error: Error) => error.message,
    )
    const refreshed = await scheduler.retryReview(review.id)
    let enteredBrowser = false
    host.create = async (...args) => {
      enteredBrowser = true
      host.availability = async (timing) => availabilityOf(timing, [], ['Could not check Personal.'], NOW)
      return create(...args)
    }
    await scheduler.retry({ ...input, reviewKey: refreshed.reviewKey })
    const stopped = await finished(scheduler, review.id)
    assert({
      given: 'availability changes after review, then changes again inside the browser before Save',
      should: 'require the new warning to be reviewed and prevent an unreviewed write even after retry starts',
      actual: [
        stale.includes('Review the saved draft again'),
        refreshed.availability?.warnings,
        enteredBrowser,
        stopped.state,
        stopped.retryable,
        sent.length,
      ],
      expected: [true, ['Could not check Work.'], true, 'failed', true, 0],
    })
    const current = await scheduler.retryReview(review.id)
    host.create = create
    await scheduler.retry({ draftId: current.id, attemptId: current.job!.attemptId, reviewKey: current.reviewKey })
    assert({
      given: 'the new availability reviewed and accepted on the same saved draft',
      should: 'allow recovery without manufacturing a replacement draft',
      actual: [(await finished(scheduler, review.id)).state, sent],
      expected: ['created', [FIELDS]],
    })
  }))

test('one recurring draft survives restart and creates one native series on repeated send', async () =>
  fixture(async (host, sent) => {
    const originalParse = host.parse
    host.parse = async (...args) => {
      const draft = await originalParse(...args)
      return {
        ...draft,
        fields: { ...draft.fields, recurrence: { frequency: 'weekly', interval: 1, ends: { type: 'never' } } },
      }
    }
    const prepared = await schedulerFor(host).prepare({ request: 'Meet Jane every Friday at 3pm for Atlas planning.' })
    const restored = schedulerFor(host)
    const approval = await restored.approval(prepared.draftId!, 'schedule')
    assert({
      given: 'a weekly request with no end date',
      should: 'prepare one complete series for approval and limit the availability claim to the first date',
      actual: [
        prepared.status,
        prepared.availability?.scope,
        approval.draft?.fields.recurrence,
        approval.summary.includes('Weekly on Friday · No end date'),
        sent.length,
      ],
      expected: ['ready', 'first_occurrence', { frequency: 'weekly', interval: 1, ends: { type: 'never' } }, true, 0],
    })
    await Promise.all([restored.send(prepared.draftId!), restored.send(prepared.draftId!)])
    const result = await finished(restored, prepared.draftId!)
    await schedulerFor(host).send(prepared.draftId!)
    assert({
      given: 'approval, parallel sends and a later retry',
      should: 'create exactly one series and return its existing receipt',
      actual: [result?.state, sent.length, sent[0]?.recurrence],
      expected: ['created', 1, prepared.fields.recurrence],
    })
  }))

test('calendar interpretation schema avoids oneOf so structured-output providers accept recurrence', () => {
  assert({
    given: 'the JSON schema sent to calendar interpretation models',
    should: 'contain no oneOf keywords, which Cerebras structured output rejects',
    actual: JSON.stringify(z.toJSONSchema(parseMeetingSchema)).includes('oneOf'),
    expected: false,
  })
})
