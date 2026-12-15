import { readFile, readdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { JournalAI, JournalView } from '#lib/journal/types.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import JournalDocument from '#shared/models/Journal/document/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { maybeScreenshot, runWysiwygE2e, waitForSettle } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2025-03-18')
const QUESTION = 'What would change if the Atlas experiment were allowed to stay small?'
const FOLLOWUP = 'What did the walk make easier to see?'
let followedAnswers = ''
const ai: JournalAI = {
  enrich: async () => ({ tags: 'Health/Walking', rel: ['projects/Atlas'] }),
  name: async (topic) => ({
    journalType: topic.journalType ?? topic.title,
    summary: 'A Quiet Walk Changed My Perspective',
  }),
  prepare: async () => [
    {
      title: 'Perspective',
      journalType: 'Lessons Learned',
      question: QUESTION,
      observation: 'The plan leaves room for a small experiment.',
      sources: [
        { path: 'notes/Atlas.md', title: 'Atlas', quote: 'Try a small experiment.\n\nLearn before expanding.' },
      ],
    },
  ],
  followup: async (input) => {
    followedAnswers = JSON.stringify(input.answers)
    return { question: FOLLOWUP, covered: [] }
  },
}

test(
  {
    name: 'journal opens from the day, saves real Markdown, resumes and follows up without leaving the focused editor',
    timeout: 90000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Plan the Atlas experiment\n',
        tempPrefix: 'sky-journal-browser-',
        file: `time/${dayFile(DAY)}`,
        files: {
          'notes/Atlas.md': '# Atlas\n\nTry a small experiment.\n\nLearn before expanding.',
          'journal/questions/Health.md':
            '## EVERY-DAY\n- 1.0: When did you have more energy?\n  - 1.0: What made that possible?\n- 1.0: What would you try again?\n',
        },
        day: true,
        now: new ZonedDateTime('2025-03-18T18:30:00', 'UTC'),
        journal: { ai },
      },
      async ({ page, origin, file, errors }) => {
        page.on('dialog', (dialog) => void dialog.accept())
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        const view = async () =>
          (await (await page.request.get(`${origin}/journal/_api/${DAY.ymd}`)).json()) as JournalView
        await page.setViewportSize({ width: 1500, height: 1100 })
        await page.goto(`${origin}/${DAY.ymd}`)
        await page.getByRole('link', { name: /^Start journaling/ }).click()
        const writer = page.locator('.sky-journal .sky-wysiwyg[contenteditable]')
        const heading = page.locator('.sky-journal h1')
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const prompt = (text: string) => page.getByRole('heading', { name: text, exact: true }).waitFor()
        const questionMenu = async (name: string) => {
          await button('Question options').click()
          await page.getByRole('menuitem', { name, exact: true }).click()
        }
        const skip = () => button('Skip question').click()
        const back = () => page.getByRole('button', { name: /← Back/ }).click()
        await writer.waitFor()
        await page.waitForFunction(() => document.title.includes('Mood · Journal'))
        const layout = await page.evaluate(() => {
          const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
          const pane = rect('.sky-journal')
          const editor = rect('.sky-journal .sky-wysiwyg')
          const footer = rect('.sky-journal-footer')
          return {
            fillsWidth: editor.width >= pane.width * 0.85,
            fillsHeight: editor.height >= pane.height * 0.5,
            controlsInView: footer.bottom <= pane.bottom && footer.top >= pane.top + pane.height * 0.8,
          }
        })
        assert({
          given: 'a desktop journal with a short answer',
          should: 'use the width and height of the workspace and keep the next action in view',
          actual: layout,
          expected: { fillsWidth: true, fillsHeight: true, controlsInView: true },
        })
        const noFiles = await readdir(path.join(path.dirname(file), 'journal')).catch(() => [])
        assert({
          given: 'Start journaling on a fresh day',
          should: 'open on one feeling question and one editor without creating a notebook file',
          actual: [
            await writer.count(),
            await heading.count(),
            /feeling/i.test((await heading.textContent()) ?? ''),
            noFiles.length,
          ],
          expected: [1, 1, true, 0],
        })
        await skip()
        await prompt('When did you have more energy?')
        await writer.click()
        await page.keyboard.insertText('A quiet walk changed how I felt about Atlas.')
        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await page.keyboard.insertText('I can leave the experiment small and learn.')
        await button('Continue').click()
        await prompt('What made that possible?')
        await writer.waitFor()
        assert({
          given: 'Continue immediately after writing the first of three Health prompts',
          should: 'show just the nested question with a fresh editor',
          actual: [
            await heading.count(),
            await writer.count(),
            (await writer.innerText()).trim(),
            new URL(page.url()).searchParams.get('question'),
          ],
          expected: [1, 1, '', 'q2'],
        })
        await button('Done').click()
        await page.getByRole('link', { name: /Continue journaling/ }).click()
        await prompt('What made that possible?')
        await page.reload()
        await prompt('What made that possible?')
        await back()
        await prompt('When did you have more energy?')
        await page.waitForFunction(() => document.querySelector('.sky-wysiwyg')?.textContent?.includes('A quiet walk'))
        await button('Go deeper').click()
        await button('Open follow-up').click()
        await prompt(FOLLOWUP)
        assert({
          given: 'a follow-up generated from saved writing',
          should: 'open it on its own without displaying any previous answer',
          actual: [await heading.count(), (await writer.innerText()).trim(), followedAnswers.includes('A quiet walk')],
          expected: [1, '', true],
        })
        await questionMenu('Dismiss question')
        await prompt('What would you try again?')
        await button('Undo').click()
        await prompt(FOLLOWUP)
        await questionMenu('Dismiss question')
        await prompt('What would you try again?')
        await page.reload()
        await prompt('What would you try again?')
        await button('Your reflections').click()
        await page.locator('.sky-journal-dismissed summary').click()
        await button(`Restore question: ${FOLLOWUP}`).click()
        await prompt(FOLLOWUP)
        await back()
        await prompt('What would you try again?')
        await back()
        await prompt('What made that possible?')
        await page.goBack()
        await prompt('What would you try again?')
        await page.goForward()
        await prompt('What made that possible?')
        await back()
        await prompt('When did you have more energy?')
        const root = file.slice(0, file.lastIndexOf('/time/'))
        await page.waitForFunction(() => document.title.includes('A Quiet Walk Changed My Perspective · Journal'))
        const health = (await view()).session!.topics.find((item) => item.id === 'health')!
        const healthFile = path.join(root, health.file!)
        const markdown = await readFile(healthFile, 'utf8')
        const enriched = JournalDocument.fromMarkdown(markdown)
        assert({
          given: 'a saved Health answer and an unanswered follow-up',
          should: 'name and enrich just the written Markdown without internal markers or empty answers',
          actual: [
            path.basename(healthFile),
            (await readdir(path.dirname(healthFile))).length,
            [...enriched.tags],
            [...enriched.rel],
            markdown.includes('A quiet walk'),
            markdown.includes('<!--'),
            markdown.includes(FOLLOWUP),
          ],
          expected: [
            'Health_A-Quiet-Walk-Changed-My-Perspective.md',
            1,
            ['Journal/Health', 'Health/Walking'],
            ['projects/Atlas'],
            true,
            false,
            false,
          ],
        })
        await writer.click()
        await page.keyboard.press('End')
        await page.keyboard.insertText(' A small reset.')
        await questionMenu('Dismiss question')
        await prompt('What made that possible?')
        await button('Undo').click()
        await prompt('When did you have more energy?')
        await page.waitForFunction(() =>
          document.querySelector('.sky-wysiwyg')?.textContent?.includes('A small reset.'),
        )
        await questionMenu('Add a personal to-do')
        await page.getByLabel(`Action for ${DAY.ymd}`).fill('Take a short afternoon walk')
        await button('Add to day').click()
        await page.getByText('Added to this day’s personal to-dos.').waitFor()
        assert({
          given: 'an explicit action chosen from a reflection',
          should: 'save the edited action to the day’s personal tasks',
          actual: DayDocument.fromMarkdown(await readFile(file, 'utf8'))
            .lists.find((list) => list.title === 'Personal Todos')
            ?.items.includes('Take a short afternoon walk'),
          expected: true,
        })
        await maybeScreenshot(page, 'sky-journal-desktop.png', { fullPage: true })
        await page.getByRole('button', { name: /Your reflections/ }).click()
        await page.getByRole('button', { name: /Perspective Ready/ }).click()
        await page.getByRole('heading', { name: QUESTION, exact: true }).waitFor()
        await button('Why Sky asked').click()
        const quote = page.locator('.sky-journal-source blockquote')
        await quote.waitFor()
        assert({
          given: 'an observation with evidence',
          should: 'let the owner inspect its source without leaving the journal',
          actual: await quote.textContent(),
          expected: 'Try a small experiment.\n\nLearn before expanding.',
        })
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await page.setViewportSize({ width: 390, height: 844 })
        await waitForSettle(page)
        await maybeScreenshot(page, 'sky-journal-mobile.png', { fullPage: true })
        assert({
          given: 'the focused session on a narrow screen',
          should: 'fit the viewport',
          actual: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          expected: true,
        })
        await page.getByRole('button', { name: 'Skip question', exact: true }).click()
        await page.getByRole('link', { name: /Continue journaling/ }).waitFor()
        const savedLink = page.locator(`a[href="/${DAY.ymd}/journal/health"]`)
        assert({
          given: 'a saved reflection on the day',
          should: 'reopen inside Journal',
          actual: await savedLink.count(),
          expected: 1,
        })
        assert({
          given: 'the complete browser flow',
          should: 'have no client runtime errors',
          actual: errors.filter((error) => error.startsWith('pageerror:')),
          expected: [],
        })
      },
    )
  },
)

