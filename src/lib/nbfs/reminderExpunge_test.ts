import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { Instant, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { planSection } from './listBlocks.ts'
import { expungeReminders, type ReminderExpungeConfig } from './reminderExpunge.ts'
import { ensureReminderExpungeAutomation, REMINDER_EXPUNGE_NAME } from './reminderExpungeSetup.ts'
import { keepReminder, readReminderState, recordReminderCreated } from './reminderState.ts'

async function withNotebook(
  run: (nb: {
    root: string
    config: ReminderExpungeConfig
    automationsDir: string
    writeDay: (ymd: string, body: string) => Promise<string>
    readDay: (ymd: string) => Promise<string>
    remindersOf: (ymd: string) => Promise<string[]>
  }) => Promise<void>,
) {
  const root = await makeTempDir({ prefix: 'sky-reminder-expunge-' })
  const config: ReminderExpungeConfig = {
    DIR_BASE: root,
    DIR_TIME: path.join(root, 'time'),
    DIR_STATE: path.join(root, '.state'),
    FILE_REMINDERS: path.join(root, 'time', 'reminders.md'),
  }
  const automationsDir = path.join(root, 'automations')
  const fileOf = (ymd: string) => path.join(config.DIR_TIME, dayFile(ymd))
  const writeDay = async (ymd: string, body: string) => {
    const file = fileOf(ymd)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, body, 'utf8')
    return file
  }
  const readDay = (ymd: string) => readFile(fileOf(ymd), 'utf8')
  const remindersOf = async (ymd: string) =>
    (planSection(await readDay(ymd), 'Reminders')?.rows ?? []).map((row) => row.raw).filter(Boolean)
  try {
    await run({ root, config, automationsDir, writeDay, readDay, remindersOf })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('expungeReminders respects day-match, quiet hours, idle, and 6-hour active-day grace guards', async () => {
  await withNotebook(async ({ config, writeDay, remindersOf }) => {
    const tz = 'America/Chicago'
    // Day auto-started at 02:00 while sleeping
    await writeDay(
      '2031-04-10',
      `---\nstarted: 02:00\ntz: ${tz}\n---\n\n## Reminders\n\n- Renew passport\n- Clean whiteboard\n- Brand new note\n`,
    )
    await mkdir(path.dirname(config.FILE_REMINDERS!), { recursive: true })
    await writeFile(config.FILE_REMINDERS!, '## EVERY-DAY\n- Clean whiteboard\n', 'utf8')

    // Renew passport was added 4 days ago (well past 72h)
    await recordReminderCreated(
      config.DIR_STATE,
      ['- Renew passport'],
      new ZonedDateTime({ date: '2031-04-06', time: '10:00', timezone: tz }),
      { reset: true },
    )

    // 1. System day != notebook day -> skipped
    const dayMismatch = await expungeReminders({
      config,
      now: new ZonedDateTime({ date: '2031-04-10', time: '16:00', timezone: tz }),
      autoRollover: true,
      expireDays: 3,
      notebookDay: new PlainDate('2031-04-09'),
      idleMs: 1000,
    })

    // 2. Overnight quiet hours (22:30) -> skipped
    const quiet = await expungeReminders({
      config,
      now: new ZonedDateTime({ date: '2031-04-10', time: '22:30', timezone: tz }),
      autoRollover: true,
      expireDays: 3,
      notebookDay: new PlainDate('2031-04-10'),
      idleMs: 1000,
    })

    // 3. Owner idle for 45 minutes -> skipped
    const idle = await expungeReminders({
      config,
      now: new ZonedDateTime({ date: '2031-04-10', time: '16:00', timezone: tz }),
      autoRollover: true,
      expireDays: 3,
      notebookDay: new PlainDate('2031-04-10'),
      idleMs: 45 * 60_000,
    })

    // 4. Owner wakes at 08:30 (6h after auto-start 02:00 already passed, but firstActive is 08:30 -> grace ends 14:30)
    const morningWake = await expungeReminders({
      config,
      now: new ZonedDateTime({ date: '2031-04-10', time: '08:30', timezone: tz }),
      autoRollover: true,
      expireDays: 3,
      notebookDay: new PlainDate('2031-04-10'),
      idleMs: 10_000,
    })

    // 5. At 13:30 (5h after firstActive 08:30) -> still within 6h grace window
    const beforeGraceEnd = await expungeReminders({
      config,
      now: new ZonedDateTime({ date: '2031-04-10', time: '13:30', timezone: tz }),
      autoRollover: true,
      expireDays: 3,
      notebookDay: new PlainDate('2031-04-10'),
      idleMs: 10_000,
    })

    // 6. At 14:35 (past 6h grace window, owner active) -> expunges stale ad-hoc reminder, keeps recurring + untracked
    const activeSweep = await expungeReminders({
      config,
      now: new ZonedDateTime({ date: '2031-04-10', time: '14:35', timezone: tz }),
      autoRollover: true,
      expireDays: 3,
      notebookDay: new PlainDate('2031-04-10'),
      idleMs: 10_000,
    })

    assert({
      given: 'an overdue ad-hoc reminder, a recurring reminder, and an untracked reminder across guarded windows',
      should:
        'hold off during mismatch, quiet hours, idle, and the 6h awake grace window, then expunge only the stale ad-hoc item',
      actual: {
        outcomes: [
          dayMismatch.outcome,
          quiet.outcome,
          idle.outcome,
          morningWake.outcome,
          beforeGraceEnd.outcome,
          activeSweep.outcome,
        ],
        expunged: activeSweep.expunged,
        remaining: await remindersOf('2031-04-10'),
      },
      expected: {
        outcomes: ['nothing', 'nothing', 'nothing', 'nothing', 'nothing', 'acted'],
        expunged: ['Renew passport'],
        remaining: ['Clean whiteboard', 'Brand new note'],
      },
    })
  })
})

test('headless reminder expiry uses day start without waiting for keyboard activity', async () => {
  await withNotebook(async ({ config, writeDay, remindersOf }) => {
    const ymd = '2031-04-10'
    await writeDay(ymd, '---\nstarted: 00:00\ntz: UTC\n---\n\n## Reminders\n\n- Review Atlas\n')
    await recordReminderCreated(config.DIR_STATE, ['- Review Atlas'], new ZonedDateTime('2031-04-01T10:00', 'UTC'), {
      reset: true,
    })
    const sweep = (time: string) =>
      expungeReminders({
        config: { ...config, HEADLESS: true },
        now: new ZonedDateTime({ date: ymd, time, timezone: 'UTC' }),
        autoRollover: true,
        expireDays: 3,
        idleMs: null,
        notebookDay: new PlainDate(ymd),
      })
    assert({
      given: 'an unattended notebook with no last input and an expired reminder',
      should: 'keep quiet hours and allow the daytime sweep',
      actual: [(await sweep('02:15')).outcome, (await sweep('09:15')).outcome, await remindersOf(ymd)],
      expected: ['nothing', 'acted', []],
    })
  })
})

test('keepReminder resets the 3-day clock and protects a reminder from expunge', async () => {
  await withNotebook(async ({ config, writeDay, remindersOf }) => {
    const tz = 'UTC'
    await writeDay('2031-04-10', '---\nstarted: 08:00\ntz: UTC\n---\n\n## Reminders\n\n- Renew passport\n')
    await recordReminderCreated(
      config.DIR_STATE,
      ['- Renew passport'],
      new ZonedDateTime({ date: '2031-04-06', time: '09:00', timezone: tz }),
      { reset: true },
    )
    const now = new ZonedDateTime({ date: '2031-04-10', time: '15:00', timezone: tz })
    const kept = await keepReminder(config.DIR_STATE, '- Renew passport', now)
    const sweep = await expungeReminders({
      config,
      now,
      autoRollover: true,
      expireDays: 3,
      notebookDay: new PlainDate('2031-04-10'),
      idleMs: 5_000,
    })
    assert({
      given: 'an overdue reminder that the owner explicitly kept',
      should: 'preserve its previous metadata for undo and keep it from being expunged',
      actual: {
        hadPrevious: Boolean(kept.previous?.createdAt),
        outcome: sweep.outcome,
        reminders: await remindersOf('2031-04-10'),
      },
      expected: {
        hadPrevious: true,
        outcome: 'nothing',
        reminders: ['Renew passport'],
      },
    })
  })
})

test('legacy v1 ages.json migrates cleanly to v2 metadata on read', async () => {
  await withNotebook(async ({ config }) => {
    const agesFile = path.join(config.DIR_STATE, 'reminders', 'ages.json')
    await mkdir(path.dirname(agesFile), { recursive: true })
    await writeFile(agesFile, JSON.stringify({ version: 1, firstSeen: { 'Renew passport': '2031-04-07' } }), 'utf8')
    const state = await readReminderState(config.DIR_STATE, 'UTC')
    assert({
      given: 'a legacy v1 ages.json containing only date strings',
      should: 'upgrade entries into v2 metadata carrying createdAt and firstSeen',
      actual: state.items['Renew passport'],
      expected: {
        createdAt: Instant.from('2031-04-07T00:00:00Z').toString(),
        firstSeen: '2031-04-07',
      },
    })
  })
})

test('ensureReminderExpungeAutomation installs once, respects pauses and user deletion, and recreates on force', async () => {
  await withNotebook(async ({ config, automationsDir }) => {
    const first = await ensureReminderExpungeAutomation(automationsDir, config.DIR_STATE, '2031-04-10')
    const file = path.join(automationsDir, `${REMINDER_EXPUNGE_NAME}.md`)
    const initial = await readFile(file, 'utf8')
    await writeFile(file, initial.replace('status: active', 'status: paused'), 'utf8')

    const second = await ensureReminderExpungeAutomation(automationsDir, config.DIR_STATE, '2031-04-11')
    const afterSecond = await readFile(file, 'utf8')

    // Deleting the charter after install is respected on normal boot checks
    await rm(file)
    const afterDelete = await ensureReminderExpungeAutomation(automationsDir, config.DIR_STATE, '2031-04-12')
    const forced = await ensureReminderExpungeAutomation(automationsDir, config.DIR_STATE, '2031-04-12', {
      force: true,
    })

    assert({
      given: 'system automation setup across boot, pause, manual delete, and forced re-enable',
      should: 'create an hourly system charter once, preserve pauses, respect deletion, and restore on force',
      actual: {
        first,
        hasKindAndEvery: initial.includes('kind: system') && initial.includes('every: 1h'),
        second,
        keptPause: afterSecond.includes('status: paused'),
        afterDelete,
        forced,
      },
      expected: {
        first: { created: true, name: 'reminder-expunge' },
        hasKindAndEvery: true,
        second: { created: false, name: 'reminder-expunge' },
        keptPause: true,
        afterDelete: { created: false, name: 'reminder-expunge' },
        forced: { created: true, name: 'reminder-expunge' },
      },
    })
  })
})
