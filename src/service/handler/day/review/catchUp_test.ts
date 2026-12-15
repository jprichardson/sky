import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { TrackingStore } from '#lib/tracking/store.ts'
import { DAY_REVIEW_DEFAULTS } from '#shared/config/loader.ts'
import type { DayReviewConfig } from '#shared/config/types.ts'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { Instant, instantNow, PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { holding } from '../../../activity.ts'
import { StreaksStore } from '../../streaks/store.ts'
import { createDayRoutes, type DayRoutesOptions, type DayView } from '../mod.ts'
import { ReviewIdle } from './idle.ts'
import { createReviewRoutes } from './routes.ts'
import type { CatchUpView, ReviewRuntime, ReviewView } from './types.ts'

async function makeFixture(initialSettings: Partial<DayReviewConfig> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-catchup-test-'))
  const timeDir = path.join(root, 'time')
  const stateDir = path.join(root, '.state/day-review')
  const todayYmd = '2030-06-18'
  let settings: DayReviewConfig = { ...DAY_REVIEW_DEFAULTS, ...initialSettings }

  const writeDayFile = async (ymd: string, extra = '') => {
    const file = path.join(timeDir, dayFile(ymd))
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(
      file,
      `---
started: 08:00
tz: America/Chicago
---

## Professional Todos

- Review Atlas notes

## Streaks

- Read a chapter
${extra}`,
    )
    return file
  }

  // Three open past days: 10 days ago (for meeting expiry), 2 days ago, and yesterday.
  await writeDayFile('2030-06-08')
  await writeDayFile('2030-06-16')
  await writeDayFile('2030-06-17')
  await writeDayFile(todayYmd)

  const streaks = new StreaksStore(
    {
      root,
      timeDir,
      streaksDir: path.join(root, 'streaks'),
      stateDir: path.join(root, '.state/streaks'),
      dayStateDir: path.join(root, '.state/day-planning'),
    },
    async () => new PlainDateTime({ date: todayYmd, time: '10:00' }),
    async () => 'Personal',
    () => settings.autoRefreshSummaries,
  )
  await streaks.create({
    title: 'Read a chapter',
    rule: 'Read one chapter.',
    schedule: 'daily',
    start: '2030-06-01',
  })

  const tracking = new TrackingStore(
    {
      root,
      timeDir,
      trackingDir: path.join(root, 'tracking'),
      dataTrackingDir: path.join(root, 'data/tracking'),
      stateDir: path.join(root, '.state/tracking'),
    },
    async () => ({ date: new PlainDate(todayYmd), time: '10:00' }),
  )
  await tracking.create(crypto.randomUUID(), {
    title: 'Deep work',
    question: 'Hours of deep work?',
    category: 'Work',
    ask: 'evening',
    schedule: 'daily',
    columns: [{ name: 'hours', type: 'number' }],
    start: '2030-06-01',
    end: null,
    markdown: '',
  })

  const calls: string[] = []
  const idle = new ReviewIdle(stateDir)
  const runtime: ReviewRuntime = {
    status: () => idle.status(),
    acknowledge: (day) => idle.acknowledge(day),
    recaps: async () => [{ id: 'slack', title: 'Slack recap', saved: false }],
    recap: async (id, ymd) => {
      calls.push(`recap:${id}:${ymd}`)
      return 'Saved.'
    },
    summarize: async (ymd, _signal, opts) => {
      calls.push(`${opts?.force ? 'refresh' : 'summarize'}:${ymd}`)
      const summaryPath = path.join(timeDir, dayDir(ymd), 'summary.md')
      await writeFile(
        summaryPath,
        `---\nsummary: ${opts?.force ? 'Refreshed summary' : 'Initial summary'}\n---\n\n## Day at a Glance\n\n### ${opts?.force ? 'Updated headline' : 'Initial headline'}\n\nAtlas work moved forward.\n`,
      )
    },
  }

  const dayOptions: DayRoutesOptions = {
    timeDir,
    markdownBaseDir: root,
    today: () => new PlainDate(todayYmd),
    planningToday: () => new PlainDate(todayYmd),
    now: () => new ZonedDateTime({ date: todayYmd, time: '10:00', timezone: 'America/Chicago' }),
    ownerNames: [],
    files: { userDataDir: path.join(root, '.state'), timeDir, markdownBaseDir: root },
    dayReviewSettings: () => settings,
    refreshSummary: (ymd, signal) => runtime.summarize(ymd, signal, { force: true }),
  }
  const dayRoutes = createDayRoutes(dayOptions)
  const reviewRoutes = createReviewRoutes({
    day: dayOptions,
    dayRoutes,
    stateDir,
    runtime,
    dayReviewSettings: () => settings,
    streaks,
    tracking,
    schedule: async (date) => ({
      read: true,
      errors: [],
      meetings: [
        {
          title: `Sync ${date.ymd}`,
          start: '10:00',
          end: '10:30',
          allDay: false,
          who: ['Jane Doe'],
          joinUrl: null,
          state: 'past',
          record: null,
        },
      ],
    }),
  })

  const postReview = (route: string, body: unknown = {}) =>
    reviewRoutes.request(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  return {
    root,
    timeDir,
    todayYmd,
    calls,
    dayRoutes,
    reviewRoutes,
    streaks,
    tracking,
    postReview,
    setSettings: (patch: Partial<DayReviewConfig>) => {
      settings = { ...settings, ...patch }
    },
    dispose: async () => {
      for (let i = 0; i < 300 && holding().some((h) => h.includes('catch-up') || h.includes('reviewing')); i++) {
        await Bun.sleep(10)
      }
      await rm(root, { recursive: true, force: true })
    },
  }
}

test('all recovery features stay disabled by default and leave existing locks intact', async () => {
  const f = await makeFixture()
  try {
    const todayView = (await (await f.dayRoutes.request('/')).json()) as DayView
    const catchUp = (await (await f.reviewRoutes.request('/catch-up')).json()) as CatchUpView
    const closeAttempt = await f.postReview('/catch-up/close-all', {})
    const oldReview = (await (await f.reviewRoutes.request('/2030-06-08')).json()) as ReviewView

    // Summarize 2030-06-17 and verify default read-only lock + refresh refusal.
    await writeFile(path.join(f.timeDir, dayDir('2030-06-17'), 'summary.md'), '# Summary\n')
    const refreshAttempt = await f.dayRoutes.request('/2030-06-17/summary/refresh', { method: 'POST' })
    const itemAttempt = await f.dayRoutes.request('/2030-06-17/item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list: 'Professional Todos', raw: 'Review Atlas notes', done: true }),
    })

    assert({
      given: 'default config with all recovery toggles off',
      should: 'hide Catch-Up, refuse catch-up & refresh writes, keep old meetings, and keep summarized days read-only',
      actual: [
        todayView.catchUp ?? null,
        todayView.allowSummarizedEdits ?? false,
        catchUp.enabled,
        catchUp.days,
        closeAttempt.status,
        oldReview.items.some((i) => i.kind === 'meeting' && i.title === 'Sync 2030-06-08'),
        refreshAttempt.status,
        itemAttempt.status,
      ],
      expected: [null, false, false, [], 409, true, 409, 409],
    })
  } finally {
    await f.dispose()
  }
})

test('meetingExpireDays drops expired unfiled meetings in Day Review and Catch-Up while keeping recent ones', async () => {
  const f = await makeFixture({ meetingExpireDays: 7, multiDayCatchUp: true })
  try {
    const oldReview = (await (await f.reviewRoutes.request('/2030-06-08')).json()) as ReviewView
    const recentReview = (await (await f.reviewRoutes.request('/2030-06-17')).json()) as ReviewView
    const catchUp = (await (await f.reviewRoutes.request('/catch-up')).json()) as CatchUpView

    assert({
      given: 'meetingExpireDays set to 7 with open days 10d, 2d, and 1d old',
      should: 'declare the 10-day-old meeting dead while surfacing the 2-day and 1-day meetings',
      actual: [
        oldReview.items.filter((i) => i.kind === 'meeting').length,
        recentReview.items.filter((i) => i.kind === 'meeting').map((i) => i.title),
        catchUp.expiredMeetingsCount,
        catchUp.meetings.map((m) => m.title),
      ],
      expected: [0, ['Sync 2030-06-17'], 1, ['Sync 2030-06-16', 'Sync 2030-06-17']],
    })
  } finally {
    await f.dispose()
  }
})

test('autoRefreshSummaries unlocks late edits, detects stale summary.md, and refreshes it in place', async () => {
  const f = await makeFixture({ autoRefreshSummaries: true })
  try {
    const dayDirPath = path.join(f.timeDir, dayDir('2030-06-17'))
    const summaryPath = path.join(dayDirPath, 'summary.md')
    const baseSec = Math.floor(Instant.from(instantNow()).epochMilliseconds / 1_000) - 600
    await writeFile(summaryPath, '## Day at a Glance\n\n### Old headline\n\nEarlier text.\n')
    await utimes(summaryPath, baseSec, baseSec)

    // Late task edit + late streak completion both succeed on the summarized day.
    const itemEdit = await f.dayRoutes.request('/2030-06-17/item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list: 'Professional Todos', raw: 'Review Atlas notes', done: true }),
    })
    await f.streaks.completion('read-a-chapter', { date: '2030-06-17', done: true, expectedDone: false })

    // Late meeting file arrives after summary.md -> summary is marked stale.
    const lateMeeting = path.join(dayDirPath, 'actions', 'meetings', '14-00_Atlas.md')
    await mkdir(path.dirname(lateMeeting), { recursive: true })
    await writeFile(lateMeeting, '# Atlas sync\n')
    await utimes(lateMeeting, baseSec + 60, baseSec + 60)

    const staleView = (await (await f.dayRoutes.request('/2030-06-17')).json()) as DayView
    const refreshedResp = await f.dayRoutes.request('/2030-06-17/summary/refresh', { method: 'POST' })
    const refreshedView = (await refreshedResp.json()) as DayView
    const updatedDayMd = await readFile(path.join(f.timeDir, dayFile('2030-06-17')), 'utf8')

    assert({
      given: 'Refreshable closed days enabled with a late edit, streak completion, and meeting note',
      should: 'allow edits, mark summary stale, refresh summary.md via force, and clear staleness',
      actual: [
        itemEdit.status,
        updatedDayMd.includes('~~Review Atlas notes~~'),
        updatedDayMd.includes('~~Read a chapter~~'),
        staleView.allowSummarizedEdits,
        staleView.canRefreshSummary,
        staleView.summary?.stale,
        refreshedResp.status,
        refreshedView.summary?.headline,
        refreshedView.summary?.stale,
        f.calls,
      ],
      expected: [true ? 200 : 0, true, true, true, true, true, 200, 'Updated headline', false, ['refresh:2030-06-17']],
    })
  } finally {
    await f.dispose()
  }
})