test(
  { name: 'journal drafts recover after a failed save and conflicting raw-file edits stay explicit', timeout: 90000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n',
        tempPrefix: 'sky-journal-recovery-',
        file: `time/${dayFile(DAY)}`,
        day: true,
        now: new ZonedDateTime('2025-03-18T18:30:00', 'UTC'),
        journal: { ai },
      },
      async ({ page, origin, file }) => {
        page.on('dialog', (dialog) => void dialog.accept())
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        const answerApi = `${origin}/journal/_api/${DAY.ymd}/topics/mood/answers/q1`
        await page.goto(`${origin}/${DAY.ymd}/journal`)
        await page.getByRole('button', { name: 'Start journaling', exact: true }).click()
        const writer = page.locator('.sky-journal .sky-wysiwyg[contenteditable]').first()
        await writer.waitFor()
        await page.route('**/answers/q1', (route) =>
          route.request().method() === 'PUT'
            ? route.fulfill({ status: 503, json: { message: 'Temporarily unavailable. Your draft stays here.' } })
            : route.continue(),
        )
        await writer.click()
        await page.keyboard.insertText('Recovered writing matters.')
        await page.getByRole('status').filter({ hasText: 'Not saved' }).waitFor()
        await page.getByRole('button', { name: 'Continue', exact: true }).click()
        await page.getByRole('alert').filter({ hasText: 'before moving on' }).waitFor()
        await page.route('**/answers/q1', (route) =>
          route.fulfill({ status: 503, json: { message: 'Could not read this answer.' } }),
        )
        await page.reload()
        await page.getByRole('alert').filter({ hasText: 'Could not read this answer.' }).waitFor()
        await page.unroute('**/answers/q1')
        await page.getByRole('button', { name: 'Retry', exact: true }).click()
        await page
          .getByRole('status')
          .filter({ hasText: /^Saved$/ })
          .waitFor()
        assert({
          given: 'Retry after both a save failure and a reload that could not read the file',
          should: 'recover the original local draft and save it to the same answer',
          actual: (await (await page.request.get(answerApi)).json()).content.trim(),
          expected: 'Recovered writing matters.',
        })
        const view = (await (await page.request.get(`${origin}/journal/_api/${DAY.ymd}`)).json()) as JournalView
        const root = file.slice(0, file.lastIndexOf('/time/'))
        const moodFile = path.join(root, view.session!.topics[0].file!)
        const saved = await readFile(moodFile, 'utf8')
        await writeFile(moodFile, saved.replace('Recovered writing matters.', 'A new external answer.'))
        await writer.click()
        await page.keyboard.press('End')
        await page.keyboard.insertText(' More local writing.')
        await page.getByRole('alert').filter({ hasText: 'changed elsewhere' }).waitFor()
        assert({
          given: 'a stale browser with a recovered draft and an external file edit',
          should: 'preserve the external answer until replacement is explicit',
          actual: (await readFile(moodFile, 'utf8')).includes('A new external answer.'),
          expected: true,
        })
        await page.getByRole('button', { name: 'Replace saved answer with mine', exact: true }).click()
        await page
          .getByRole('status')
          .filter({ hasText: /^Saved$/ })
          .waitFor()
        const replaced = await readFile(moodFile, 'utf8')
        await writeFile(moodFile, replaced.replace('More local writing.', 'A refreshed passage.'))
        await page.waitForFunction(() =>
          document.querySelector('.sky-wysiwyg')?.textContent?.includes('A refreshed passage.'),
        )
        assert({
          given: 'an unchanged editor after a subsequent file edit',
          should: 'refresh changed content and retain its screen title',
          actual: [
            (await page.title()).includes('Mood · Journal'),
            await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('sky:writing:')).length),
          ],
          expected: [true, 0],
        })
      },
    )
  },
)

