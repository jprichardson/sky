import { assert, test } from '#test'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'Gmail Trash reviews a list once and keeps exclusions on reload, navigation and failed confirmation',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: '# Mock inbox', tempPrefix: 'sky-gmail-review-', day: true },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const title = 'Delete spammy emails'
        const rows = Array.from({ length: 20 }, (_, i) => ({
          account: 'jane@example.com',
          thread: 'ff',
          message: `a${i}`,
          subject: i === 0 ? 'Atlas sale [claim](https://example.com)' : `Offer ${i + 1} for Atlas`,
          from: `offers${i + 1}@example.com`,
          received: '2030-04-12 12:35 UTC',
          ...(i === 19 ? { problem: 'Already in Gmail Trash.' } : {}),
        }))
        const card = {
          id: 'mock-review',
          toolName: 'google_email_trash_batch',
          lines: ['Review messages'],
          trash: rows,
        }
        const answers: unknown[] = []
        let answer: { approved: boolean; selected?: number[]; at: number } | undefined
        await page.route('**/chat', (route) => route.fulfill({ json: { threads: [] } }))
        await page.route('**/chat/*/settings', (route) =>
          route.fulfill({
            json: {
              model: {
                current: 'test',
                default: 'test',
                choices: [{ name: 'test', label: 'Test', provider: 'Test', roles: [] }],
              },
              contextTokens: 0,
              saves: false,
            },
          }),
        )
        await page.route('**/chat/review', (route) =>
          route.fulfill({
            json: {
              title,
              turns: [{ role: 'user', content: title }],
              documents: 0,
              kept: 0,
              busy: !answer,
              pending: answer ? [] : [card],
              answered: answer ? [{ ...card, ...answer }] : [],
            },
          }),
        )
        await page.route('**/chat/other', (route) =>
          route.fulfill({
            json: {
              title: 'Other chat',
              turns: [{ role: 'user', content: 'Other chat' }],
              documents: 0,
              kept: 0,
              busy: false,
            },
          }),
        )
        await page.route('**/chat/review/approvals/mock-review', (route) => {
          const input = route.request().postDataJSON()
          answers.push(input)
          if (answers.length === 1)
            return route.fulfill({
              status: 500,
              json: { message: 'Could not save the selection. Nothing moved. Try again.' },
            })
          answer = { ...input, at: 1 }
          return route.fulfill({ json: answer })
        })
        await page.setViewportSize({ width: 1440, height: 1000 })
        await page.goto(`${origin}/thread/review`)
        const review = page.locator('.sky-trash-review')
        const list = review.getByRole('group', { name: 'Emails for review' })
        const boxes = list.getByRole('checkbox')
        const move = (count: number) => review.getByRole('button', { name: `Move ${count} to Trash`, exact: true })
        await move(19).waitFor()
        const fits = () =>
          review.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height < window.innerHeight,
          )
        const firstTitle = await page.title()
        await boxes.nth(1).uncheck()
        await move(18).waitFor()
        await maybeScreenshot(review, 'gmail-review.png')
        assert({
          given: 'twenty messages including one unavailable and a subject containing a Markdown link',
          should: 'offer one choice per message, show plain text, and link only to Gmail',
          actual: [
            firstTitle.includes(title),
            await boxes.count(),
            await boxes.last().isDisabled(),
            await list.locator('a').count(),
            await list.locator('a').first().getAttribute('href'),
            await fits(),
            answers.length,
          ],
          expected: [true, 20, true, 20, 'https://mail.google.com/mail/?authuser=jane%40example.com#all/ff', true, 0],
        })
        await page.reload()
        await move(18).waitFor()
        await page.goto(`${origin}/thread/other`)
        await page.waitForFunction(() => document.title.includes('Other chat'))
        const otherTitle = await page.title()
        await page.goBack()
        await move(18).waitFor()
        const backTitle = await page.title()
        await page.goForward()
        await page.waitForFunction((value) => document.title === value, otherTitle)
        await page.goBack()
        await move(18).waitFor()
        await page.setViewportSize({ width: 390, height: 844 })
        await maybeScreenshot(review, 'gmail-review-phone.png')
        const all = review.getByRole('checkbox', { name: 'Select all' })
        await all.click()
        await move(19).waitFor()
        await all.uncheck()
        const none = await move(0).isDisabled()
        await boxes.nth(0).check()
        await boxes.nth(2).check()
        await move(2).click()
        await review.getByRole('alert').filter({ hasText: 'Nothing moved.' }).waitFor()
        const failedSave = errors.indexOf(
          'console: Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
        )
        if (failedSave >= 0) errors.splice(failedSave, 1)
        assert({
          given: 'a phone, a failed save and a round trip to another chat',
          should: 'keep the title, fit the screen, block an empty choice and preserve checked messages',
          actual: [
            backTitle,
            await fits(),
            none,
            await boxes.nth(0).isChecked(),
            await boxes.nth(1).isChecked(),
            await boxes.nth(2).isChecked(),
          ],
          expected: [firstTitle, true, true, true, false, true],
        })
        await move(2).click()
        const history = page.getByText('Approved 2 of 20 for Gmail Trash')
        await history.waitFor()
        await page.reload()
        await history.click()
        assert({
          given: 'a successful confirmation and the reopened chat',
          should: 'send just the checked indices on each attempt and show the exact selection as history',
          actual: [
            answers,
            await page.locator('.sky-trash-history input:checked').count(),
            await review.count(),
            errors,
          ],
          expected: [
            [
              { approved: true, selected: [0, 2] },
              { approved: true, selected: [0, 2] },
            ],
            2,
            0,
            [],
          ],
        })
      },
    )
  },
)
