import { typeComment } from '#commands/all/google/agent/lib/browserComments.ts'
import { insertSuggestedText, suggestedTextHtml } from '#commands/all/google/agent/lib/browserSuggestions.ts'
import { useSharedBrowser } from '#lib/browser/signIn/e2eTestHelpers.ts'
import { calendarBrowserSignedIn, signInGoogleBrowserContext } from '#lib/google/browserSignIn.ts'
import { assert, test } from '#test'

const getBrowser = useSharedBrowser()

test(
  { name: 'Google browser sign-in verifies the selected account and cancellation closes the window', timeout: 30000 },
  async () => {
    const context = await (await getBrowser()).newContext()
    try {
      const page = await context.newPage()
      const account = 'organizer@example.com'
      const requests: string[] = []
      await context.route('**/*', async (route) => {
        requests.push(route.request().method())
        const url = new URL(route.request().url())
        await route.fulfill({
          contentType: 'text/html',
          body:
            url.hostname === 'accounts.google.com'
              ? '<button onclick="location.href=\'https://calendar.google.com/calendar/u/0/r\'">Continue with another account</button>'
              : '<button id="identity" aria-label="Google Account: Other (other@example.com)">Account</button><button onclick="document.getElementById(\'identity\').setAttribute(\'aria-label\', \'Google Account: Organizer (organizer@example.com)\')">Choose organizer account</button>',
        })
      })
      const opened = Promise.withResolvers<void>()
      let verified = false
      const signing = signInGoogleBrowserContext(context, { account, onOpened: () => opened.resolve() }).then(() => {
        verified = true
      })
      await opened.promise
      await page.getByRole('button', { name: 'Continue with another account' }).click()
      await page.getByRole('button', { name: 'Choose organizer account' }).waitFor()
      assert({
        given: 'a Calendar page signed in to another account',
        should: 'keep waiting instead of mistaking a redirect or any Google login for the selected organizer',
        actual: [await calendarBrowserSignedIn(page, account), verified],
        expected: [false, false],
      })
      await page.getByRole('button', { name: 'Choose organizer account' }).click()
      await signing
      assert({
        given: 'the selected organizer verified after the page settles',
        should: 'finish sign-in without opening an event editor or performing an external write',
        actual: [verified, await calendarBrowserSignedIn(page, account), requests.every((method) => method === 'GET')],
        expected: [true, true, true],
      })
      const controller = new AbortController()
      const reopened = Promise.withResolvers<void>()
      const cancelled = signInGoogleBrowserContext(context, {
        account,
        signal: controller.signal,
        onOpened: () => reopened.resolve(),
      }).then(
        () => false,
        () => true,
      )
      await reopened.promise
      controller.abort()
      const rejected = await cancelled
      await context.close()
      assert({
        given: 'Cancel while the sign-in form is open',
        should: 'stop the attempt and close its browser context',
        actual: [rejected, context.pages().length],
        expected: [true, 0],
      })
    } finally {
      await context.close().catch(() => {})
    }
  },
)

test(
  {
    name: 'Suggested Google Doc text reaches the nested editor iframe as one paste without touching system clipboard',
    timeout: 30000,
  },
  async () => {
    const context = await (await getBrowser()).newContext()
    try {
      const page = await context.newPage()
      await page.setContent(`
        <!doctype html>
        <html>
          <body>
            <iframe id="docs-target" class="docs-texteventtarget-iframe"></iframe>
            <div id="comment-box" class="docos-input-textarea" contenteditable="true" aria-label="Comment"></div>
            <script>
              window.pastes = [];
              window.submittedComment = null;
              const frame = document.getElementById('docs-target');
              frame.contentDocument.open();
              frame.contentDocument.write('<div id="ed" contenteditable="true"></div>');
              frame.contentDocument.close();
              const ed = frame.contentDocument.getElementById('ed');
              // Docs can take a paste without preventDefault; the listener here does the same.
              ed.addEventListener('paste', (event) => {
                window.pastes.push({
                  plain: event.clipboardData.getData('text/plain'),
                  html: event.clipboardData.getData('text/html'),
                });
              });
              const commentBox = document.getElementById('comment-box');
              document.addEventListener('keydown', (event) => {
                if (event.metaKey && event.altKey && event.code === 'KeyM') {
                  event.preventDefault();
                  commentBox.focus();
                }
                if (event.metaKey && event.key === 'Enter' && document.activeElement === commentBox) {
                  event.preventDefault();
                  window.submittedComment = commentBox.innerText;
                }
              });
              frame.focus();
              ed.focus();
            </script>
          </body>
        </html>
      `)

      const suggested = " consectetur tem'por -- <elit> "
      await insertSuggestedText(page, suggested)
      const editor = await page.evaluate(() => {
        const pastes = (window as unknown as { pastes: { plain: string; html: string }[] }).pastes
        const frame = document.getElementById('docs-target') as HTMLIFrameElement
        const parsed = new DOMParser().parseFromString(pastes[0]?.html ?? '', 'text/html')
        return {
          pastes,
          htmlReadsAs: (parsed.body.textContent ?? '').replaceAll('\u00a0', ' '),
          typedAfterPaste: frame.contentDocument?.getElementById('ed')?.textContent ?? '',
        }
      })

      // The mock's comment shortcut listens on the top document; leave the editor iframe first.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

      await typeComment(
        page,
        '**Make the desired outcome clearer**\n\n- Seek a material reduction.\n- Keep thresholds internal.',
      )
      const submittedComment = await page.evaluate(() =>
        ((window as unknown as { submittedComment: string | null }).submittedComment ?? '').replaceAll('\r\n', '\n'),
      )

      assert({
        given:
          'a focused Docs-style hidden iframe whose paste listener does not preventDefault, and a contenteditable comment box in Chromium',
        should:
          'paste the verbatim text once, type nothing on top of it, and preserve blank-line comment spacing without touching navigator.clipboard',
        actual: { editor, submittedComment },
        expected: {
          editor: {
            pastes: [{ plain: suggested, html: suggestedTextHtml(suggested) }],
            htmlReadsAs: suggested,
            typedAfterPaste: '',
          },
          submittedComment:
            '*Make the desired outcome clearer*\n\n- Seek a material reduction.\n- Keep thresholds internal.',
        },
      })
    } finally {
      await context.close().catch(() => {})
    }
  },
)
