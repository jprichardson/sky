import * as path from 'node:path'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const day = new PlainDate('2026-10-28')
const fixture = {
  initialMarkdown: `---\ndate: ${day.ymd}\n---\n\n# **${day.ymd}**\n\n## Professional Complete\n\n-\n`,
  file: path.posix.join('time', dayFile(day)),
  day: true,
  now: new ZonedDateTime('2026-10-28T10:30:00', 'UTC'),
  tempPrefix: 'day-note-pop-out-',
}
const draft = `---
type: Notes
---

# Atlas update

## Opening

:wave: **Good morning, team.** Let’s start with *one small win*.

This week we sent our first invitation to the entire team. :tada:

## The first month

We have a lot to share.

### Feedback

We asked everyone what went well.

#### Suggestions

Here’s what we heard.

## Next steps

Let’s start planning our next launch.

## Questions :speech_balloon:

What should we try next?
`

test(
  { name: 'day note — pop out the current draft and navigate the script without editing it', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(t, fixture, async ({ page, origin, errors }) => {
      await page.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
      )
      await page.route('**/chat', (route) => route.fulfill({ json: { threads: [] } }))
      await page.goto(`${origin}/${day.ymd}/notes/new`)
      await page.waitForSelector('.sky-note-editor')
      await page.getByText('Markdown', { exact: true }).click()
      const editor = page.getByRole('textbox', { name: 'Markdown', exact: true })
      await editor.fill(draft)
      const button = page.getByRole('button', { name: 'Pop out', exact: true })
      const [reader] = await Promise.all([page.context().waitForEvent('page', { timeout: 6000 }), button.click()])
      reader.on('pageerror', (error) => errors.push(error.message))

      reader.setDefaultTimeout(4000)
      await reader.setViewportSize({ width: 696, height: 258 })
      const text = reader.locator('.sky-reader-track')
      await text.locator('strong').waitFor()
      const current = reader.locator('nav [aria-current]')
      const slider = reader.getByRole('slider')
      await page.waitForFunction(() => location.pathname.endsWith('/notes/Atlas-update'))
      if (!(await reader.getByRole('navigation').count()))
        await reader.getByRole('button', { name: 'Show outline' }).click()

      assert({
        given: 'a pop-out opened before the first save',
        should: 'keep the title, rich text, shortcodes and outline after the note acquires its filename',
        actual: [
          await reader.title(),
          await page.title(),
          await text.locator('strong').innerText(),
          await text.locator('em').innerText(),
          (await text.innerText()).startsWith('👋'),
          await current.getAttribute('aria-label'),
        ],
        expected: ['sky · Atlas update', 'sky · Atlas update', 'Good morning, team.', 'one small win', true, 'Opening'],
      })
      await text.hover()
      await reader.mouse.wheel(0, 10000)
      await reader.locator('nav [aria-current][aria-label="Questions 💬"]').waitFor()
      await slider.fill('0')
      await reader.locator('nav [aria-current][aria-label="Opening"]').waitFor()
      await reader.keyboard.press('ArrowDown')
      const before = await slider.inputValue()
      await reader.keyboard.press('4')
      const after = await current.getAttribute('aria-label')
      await reader.keyboard.press('j')
      assert({
        given: 'one line down, a jump to a nested heading and J',
        should: 'return to the same wrapped line',
        actual: [before, after, await slider.inputValue(), await current.getAttribute('aria-label')],
        expected: ['1', 'Suggestions', '1', 'Opening'],
      })
      const selected = await text.evaluate((el) => {
        const line = el.querySelectorAll('p')
        const selection = window.getSelection()!
        selection.setBaseAndExtent(line[0]!, 0, line[1]!, 1)
        return selection.toString()
      })
      await reader.keyboard.press('o')
      await reader.getByRole('button', { name: 'Show outline' }).waitFor()
      assert({
        given: 'a selection across paragraphs when folding the outline',
        should: 'keep the selected text in the reader',
        actual: [selected.includes('This week'), await reader.evaluate(() => window.getSelection()?.toString())],
        expected: [true, selected],
      })
      await reader.keyboard.press('2')
      await reader.keyboard.press('ArrowRight')
      await reader.keyboard.press('=')
      await reader.getByRole('button', { name: 'Dark mode' }).click()
      await reader.keyboard.press('o')
      assert({
        given: 'section shortcuts with the outline closed and a change in text size and scheme',
        should: 'keep the current section and leave the editor’s Markdown alone',
        actual: [
          await current.getAttribute('aria-label'),
          await text.evaluate((el) => getComputedStyle(el).fontSize),
          await reader.locator('html').getAttribute('data-mantine-color-scheme'),
          (await editor.inputValue()).includes(':wave: **Good morning, team.**'),
        ],
        expected: ['Feedback', '26px', 'dark', true],
      })
      await reader.keyboard.press('ArrowLeft')
      await reader.locator('nav [aria-current][aria-label="The first month"]').waitFor()
      await reader.getByRole('button', { name: 'Questions 💬' }).click()
      await editor.fill(
        (await editor.inputValue())
          .replace('# Atlas update', '# Atlas review')
          .replace('What should we try next?', 'New closing line.'),
      )
      await reader.getByText('New closing line.').waitFor()
      await reader.waitForFunction(() => document.title === 'sky · Atlas review')
      assert({
        given: 'an edited note title and final line',
        should: 'reflect the draft in place, with the last line at the cue',
        actual: [
          await reader.title(),
          await page.title(),
          await text.evaluate((el) => {
            const firstLine = parseFloat(getComputedStyle(el).paddingTop)
            return Math.abs(el.lastElementChild!.getBoundingClientRect().top - firstLine) <= 1
          }),
        ],
        expected: ['sky · Atlas review', 'sky · Atlas review', true],
      })
      await reader.setViewportSize({ width: 320, height: 192 })
      await reader.locator('nav[data-overlay="true"]').waitFor()
      await reader.getByRole('button', { name: 'Opening' }).click()
      await reader.getByRole('button', { name: 'Show outline' }).waitFor()
      await reader.keyboard.press('3')
      await reader.keyboard.press('o')
      await reader.getByRole('button', { name: 'Feedback' }).click()
      await page.getByText('Rich text', { exact: true }).click()
      await page.locator('.sky-note-editor p').last().click()
      await page.keyboard.press('End')
      await page.keyboard.type(' 1jo')
      await reader.getByText('New closing line. 1jo').waitFor()
      assert({
        given: 'typing shortcut characters into the rich text editor',
        should: 'update the script without opening its outline or moving to the first section',
        actual: [await reader.getByRole('navigation').count(), Number(await slider.inputValue()) > 0],
        expected: [0, true],
      })
      await Promise.all([reader.waitForEvent('close'), page.locator('.sky-crumb').first().click()])
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Atlas review')
      await page.goForward()
      await page.waitForFunction(() => !document.title.includes('Atlas review'))
      assert({
        given: 'leaving the note',
        should: 'close the reader cleanly',
        actual: [reader.isClosed(), errors],
        expected: [true, []],
      })
    })
  },
)

