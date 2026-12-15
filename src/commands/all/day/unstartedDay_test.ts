import { spyOn } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import * as p from '@clack/prompts'
import DecisionsDecideTask from '#commands/all/decisions/decide.ts'
import EmailNewTask from '#commands/all/email/new.ts'
import MiNewTask from '#commands/all/mi/new.ts'
import SlackNewTask from '#commands/all/slack/new.ts'
import StreaksDoneTask from '#commands/all/streaks/done.ts'
import * as geocode from '#commands/all/util/location/fetchGoogleGeocode.ts'
import { CommandResult } from '#commands/mod.ts'
import * as keep from '#service/handler/attachments/keep.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import StreakDocument from '#shared/models/Streak/mod.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { readDay } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { withDayNotebook } from './_testNotebook.ts'
import DayLocationTask from './location.ts'
import DayTimezoneTask from './timezone.ts'

test('decisions:decide creates the day file unstarted with the resolution logged', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const trash = path.join(context.config.DIR_BASE, '.trash')
    const spies = [
      spyOn(p, 'intro').mockImplementation(() => {}),
      spyOn(p, 'outro').mockImplementation(() => {}),
      spyOn(p, 'text').mockResolvedValue('Go with the Atlas vendor.'),
      spyOn(keep, 'defaultTrashDir').mockReturnValue(trash),
    ]
    try {
      const pending = path.join(context.config.DIR_DECISIONS, '2026', 'pending', '04', 'atlas-vendor.md')
      await mkdir(path.dirname(pending), { recursive: true })
      await writeFile(
        pending,
        DecisionDocument.create({ name: 'atlas-vendor', title: 'Pick the Atlas vendor' }).toMarkdown(),
      )
      const when = new PlainDateTime('2026-04-11 10:00')
      const decided = await new DecisionsDecideTask().run({
        args: { name: 'atlas-vendor', when, category: 'Professional Complete' },
        context,
        tasks,
        rawArgs,
      })
      const day = await readDay(when.plainDate, context.config.DIR_TIME)
      const daily = await readFile(path.join(context.config.DIR_TIME, dayFile(when.plainDate)), 'utf8')
      assert({
        given: 'a decision made on a day that has no day file',
        should: 'trash the pending file, write the decided file, and create the day unstarted with the resolution',
        actual: {
          ok: decided.ok,
          trashed: (await readFile(path.join(trash, 'atlas-vendor.md'), 'utf8')).includes('Pick the Atlas vendor'),
          saved: (await readFile(decided.data!.file, 'utf8')).includes('Go with the Atlas vendor.'),
          started: day.started,
          logCount: daily.split('decisions/atlas-vendor -> Decided').length - 1,
        },
        expected: { ok: true, trashed: true, saved: true, started: undefined, logCount: 1 },
      })
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})

test('mi:new creates the day file unstarted with the MI linked', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const when = new PlainDateTime('2026-04-11 08:00')
    const created = await new MiNewTask().run({
      args: {
        summary: 'Ship the Atlas draft',
        ai: false,
        dryRun: false,
        inspect: false,
        depend: false,
        when,
        noAutoTag: true,
        noAutoRel: true,
      },
      context,
      tasks,
      rawArgs,
    })
    const day = await readDay(when.plainDate, context.config.DIR_TIME)
    const daily = await readFile(path.join(context.config.DIR_TIME, dayFile(when.plainDate)), 'utf8')
    assert({
      given: 'an MI saved onto a day that has no day file',
      should: 'create the day unstarted with the MI linked once',
      actual: [created.ok, day.started, daily.split(created.data!.file).length - 1],
      expected: [true, undefined, 1],
    })
  })
})

test('streaks:done creates the day file unstarted with the streak struck', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const day = new PlainDate('2026-04-11')
    const streak = StreakDocument.create({
      name: 'atlas-walk',
      title: 'Atlas walk',
      schedule: 'daily',
      start: new PlainDate('2026-04-01'),
      why: 'A daily walk.',
      createdOn: '2026-04-01',
    })
    await mkdir(path.join(context.config.DIR_STREAKS, 'active'), { recursive: true })
    await writeFile(path.join(context.config.DIR_STREAKS, 'active', 'atlas-walk.md'), streak.toMarkdown())
    const done = await new StreaksDoneTask().run({ args: { name: 'atlas-walk', day }, context, tasks, rawArgs })
    const saved = await readDay(day, context.config.DIR_TIME)
    assert({
      given: 'a streak marked done on a day that has no day file',
      should: 'create the day unstarted with the streak struck',
      actual: [done.ok, saved.started, saved.lists.find((list) => list.title === 'Streaks')?.items],
      expected: [true, undefined, ['~~Atlas walk~~']],
    })
  })
})

