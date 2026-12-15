import type { CalendarFields } from '#lib/calendarScheduler/types.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { CALENDAR_FIELDS, calendarApprovalTestHost } from './chat/calendarApprovalTestHelpers.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'
import { CalendarBrowserConnection } from './meetings/browserSignIn.ts'

test(
  {
    name: 'single and recurring meeting drafts edit, recover across sign-in failures and reloads, and send once',
    timeout: 60000,
  },
  async (t) => {
    let host!: ReturnType<typeof calendarApprovalTestHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock calendar notebook\n',
        tempPrefix: 'sky-calendar-e2e-',
        day: true,
        chat: (root) => {
          host = calendarApprovalTestHost(root)
          return host.chat
        },
      },
      async ({ page, origin, errors }) => {
        let browserSignIn = false
        let retries = 0
        let delayReceipt = true
        let pauseStatus = false
        let releaseStatus: (() => void) | undefined
        let signedIn = false
        let windows = 0
        let completeSignIn!: () => void
        const connection = new CalendarBrowserConnection(
          {
            check: async () => signedIn,
            signIn: async (_account, signal, opened) => {
              windows++
              opened()
              await new Promise<void>((resolve, reject) => {
                completeSignIn = () => {
                  signedIn = true
                  resolve()
                }
                signal.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true })
              })
            },
          },
          () => () => {},
        )
        await page.route('**/meetings/_api/**', async (route) => {
          const pathname = new URL(route.request().url()).pathname
          if (pathname.endsWith('/setup'))
            return route.fulfill({ json: { ...(await host.scheduler.setup()), browserSignIn } })
          if (pathname.endsWith('/browser')) return route.fulfill({ json: connection.status(CALENDAR_FIELDS.account) })
          if (pathname.endsWith('/browser/check'))
            return route.fulfill({ json: connection.status(CALENDAR_FIELDS.account, true) })
          if (pathname.endsWith('/browser/sign-in'))
            return route.fulfill({ json: connection.signIn(CALENDAR_FIELDS.account) })
          if (pathname.endsWith('/browser/cancel'))
            return route.fulfill({ json: connection.cancel(CALENDAR_FIELDS.account) })
          if (pathname.endsWith('/preview'))
            return route.fulfill({ json: await host.scheduler.preview(route.request().postDataJSON()) })
          if (pathname.endsWith('/people')) return route.fulfill({ json: [] })
          if (pathname.endsWith('/retry-review'))
            return route.fulfill({ json: await host.scheduler.retryReview(route.request().postDataJSON().draftId) })
          if (pathname.endsWith('/retry')) {
            retries++
            const job = await host.scheduler.retry(route.request().postDataJSON())
            return route.fulfill({
              status: 202,
              json: delayReceipt ? { ...job, state: 'creating', message: undefined, recovery: undefined } : job,
            })
          }
          if (pathname.includes('/jobs/')) {
            if (pauseStatus) {
              pauseStatus = false
              await new Promise<void>((resolve) => {
                releaseStatus = resolve
              })
            }
            const job = await host.scheduler.get(pathname.split('/').at(-1)!)
            return route.fulfill({
              status: job ? 200 : 404,
              json:
                job && retries && delayReceipt
                  ? { ...job, state: 'creating', message: undefined, recovery: undefined }
                  : (job ?? { message: 'No job yet.' }),
            })
          }
          return route.fulfill({ json: [] })
        })

        // 1. Single meeting draft: edit, reload, send once, verify links and phone layout.
        const singleStart = await fetch(`${origin}/chat/single/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: 'Schedule Atlas planning with Jane.',
            profile: 'test',
            contextTokens: 0,
            saves: false,
          }),
        })
        const singleTurn = singleStart.text()
        if (!singleStart.ok) throw new Error(await singleTurn)
        try {
          await page.setViewportSize({ width: 1440, height: 1100 })
          await page.goto(`${origin}/thread/single`)
          const card = page.getByRole('region', { name: 'Meeting draft', exact: true })
          await card.getByRole('heading', { name: 'Atlas planning', exact: true }).waitFor()
          await maybeScreenshot(card, 'calendar-single-desktop.png', { envVar: 'SKY_CALENDAR_SCREENSHOTS' })
          assert({
            given: 'a prepared single meeting invitation',
            should: 'show guest details with no overflow or early send',
            actual: [
              await card.locator('.sky-calendar-guests').innerText(),
              await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
              host.sent.length,
            ],
            expected: ['J\nJane Doe\njane@example.com', true, 0],
          })
          await card.getByRole('button', { name: 'Edit', exact: true }).click()
          await card.getByLabel('Meeting title', { exact: true }).fill('Atlas revised planning')
          await card.getByLabel('Time', { exact: true }).fill('16:00')
          await card.getByLabel('Minutes', { exact: true }).fill('45')
          await card.getByLabel('Add invitees', { exact: true }).fill('sam@example.com')
          await card.getByRole('button', { name: 'Add', exact: true }).click()
          const save = card.getByRole('button', { name: 'Save changes', exact: true })
          await save.and(page.locator(':not([disabled])')).click()
          await card.getByRole('heading', { name: 'Atlas revised planning', exact: true }).waitFor()
          await page.reload()
          await card.getByRole('heading', { name: 'Atlas revised planning', exact: true }).waitFor()
          await card.getByRole('button', { name: 'Create & send invites', exact: true }).click()
          await card.getByText('Event created · Invitations sent', { exact: true }).waitFor()
          await singleTurn
          await page.reload()
          await card.getByRole('link', { name: 'Open Calendar', exact: true }).waitFor()
          await page.setViewportSize({ width: 390, height: 844 })
          const expectedSingle: CalendarFields = {
            ...CALENDAR_FIELDS,
            title: 'Atlas revised planning',
            time: '16:00',
            duration: 45,
            guests: [...CALENDAR_FIELDS.guests, { name: 'sam@example.com', email: 'sam@example.com' }],
          }
          assert({
            given: 'edits saved, reloaded, and approved once',
            should: 'create the reviewed event once and retain Calendar and Zoom links without phone overflow',
            actual: [
              host.sent.at(-1),
              await card.getByRole('link', { name: 'Open Calendar', exact: true }).getAttribute('href'),
              await card.getByRole('link', { name: 'Open Zoom', exact: true }).getAttribute('href'),
              await card.getByRole('button', { name: 'Create & send invites', exact: true }).count(),
              await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
            ],
            expected: [expectedSingle, 'https://example.com/calendar/atlas', 'https://example.com/zoom/atlas', 0, true],
          })
        } finally {
          await page.request.post(`${origin}/chat/single/stop`, { data: {} })
          await singleTurn
        }

        // 2. Recurring series with browser sign-in recovery, failure history, and explicit retry.
        browserSignIn = true
        const prepared = await host.scheduler.review({
          fields: { ...CALENDAR_FIELDS, recurrence: { frequency: 'weekly', interval: 1, ends: { type: 'never' } } },
        })
        host.setDraftIds([prepared.draftId!])
        host.setFailure('sign_in')
        const recoveryStart = await fetch(`${origin}/chat/recovery/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: 'Schedule weekly Atlas planning.',
            profile: 'test',
            contextTokens: 0,
            saves: false,
          }),
        })
        const recoveryStream = recoveryStart.text()
        if (!recoveryStart.ok) throw new Error(await recoveryStream)
        try {
          await page.setViewportSize({ width: 1440, height: 1300 })
          await page.goto(`${origin}/thread/recovery`)
          const card = page.getByRole('region', { name: 'Meeting draft', exact: true })
          await card.getByText('Weekly on Friday · No end date', { exact: true }).waitFor()
          await card.getByRole('button', { name: 'Edit', exact: true }).click()
          await card.getByLabel('Meeting title', { exact: true }).fill('Atlas launch review')
          await card.getByLabel('Time', { exact: true }).fill('16:15')
          await card.getByLabel('Minutes', { exact: true }).fill('45')
          await card.locator('.sky-meeting-description summary').click()
          await card.getByLabel('Agenda or note', { exact: true }).fill('Review the revised launch proposal.')
          await card.getByLabel('Repeat every', { exact: true }).fill('2')
          await card.getByRole('combobox', { name: 'Ends', exact: true }).click()
          await card.getByRole('option', { name: 'After', exact: true }).click()
          await card.getByLabel('Occurrences', { exact: true }).fill('13')
          await card
            .getByRole('button', { name: 'Save changes', exact: true })
            .and(page.locator(':not([disabled])'))
            .click()
          await card.getByRole('heading', { name: 'Atlas launch review', exact: true }).waitFor()
          await card.getByRole('button', { name: 'Sign in to Google', exact: true }).waitFor()
          assert({
            given: 'an edited recurring invitation while Google browser sign-in is required',
            should: 'offer sign-in and keep creation disabled',
            actual: [
              await card.getByRole('button', { name: 'Create series & send invites', exact: true }).isDisabled(),
              await card.getByText('Every 2 weeks on Friday · 13 occurrences', { exact: true }).count(),
              windows,
              host.sent.length,
            ],
            expected: [true, 1, 0, 1],
          })

          await card.getByRole('button', { name: 'Sign in to Google', exact: true }).click()
          await card.getByText('Finish signing in to Google', { exact: true }).waitFor()
          await page.reload()
          await card.getByRole('button', { name: 'Cancel sign-in', exact: true }).click()
          await card.getByRole('button', { name: 'Sign in to Google', exact: true }).click()
          await card.getByText('Finish signing in to Google', { exact: true }).waitFor()
          completeSignIn()
          await card.getByText('Signed in to Google', { exact: true }).waitFor()
          signedIn = false
          await card.getByRole('button', { name: 'Create series & send invites', exact: true }).click()
          await card.getByText('The event wasn’t created', { exact: true }).waitFor()
          await recoveryStream
          await page.reload()
          await card.getByRole('button', { name: 'Sign in to Google', exact: true }).waitFor()
          await card.getByRole('button', { name: 'Review saved draft', exact: true }).waitFor()
          const history = card.locator('.sky-calendar-history')
          await history.getByText('Previous attempt failed', { exact: false }).waitFor()
          assert({
            given: 'an edited series that failed on sign-in and reloaded',
            should: 'retain every edit in one card with collapsed timestamped history and no send',
            actual: [
              await card.count(),
              await card.getByRole('heading', { name: 'Atlas launch review', exact: true }).count(),
              await card.getByText('4:15 PM · 45 min', { exact: true }).count(),
              await card.getByText('Every 2 weeks on Friday · 13 occurrences', { exact: true }).count(),
              await card.locator('.sky-calendar-agenda').innerText(),
              host.sent.length,
              retries,
              await history.getAttribute('open'),
              (await history.locator('summary').innerText()).includes('2030-05-01'),
            ],
            expected: [1, 1, 1, 1, 'Review the revised launch proposal.', 1, 0, null, true],
          })

          await page.setViewportSize({ width: 390, height: 844 })
          await card.getByRole('button', { name: 'Sign in to Google', exact: true }).click()
          await card.getByText('Finish signing in to Google', { exact: true }).waitFor()
          completeSignIn()
          await card.getByText('Ready to retry your saved draft', { exact: true }).waitFor()
          host.setFailure('repeat')
          host.setWarning('Could not check Personal.')
          await card.getByRole('button', { name: 'Review saved draft', exact: true }).click()
          await card.getByText('Could not check Personal.', { exact: true }).waitFor()
          await card.getByRole('button', { name: 'Retry & send invites', exact: true }).click()
          await card.locator('header').getByText('Creating series…', { exact: true }).waitFor()
          delayReceipt = false
          await card
            .getByRole('alert')
            .filter({ hasText: 'Calendar did not keep the requested repeat schedule.' })
            .waitFor()
          pauseStatus = true
          await page.reload()
          await card.getByText('Checking saved result…', { exact: true }).waitFor()
          releaseStatus?.()
          await history.locator('summary').waitFor()
          await history.locator('summary').click()
          await history
            .getByText('Calendar did not keep the requested repeat schedule. Nothing was saved.', { exact: true })
            .waitFor()
          host.setFailure(undefined)
          await card.getByRole('button', { name: 'Review saved draft', exact: true }).click()
          await card.getByRole('button', { name: 'Retry & send invites', exact: true }).click()
          await card.getByText('Series created · Invitations sent', { exact: true }).waitFor()
          await page.reload()
          await card.getByText('Series created · Invitations sent', { exact: true }).waitFor()
          assert({
            given: 'a failed retry, reload status check, and explicit retry on a phone',
            should: 'create the exact edited series once and fit without overflow',
            actual: [
              await card.count(),
              host.sent.at(-1),
              retries,
              windows,
              await card.getByRole('button', { name: 'Review saved draft', exact: true }).count(),
              await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
            ],
            expected: [
              1,
              {
                ...CALENDAR_FIELDS,
                title: 'Atlas launch review',
                time: '16:15',
                duration: 45,
                description: 'Review the revised launch proposal.',
                recurrence: { frequency: 'weekly', interval: 2, ends: { type: 'after', count: 13 } },
              },
              2,
              3,
              0,
              true,
            ],
          })
        } finally {
          releaseStatus?.()
          await page.request.post(`${origin}/chat/recovery/stop`, { data: {} })
          await recoveryStream
        }

        // 3. Expired approval offers Calendar without claiming creation or resending.
        browserSignIn = false
        host.setWarning('')
        const expiredDraft = await host.scheduler.prepare({ request: 'Meet Jane for Atlas planning.' })
        host.setDraftIds([expiredDraft.draftId!])
        const expired = await fetch(`${origin}/chat/expired/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: 'Schedule Atlas.', profile: 'test', saves: false }),
        })
        const expiredTurn = expired.text()
        try {
          await page.goto(`${origin}/thread/expired`)
          const card = page.getByRole('region', { name: 'Meeting draft', exact: true })
          await card.getByRole('heading', { name: 'Atlas planning', exact: true }).waitFor()
          host.setNow('2031-05-01T12:00:00Z')
          await card.getByRole('button', { name: 'Create & send invites', exact: true }).click()
          await expiredTurn
          await card.getByText('Check Calendar before trying again', { exact: true }).waitFor()
          assert({
            given: 'an approved request that finishes without a saved receipt',
            should: 'offer Calendar without claiming creation or retrying, with no browser errors',
            actual: [
              host.sent.length,
              await card.getByRole('link', { name: 'Open Calendar', exact: true }).count(),
              errors,
            ],
            expected: [2, 1, []],
          })
        } finally {
          await page.request.post(`${origin}/chat/expired/stop`, { data: {} })
          await expiredTurn
        }
      },
    )
  },
)

test(
  {
    name: 'multi-event review shows one meeting, edits the selected date, and sends the exact reviewed batch',
    timeout: 60000,
  },
  async (t) => {
    let host!: ReturnType<typeof calendarApprovalTestHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock calendar notebook\n',
        tempPrefix: 'sky-calendar-batch-ui-',
        day: true,
        chat: (root) => {
          host = calendarApprovalTestHost(root)
          return host.chat
        },
      },
      async ({ page, origin, errors }) => {
        await page.route('**/meetings/_api/**', async (route) => {
          const pathname = new URL(route.request().url()).pathname
          if (pathname.endsWith('/setup')) return route.fulfill({ json: await host.scheduler.setup() })
          if (pathname.endsWith('/preview'))
            return route.fulfill({ json: await host.scheduler.preview(route.request().postDataJSON()) })
          if (pathname.includes('/jobs/')) {
            const job = await host.scheduler.get(pathname.split('/').at(-1)!)
            return route.fulfill({ status: job ? 200 : 404, json: job ?? { message: 'No job yet.' } })
          }
          return route.fulfill({ json: [] })
        })
        const drafts = await Promise.all(
          Array.from({ length: 12 }, (_, index) =>
            host.scheduler.review({
              fields: { ...CALENDAR_FIELDS, date: new PlainDate(CALENDAR_FIELDS.date).addDays(index).ymd },
            }),
          ),
        )
        host.setDraftIds(drafts.map((draft) => draft.draftId!))
        const response = await fetch(`${origin}/chat/batch/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: 'Schedule the listed Atlas sessions.',
            profile: 'test',
            contextTokens: 0,
            saves: false,
          }),
        })
        const stream = response.text()
        if (!response.ok) throw new Error(await stream)
        try {
          await page.setViewportSize({ width: 1440, height: 1200 })
          await page.goto(`${origin}/thread/batch`)
          const card = page.getByRole('region', { name: 'Meeting drafts', exact: true })
          await card.getByRole('heading', { name: 'Atlas planning', exact: true }).waitFor()
          const dates = card.getByRole('group', { name: 'Events in this request' })
          const desktopFits = await card.evaluate(
            (element) =>
              element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().height < 1400,
          )
          await page.setViewportSize({ width: 390, height: 844 })
          const phoneFits = await card.evaluate(
            (element) =>
              element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().height < 1400,
          )
          await maybeScreenshot(card, 'calendar-batch-mobile.png', { envVar: 'SKY_CALENDAR_SCREENSHOTS' })
          assert({
            given: 'twelve explicitly requested events on desktop and phone',
            should: 'show one bounded review card, one set of guest details, and the exact send count',
            actual: [
              await dates.getByRole('button').count(),
              await card.locator('.sky-calendar-preview').count(),
              await card.locator('.sky-calendar-guests').count(),
              await card.getByRole('button', { name: 'Create 12 events & send invites', exact: true }).count(),
              desktopFits,
              phoneFits,
              host.sent.length,
            ],
            expected: [12, 1, 1, 1, true, true, 0],
          })

          await dates.getByRole('button').last().click()
          await card.getByRole('button', { name: 'Edit', exact: true }).click()
          await card.getByLabel('Meeting title', { exact: true }).fill('Atlas final planning')
          await card.getByLabel('Time', { exact: true }).fill('16:00')
          assert({
            given: 'an edit to the selected event',
            should: 'show one editor and prevent losing unsaved changes by switching dates',
            actual: [
              await card.locator('.sky-calendar-edit').count(),
              await dates.getByRole('button').first().isDisabled(),
            ],
            expected: [1, true],
          })
          await card
            .getByRole('button', { name: 'Save changes', exact: true })
            .and(page.locator(':not([disabled])'))
            .click()
          await card.getByRole('heading', { name: 'Atlas final planning', exact: true }).waitFor()
          await page.reload()
          await dates.getByRole('button').last().click()
          await card.getByRole('heading', { name: 'Atlas final planning', exact: true }).waitFor()
          await card.getByRole('button', { name: 'Create 12 events & send invites', exact: true }).click()
          await card.getByText('Event created · Invitations sent', { exact: true }).waitFor()
          await stream
          assert({
            given: 'one selected event edited, a reload, and approval of the batch',
            should: 'send all reviewed events once with only the selected event changed and no browser errors',
            actual: [
              host.sent.length,
              host.sent.filter((fields) => fields.title === 'Atlas final planning').map((fields) => fields.time),
              host.sent.filter((fields) => fields.title === 'Atlas planning' && fields.time === '15:00').length,
              errors,
            ],
            expected: [12, ['16:00'], 11, []],
          })
        } finally {
          await page.request.post(`${origin}/chat/batch/stop`, { data: {} })
          await stream
        }
      },
    )
  },
)
