import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import dayFile from './dayFile.ts'
import fetchNow from './fetchNow.ts'
import fetchNowSync from './fetchNowSync.ts'

// Helper to create a temp directory with day files
function createTestDir(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetchNow-test-'))
  return tmpDir
}

// Helper to create a day file in the test directory
function createDayFile(timeDir: string, date: Date, options: { started?: string; tz?: string } = {}): void {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const ymd = `${year}-${month}-${day}`

  const dayPath = path.join(timeDir, dayFile(ymd))
  const dir = path.dirname(dayPath)
  fs.mkdirSync(dir, { recursive: true })

  const dayShort = date.toLocaleDateString('en-us', { weekday: 'short' })

  let yaml = '---\n'
  if (options.started) yaml += `started: "${options.started}"\n`
  if (options.tz) yaml += `tz: ${options.tz}\n`
  yaml += '---\n'

  const markdown = `${yaml}\n# **${ymd} - ${dayShort}**\n`
  fs.writeFileSync(dayPath, markdown)
}

// Helper to clean up test directory
function cleanupTestDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}

test('fetchNow - returns current day when day is started', async () => {
  const testDir = createTestDir()

  try {
    const today = new Date()
    createDayFile(testDir, today, { started: '08:00', tz: 'America/Chicago' })

    const mockNow = new ZonedDateTime(today, 'America/Chicago')
    const result = await fetchNow({ timeDir: testDir, now: mockNow })

    assert({
      given: 'a started day file for today',
      should: 'return a ZonedDateTime with the day timezone',
      actual: result.timezone,
      expected: 'America/Chicago',
    })
  } finally {
    cleanupTestDir(testDir)
  }
})

test('fetchNow - finds previous started day when today not started', async () => {
  const testDir = createTestDir()

  try {
    const today = new Date()
    const yesterday = new Date(today)
    yesterday.setDate(yesterday.getDate() - 1)

    // Only create yesterday's file with started
    createDayFile(testDir, yesterday, { started: '09:00', tz: 'America/New_York' })

    const mockNow = new ZonedDateTime(today, 'America/Chicago')
    const result = await fetchNow({ timeDir: testDir, now: mockNow })

    assert({
      given: 'no started day today but yesterday is started',
      should: 'return timezone from yesterday',
      actual: result.timezone,
      expected: 'America/New_York',
    })
  } finally {
    cleanupTestDir(testDir)
  }
})

test('fetchNow - throws when no day files exist', async () => {
  const testDir = createTestDir()

  try {
    // Empty directory - no day files at all
    const today = new Date()
    const mockNow = new ZonedDateTime(today, 'America/Chicago')

    let threw = false
    try {
      await fetchNow({ timeDir: testDir, now: mockNow })
    } catch {
      threw = true
    }

    assert({
      given: 'empty directory with no day files',
      should: 'throw an error',
      actual: threw,
      expected: true,
    })
  } finally {
    cleanupTestDir(testDir)
  }
})

test('fetchNow - throws when day files exist but none was ever started', async () => {
  const testDir = createTestDir()

  try {
    // A day prepared by a task move, never started: the walk back finds nothing started
    const today = new Date()
    createDayFile(testDir, today, { tz: 'America/Chicago' })
    const mockNow = new ZonedDateTime(today, 'America/Chicago')

    let message = ''
    try {
      await fetchNow({ timeDir: testDir, now: mockNow })
    } catch (error) {
      message = (error as Error).message
    }

    assert({
      given: "today's day file with no started: time and no started day before it",
      should: 'throw instead of reading the file as a clock a year of hours ahead',
      actual: message,
      expected: 'Unable to compute the current date / time: no day has been started.',
    })
  } finally {
    cleanupTestDir(testDir)
  }
})

test('fetchNow - uses default timezone when tz not specified', async () => {
  const testDir = createTestDir()

  try {
    const today = new Date()
    createDayFile(testDir, today, { started: '08:00' }) // no tz specified

    const mockNow = new ZonedDateTime(today, 'America/Los_Angeles')
    const result = await fetchNow({ timeDir: testDir, now: mockNow })

    assert({
      given: 'a day file without tz field',
      should: 'default to America/Chicago',
      actual: result.timezone,
      expected: 'America/Chicago',
    })
  } finally {
    cleanupTestDir(testDir)
  }
})

test('fetchNow - calculates extended hours when past midnight', async () => {
  const testDir = createTestDir()

  try {
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    createDayFile(testDir, yesterday, { started: '08:00', tz: 'America/Chicago' })

    // Mock "now" as 2 AM the next day (which is 26:00 in extended hours)
    const todayAt2am = new Date(yesterday)
    todayAt2am.setDate(todayAt2am.getDate() + 1)
    todayAt2am.setHours(2, 0, 0, 0)

    const mockNow = new ZonedDateTime(todayAt2am, 'America/Chicago')
    const result = await fetchNow({ timeDir: testDir, now: mockNow })

    // The hours should be > 24 since we're past midnight from the started day
    const hours = parseInt(result.time.split(':')[0])

    assert({
      given: 'current time is past midnight from started day',
      should: 'return extended hours (> 24)',
      actual: hours >= 24,
      expected: true,
    })
  } finally {
    cleanupTestDir(testDir)
  }
})

test('the calendar clock is independent of the most recently started file', async () => {
  const timeDir = createTestDir()
  try {
    const now = new ZonedDateTime('2031-01-01T00:15', 'Pacific/Auckland')
    const readings = async (headless: boolean) => {
      const options = { timeDir, now, headless }
      return [await fetchNow(options), fetchNowSync(options)].map((value) => [value.date, value.time, value.timezone])
    }
    const fresh = await readings(true)
    const file = path.join(timeDir, dayFile('2030-12-31'))
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(file, '---\nstarted: 08:00\ntz: Pacific/Auckland\n---\n\n# **2030-12-31 - Tue**\n')
    const calendar = ['2031-01-01', '00:15', 'Pacific/Auckland']
    const personal = ['2030-12-31', '24:15', 'Pacific/Auckland']
    assert({
      given: 'an empty notebook or a previous open day at the year boundary',
      should: 'return the calendar date headlessly and retain personal extended hours in both readers',
      actual: [fresh, await readings(true), await readings(false)],
      expected: [
        [calendar, calendar],
        [calendar, calendar],
        [personal, personal],
      ],
    })
  } finally {
    cleanupTestDir(timeDir)
  }
})