test(
  {
    name: 'passing an empty Health answer queues Sky behind a follow-up and opens its questions in order',
    timeout: 45000,
  },
  async (t) => {
    const ready = Promise.withResolvers<void>()
    const anotherQuestion = 'What will you carry into the next rehearsal?'
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n',
          tempPrefix: 'sky-journal-questions-',
          file: `time/${dayFile(DAY)}`,
          day: true,
          now: new ZonedDateTime('2025-03-18T18:30:00', 'UTC'),
          journal: {
            ai: {
              ...ai,
              followup: async () => {
                await ready.promise
                return { question: null, covered: [] }
              },
              prepare: async (session, progress) => {
                return [
                  ...(await ai.prepare(session, progress)),
                  { title: 'Rehearsal', question: anotherQuestion, sources: [], observation: '' },
                ]
              },
            },
          },
        },
        async ({ page, origin }) => {
          const api = `${origin}/journal/_api/${DAY.ymd}`
          await page.request.post(`${api}/start`, { data: {} })
          await page.request.post(`${api}/topics`, { data: { title: 'Stage design' } })
          await page.goto(`${origin}/${DAY.ymd}/journal/mood?question=q1`)
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          await page.locator('.sky-journal .sky-wysiwyg[contenteditable]').fill('I felt playful at rehearsal.')
          await button('Go deeper').click()
          await button('Continue').click()
          await button('Continue to Sky’s questions').click()
          await page.getByRole('heading', { name: 'Sky’s questions', exact: true }).waitFor()
          await page.getByRole('status').filter({ hasText: 'Finishing your follow-up' }).waitFor()
          ready.resolve()
          await page.getByRole('heading', { name: QUESTION, exact: true }).waitFor()
          await page.waitForURL(`**/journal/perspective?question=q1`)
          await page.goBack()
          await page.waitForFunction(() => document.title.includes('Health · Journal'))
          await page.goForward()
          await page.getByRole('heading', { name: QUESTION, exact: true }).waitFor()
          await button('Skip question').click()
          await page.getByRole('heading', { name: anotherQuestion, exact: true }).waitFor()
          const editor = page.locator('.sky-journal .sky-wysiwyg[contenteditable]')
          await editor.waitFor()
          assert({
            given: 'two generated reflections after an unanswered Health question',
            should: 'open each with its own editor and synchronize the active question, stage and browser history',
            actual: [
              await editor.count(),
              await page.locator('.sky-journal-steps [aria-current="step"]').textContent(),
              (await page.title()).includes(anotherQuestion),
            ],
            expected: [1, 'Sky’s questions', true],
          })
        },
      )
    } finally {
      ready.resolve()
    }
  },
)