test('day:location creates the day file unstarted with the location', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const spies = [
      spyOn(geocode, 'fetchGoogleGeocode').mockResolvedValue({ results: [] }),
      spyOn(geocode, 'assembleGoogleAddressComponents').mockReturnValue({
        country: '',
        country_code: '',
        region: '',
        city: '',
        subcity: '',
        address: '',
      }),
      spyOn(geocode, 'buildPlacePath').mockReturnValue('places/France/Paris'),
    ]
    try {
      const day = new PlainDate('2026-04-11')
      const set = await new DayLocationTask().run({
        args: { day, lat: '48.85837', long: '2.294481', mobile: false },
        context,
        tasks,
        rawArgs,
      })
      const saved = await readDay(day, context.config.DIR_TIME)
      assert({
        given: 'a location set on a day that has no day file',
        should: 'create the day unstarted with the location',
        actual: [set.ok, saved.started, saved.location],
        expected: [true, undefined, 'places/France/Paris'],
      })
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})

test('day:timezone creates the day file unstarted with the timezone', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const runSpy = spyOn(tasks, 'run').mockResolvedValue(CommandResult.success({ iana: 'Europe/Paris' }) as never)
    try {
      const set = await new DayTimezoneTask().run({ args: {}, context, tasks, rawArgs })
      const saved = await readDay(new PlainDate(), context.config.DIR_TIME)
      assert({
        given: 'a timezone set before today has a day file',
        should: 'create the day unstarted with the timezone',
        actual: [set.ok, saved.started, saved.timezone],
        expected: [true, undefined, 'Europe/Paris'],
      })
    } finally {
      runSpy.mockRestore()
    }
  })
})

test('slack:new and email:new create the day file unstarted when landing on a day that has none', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const slackWhen = new PlainDateTime('2026-04-11 00:15')
    const slackMsg = {
      channelId: 'C0ATLAS',
      ts: '1770000000.000001',
      timeLabel: slackWhen.toString(),
      userName: 'Jane Doe',
      text: 'After midnight.',
    }
    const slack = await new SlackNewTask().run({
      args: {
        from: 'Jane Doe',
        to: 'John Smith',
        summary: 'Atlas',
        when: slackWhen,
        category: 'Professional Complete',
        link: 'https://atlas.slack.com/archives/C0ATLAS/p1770000000000001',
        slackMessages: JSON.stringify([slackMsg]),
        noEditor: true,
        noDayLog: false,
        noAutoTag: true,
        noAutoRel: true,
      } as never,
      rawArgs: { _: [], when: slackWhen.toString() },
      context,
      tasks,
    })
    const slackDay = await readDay(slackWhen.plainDate, context.config.DIR_TIME)
    const slackDaily = await readFile(path.join(context.config.DIR_TIME, dayFile(slackWhen.plainDate)), 'utf8')

    const emailWhen = new PlainDateTime('2026-04-12 09:30')
    const email = await new EmailNewTask().run({
      args: {
        from: 'Jane Doe',
        to: 'John Smith',
        subject: 'Atlas kickoff',
        summary: 'Atlas kickoff',
        when: emailWhen,
        category: 'Professional Complete',
        threadId: '201',
        markdown: 'Kickoff notes.',
        noEditor: true,
      } as never,
      rawArgs,
      context,
      tasks,
    })
    const emailDay = await readDay(emailWhen.plainDate, context.config.DIR_TIME)
    const emailDaily = await readFile(path.join(context.config.DIR_TIME, dayFile(emailWhen.plainDate)), 'utf8')

    assert({
      given: 'Slack and email captures onto days with no day file',
      should: 'create each day unstarted with its capture linked once',
      actual: {
        slack: [slack.ok, slackDay.started, slackDaily.split(slack.data!.filePath).length - 1],
        email: [email.ok, emailDay.started, emailDaily.split(email.data!.filePath).length - 1],
      },
      expected: {
        slack: [true, undefined, 1],
        email: [true, undefined, 1],
      },
    })
  })
})
