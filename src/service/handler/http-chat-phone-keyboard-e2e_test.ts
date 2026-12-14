import type { Page } from 'playwright'
import { assert, test } from '#test'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

// A phone as a browser describes one: a finger for a pointer, on a screen 390 by 844.
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
/** The keyboard this test raises covers the lower 424 of the page, leaving 420 in view. */
const KEYS = 424
const IN_VIEW = PHONE.viewport.height - KEYS

/** A phone's keyboard shortens what shows without resizing the page; the page hears of it this way. */
async function keyboard(page: Page, cover: number) {
  await page.evaluate((cover) => {
    const visual = window.visualViewport!
    if (cover > 0) {
      Object.defineProperty(visual, 'height', {
        configurable: true,
        get: () => document.documentElement.clientHeight - cover,
      })
    } else {
      delete (visual as unknown as { height?: number }).height
    }
    visual.dispatchEvent(new Event('resize'))
  }, cover)
}

/** Where the page's frame, message box and bar are, and whether the message box has the caret. */
async function shape(page: Page) {
  return await page.evaluate(async () => {
    // The scroll area hears of its new height when the page next draws.
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)))
    const box = document.querySelector('.sky-composer-shell')!.getBoundingClientRect()
    const scroll = document.querySelector('.sky-chat-viewport .sky-scroll')!
    return {
      keyboard: document.documentElement.dataset.keyboard !== undefined,
      frame: Math.round(document.querySelector('.sky-app')!.getBoundingClientRect().height),
      boxInView: Math.round(box.bottom) <= window.visualViewport!.height,
      bar: getComputedStyle(document.querySelector('.sky-bar')!).display !== 'none',
      writing: document.activeElement?.getAttribute('role') === 'textbox',
      atLastLine: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2,
    }
  })
}

/** A tap on the message box's own padding, under its line of text. */
async function tapBox(page: Page) {
  const box = await page.locator('.sky-composer-shell').boundingBox()
  if (!box) throw new Error('The message box is not on the page')
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 3)
}

test(
  {
    name: 'a chat on a phone opens with the keyboard down and keeps its message box above the keys',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock phone notebook\n',
        tempPrefix: 'sky-chat-phone-keyboard-',
        chat: (base) => replyThreadTestHost(base),
      },
      async ({ page: desk, origin }) => {
        const input = (page: Page) => page.getByRole('textbox', { name: 'Message sky…', exact: true })
        const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true })

        // A computer opens a chat ready to type, as it always has.
        await desk.goto(`${origin}/thread/phone-keyboard`)
        await send(desk).waitFor()
        await desk.waitForFunction(() => document.activeElement?.getAttribute('role') === 'textbox')

        const context = await desk.context().browser()!.newContext(PHONE)
        try {
          const page = await context.newPage()
          const errors: string[] = []
          page.on('pageerror', (error) => errors.push(error.message))
          await page.goto(`${origin}/thread/phone-keyboard`)
          await send(page).waitFor()
          await page.waitForFunction(() => !document.querySelector('.sky-composer-editor')?.hasAttribute('inert'))
          assert({
            given: 'a new chat opened on a phone',
            should: 'leave the caret out of the message box, so no keyboard rises, with the bar in place',
            actual: await shape(page),
            expected: { keyboard: false, frame: 844, boxInView: true, bar: true, writing: false, atLastLine: true },
          })

          await tapBox(page)
          assert({
            given: 'a tap on the message box, beside its line of text',
            should: 'put the caret in it',
            actual: (await shape(page)).writing,
            expected: true,
          })

          await keyboard(page, KEYS)
          assert({
            given: 'the keyboard up over the lower part of the page',
            should: 'end the frame where the keys begin, with the message box in view and the bar aside',
            actual: await shape(page),
            expected: { keyboard: true, frame: IN_VIEW, boxInView: true, bar: false, writing: true, atLastLine: true },
          })

          await page.keyboard.type('Review the Atlas plan')
          await send(page).tap()
          await page.getByText('All five agreements have been reviewed together.', { exact: true }).waitFor()
          await send(page).waitFor()
          await keyboard(page, 0)
          assert({
            given: 'the message sent and the keyboard down again',
            should: 'give the conversation the whole screen',
            actual: await shape(page),
            // A conversation hides the bar by itself.
            expected: { keyboard: false, frame: 844, boxInView: true, bar: false, writing: false, atLastLine: true },
          })

          await tapBox(page)
          const atTheTap = await shape(page)
          await keyboard(page, KEYS)
          assert({
            given: 'a second tap on the message box, in a conversation longer than what shows above the keys',
            should: 'shape the page for the keyboard at the tap itself, and keep the last line in view once it is up',
            actual: [atTheTap, await shape(page)],
            expected: [
              { keyboard: true, frame: IN_VIEW, boxInView: true, bar: false, writing: true, atLastLine: true },
              { keyboard: true, frame: IN_VIEW, boxInView: true, bar: false, writing: true, atLastLine: true },
            ],
          })

          // A message longer than the room above the keys: the box stops growing and scrolls its own text.
          await page.keyboard.insertText(
            'Freeze the Atlas plan names by Tuesday, move billing to the new price IDs on Wednesday, publish the ' +
              'pricing page on Thursday, and send the announcement to current customers the same afternoon. Hold ' +
              'the partner portal for two more weeks, and fix the Widget-V2 reader before billing moves, or every ' +
              'customer sees a blank total at checkout.',
          )
          const long = await page.evaluate(async () => {
            await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)))
            const text = document.querySelector<HTMLElement>('.sky-composer-text')!
            const zone = document.querySelector('.sky-composer-zone')!.getBoundingClientRect()
            return {
              boxInView: Math.round(zone.bottom) <= window.visualViewport!.height,
              conversationShows: document.querySelector('.sky-chat-viewport')!.clientHeight >= 40,
              scrollsItsOwnText: text.scrollHeight > text.clientHeight,
              pageStill: window.scrollY === 0,
            }
          })
          assert({
            given: 'a long message written with the keyboard up',
            should: 'keep the whole message box above the keys, leave the conversation a strip, and scroll the text',
            actual: long,
            expected: { boxInView: true, conversationShows: true, scrollsItsOwnText: true, pageStill: true },
          })

          // A tap that raises no keyboard: a tablet with keys attached.
          await keyboard(page, 0)
          await input(page).evaluate((field) => (field as HTMLElement).blur())
          await tapBox(page)
          const expecting = (await shape(page)).frame
          await page.waitForFunction(() => document.documentElement.dataset.keyboard === undefined)
          const givenBack = await shape(page)
          await input(page).evaluate((field) => (field as HTMLElement).blur())
          await tapBox(page)
          assert({
            given: 'taps on the message box that no keyboard answers',
            should: 'give the page back after the first, keep the caret, and leave the page alone on the next',
            actual: [expecting, givenBack.frame, givenBack.writing, (await shape(page)).frame, errors],
            expected: [IN_VIEW, 844, true, 844, []],
          })
        } finally {
          await context.close()
        }
      },
    )
  },
)