test(
  {
    name: 'finishing Health waits for Sky, survives a timeout and resumes into the first generated question',
    timeout: 60000,
  },
  async (t) => {
    const preparation = Promise.withResolvers<void>()
    const retry = Promise.withResolvers<void>()
    const naming = Promise.withResolvers<void>()
    let attempts = 0
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n',
          tempPrefix: 'sky-journal-focused-',
          file: `time/${dayFile(DAY)}`,
          day: true,
          now: new ZonedDateTime('2025-03-18T18:30:00', 'UTC'),
          journal: {
            ai: {
              ...ai,
              prepare: async (session, progress) => {
                if (++attempts === 1) {
                  await preparation.promise
                  throw new Error('The operation timed out.')
                }
                await retry.promise
                return ai.prepare(session, progress)
              },
              name: async (topic, answers) => {
                await naming.promise
                return ai.name!(topic, answers)
              },
              followup: async () => {
                throw new Error('Follow-up temporarily unavailable.')
              },
            },
          },
        },
        async ({ page, origin }) => {
          await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
          await page.goto(`${origin}/${DAY.ymd}/journal?start`)
          const writer = page.locator('.sky-journal .sky-wysiwyg[contenteditable]')
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          await writer.click()
          await page.keyboard.insertText('Feeling curious about the day.')
          await button('Continue').click()
          await page.waitForFunction(() => document.title.includes('Health · Journal'))
          const healthQuestion = await page.locator('.sky-journal h1').innerText()
          const advance = button('Continue to Sky’s questions')
          await advance.waitFor()
          await writer.click()
          await page.keyboard.insertText('The longer stretch helped.')
          await advance.click()
          const waiting = page.getByRole('heading', { name: 'Sky’s questions', exact: true })
          await waiting.waitFor()
          await page.reload()
          await waiting.waitFor()
          await button('Done').click()
          await page.getByRole('link', { name: /Continue journaling/ }).click()
          await waiting.waitFor()
          assert({
            given: 'leaving and reopening the journal while the last Health answer is saved and Sky is still working',
            should: 'resume the pending questions without spawning another request or showing an empty editor',
            actual: [
              new URL(page.url()).searchParams.get('step'),
              (await page.title()).includes('Sky’s questions · Journal'),
              await writer.count(),
              attempts,
            ],
            expected: ['sky', true, 0, 1],
          })
          preparation.resolve()
          await button('Retry questions').waitFor()
          await page.getByRole('alert').filter({ hasText: 'timed out' }).waitFor()
          await button('Retry questions').click()
          await button('← Back').click()
          await writer.waitFor()
          const completed = page.waitForResponse(async (response) => {
            if (response.url() !== `${origin}/journal/_api/${DAY.ymd}` || !response.ok()) return false
            return Boolean(((await response.json()) as JournalView).session?.prepared)
          })
          retry.resolve()
          await completed
          assert({
            given: 'returning to Health during the retry while Mood naming is still pending',
            should: 'preserve the saved answer and let the owner decide when to move to a generated question',
            actual: [
              await page.locator('.sky-journal h1').innerText(),
              (await writer.innerText()).trim(),
              await writer.count(),
              attempts,
            ],
            expected: [healthQuestion, 'The longer stretch helped.', 1, 2],
          })
          await advance.click()
          await page.getByRole('heading', { name: QUESTION, exact: true }).waitFor()
          await button('← Back').click()
          await button('Go deeper').click()
          await button('Retry follow-up').waitFor()
          await advance.click()
          await page.getByRole('heading', { name: QUESTION, exact: true }).waitFor()
          assert({
            given: 'an unsuccessful follow-up in the previous reflection',
            should: 'keep its retry on the question it belongs to',
            actual: await button('Retry follow-up').count(),
            expected: 0,
          })
          await page.getByRole('button', { name: /← Back/ }).click()
          await button('Retry follow-up').waitFor()
          await button('Done').click()
          await page.getByRole('link', { name: /Continue journaling/ }).waitFor()
          naming.resolve()
          await page.waitForResponse(async (response) => {
            if (response.url() !== `${origin}/journal/_api/${DAY.ymd}` || !response.ok()) return false
            const { session } = (await response.json()) as JournalView
            return Boolean(session?.topics.filter((topic) => topic.file).every((topic) => topic.summary))
          })
        },
      )
    } finally {
      preparation.resolve()
      retry.resolve()
      naming.resolve()
    }
  },
)
