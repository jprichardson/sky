import { replyFixture, replyDay, proposed, revised } from '#lib/needsResponse/replyTestHelpers.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'Today opens the Ghostwriter editor, reviews a reply, and separates human and delegated activity',
    timeout: 60000,
  },
  async (t) => {
    const f = await replyFixture()
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Most Important\n\n- Review Atlas\n',
          file: 'time/' + dayFile(replyDay),
          tempPrefix: 'today-replies-',
          day: true,
          now: new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
          needsResponse: f.host,
        },
        async ({ page, origin, errors }) => {
          await page.route('**/settings/_api/writing-voice/edits?*', async (route) => {
            const source = new URL(route.request().url()).searchParams.get('source')
            await route.fulfill({ json: { edits: await f.learning.edits(source ?? undefined) } })
          })
          await page.goto(origin + '/?view=record')
          const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
          const reply = button('Reply to Jane Doe')
          await reply.waitFor()
          await reply.click()
          const body = page.locator('.sky-reply-frame .sky-writing-draft-body')
          await body.getByText(proposed).waitFor()
          assert({
            given: 'the reply arrow in Today',
            should: 'show a large Ghostwriter frame with a specific title',
            actual: [
              (await page.title()).includes('Reply to Jane Doe'),
              (await page.locator('.sky-reply-dialog').boundingBox())!.width > 780,
            ],
            expected: [true, true],
          })
          await button('What Sky checked').click()
          await page.getByText(/does not include either question/).waitFor()
          await button('Back to reply').click()
          await button('Original message').click()
          await page.getByRole('link', { name: /Open Gmail/ }).waitFor()
          await button('Back to reply').click()
          const first = await button('Next reply').isEnabled()
          await button(first ? 'Next reply' : 'Previous reply').click()
          await page.locator('.sky-reply-heading').getByText('Reply to Alex Chen').waitFor()
          const edit = page.getByRole('textbox', { name: 'Edit draft text' })
          await button('Edit').click()
          await edit.click()
          await page.keyboard.press('ControlOrMeta+a')
          await page.keyboard.insertText('[Sam: add the launch date here.]')
          await button('Save edit').click()
          await page.getByRole('alert').filter({ hasText: 'still has a placeholder' }).waitFor()
          assert({
            given: 'a saved reply with an unresolved note to the owner',
            should: 'explain the issue and keep editing available with sending disabled',
            actual: [await button('Review reply to Alex Chen').isDisabled(), await button('Edit').isEnabled()],
            expected: [true, true],
          })
          await button(first ? 'Previous reply' : 'Next reply').click()
          await button('Edit').click()
          await edit.click()
          await page.keyboard.press('ControlOrMeta+a')
          const manual = 'Can you send the two questions here first?'
          await page.keyboard.insertText(manual)
          await page.waitForFunction(
            (text) => Object.values(localStorage).some((value) => value.includes(text)),
            manual,
          )
          await button('Close reply').click()
          await reply.click()
          await edit.waitFor()
          assert({
            given: 'an edit interrupted by closing the dialog',
            should: 'keep the unsaved words for that request',
            actual: (await edit.innerText()).trim(),
            expected: manual,
          })
          await button('Save edit').click()
          await body.getByText(manual).waitFor()
          await button('Versions · 2').waitFor()
          await page.getByText('Why did you change how you asked for the questions?').waitFor()
          await button('Work on this…').click()
          await button('Make it shorter').click()
          await button('Rewrite').click()
          await body.getByText(revised).waitFor()
          await button('Review reply to Jane Doe').click()
          await button('Reply in thread').waitFor()
          assert({
            given: 'a revised reply in send review',
            should: 'show the exact wording and wait for confirmation',
            actual: [(await page.locator('.sky-send-message').innerText()).trim(), f.sent.length],
            expected: [revised, 0],
          })
          await button('Reply in thread').click()
          await page.getByText('Replied to Jane Doe').waitFor()
          await button('Sky handled 0 of 2 today · 0%').click()
          await page.getByText('1 reviewed').waitFor()
          await button('All 2').click()
          await page.locator('.sky-response-event').filter({ hasText: 'Jane Doe' }).click()
          await page.locator('.sky-response-detail').getByText(revised).waitFor()
          await page.keyboard.press('Escape')
          await button('Manage delegation').click()
          await page.getByRole('switch', { name: 'Ask for missing details' }).check()
          await page.getByRole('switch', { name: 'Alex Chen' }).check()
          await button('Allow automatic replies').click()
          await page.locator('.sky-delegation').waitFor({ state: 'hidden' })
          await page.setViewportSize({ width: 390, height: 844 })
          await button('Reply to Alex Chen').scrollIntoViewIfNeeded()
          const preview = await page.locator('.sky-nr-row .sky-nr-copy').first().boundingBox()
          assert({
            given: 'a narrow phone screen',
            should: 'use the space beneath the controls for the preview',
            actual: preview!.width > 250,
            expected: true,
          })
          await button('Reply to Alex Chen').click()
          await page.getByRole('alert').filter({ hasText: 'still has a placeholder' }).waitFor()
          await button('Undo').click()
          await body.getByText(proposed).waitFor()
          assert({
            given: 'the same reply reopened on a phone',
            should: 'allow review again after restoring the complete version',
            actual: await button('Review reply to Alex Chen').isEnabled(),
            expected: true,
          })
          const fits = await page.locator('.sky-reply-main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
          assert({
            given: 'a confirmed reply, opt-in and a second request at phone width',
            should: 'send once, save the chosen rule and fit the drawer without horizontal scrolling',
            actual: [f.sent, (await f.service.settings()).categories, fits, errors],
            expected: [[revised], ['clarify'], true, []],
          })
        },
      )
    } finally {
      await f.dispose()
    }
  },
)