test({ name: 'day note — the pop-out preserves the spacing between spoken lines', timeout: 60000 }, async (t) => {
  await runWysiwygE2e(t, fixture, async ({ page, origin, errors }) => {
    await page.goto(`${origin}/${day.ymd}/notes/new`)
    await page.getByText('Markdown', { exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'Markdown', exact: true })
    await editor.fill(
      '# Atlas\n\n## Start\n\nFirst   line\n  Second line\n\nThird line\n\n\n\nFourth line\n\n## End\n\nLast line',
    )
    const [reader] = await Promise.all([
      page.context().waitForEvent('page'),
      page.getByRole('button', { name: 'Pop out', exact: true }).click(),
    ])
    await reader.setViewportSize({ width: 696, height: 258 })
    const text = reader.locator('.sky-reader-track')
    await text.getByText('Fourth line').waitFor()
    const spacing = () =>
      text.evaluate((el) => {
        const [first, second, third] = el.querySelectorAll('p')
        const line = parseFloat(getComputedStyle(el).lineHeight)
        const gap = (a: HTMLElement, b: HTMLElement) =>
          Math.round((b.getBoundingClientRect().top - a.getBoundingClientRect().bottom) / line)
        return [
          first!.innerText,
          Math.round(first!.getBoundingClientRect().height / line),
          gap(first!, second!),
          gap(second!, third!),
        ]
      })
    assert({
      given: 'a line break, leading and repeated spaces, then one and three blank lines',
      should: 'show the original whitespace in units of the current line height',
      actual: await spacing(),
      expected: ['First   line\n  Second line', 2, 1, 3],
    })
    await reader.keyboard.press('=')
    await editor.fill((await editor.inputValue()).replace('Third line\n\n\n\n', 'Third line\n\n\n'))
    await reader.keyboard.press('ArrowDown')
    await reader.keyboard.press('ArrowDown')
    await reader.keyboard.press('ArrowDown')
    await reader.keyboard.press('2')
    await reader.keyboard.press('j')
    assert({
      given: 'a larger font, an edited pause, three line steps, a section jump and Jump back',
      should: 'scale the gaps and return to the fourth spoken line at the cue',
      actual: [
        await spacing(),
        await text
          .getByText('Fourth line')
          .evaluate(
            (el) =>
              Math.abs(el.getBoundingClientRect().top - parseFloat(getComputedStyle(el.parentElement!).paddingTop)) <=
              1,
          ),
        errors,
      ],
      expected: [['First   line\n  Second line', 2, 1, 2], true, []],
    })
  })
})

test({ name: 'day note — empty, closed and unavailable picture-in-picture windows', timeout: 60000 }, async (t) => {
  await runWysiwygE2e(t, fixture, async ({ page, origin, errors }) => {
    await page.goto(`${origin}/${day.ymd}/notes/new`)
    const button = page.getByRole('button', { name: 'Pop out', exact: true })
    const [reader] = await Promise.all([page.context().waitForEvent('page'), button.click()])
    await reader.getByText(/Write a line/).waitFor()
    await page.locator('.sky-note-editor h1').click()
    await page.keyboard.type('Atlas')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Welcome!')
    await reader.getByText('Welcome!').waitFor()
    await reader.close()
    await button.waitFor()

    await page.evaluate(() => {
      Object.defineProperty(window, 'documentPictureInPicture', {
        configurable: true,
        value: { requestWindow: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
      })
    })
    await button.click()
    await page.getByText(/Allow picture-in-picture/).waitFor()
    await page.evaluate(() => Object.defineProperty(window, 'documentPictureInPicture', { value: undefined }))
    await button.click()
    await page.getByText(/HTTPS or localhost/).waitFor()
    assert({
      given: 'a window closed with its native control, then a blocked and an unsupported pop-out',
      should: 'explain how to retry and keep the note open for editing',
      actual: [
        await page.title(),
        await page.locator('.sky-note-editor').getByText('Welcome!').isVisible(),
        await button.isEnabled(),
        errors,
      ],
      expected: ['sky · Atlas', true, true, []],
    })
  })
})
