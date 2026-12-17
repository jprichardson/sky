// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-moon-e2e_test.ts.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import {
  type NeedsResponseHost,
  type NeedsResponseItem,
  type NeedsResponseList,
  sortNeedsResponseItems,
} from '#lib/needsResponse/mod.ts'
import StreakDocument from '#shared/models/Streak/document/mod.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'
import { StreaksStore } from './streaks/store.ts'

const TODAY = new PlainDate('2031-12-22')
/** Everyone got an answer, and a streak was missed. */
const MOON_DAY = '2031-12-18'
/** Everyone got an answer, and every streak was kept. */
const ECLIPSE_DAY = '2031-12-20'
const ANSWERED = 4

const waiting = (id: string, sender: string, points: number, today: boolean): NeedsResponseItem => ({
  id,
  version: 'v1',
  source: 'Slack',
  kind: 'dm',
  sender,
  summary: 'Can you take a look?',
  receivedAt: '2031-12-22T15:00:00Z',
  receivedLocal: '2031-12-22 15:00',
  ageHours: 2,
  points,
  dropsInMinutes: 400,
  personScore: 10,
  priority: points,
  href: 'https://example.com/',
  ...(today ? { today } : {}),
})

/** A list that counts ticks the way the real one does. */
function moonHost(): NeedsResponseHost {
  // The older message is worth the most, so only the moon puts today's first.
  const all = [
    waiting('old', 'Priya Shah', 100, false),
    waiting('jane', 'Jane Doe', 80, true),
    waiting('sam', 'Sam Rivera', 60, true),
  ]
  const cleared = new Map<string, string>()
  const list = (): NeedsResponseList => ({
    items: sortNeedsResponseItems(all.filter((item) => !cleared.has(item.id))),
    lastScanAt: '2031-12-22T15:00:00Z',
    todayPoints: 400,
    weekPoints: 900,
    tonight: {
      day: TODAY.ymd,
      answered: ANSWERED + all.filter((item) => item.today && cleared.get(item.id) === 'responded').length,
      moons: [{ month: '2031-11', day: '2031-11-12', answered: 14 }],
      since: '2031-11',
    },
  })
  return {
    list: async () => list(),
    missed: async () => [],
    addMissed: async () => null,
    scan: async () => ({
      scannedAt: '2031-12-22T15:00:00Z',
      capturesFound: 0,
      gmailThreadsChecked: 0,
      screened: 0,
      active: 0,
      errors: [],
    }),
    dismiss: async (id, _version, how = 'dismissed') => {
      cleared.set(id, how)
      return list()
    },
    undismiss: async (id) => {
      cleared.delete(id)
      return list()
    },
    score: async () => ({
      today: { points: 400, replies: 4, quick: 4 },
      week: { points: 900, replies: 9 },
      days: [],
      waits: [0, 0, 0, 0, 0, 0],
    }),
    moon: async (day) =>
      day === MOON_DAY
        ? { answered: 26, earlier: ['2031-11-12'] }
        : day === ECLIPSE_DAY
          ? { answered: 15, earlier: ['2031-11-12', MOON_DAY] }
          : null,
    openInApp: async () => {},
    refreshIfStale: () => {},
  }
}

async function notebook() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-moon-browser-'))
  const timeDir = path.join(root, 'time')
  const put = async (relative: string, markdown: string) => {
    const file = path.join(root, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, markdown)
    return file
  }
  const day = (date: PlainDate, streaks: string) =>
    put(
      path.join('time', dayFile(date)),
      `---\ndate: ${date}\nstarted: 08:00\ntz: UTC\n---\n\n# ${date}\n\n## Streaks\n\n${streaks}\n`,
    )
  await day(TODAY, '- Read a chapter\n- Walk outside')
  for (const [date, streaks] of [
    [MOON_DAY, '- ~~Read a chapter~~\n- Walk outside'],
    [ECLIPSE_DAY, '- ~~Read a chapter~~\n- ~~Walk outside~~'],
  ]) {
    const file = await day(new PlainDate(date), streaks)
    await writeFile(
      daySummaryPath(file),
      '# Daily Summary\n\n## Day at a Glance\n\n### Atlas found its first customer\n\n' +
        'You agreed the pilot with Jane Doe before lunch, and the signed proposal arrived in the evening.\n\n' +
        '## Meaningful Moments\n\n' +
        ['The pilot', 'The proposal', 'The walk home']
          .map((title) => `### ${title}\n\n**When:** 10:15\n\n${'A sentence worth keeping about it. '.repeat(12)}\n`)
          .join('\n'),
    )
  }
  for (const title of ['Read a chapter', 'Walk outside']) {
    const name = title.toLowerCase().replaceAll(' ', '-')
    await put(
      `streaks/active/${name}.md`,
      StreakDocument.create({
        name,
        title,
        schedule: 'daily',
        start: new PlainDate('2031-12-01'),
        why: 'Make a little room every day.',
        details: '## What counts\n\nTen focused minutes.\n',
        createdOn: '2031-12-01',
      }).toMarkdown(),
    )
  }
  const streaksDir = path.join(root, 'streaks')
  return {
    dirs: [timeDir, streaksDir],
    timeDir,
    streaks: new StreaksStore(
      {
        root,
        timeDir,
        streaksDir,
        stateDir: path.join(root, '.state/streaks'),
        dayStateDir: path.join(root, '.state/day'),
      },
      async () => new PlainDateTime('15:00', TODAY),
      async () => 'Personal',
    ),
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}

