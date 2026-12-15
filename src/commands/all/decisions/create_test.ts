import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { withDayNotebook } from '#commands/all/day/_testNotebook.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import Task from './create.ts'

test('decisions:create --when dates, files and logs a decision on the day it was made', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const { DIR_DECISIONS, DIR_TIME } = context.config
    const today = PlainDate.today()
    const made = new PlainDate('2025-03-10')
    // Today is started, so the notebook has a clock; the day it was made carries its own timezone.
    for (const [day, tz] of [
      [today, 'UTC'],
      [made, 'America/New_York'],
    ] as const) {
      const file = path.join(DIR_TIME, dayFile(day))
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, `---\nstarted: 08:00\ntz: ${tz}\n---\n\n# ${day.ymd}\n\n## Personal Complete\n-\n`)
    }
    const run = (when: string) =>
      new Task().run({
        args: {
          title: 'No releases on Fridays',
          name: 'No-Friday-Releases',
          context: 'Two Friday releases needed weekend fixes with nobody on call.',
          desiredOutcomes: 'No weekend fixes.',
          decision: 'No releases on Fridays, until the on-call rota is staffed.',
          inForce: true,
          when,
          category: 'Personal Complete',
          noAutoTag: true,
          noAutoRel: true,
          noEditor: true,
          firstStep: undefined,
          target: undefined,
          record: undefined,
          tags: undefined,
          rel: undefined,
        },
        context,
        tasks,
        rawArgs,
      })

    const badWhen = await run('last spring')
    const futureWhen = await run(today.addDays(2).ymd)
    const created = await run('2025-03-10 15:00')
    const content = await readFile(path.join(DIR_DECISIONS, '2025', 'in-force', '03', 'No-Friday-Releases.md'), 'utf8')
    const logged = async (day: PlainDate) =>
      (await readFile(path.join(DIR_TIME, dayFile(day)), 'utf8')).split('decisions/No-Friday-Releases -> Decided')
        .length - 1

    assert({
      given:
        'a decision made on an earlier day and recorded today, after a moment that is no date and one that has not happened',
      should:
        "refuse both of those, then date and file the decision by the day it was made, in that day's timezone, and log it there and not today",
      actual: {
        badWhenOk: badWhen.ok,
        futureWhenOk: futureWhen.ok,
        createdOk: created.ok,
        hasIdentified: content.includes('identified: 2025-03-10 15:00-04:00[America/New_York]'),
        hasDecided: content.includes('decided: 2025-03-10 15:00-04:00[America/New_York]'),
        hasInForce: content.includes('\ninForce: true\n'),
        hasCreated: content.includes('\ncreated: 2025-03-10\n'),
        hasUpdated: content.includes(`\nupdated: ${today.ymd}\n`),
        loggedMade: await logged(made),
        loggedToday: await logged(today),
      },
      expected: {
        badWhenOk: false,
        futureWhenOk: false,
        createdOk: true,
        hasIdentified: true,
        hasDecided: true,
        hasInForce: true,
        hasCreated: true,
        hasUpdated: true,
        loggedMade: 1,
        loggedToday: 0,
      },
    })
  })
})
