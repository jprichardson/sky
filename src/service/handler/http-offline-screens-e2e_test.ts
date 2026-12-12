import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { keptAnswerTo, linkTo, startWorker } from './httpOfflineE2eTestHelpers.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2030-04-08')
const TODO = 'Review the Atlas outline'
const NOTE = 'notes/atlas-plan.md'
const WORDS = 'Ship the outline by Friday.'
const fixture = {
  initialMarkdown: `---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- ${TODO}\n`,
  tempPrefix: 'sky-offline-screens-',
  file: `time/${dayFile(DAY)}`,
  files: { [NOTE]: `# Atlas plan\n\n${WORDS}\n` },
  day: true,
  now: new ZonedDateTime(`${DAY.ymd}T10:00:00`, 'UTC'),
}

test(
  { name: 'a screen opened before shows what was saved while the Mac is out of reach, and says so', timeout: 120000 },
  async (t) => {
    await runWysiwygE2e(t, fixture, async ({ page, origin }) => {
      const link = await linkTo(origin)
      try {
        const strip = page.locator('.sky-out-of-reach')
        const said = async () => (await strip.innerText()).replace(/\s+/g, ' ')
        // The document is open before the worker starts. Its reads are asked again once the worker takes
        // the page over, so a first visit is enough to keep it.
        await page.goto(`${link.origin}/explorer/${NOTE}`)
        await page.getByText(WORDS, { exact: true }).waitFor()
        // A file as an earlier version of the app kept a day.
        await page.evaluate(async () => {
          const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('answers', { create: true })
          const earlier = await (await folder.getFileHandle('day_2030-04-08.json', { create: true })).createWritable()
          await earlier.write('{}')
          await earlier.close()
        })
        await startWorker(page)
        await keptAnswerTo(page, '/explorer/_api/doc')
        const notAnswers = () =>
          page.evaluate(async () => {
            const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('answers')
            const names: string[] = []
            for await (const name of (folder as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name)
            return names.filter((name) => !name.endsWith('.answer'))
          })
        for (let tries = 0; tries < 50 && (await notAnswers()).length > 0; tries++) await page.waitForTimeout(100)
        assert({
          given: 'a file left among the answers by an earlier version of the app',
          should: 'clear it away once the worker keeps its first answer',
          actual: await notAnswers(),
          expected: [],
        })
        assert({
          given: 'a document open with the Mac in reach',
          should: 'show no line about the Mac',
          actual: await strip.count(),
          expected: 0,
        })

        link.set('down')
        await page.reload()
        await page.getByText(WORDS, { exact: true }).waitFor()
        assert({
          given: 'the same document opened again with no connection to the Mac',
          should: 'show it as last saved, under a line that says so',
          actual: await said(),
          expected: 'Can’t reach your Mac · showing what was saved',
        })

        await page.goto(`${link.origin}/`)
        await page.locator('.sky-day-statusline[data-out-of-reach]').waitFor()
        await page.getByText(TODO, { exact: true }).waitFor()
        assert({
          given: 'Today, which says when its own copy was saved',
          should: 'not say it twice',
          actual: await strip.count(),
          expected: 0,
        })

        await page.goto(`${link.origin}/people`)
        await strip.waitFor()
        assert({
          given: 'a screen this device never opened with the Mac in reach',
          should: 'still say why it has nothing to show',
          actual: await said(),
          expected: 'Can’t reach your Mac · showing what was saved',
        })

        // No reload: the page hears the Mac again by itself.
        await page.goto(`${link.origin}/explorer/${NOTE}`)
        await strip.waitFor()
        link.set('up')
        await strip.waitFor({ state: 'detached', timeout: 40000 })
        assert({
          given: 'the Mac in reach again, on the same page',
          should: 'drop the line and keep the document on screen',
          actual: await page.getByText(WORDS, { exact: true }).count(),
          expected: 1,
        })
      } finally {
        await link.close()
      }
    })
  },
)
