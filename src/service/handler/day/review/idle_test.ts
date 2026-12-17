import { rm } from 'node:fs/promises'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { calendarDayStart } from '#universal/dates/nbdt/mod.ts'
import { ReviewIdle } from './idle.ts'

const HOUR = 3_600_000,
  MIN = 60_000,
  SEC = 1000
const DAY = '2030-06-17',
  TODAY = '2030-06-18'
const TIMEZONE = 'America/Chicago'
const MIDNIGHT = calendarDayStart(TODAY, TIMEZONE)
const EVENING = MIDNIGHT - 4 * HOUR

function sample(
  idle: ReviewIdle,
  now: number,
  idleMs: number | null,
  { notebookDay = DAY, hours = 5, wokeAt }: { notebookDay?: string; hours?: number; wokeAt?: number | null } = {},
) {
  return idle.sample({ now, idleMs, notebookDay, timezone: TIMEZONE, hours, wokeAt })
}

async function waitForStart(idle: ReviewIdle) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const start = await idle.startStatus(DAY)
    if (start?.status !== 'running') return start
    await Bun.sleep(10)
  }
  throw new Error('The automatic start did not finish.')
}

test('review waits for a real return across dates and stays offered until acknowledged', async () => {
  const dir = await makeTempDir({ prefix: 'sky-review-idle-' })
  try {
    const idle = new ReviewIdle(dir)
    await sample(idle, EVENING, 0)
    await sample(idle, EVENING + 6 * HOUR, 6 * HOUR)
    assert({
      given: 'a sleeping computer after midnight',
      should: 'wait for input',
      actual: (await idle.status()).pending,
      expected: null,
    })
    await sample(idle, EVENING + 6 * HOUR + SEC, 0)
    const tabs = await Promise.all([idle.status(), idle.status()])
    await idle.acknowledge(DAY)
    assert({
      given: 'two browser tabs on returning, then a choice in one of them',
      should: 'offer the old day to both until the choice',
      actual: [tabs.map((tab) => tab.pending), (await idle.status()).pending],
      expected: [[DAY, DAY], null],
    })
    await sample(idle, EVENING + 12 * HOUR, 0)
    assert({
      given: 'another idle gap on the same unstarted day',
      should: 'respect dismissal',
      actual: (await idle.status()).pending,
      expected: null,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('idle uses configured hours, rejects same-date naps and unsupported samples, and survives sleep', async () => {
  const dir = await makeTempDir({ prefix: 'sky-review-idle-' })
  try {
    const idle = new ReviewIdle(dir)
    await sample(idle, EVENING, 0, { hours: 2 })
    await sample(idle, EVENING + 3 * HOUR, 0, { hours: 2 })
    await sample(idle, EVENING + 4 * HOUR, 0, { hours: 2 })
    await sample(idle, EVENING + 6 * HOUR, null, { hours: 2 })
    assert({
      given: 'a same-day nap, short break, and unsupported sample',
      should: 'not prompt',
      actual: await idle.status(),
      expected: { pending: null, supported: false },
    })
    await sample(idle, EVENING + 7 * HOUR, 0, { hours: 2 })
    assert({
      given: 'sampling suspended with the computer',
      should: 'recognize the return',
      actual: (await idle.status()).pending,
      expected: DAY,
    })
    await sample(idle, EVENING + 7 * HOUR + SEC, 0, { hours: 0 })
    assert({
      given: 'automatic prompting disabled',
      should: 'clear a pending popup',
      actual: (await idle.status()).pending,
      expected: null,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('restart needs observed idle evidence instead of treating service downtime as sleep', async () => {
  const dir = await makeTempDir({ prefix: 'sky-review-idle-' })
  try {
    await sample(new ReviewIdle(dir), EVENING, 0)
    const restarted = new ReviewIdle(dir)
    await sample(restarted, EVENING + 6 * HOUR, 0)
    assert({
      given: 'service stopped while the computer may have been active',
      should: 'not infer idle from downtime',
      actual: (await restarted.status()).pending,
      expected: null,
    })
    await sample(restarted, EVENING + 12 * HOUR, 6 * HOUR)
    const afterSleep = new ReviewIdle(dir)
    await sample(afterSleep, EVENING + 12 * HOUR + SEC, 0)
    assert({
      given: 'idle observed before a restart',
      should: 'remember the return',
      actual: (await afterSleep.status()).pending,
      expected: DAY,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a closed computer waking itself through the night stays away until a key is pressed after a wake', async () => {
  const dir = await makeTempDir({ prefix: 'sky-review-idle-' })
  try {
    const idle = new ReviewIdle(dir)
    // Evening: at the keys two seconds ago, on a computer awake since the morning.
    const evening = EVENING
    await sample(idle, evening, 2 * SEC, { wokeAt: evening - 12 * HOUR })
    // Night: a background wake every fifteen minutes. The idle timer stops while the computer sleeps,
    // so at each wake it reads only the seconds spent awake since that last key press.
    let awake = 5 * SEC
    for (let wake = evening + 15 * MIN; wake < evening + 10 * HOUR; wake += 15 * MIN) {
      awake += 4 * SEC
      await sample(idle, wake + 4 * SEC, awake, { wokeAt: wake })
    }
    // A notification lights the screen for twenty seconds with nobody there.
    const lit = evening + 10 * HOUR
    await sample(idle, lit + 20 * SEC, awake + 20 * SEC, { wokeAt: lit })
    // Morning: the key press that wakes the computer is stamped with the wake itself, and a reading
    // taken before the wake is stamped has no wake time at all.
    const morning = lit + 5 * MIN
    await sample(idle, morning + 1500, 1500, { wokeAt: morning })
    await sample(idle, morning + 2 * SEC, 2 * SEC, { wokeAt: null })
    const asleep = await idle.status()
    // The next key press, eight seconds after the wake.
    const back = await sample(idle, morning + 15 * SEC, 7 * SEC, { wokeAt: morning })
    assert({
      given: 'ten hours of background wakes, a notification, and the wake itself, then a key pressed after the wake',
      should: 'count the whole night as away and offer the review at that key press',
      actual: [asleep, back, await idle.status()],
      expected: [
        { pending: null, supported: false },
        { awayMs: 10 * HOUR + 5 * MIN + 10 * SEC, offered: DAY },
        { pending: DAY, supported: true },
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('restarts while the computer sleeps keep the hours away already seen', async () => {
  const dir = await makeTempDir({ prefix: 'sky-review-idle-' })
  try {
    const evening = EVENING
    await sample(new ReviewIdle(dir), evening, 2 * SEC, { wokeAt: evening - 12 * HOUR })
    // The service restarts inside a background wake six hours in, and again before morning.
    const night = evening + 6 * HOUR
    await sample(new ReviewIdle(dir), night + 4 * SEC, 40 * SEC, { wokeAt: night })
    const restarted = new ReviewIdle(dir)
    const morning = evening + 10 * HOUR
    const back = await sample(restarted, morning + 15 * SEC, 7 * SEC, { wokeAt: morning })
    assert({
      given: 'two restarts during the night, the first having seen six hours away',
      should: 'offer the review at the first key press after the morning wake',
      actual: [back?.offered, (await restarted.status()).pending],
      expected: [DAY, DAY],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

for (const { lastInput, cutoff, expectedTime } of [
  { lastInput: MIDNIGHT - 7 * HOUR, cutoff: MIDNIGHT, expectedTime: '00:00' },
  { lastInput: MIDNIGHT - HOUR, cutoff: MIDNIGHT + 4 * HOUR, expectedTime: '04:00' },
]) {
  test(`automatic start uses the later of midnight and the idle cutoff (${expectedTime})`, async () => {
    const dir = await makeTempDir({ prefix: 'sky-auto-start-' })
    const starts: string[] = []
    const idle = new ReviewIdle(dir, async (when) => {
      starts.push(when.plainDateTime.toString(), when.timezone)
    })
    try {
      await sample(idle, lastInput, 0)
      await sample(idle, cutoff - SEC, cutoff - SEC - lastInput)
      const before = starts.length
      const sampled = cutoff + 15 * MIN
      await sample(idle, sampled, sampled - lastInput)
      await waitForStart(idle)
      await sample(idle, sampled + SEC, sampled + SEC - lastInput)
      const whileAway = await idle.status()
      const back = await sample(idle, sampled + 10 * MIN, 0, { notebookDay: TODAY })
      assert({
        given: 'both conditions in either order, a delayed idle sample, and a return after the clock moved',
        should: 'start once at the cutoff and offer the previous day on return',
        actual: [before, starts, whileAway, back?.offered, (await idle.status()).pending],
        expected: [
          0,
          [`${TODAY} ${expectedTime}`, TIMEZONE],
          { pending: null, supported: true, startedDay: TODAY },
          DAY,
          DAY,
        ],
      })
    } finally {
      await waitForStart(idle)
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test('a sleeping Mac can recover the cutoff from its saved last input', async () => {
  const dir = await makeTempDir({ prefix: 'sky-auto-start-sleep-' })
  const evening = MIDNIGHT - HOUR
  const wake = MIDNIGHT + 8 * HOUR
  const starts: string[] = []
  const idle = new ReviewIdle(dir, async (when) => {
    starts.push(when.plainDateTime.toString())
  })
  try {
    await sample(new ReviewIdle(dir), evening, 0, { wokeAt: evening - 12 * HOUR })
    await sample(idle, wake + SEC, 10 * MIN, { wokeAt: wake })
    await waitForStart(idle)
    assert({
      given: 'a service restart on wake and a sleep-paused idle clock',
      should: 'use the overnight cutoff and leave the review unoffered until return',
      actual: [starts, (await idle.status()).pending],
      expected: [[`${TODAY} 04:00`], null],
    })
  } finally {
    await waitForStart(idle)
    await rm(dir, { recursive: true, force: true })
  }
})

test('input before the cutoff cancels that idle gap and zero disables automatic start', async () => {
  const dir = await makeTempDir({ prefix: 'sky-auto-start-disabled-' })
  let starts = 0
  const idle = new ReviewIdle(dir, async () => {
    starts++
  })
  try {
    await sample(idle, MIDNIGHT - HOUR, 0)
    await sample(idle, MIDNIGHT + 4 * HOUR + MIN, 2 * MIN)
    await sample(idle, MIDNIGHT + 12 * HOUR, 8 * HOUR, { hours: 0 })
    assert({
      given: 'a poll after the cutoff but input from just before it, followed by a disabled idle threshold',
      should: 'leave the current notebook day in place',
      actual: [starts, await idle.startStatus(DAY)],
      expected: [0, null],
    })
  } finally {
    await waitForStart(idle)
    await rm(dir, { recursive: true, force: true })
  }
})

test('the moment the owner left for the night outlasts their return', async () => {
  const dir = await makeTempDir({ prefix: 'sky-last-left-' })
  const evening = MIDNIGHT - HOUR
  const idle = new ReviewIdle(dir, async () => {})
  try {
    await sample(idle, evening, 0)
    const beforeTheStart = await idle.lastLeft()
    await sample(idle, MIDNIGHT + 5 * HOUR, 6 * HOUR)
    await waitForStart(idle)
    const overnight = await idle.lastLeft()
    await sample(idle, MIDNIGHT + 8 * HOUR, 0, { notebookDay: TODAY })
    assert({
      given: 'a last key press an hour before midnight, a day that starts on its own, and a morning back at the keys',
      should: 'name the evening’s last input for the day it ended, through the return',
      actual: [beforeTheStart, overnight, await idle.lastLeft()],
      expected: [null, { day: DAY, at: evening }, { day: DAY, at: evening }],
    })
  } finally {
    await waitForStart(idle)
    await rm(dir, { recursive: true, force: true })
  }
})