test('Multi-day Catch-Up surfaces open days, updates streaks/tracking/meetings, and closes all days in one shot', async () => {
  const f = await makeFixture({ multiDayCatchUp: true, meetingExpireDays: 7 })
  try {
    const todayView = (await (await f.dayRoutes.request('/')).json()) as DayView
    const initial = (await (await f.reviewRoutes.request('/catch-up')).json()) as CatchUpView

    // Toggle a streak on 2030-06-16.
    const afterStreak = (await (
      await f.postReview('/catch-up/streak', {
        name: 'read-a-chapter',
        date: '2030-06-16',
        done: true,
        expectedDone: false,
      })
    ).json()) as CatchUpView

    // Log tracking on 2030-06-17.
    const tracker = afterStreak.trackers[0]!
    const afterTracking = (await (
      await f.postReview('/catch-up/tracking', {
        name: tracker.name,
        date: '2030-06-17',
        values: { hours: '4.5' },
        revision: tracker.revision,
      })
    ).json()) as CatchUpView

    // Skip the unfiled meeting on 2030-06-16.
    const firstMeeting = afterTracking.meetings.find((m) => m.ymd === '2030-06-16')!
    const afterSkip = (await (
      await f.postReview('/catch-up/meeting/skip', { ymd: firstMeeting.ymd, id: firstMeeting.id })
    ).json()) as CatchUpView

    // Close all open days in one shot.
    await f.postReview('/catch-up/close-all', { runMissingRecaps: true })
    let finalView: CatchUpView = afterSkip
    for (let i = 0; i < 200; i++) {
      finalView = (await (await f.reviewRoutes.request('/catch-up')).json()) as CatchUpView
      if (finalView.closing && !finalView.closing.running) break
      await Bun.sleep(10)
    }

    assert({
      given: 'three open past days with Multi-day Catch-Up enabled',
      should: 'surface Catch-Up on Today, persist streak/tracking/skip edits, and close every day cleanly',
      actual: [
        todayView.catchUp?.days,
        initial.days.map((d) => d.ymd),
        afterStreak.streaks[0]?.cells.find((c) => c.ymd === '2030-06-16')?.done,
        afterTracking.trackers[0]?.cells.find((c) => c.ymd === '2030-06-17')?.answered,
        afterSkip.meetings.map((m) => m.title),
        finalView.days.length,
        finalView.closing?.days.map((d) => [d.ymd, d.status]),
        f.calls.includes('recap:slack:2030-06-16') && f.calls.includes('summarize:2030-06-17'),
      ],
      expected: [
        ['2030-06-08', '2030-06-16', '2030-06-17'],
        ['2030-06-08', '2030-06-16', '2030-06-17'],
        true,
        true,
        ['Sync 2030-06-17'],
        0,
        [
          ['2030-06-08', 'done'],
          ['2030-06-16', 'done'],
          ['2030-06-17', 'done'],
        ],
        true,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('already-summarized stale days stay out of Catch-Up and clear staleness on GET /:ymd/summary after refresh', async () => {
  const f = await makeFixture({ multiDayCatchUp: true, meetingExpireDays: 7, autoRefreshSummaries: true })
  try {
    // Mark 2030-06-08 as already summarized + stale with a late meeting note.
    const staleDir = path.join(f.timeDir, dayDir('2030-06-08'))
    const baseSec = Math.floor(Instant.from(instantNow()).epochMilliseconds / 1_000) - 600
    await writeFile(
      path.join(staleDir, 'summary.md'),
      '## Day at a Glance\n\n### Before late notes\n\nInitial recap of Atlas.\n',
    )
    await utimes(path.join(staleDir, 'summary.md'), baseSec, baseSec)
    const lateMeeting = path.join(staleDir, 'actions', 'meetings', '15-00_Atlas.md')
    await mkdir(path.dirname(lateMeeting), { recursive: true })
    await writeFile(lateMeeting, '# Late Atlas notes\n')
    await utimes(lateMeeting, baseSec + 120, baseSec + 120)

    const todayView = (await (await f.dayRoutes.request('/')).json()) as DayView
    const catchUp = (await (await f.reviewRoutes.request('/catch-up')).json()) as CatchUpView
    const beforeSummary = (await (await f.dayRoutes.request('/2030-06-08/summary')).json()) as {
      summary: { headline: string | null; stale?: boolean } | null
    }
    const refreshRes = await f.dayRoutes.request('/2030-06-08/summary/refresh', { method: 'POST' })
    const afterSummary = (await (await f.dayRoutes.request('/2030-06-08/summary')).json()) as {
      summary: { headline: string | null; stale?: boolean } | null
    }

    assert({
      given:
        'an already-summarized stale day alongside two open days with Catch-Up and Refreshable closed days enabled',
      should:
        'exclude the summarized day from Catch-Up and flip GET /:ymd/summary staleness from true to false on refresh',
      actual: {
        todayCatchUpDays: todayView.catchUp?.days,
        catchUpDays: catchUp.days.map((d) => d.ymd),
        staleBefore: beforeSummary.summary?.stale,
        headlineBefore: beforeSummary.summary?.headline,
        refreshStatus: refreshRes.status,
        staleAfter: afterSummary.summary?.stale,
        headlineAfter: afterSummary.summary?.headline,
      },
      expected: {
        todayCatchUpDays: ['2030-06-16', '2030-06-17'],
        catchUpDays: ['2030-06-16', '2030-06-17'],
        staleBefore: true,
        headlineBefore: 'Before late notes',
        refreshStatus: 200,
        staleAfter: false,
        headlineAfter: 'Updated headline',
      },
    })
  } finally {
    await f.dispose()
  }
})