test(
  {
    name: 'today’s moon climbs with each answer and takes the screen on the last, and the day’s summary opens under it',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 120000,
  },
  async () => {
    const f = await notebook()
    let browser
    const app = createTestHttpApp(f.dirs, {
      streaks: { store: f.streaks },
      needsResponse: moonHost(),
      now: () => new ZonedDateTime({ date: TODAY.ymd, time: '15:00', timezone: 'UTC' }),
      chat: {
        timeDir: f.timeDir,
        createSession: async () => {
          throw new Error('A moon browser fixture never starts a chat.')
        },
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing moon test server address.')
      const origin = `http://127.0.0.1:${address.port}`
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const shot = (name: string) => maybeScreenshot(page, name, { envVar: 'SKY_MOON_SCREENSHOTS' })

      // ---- Today ----
      const banner = page.locator('.sky-moon-banner')
      const says = (title: string) => banner.locator('strong', { hasText: title }).waitFor()
      const stars = (count: number) =>
        page.waitForFunction((n) => document.querySelectorAll('.sky-moon-banner .sky-star').length === n, count)
      const tick = (sender: string) =>
        page.getByRole('button', { name: `Mark ${sender} responded`, exact: true }).click()
      const moonrise = page.getByRole('dialog', { name: 'Everyone got an answer' })

      await page.goto(`${origin}/?view=record`)
      await says('2 to go')
      await stars(ANSWERED)
      assert({
        given: 'two of today’s messages waiting beside an older one worth more points',
        should: 'put today’s first, under what tonight is for, and set the older one apart',
        actual: [
          await banner.locator('.sky-moon-banner-words > span').textContent(),
          await page
            .locator('.sky-nr-list > *')
            .evaluateAll((rows) =>
              rows.map((row) => row.querySelector('.sky-nr-sender')?.textContent ?? row.textContent),
            ),
        ],
        expected: [
          'and December’s Cold Moon is yours',
          ['Jane Doe', 'Sam Rivera', 'From before today. These don’t count against tonight.', 'Priya Shah'],
        ],
      })
      await tick('Jane Doe')
      await says('1 to go')
      await stars(ANSWERED + 1)
      await shot('moon-today.png')

      await tick('Sam Rivera')
      await moonrise.waitFor()
      assert({
        given: 'the last of today’s messages ticked',
        should: 'give it the whole screen, with a star for each answer and the year’s moons, ready to close',
        actual: {
          line: await moonrise.locator('p').first().textContent(),
          stars: await moonrise.locator('.sky-moonrise-star').count(),
          year: (await moonrise.getByRole('listitem').allInnerTexts())
            .slice(0, 3)
            .map((text) => text.replace(/\s+/g, ' ').trim()),
          months: await moonrise.getByRole('listitem').count(),
          focus: await page.evaluate(() => document.activeElement?.textContent),
        },
        expected: {
          line: '6 messages needed an answer today. If nobody’s waiting when you leave tonight, the Cold Moon is yours.',
          stars: ANSWERED + 2,
          year: ['Beaver Moon Nov 12, 14 stars', 'Cold Moon Tonight', 'Wolf Jan'],
          months: 12,
          focus: 'Back to Today',
        },
      })
      await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'))
      await shot('moon-everyone.png')

      await page.keyboard.press('Escape')
      await moonrise.waitFor({ state: 'detached' })
      await says('All 6 answered')
      // The whole-screen moment covered the Undo, so its time starts over.
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await says('1 to go')
      await tick('Sam Rivera')
      await says('All 6 answered')
      await page.waitForTimeout(1200)
      const again = await moonrise.count()
      await banner.getByRole('button', { name: 'See the whole night sky' }).click()
      await moonrise.getByRole('button', { name: 'Back to Today' }).click()
      await moonrise.waitFor({ state: 'detached' })
      assert({
        given: 'the last message undone and ticked again',
        should: 'keep the screen this time, and open the sky when its moon is pressed',
        actual: again,
        expected: 0,
      })

      // ---- The day's summary ----
      const mark = page.locator('.sky-moon-mark')
      const summary = () =>
        page.evaluate(() => {
          const scroll = document.querySelector('.sky-scroll')!
          const at = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
          return {
            beside: at('.sky-moon-mark').left > at('.sky-summary-opening h1').left + 300,
            above: at('.sky-moon-mark').bottom <= at('.sky-summary-opening h1').top,
            stars: document.querySelectorAll('.sky-night .sky-star, .sky-night-stars .sky-star').length,
            sky: document.querySelector('.sky-night')!.getAttribute('data-shade'),
            date: getComputedStyle(document.querySelector('.sky-title')!).color,
            sideways: scroll.scrollWidth - scroll.clientWidth,
            page: document.documentElement.scrollWidth - innerWidth,
          }
        })
      const white = 'rgb(255, 255, 255)'
      await page.goto(`${origin}/${MOON_DAY}`)
      await mark.getByText('Cold Moon', { exact: true }).waitFor()
      await page.waitForFunction(() => document.querySelector('.sky-night')?.getAttribute('data-shade') === 'night')
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('.sky-title')!).color === 'rgb(255, 255, 255)',
      )
      assert({
        given: 'the summary of a day when everyone got an answer',
        should: 'open under a night sky with a star for each message, and lead to the score',
        actual: [
          await summary(),
          await mark.locator('.sky-moon-mark-words > span').textContent(),
          await mark.getByRole('link').getAttribute('href'),
        ],
        expected: [
          { beside: true, above: false, stars: 26, sky: 'night', date: white, sideways: 0, page: 0 },
          'All 26 messages got an answer.',
          '/responses',
        ],
      })
      await shot('moon-summary.png')

      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForFunction(
        () =>
          document.querySelector('.sky-moon-mark')!.getBoundingClientRect().bottom <=
          document.querySelector('.sky-summary-opening h1')!.getBoundingClientRect().top,
      )
      assert({
        given: 'the same day on a phone',
        should: 'set the moon above the headline without widening the page',
        actual: await summary(),
        expected: { beside: false, above: true, stars: 26, sky: 'night', date: white, sideways: 0, page: 0 },
      })
      await shot('moon-summary-phone.png')
      await page.locator('.sky-scroll').evaluate((scroll) => scroll.scrollTo(0, scroll.scrollHeight))
      await page.waitForFunction(() => document.querySelector('.sky-night')?.getAttribute('data-shade') === 'day')
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('.sky-title')!).color !== 'rgb(255, 255, 255)',
      )

      // ---- Both on one day ----
      await page.setViewportSize({ width: 1440, height: 1080 })
      await page.goto(`${origin}/${ECLIPSE_DAY}`)
      await page.locator('.sky-eclipse-sun .sky-streak-sun-core').waitFor()
      const daylight = await page.evaluate(() => document.querySelector('.sky-night')?.getAttribute('data-shade'))
      await page.locator('.sky-totality').waitFor()
      assert({
        given: 'a day that also kept every streak',
        should: 'begin with its sun in daylight, then cover it',
        actual: [
          daylight,
          await mark.locator('strong').textContent(),
          await mark.locator('.sky-moon-mark-words > span').textContent(),
          await page.locator('.sky-eclipse-sun').count(),
        ],
        expected: ['day', 'Total eclipse', 'Every streak kept, everyone answered. Your first.', 0],
      })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.reload()
      await page.locator('.sky-totality').waitFor()
      assert({
        given: 'a person who asked for less movement',
        should: 'show the eclipse as it ends, with no browser errors anywhere',
        actual: [
          await page.locator('.sky-eclipse-sun').count(),
          await page.locator('.sky-eclipse-flash').count(),
          errors,
        ],
        expected: [0, 0, []],
      })
      await shot('moon-eclipse.png')
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await f.dispose()
    }
  },
)
