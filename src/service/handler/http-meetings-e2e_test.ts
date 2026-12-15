import { spyOn } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { defaultAvailabilityTemplate, defaultDayLineStyle } from '#lib/calendarScheduler/availabilityMessage.ts'
import type { CalendarDraft, CalendarFields } from '#lib/calendarScheduler/types.ts'
import type { CalendarEvent } from '#lib/google/calendar.ts'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { calendarInterval, PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const modelReturning = (text: string) =>
  new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })

test(
  {
    name: 'meeting composer — solo blocks, people disambiguation, conflicts and mobile layout before sending',
    timeout: 60000,
  },
  async (t) => {
    const sent: CalendarFields[] = []
    const jane = { id: 'jane', name: 'Jane Doe', hint: 'Atlas', emails: [] }
    const otherJane = { id: 'other-jane', name: 'Jane Smith', hint: 'Widget', emails: ['jane.smith@example.com'] }
    const taylor = { id: 'taylor', name: 'Taylor Morgan', hint: 'Atlas', emails: [] }
    const sam = {
      id: 'sam',
      name: 'Sam Rivera',
      hint: 'Atlas',
      emails: ['sam@example.com', 'sam.work@example.com', 'sam.team@example.com'],
    }
    const soloFields: CalendarFields = {
      title: 'Focus time',
      date: '2030-05-03',
      time: '13:00',
      timezone: 'America/New_York',
      duration: 120,
      account: '',
      guests: [],
      conference: 'none',
      description: '',
    }
    const meetingFields: CalendarFields = {
      title: 'Atlas review',
      date: '2030-05-03',
      time: '15:00',
      timezone: 'America/New_York',
      duration: 30,
      account: '',
      guests: [],
      description: '',
    }
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Test notebook\n',
        tempPrefix: 'sky-meeting-ui-',
        day: true,
        now: new ZonedDateTime(new PlainDateTime('10:00', '2030-05-01'), 'America/New_York'),
        meetings: (userDataDir) => ({
          dir: path.join(userDataDir, 'meetings'),
          setup: async () => ({
            date: '2030-05-01',
            timezone: 'America/New_York',
            accounts: ['organizer@example.com'],
          }),
          people: async () => [taylor],
          parse: async (query) => {
            if (query.includes('focus time')) {
              return {
                fields: soloFields,
                invitees: [],
                assumptions: [],
                questions: [],
                unsupported: [],
              }
            }
            return {
              fields: meetingFields,
              assumptions: ['Friday means 2030-05-03. Assuming 30 minutes.'],
              questions: [],
              unsupported: [],
              invitees: [
                { query: 'Jane', candidates: [jane, otherJane], selected: null },
                { query: 'Sam', candidates: [sam], personId: sam.id, selected: null },
              ],
            }
          },
          availability: async (timing) => {
            if (timing.duration === 120) {
              return {
                date: timing.date,
                timezone: timing.timezone,
                warnings: [],
                calendars: ['Work'],
                alternatives: [],
                events: [],
                reviewKey: 'a'.repeat(64),
              }
            }
            return {
              date: timing.date,
              timezone: timing.timezone,
              warnings: [],
              calendars: ['Work', 'Personal'],
              alternatives: timing.time === '15:00' ? ['14:30', '16:00'] : [],
              reviewKey: 'a'.repeat(64),
              events: [
                {
                  id: 'planning',
                  title: 'Planning',
                  start: `${meetingFields.date}T10:00:00-04:00`,
                  end: `${meetingFields.date}T11:00:00-04:00`,
                  allDay: false,
                  calendar: 'Work',
                  busy: true,
                  conflict: false,
                },
                {
                  id: 'design',
                  title: 'Design review',
                  start: `${meetingFields.date}T15:00:00-04:00`,
                  end: `${meetingFields.date}T16:00:00-04:00`,
                  allDay: false,
                  calendar: 'Work',
                  busy: true,
                  conflict: timing.time === '15:00',
                },
              ],
            }
          },
          create: async (fields, hooks) => {
            await hooks.beforeSave()
            await hooks.saving()
            sent.push(fields)
            return {
              title: fields.title,
              calendarUrl: 'https://calendar.google.com/calendar/event?eid=example',
              zoomUrl: fields.conference === 'none' ? '' : 'https://example.com/zoom-meeting',
            }
          },
        }),
      },
      async ({ page, origin, errors }) => {
        // 1. Solo block: defaults to no conferencing, preserves full duration, omits invite & Zoom actions.
        await page.setViewportSize({ width: 1440, height: 1100 })
        await page.goto(`${origin}/clock`)
        await page.getByRole('button', { name: 'Schedule Meeting', exact: true }).click()
        await page.getByLabel('What are we scheduling?').fill('Block off 1pm to 3pm tomorrow for focus time')
        const createSolo = page.getByRole('button', { name: 'Create event', exact: true })
        await createSolo.and(page.locator(':not([disabled])')).waitFor()
        const conference = page.getByRole('combobox', { name: 'Video conferencing', exact: true })
        assert({
          given: 'a solo focus block request',
          should: 'enable creation without guests and default to no video link',
          actual: [await conference.inputValue(), await page.getByLabel('Minutes', { exact: true }).inputValue()],
          expected: ['None', '120'],
        })
        await conference.click()
        await page.getByRole('option', { name: 'Zoom', exact: true }).click()
        await conference.click()
        await page.getByRole('option', { name: 'None', exact: true }).click()
        await createSolo.click()
        await page.getByRole('heading', { name: 'Time blocked', exact: true }).waitFor()
        assert({
          given: 'a saved solo event',
          should: 'preserve its full duration and omit invitation and Zoom actions',
          actual: [
            sent.at(-1),
            await page.getByRole('button', { name: 'Copy Zoom link', exact: true }).count(),
            await page.getByText('Only on your calendar.').count(),
          ],
          expected: [{ ...soloFields, account: 'organizer@example.com' }, 0, 1],
        })
        await page.getByRole('button', { name: 'Done', exact: true }).click()

        // 2. Multi-guest meeting with conflicts, person disambiguation, and phone layout verification.
        await page.goto(`${origin}/clock`)
        await page.getByRole('button', { name: 'Schedule Meeting', exact: true }).click()
        await page.getByLabel('What are we scheduling?').fill('Meet Jane and Sam on Friday at 3 PM about Atlas')
        await page.getByText('1 scheduling conflict', { exact: true }).waitFor()
        const create = page.getByRole('button', { name: 'Create & send invites', exact: true })
        assert({
          given: 'a parsed draft with two possible Janes',
          should: 'show the conflict and require the person to be chosen without sending',
          actual: [await create.isDisabled(), sent.length],
          expected: [true, 1],
        })
        const samOptions = page.getByRole('group', { name: 'Sam Rivera', exact: true })
        assert({
          given: 'one matched contact with three addresses',
          should: 'show their identity once, group the email choices and avoid asking which person they are',
          actual: [
            await samOptions.getByText('Sam Rivera', { exact: true }).count(),
            await samOptions.getByRole('button').count(),
            await page.getByText('Who do you mean by “Sam”?', { exact: true }).count(),
          ],
          expected: [1, 3, 0],
        })
        await maybeScreenshot(samOptions, 'meeting-email-choice-desktop.png', { envVar: 'SKY_MEETING_SCREENSHOTS' })
        await samOptions.getByRole('button', { name: 'Use sam@example.com for Sam Rivera', exact: true }).click()
        await page.getByRole('button', { name: /Jane Doe No email saved/ }).click()
        const janeEmail = page.getByLabel('Email for Jane Doe', { exact: true })
        await janeEmail.waitFor({ timeout: 5000 })
        assert({
          given: 'a chosen person without a saved email',
          should: 'focus their email field and keep sending disabled',
          actual: [await janeEmail.evaluate((input) => input === document.activeElement), await create.isDisabled()],
          expected: [true, true],
        })
        const janeCard = page.locator('.sky-meeting-guest').filter({ has: janeEmail })
        await janeCard.getByRole('button', { name: 'Change', exact: true }).click()
        await page.getByRole('button', { name: /Jane Smith jane.smith@example.com/ }).click()
        const selectedJane = page.locator('.sky-meeting-guest').filter({ hasText: 'jane.smith@example.com' })
        await selectedJane.getByRole('button', { name: 'Change', exact: true }).click()
        await page.getByRole('button', { name: /Jane Doe No email saved/ }).click()
        await janeEmail.fill('not-an-email')
        assert({
          given: 'an incomplete email for the chosen person',
          should: 'require a usable address before resolving the invitee',
          actual: await page.getByRole('button', { name: 'Use email', exact: true }).isDisabled(),
          expected: true,
        })
        await janeEmail.fill('jane@example.com')
        await page.getByRole('button', { name: 'Use email', exact: true }).click()
        await create.and(page.locator(':not([disabled])')).waitFor()
        await maybeScreenshot(page, 'meeting-desktop.png', {
          envVar: 'SKY_MEETING_SCREENSHOTS',
          animations: 'disabled',
        })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForFunction(
          () => document.querySelector('.sky-schedule-page')?.getBoundingClientRect().width === 390,
        )
        await maybeScreenshot(page, 'meeting-mobile.png', {
          envVar: 'SKY_MEETING_SCREENSHOTS',
          animations: 'disabled',
        })
        const layout = await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          footer: document.querySelector('.sky-meeting-footer')!.getBoundingClientRect().bottom,
          route: location.pathname,
        }))
        assert({
          given: 'the same meeting on a narrow phone',
          should: 'fill the screen without horizontal overflow and keep the action footer in view',
          actual: [layout.width, layout.footer <= 844, layout.route],
          expected: [390, true, '/schedule'],
        })
        await page.getByRole('button', { name: '1 conflict · Review your day', exact: true }).click()
        const afterReview = await page.locator('.sky-meeting-footer').boundingBox()
        assert({
          given: 'the mobile shortcut to the day',
          should: 'scroll only the meeting body and keep the footer on screen',
          actual: !!afterReview && afterReview.y >= 0 && afterReview.y + afterReview.height <= 845,
          expected: true,
        })
        await maybeScreenshot(page, 'meeting-mobile-day.png', {
          envVar: 'SKY_MEETING_SCREENSHOTS',
          animations: 'disabled',
        })
        await page.getByRole('button', { name: '2:30 PM', exact: true }).click()
        await page.getByText('This time is clear', { exact: true }).waitFor()
        const samCard = page.locator('.sky-meeting-guest').filter({ hasText: 'Sam Rivera' })
        await samCard.getByRole('button', { name: 'Change', exact: true }).click()
        assert({
          given: 'changing an invite address on a phone',
          should: 'offer the same three choices under one name and wait for the new address',
          actual: [
            await samOptions.getByText('Sam Rivera', { exact: true }).count(),
            await samOptions.getByRole('button').count(),
            await create.isDisabled(),
            sent.length,
          ],
          expected: [1, 3, true, 1],
        })
        await maybeScreenshot(samOptions, 'meeting-email-choice-mobile.png', { envVar: 'SKY_MEETING_SCREENSHOTS' })
        await samOptions.getByRole('button', { name: 'Use sam.work@example.com for Sam Rivera', exact: true }).click()
        await page.getByLabel('Add invitees', { exact: true }).fill('Taylor')
        await page.getByRole('button', { name: /Taylor Morgan No email saved/ }).click()
        const taylorEmail = page.getByLabel('Email for Taylor Morgan', { exact: true })
        await taylorEmail.waitFor()
        assert({
          given: 'a contact without an email selected from search on a phone',
          should: 'open email entry immediately without asking to choose the same person again',
          actual: [
            await taylorEmail.evaluate((input) => input === document.activeElement),
            await page.getByRole('button', { name: /Taylor Morgan No email saved/ }).count(),
            await create.isDisabled(),
            sent.length,
          ],
          expected: [true, 0, true, 1],
        })
        await taylorEmail.fill('taylor@example.com')
        await taylorEmail.press('Enter')
        await page.getByLabel('Add invitees', { exact: true }).fill('new@example.com')
        await page.getByRole('button', { name: 'Add', exact: true }).click()
        await page
          .getByLabel('What are we scheduling?')
          .fill('Meet Jane and Sam on Friday at 3 PM about Atlas, updated')
        assert({
          given: 'changed wording after a draft is reviewed',
          should: 'prevent sending stale details',
          actual: [await create.isDisabled(), sent.length],
          expected: [true, 1],
        })
        await page.getByLabel('What are we scheduling?').fill('Meet Jane and Sam on Friday at 3 PM about Atlas')
        await create.click()
        await page.getByRole('heading', { name: 'Meeting scheduled', exact: true }).waitFor()
        assert({
          given: 'chosen people, manually supplied emails and a free time',
          should: 'preserve the chosen names and send the reviewed meeting only on the final action',
          actual: [sent.length, sent[1]?.time, sent[1]?.guests, errors],
          expected: [
            2,
            '14:30',
            [
              { name: 'Jane Doe', email: 'jane@example.com' },
              { name: 'Sam Rivera', email: 'sam.work@example.com' },
              { name: 'Taylor Morgan', email: 'taylor@example.com' },
              { name: 'new@example.com', email: 'new@example.com' },
            ],
            [],
          ],
        })
      },
    )
  },
)

test(
  {
    name: 'meeting composer — live AI race recovery and multi-account From selection through conflicts',
    timeout: 60000,
  },
  async (t) => {
    const oldStarted = Promise.withResolvers<void>()
    const latestStarted = Promise.withResolvers<void>()
    const releaseOld = Promise.withResolvers<void>()
    const releaseLatest = Promise.withResolvers<void>()
    const oldFinished = Promise.withResolvers<void>()
    let retryFails = true
    let phase: 'live' | 'accounts' = 'live'
    let defaultAccount: string | undefined
    const sent: CalendarFields[] = []
    const person = {
      id: 'sam',
      name: 'Sam Rivera',
      hint: 'Atlas',
      emails: ['sam@example.com', 'sam.work@example.com'],
    }
    const liveDraft = (time: string, duration = 30): CalendarDraft => ({
      fields: {
        title: 'Meeting with Sam',
        date: '2030-05-03',
        time,
        timezone: 'America/New_York',
        duration,
        account: '',
        guests: [],
        description: '',
      },
      invitees: [{ query: 'Sam', candidates: [person], selected: null }],
      assumptions: [],
      questions: [],
      unsupported: [],
    })
    const accountFields: CalendarFields = {
      title: 'Alex and Jane',
      date: '2030-05-03',
      time: '09:15',
      timezone: 'America/Chicago',
      duration: 60,
      account: '',
      guests: [],
      description: '',
    }
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Test notebook\n',
        tempPrefix: 'sky-meeting-live-accounts-',
        day: true,
        now: new ZonedDateTime(new PlainDateTime('10:00', '2030-05-01'), 'America/New_York'),
        meetings: (userDataDir) => ({
          dir: path.join(userDataDir, 'meetings'),
          setup: async () =>
            phase === 'live'
              ? { date: '2030-05-03', timezone: 'America/New_York', accounts: ['organizer@example.com'] }
              : {
                  date: '2030-05-01',
                  timezone: accountFields.timezone,
                  accounts: ['work@example.com', 'personal@example.com'],
                  organizers: {
                    'work@example.com': { personId: 'alex', emails: ['work@example.com', 'alex@example.org'] },
                  },
                  ...(defaultAccount ? { defaultAccount } : {}),
                },
          people: async () => [],
          parse: async (query) => {
            if (phase === 'accounts') {
              return {
                fields: accountFields,
                assumptions: ['Using the next future Friday, 2030-05-03.'],
                questions: [],
                unsupported: [],
                invitees: [
                  {
                    query: 'Alex',
                    candidates: [
                      {
                        id: 'alex',
                        name: 'Alex Morgan',
                        hint: 'Atlas',
                        emails: ['work@example.com', 'alex@example.org'],
                      },
                    ],
                    personId: 'alex',
                    selected: null,
                  },
                  {
                    query: 'Jane',
                    candidates: [{ id: 'jane', name: 'Jane Doe', hint: 'Atlas', emails: ['jane@example.com'] }],
                    selected: { name: 'Jane Doe', email: 'jane@example.com' },
                  },
                ],
              }
            }
            if (query === 'Meet Sam at 4 PM') {
              oldStarted.resolve()
              await releaseOld.promise
              const result = liveDraft('16:00')
              oldFinished.resolve()
              return result
            }
            if (query === 'Meet Sam at 5 PM for 90 minutes') {
              latestStarted.resolve()
              await releaseLatest.promise
              return liveDraft('17:00', 90)
            }
            if (query === 'Meet Sam at 6 PM' && retryFails) {
              retryFails = false
              throw new Error('Temporarily unavailable.')
            }
            const time = query === 'Meet Sam' ? '' : query === 'Meet Sam at 3 PM' ? '15:00' : '18:00'
            return liveDraft(time)
          },
          availability: async (timing) =>
            phase === 'live'
              ? {
                  date: timing.date,
                  timezone: timing.timezone,
                  events: [],
                  warnings: [],
                  calendars: ['Work'],
                  alternatives: [],
                  reviewKey: 'a'.repeat(64),
                }
              : {
                  date: timing.date,
                  timezone: timing.timezone,
                  warnings: [],
                  calendars: ['Work', 'Personal'],
                  alternatives: ['11:00', '11:15'],
                  reviewKey: 'b'.repeat(64),
                  events: [
                    {
                      id: 'hold',
                      title: 'Focus block',
                      start: `${accountFields.date}T08:00:00-05:00`,
                      end: `${accountFields.date}T11:00:00-05:00`,
                      allDay: false,
                      calendar: 'Work · work@example.com',
                      busy: true,
                      conflict: true,
                    },
                  ],
                },
          create: async (fields, hooks) => {
            await hooks.beforeSave()
            await hooks.saving()
            sent.push(fields)
            return {
              title: fields.title,
              calendarUrl: 'https://example.com/calendar',
              zoomUrl: 'https://example.com/zoom',
            }
          },
        }),
      },
      async ({ page, origin, errors }) => {
        // 1. Live AI updates preserve human edits, ignore out-of-order responses, and recover on Retry.
        await page.goto(`${origin}/clock`)
        await page.getByRole('button', { name: 'Schedule Meeting', exact: true }).click()
        const wording = page.getByLabel('What are we scheduling?')
        const time = page.getByLabel('Time', { exact: true })
        const minutes = page.getByLabel('Minutes', { exact: true })
        const create = page.getByRole('button', { name: 'Create & send invites', exact: true })
        const waitForTime = (value: string) =>
          page.waitForFunction(
            (expected) => document.querySelector<HTMLInputElement>('input[type="time"]')?.value === expected,
            value,
          )
        await wording.fill('Meet Sam')
        await page.getByRole('button', { name: 'Use sam.work@example.com for Sam Rivera', exact: true }).click()
        assert({
          given: 'only a name typed into the meeting prompt',
          should: 'show the person automatically while leaving the unfinished time empty',
          actual: [await time.inputValue(), await create.isDisabled()],
          expected: ['', true],
        })
        await page.getByLabel('Meeting title', { exact: true }).fill('Atlas planning')
        await minutes.fill('45')
        await page.getByLabel('Add invitees', { exact: true }).fill('extra@example.com')
        await page.getByRole('button', { name: 'Add', exact: true }).click()
        await wording.fill('Meet Sam at 3 PM')
        await waitForTime('15:00')
        assert({
          given: 'a time added after choosing an email and editing the draft',
          should: 'update automatically while retaining the chosen email, extra guest, title and duration',
          actual: [
            await minutes.inputValue(),
            await page.getByLabel('Meeting title', { exact: true }).inputValue(),
            await page.locator('.sky-meeting-guest').count(),
            await page.locator('.sky-meeting-guest').first().getByText('sam.work@example.com', { exact: true }).count(),
          ],
          expected: ['45', 'Atlas planning', 2, 1],
        })
        await wording.fill('Meet Sam at 4 PM')
        await oldStarted.promise
        await wording.fill('Meet Sam at 5 PM for 90 minutes')
        await latestStarted.promise
        await minutes.fill('60')
        releaseLatest.resolve()
        await waitForTime('17:00')
        releaseOld.resolve()
        await oldFinished.promise
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert({
          given: 'out-of-order responses and an edit made while the latest request is pending',
          should: 'keep the newest time and the manual duration without sending',
          actual: [await time.inputValue(), await minutes.inputValue(), sent.length],
          expected: ['17:00', '60', 0],
        })
        await wording.fill('Meet Sam at 6 PM')
        await page.getByRole('button', { name: 'Retry', exact: true }).waitFor()
        assert({
          given: 'an AI failure after changing the wording',
          should: 'retain the review and block sending stale details',
          actual: [await time.inputValue(), await create.isDisabled()],
          expected: ['17:00', true],
        })
        await page.getByRole('button', { name: 'Retry', exact: true }).click()
        await waitForTime('18:00')
        await create.and(page.locator(':not([disabled])')).waitFor()
        assert({
          given: 'a successful retry',
          should: 'restore a ready draft with no automatic invitation',
          actual: [sent.length, errors.filter((error) => !error.includes('400'))],
          expected: [0, []],
        })

        // 2. Multiple accounts: missing From blocker vs conflict, organizer exclusion, conflict send, defaultAccount switch.
        phase = 'accounts'
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.goto(`${origin}/schedule`)
        await wording.fill('Alex and Jane Friday at 9:15 AM for 1 hr')
        await page.getByText('1 scheduling conflict', { exact: true }).waitFor()
        const blocker = page.getByRole('button', { name: 'Choose a From account to schedule', exact: true })
        const fromBox = await page.locator('.sky-meeting-account').boundingBox()
        assert({
          given: 'multiple accounts without a default and a conflicting event',
          should: 'keep From visible above the fold and explain why Create is disabled separately from conflicts',
          actual: [
            await create.isDisabled(),
            await blocker.isVisible(),
            await page.getByRole('button', { name: '1 conflict · Review your day', exact: true }).isVisible(),
            !!fromBox && fromBox.y >= 0 && fromBox.y + fromBox.height <= 900,
          ],
          expected: [true, true, true, true],
        })
        await maybeScreenshot(page, 'meeting-missing-account.png', {
          envVar: 'SKY_MEETING_SCREENSHOTS',
          animations: 'disabled',
        })
        await blocker.click()
        await page.getByRole('option', { name: 'work@example.com', exact: true }).click()
        await create.and(page.locator(':not([disabled])')).waitFor()
        const footer = page.locator('.sky-meeting-footer')
        assert({
          given: 'choosing a From account while a scheduling conflict remains',
          should: 'enable Create with only the other guest and skip the organizer email picker',
          actual: [
            await create.isDisabled(),
            await footer.getByText('From work@example.com').count(),
            await footer.getByText('1 invitation', { exact: true }).count(),
            await page
              .locator('.sky-meeting-guest')
              .allTextContents()
              .then((rows) => rows.length === 1 && rows[0]!.includes('Jane Doe')),
          ],
          expected: [false, 1, 1, true],
        })
        await maybeScreenshot(page, 'meeting-ready-conflict.png', {
          envVar: 'SKY_MEETING_SCREENSHOTS',
          animations: 'disabled',
        })
        await create.click()
        await page.getByRole('heading', { name: 'Meeting scheduled', exact: true }).waitFor()
        assert({
          given: 'creating a meeting despite a scheduling conflict',
          should: 'send with the chosen account and confirm it on the receipt',
          actual: [sent[0]?.account, sent[0]?.guests, await page.getByText('From work@example.com').count()],
          expected: ['work@example.com', [{ name: 'Jane Doe', email: 'jane@example.com' }], 1],
        })

        // Default account pre-selects immediately and switching From restores the former organizer as a guest.
        defaultAccount = 'work@example.com'
        await page.goto(`${origin}/schedule`)
        await wording.fill('Alex and Jane Friday at 9:15 AM for 1 hr')
        await create.and(page.locator(':not([disabled])')).waitFor()
        const sendFrom = page.getByRole('combobox', { name: 'Send from', exact: true })
        assert({
          given: 'multiple accounts with a default Professional account',
          should: 'pre-select the default account and enable scheduling right away',
          actual: [await sendFrom.inputValue(), await footer.getByText('From work@example.com').count()],
          expected: ['work@example.com', 1],
        })
        await sendFrom.click()
        await page.getByRole('option', { name: 'personal@example.com', exact: true }).click()
        assert({
          given: 'switching From to the secondary account',
          should: 'restore the guest choice for the former organizer under the new account',
          actual: [
            await footer.getByText('From personal@example.com').count(),
            await page.getByRole('button', { name: 'Use alex@example.org for Alex Morgan' }).count(),
          ],
          expected: [1, 1],
        })
      },
    )
  },
)

test(
  {
    name: 'schedule shows the daily agenda and copies the saved template with only selected, verified openings',
    timeout: 60000,
  },
  async (t) => {
    const today = PlainDate.today()
    const monday = today.addDays(8 - today.dayOfWeek)
    const dates = [monday.ymd, monday.addDays(1).ymd, monday.addDays(2).ymd]
    const timezone = 'America/Chicago'
    const request =
      'Meet Jane on Monday, Tuesday, or Wednesday afternoon. Leave 15 minutes between meetings. Show times in Pacific.'
    const search = {
      dates,
      startTime: '12:00',
      endTime: '17:00',
      timezone,
      displayTimezone: 'America/Los_Angeles',
      bufferMinutes: 15,
      minimumMinutes: 1,
      startMinutes: [],
      clarification: '',
    }
    const calendarEvent = (date: string, time: string, minutes: number, title: string): CalendarEvent => {
      const { start, end } = calendarInterval(new PlainDateTime({ date, time }), timezone, minutes)
      return {
        id: start,
        start,
        end,
        account: 'jane@example.com',
        title,
        attendees: [],
        eventType: 'default',
        allDay: false,
        status: 'confirmed',
      }
    }
    const events: CalendarEvent[] = [
      calendarEvent(dates[0]!, '08:15', 30, 'Studio planning'),
      calendarEvent(dates[0]!, '13:30', 60, 'Design review'),
      calendarEvent(dates[1]!, '11:30', 135, 'Project kickoff'),
      calendarEvent(dates[2]!, '11:45', 180, 'Team workshop'),
      { ...calendarEvent(dates[2]!, '15:30', 30, 'Optional office hours'), transparency: 'transparent' },
      ...dates.map((date, i) => ({
        ...calendarEvent(date, '14:00', i === 1 ? 60 : 30, 'Open studio'),
        transparency: 'transparent',
      })),
      {
        ...calendarEvent(dates[1]!, '08:00', 60, 'Office day'),
        start: dates[1]!,
        end: dates[2]!,
        allDay: true,
        eventType: 'workingLocation',
      },
    ]
    const parser = spyOn(models, 'aiModelByProfile').mockReturnValue({ model: modelReturning(JSON.stringify(search)) })
    const fast = spyOn(models, 'aiModel').mockReturnValue({
      model: modelReturning('Here are my openings ({{timezone}}).\n\n{{days}}\n\nWhat works for you?'),
    })
    let incomplete = false
    let sends = 0
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '# Test notebook\n',
          tempPrefix: 'sky-find-time-',
          day: true,
          meetings: (dir) => ({
            dir: path.join(dir, 'meetings'),
            setup: async () => ({ date: today.ymd, timezone, accounts: ['jane@example.com'] }),
            people: async () => [],
            parse: async () => ({
              fields: {
                title: 'Meet Jane',
                date: dates[0]!,
                time: '13:00',
                timezone,
                duration: 30,
                account: '',
                guests: [],
                description: '',
              },
              invitees: [],
              assumptions: [],
              questions: [],
              unsupported: [],
            }),
            readCalendars: async () => ({
              sources: [
                { id: 'work', label: 'Work', events: events.filter((event) => event.title !== 'Design review') },
                {
                  id: 'personal',
                  label: 'Personal',
                  events: incomplete ? [] : events.filter((event) => event.title === 'Design review'),
                  warning: incomplete ? 'Could not check Personal.' : undefined,
                },
              ],
              warnings: [],
            }),
            availability: async (timing) => ({
              ...timing,
              events: [],
              calendars: ['Work'],
              warnings: [],
              alternatives: [],
              reviewKey: 'a'.repeat(64),
            }),
            create: async () => {
              sends++
              throw new Error('An availability search must not create an event.')
            },
          }),
        },
        async ({ page, origin, errors, userDataDir }) => {
          const legacy = 'My openings in {{timezone}}.\n\n{{days}}\n\nDoes one work for you?'
          const meetingsDir = path.join(userDataDir, 'meetings')
          await mkdir(meetingsDir, { recursive: true })
          await writeFile(path.join(meetingsDir, 'availability-template.txt'), legacy)
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
          await page.setViewportSize({ width: 1440, height: 1100 })
          await page.goto(origin + '/clock')
          await page.getByRole('button', { name: 'Schedule Meeting', exact: true }).click()
          const prompt = page.getByLabel('What are we scheduling?')
          assert({
            given: 'the Clock entry point',
            should: 'open the booking page with the composer focused',
            actual: [new URL(page.url()).pathname, await prompt.evaluate((input) => input === document.activeElement)],
            expected: ['/schedule', true],
          })
          await prompt.fill(request)
          await page.getByLabel('Meeting title', { exact: true }).fill('Reviewed title')
          await page.getByRole('tab', { name: 'Find a time' }).click()
          const query = page.getByLabel('Describe the availability you want to share')
          const preview = page.getByLabel('Message preview', { exact: true })
          const previewStarts = (prefix: string) =>
            page.waitForFunction(
              (value) =>
                document
                  .querySelector<HTMLTextAreaElement>('textarea[aria-label="Message preview"]')
                  ?.value.startsWith(value),
              prefix,
            )
          await previewStarts('Here are my openings')
          const agenda = page.getByRole('region', { name: 'Your availability' })
          const columns = agenda.locator('.sky-find-day')
          const mondayColumn = columns.first()
          const afternoon = mondayColumn.getByRole('button', { name: '12:45–3 pm', exact: true })
          const planning = mondayColumn.getByRole('group', { name: 'Busy calendar event' }).filter({
            has: page.getByRole('heading', { name: 'Studio planning', exact: true }),
          })
          const kickoff = columns
            .nth(1)
            .getByRole('group', { name: 'Busy calendar event' })
            .filter({
              has: page.getByRole('heading', { name: 'Project kickoff', exact: true }),
            })
          assert({
            given: 'three requested afternoons with calendar events',
            should: 'show each title and its full Pacific time on the right day, including morning and free events',
            actual: [
              await planning.getByText('6:15–6:45 am', { exact: true }).count(),
              await mondayColumn.getByRole('heading', { name: 'Design review', exact: true }).count(),
              await kickoff.getByText('9:30–11:45 am', { exact: true }).count(),
              await columns.nth(2).getByText('Optional office hours', { exact: true }).count(),
              await columns.nth(2).getByText('1:30–2 pm · Shows as free', { exact: true }).count(),
              await agenda.locator('input[type="checkbox"], [role="checkbox"]').count(),
            ],
            expected: [1, 1, 1, 1, 1, 0],
          })
          const grid = agenda.getByRole('region', { name: 'Calendar time grid' })
          const noonBlocks = grid.getByRole('group', { name: 'Calendar event marked free' }).filter({
            has: page.getByRole('heading', { name: 'Open studio', exact: true }),
          })
          const bounds = await noonBlocks.evaluateAll((cards) =>
            cards.map((card) => {
              const rect = card.parentElement!.getBoundingClientRect()
              const title = card.querySelector('h4')!
              const titleVisible = title.clientHeight >= Math.floor(parseFloat(getComputedStyle(title).lineHeight))
              return { top: rect.top, height: rect.height, left: rect.left, titleVisible }
            }),
          )
          const noonTick = await grid.locator('[data-hour="12"]').boundingBox()
          const review = await mondayColumn
            .getByRole('group', { name: 'Busy calendar event' })
            .filter({
              has: page.getByRole('heading', { name: 'Design review', exact: true }),
            })
            .boundingBox()
          assert({
            given: 'noon appointments across three days with different agendas and one all-day entry',
            should: 'align all starts to the noon tick, double the height for an hour, and place overlaps side by side',
            actual: [
              bounds.length,
              bounds.every((box) => Math.abs(box.top - (noonTick!.y + noonTick!.height / 2)) < 1),
              bounds.every((box) => box.titleVisible),
              Math.abs(bounds[1]!.height - 2 * bounds[0]!.height) < 1,
              review!.x + review!.width <= bounds[0]!.left + 1,
              await columns.nth(1).getByRole('heading', { name: 'Office day' }).count(),
            ],
            expected: [3, true, true, true, true, 1],
          })
          const firstMessage = await preview.inputValue()
          const reviewEvent = mondayColumn.getByRole('button', { name: /^Review Design review,/ })
          const wholeAfternoon = mondayColumn.getByRole('button', { name: '10 am–3 pm', exact: true })
          await reviewEvent.click()
          await page.getByRole('button', { name: 'Ignore this occurrence' }).click()
          await wholeAfternoon.waitFor()
          await page.getByRole('button', { name: 'Copy availability' }).click()
          assert({
            given: 'a busy appointment ignored from its details',
            should: 'keep it visible for undo and offer the released time and buffer in the copied message',
            actual: [
              await mondayColumn
                .getByRole('group', { name: 'Ignored calendar event' })
                .getByText('Design review')
                .count(),
              (await page.evaluate(() => navigator.clipboard.readText())).includes(': 10 am–3 pm'),
            ],
            expected: [1, true],
          })
          await reviewEvent.click()
          await page.getByRole('button', { name: 'Count as busy' }).click()
          await afternoon.waitFor()
          const picker = page.getByRole('button', { name: /^Calendars, / })
          const personal = page.getByRole('button', { name: 'Personal', exact: true })
          const work = page.getByRole('button', { name: 'Work', exact: true })
          await picker.click()
          await personal.click()
          await wholeAfternoon.waitFor()
          await work.click()
          await page.getByText('All calendars are off. Showing your requested hours.').waitFor()
          assert({
            given: 'all calendars explicitly switched off',
            should: 'show the requested windows with every calendar still available to turn back on',
            actual: [
              await agenda.locator('.sky-find-event').count(),
              await wholeAfternoon.getAttribute('aria-pressed'),
              await personal.getAttribute('aria-pressed'),
            ],
            expected: [0, 'true', 'false'],
          })
          await work.click()
          await planning.waitFor()
          assert({
            given: 'one calendar enabled again',
            should: 'keep its events out of the grid and preserve the other calendar',
            actual: [await reviewEvent.count(), await planning.count(), await picker.getAttribute('aria-label')],
            expected: [0, 1, 'Calendars, 1 of 2 on'],
          })
          await personal.click()
          await page.keyboard.press('Escape')
          await afternoon.waitFor()
          await previewStarts('Here are my openings')
          const planningDetails = page.getByRole('dialog', { name: /^Review Studio planning,/ })
          await planning.click()
          await planningDetails.getByRole('button', { name: 'Ignore this occurrence' }).waitFor()
          await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'))
          await page.keyboard.press('Escape')
          await planningDetails.waitFor({ state: 'hidden' })
          assert({
            given: 'a flexible request on the other tab',
            should: 'show all three days, both Monday windows on one bullet and the requested display zone',
            actual: [
              await query.inputValue(),
              firstMessage.includes('Pacific'),
              firstMessage.split('\n').filter((line) => line.startsWith('•')).length,
              firstMessage.includes(': 10–11:15 am or 12:45–3 pm'),
              (await preview.inputValue()) === firstMessage,
              await afternoon.getByText('Proposed', { exact: true }).isVisible(),
              fast.mock.calls.some(([role]) => role === 'fast'),
              await page.title(),
            ],
            expected: [request, true, 3, true, true, true, true, 'sky · Find a time'],
          })
          await afternoon.press('Space')
          assert({
            given: 'a highlighted opening toggled with the keyboard',
            should: 'mark it available and update the email immediately',
            actual: [await afternoon.getAttribute('aria-pressed'), (await preview.inputValue()).includes('12:45–3 pm')],
            expected: ['false', false],
          })
          await reviewEvent.click()
          await page.getByRole('button', { name: 'Ignore this occurrence' }).click()
          await wholeAfternoon.waitFor()
          assert({
            given: 'ignoring a reminder merges a proposed opening with time deliberately switched off',
            should: 'keep the combined opening out of the email until explicitly proposed',
            actual: [
              await wholeAfternoon.getAttribute('aria-pressed'),
              (await preview.inputValue()).includes('10 am–3 pm'),
            ],
            expected: ['false', false],
          })
          await reviewEvent.click()
          await page.getByRole('button', { name: 'Count as busy' }).click()
          await afternoon.waitFor()
          assert({
            given: 'restoring the reminder splits that opening again',
            should: 'restore the original proposal choices on both sides of the meeting',
            actual: [
              await mondayColumn.getByRole('button', { name: '10–11:15 am' }).getAttribute('aria-pressed'),
              await afternoon.getAttribute('aria-pressed'),
            ],
            expected: ['true', 'false'],
          })
          await afternoon.press('Enter')
          await mondayColumn.getByRole('button', { name: '12:45–3 pm', pressed: true }).click()
          const palette = await mondayColumn.evaluate((column) => {
            const fill = (selector: string) => getComputedStyle(column.querySelector(selector)!).backgroundColor
            const busy = fill('[data-kind="busy"]')
            const proposed = fill('button[aria-pressed="true"]')
            const neutral = fill('button[aria-pressed="false"]')
            const swatch = document.createElement('span')
            column.append(swatch)
            const token = (name: string) => {
              swatch.style.backgroundColor = `var(${name})`
              return getComputedStyle(swatch).backgroundColor
            }
            const gray = neutral === token('--sky-s2')
            const green = proposed === token('--sky-workstream-green-fill')
            const amber =
              getComputedStyle(column.querySelector('[data-kind="busy"]')!).borderInlineStartColor ===
              token('--sky-amber')
            swatch.remove()
            return [new Set([busy, proposed, neutral]).size, gray, green, amber]
          })
          assert({
            given: 'a day with a meeting, a proposed range and an excluded opening',
            should: 'show three distinct fills and give the excluded opening the neutral surface color',
            actual: palette,
            expected: [3, true, true, true],
          })
          await maybeScreenshot(page, 'schedule-desktop.png', {
            envVar: 'SKY_SCHEDULE_SCREENSHOTS',
            animations: 'disabled',
          })
          await page.getByRole('button', { name: 'Copy availability' }).click()
          const copied = await page.evaluate(() => navigator.clipboard.readText())
          assert({
            given: 'one Monday opening removed by clicking its time range',
            should: 'copy exactly the visible bullets and no private events',
            actual: [
              copied,
              copied.includes('12:45'),
              events.some((event) => copied.includes(event.title)),
              await afternoon.getAttribute('aria-pressed'),
              await afternoon.getByText('Not proposed', { exact: true }).isVisible(),
              sends,
            ],
            expected: [await preview.inputValue(), false, false, 'false', true, 0],
          })
          // Hold booking's setup body open so going forward cancels it after the response headers arrive.
          await page.evaluate(() => {
            const browser: Window = window
            const fetch = browser.fetch
            browser.fetch = async (input, init) => {
              const signal = init?.signal
              if (input !== '/meetings/_api/setup' || !signal) return fetch(input, init)
              browser.fetch = fetch
              const response = await fetch(input, init)
              response.json = () =>
                new Promise((_, reject) => {
                  document.body.dataset.setupBody = 'pending'
                  signal.addEventListener('abort', () => reject(signal.reason), { once: true })
                })
              return response
            }
          })
          await page.goBack()
          await page.waitForFunction(() => document.title === 'sky · Reviewed title')
          assert({
            given: 'browser back to booking',
            should: 'retain manually reviewed details',
            actual: await page.getByLabel('Meeting title', { exact: true }).inputValue(),
            expected: 'Reviewed title',
          })
          await page.waitForFunction(() => document.body.dataset.setupBody === 'pending')
          await page.goForward()
          await page.waitForFunction(() => document.title === 'sky · Find a time')
          if ((await afternoon.getAttribute('aria-pressed')) === 'false') await afternoon.click()
          await page.getByRole('button', { name: 'Edit template' }).click()
          const editor = page.getByRole('dialog', { name: 'Edit availability template' })
          const lineInput = editor.getByRole('textbox', { name: 'Day line', exact: true })
          const saveTemplate = editor.getByRole('button', { name: 'Save template' })
          assert({
            given: 'a saved plain-text template from before day styles',
            should: 'open with the original wording and bullet format',
            actual: [
              await editor.getByLabel('Email template', { exact: true }).inputValue(),
              await lineInput.inputValue(),
              await page.title(),
            ],
            expected: [legacy, defaultDayLineStyle.dayLine, 'sky · Edit availability template'],
          })
          await lineInput.fill('{{times}}')
          assert({
            given: 'a day line with no day or date',
            should: 'point to the missing placeholder before saving',
            actual: [
              await saveTemplate.isDisabled(),
              await editor.getByText('Include {{day}}, {{weekday}}, or {{date}} to identify the day.').isVisible(),
            ],
            expected: [true, true],
          })
          const customLine = '  - {{weekday}} | {{times}}'
          const mondayLine = '  - Monday | 10–11:15 am / 12:45–3 pm'
          await lineInput.fill(customLine)
          await editor.getByLabel('Between openings', { exact: true }).fill(' / ')
          assert({
            given: 'a custom day line and separator',
            should: 'preview the actual selected openings with the exact spacing before save',
            actual: await editor.getByLabel('Day line preview', { exact: true }).textContent(),
            expected: mondayLine,
          })
          await maybeScreenshot(editor, 'schedule-template.png', {
            envVar: 'SKY_SCHEDULE_SCREENSHOTS',
            animations: 'disabled',
          })
          await saveTemplate.click()
          await editor.waitFor({ state: 'hidden' })
          await page.getByRole('button', { name: 'Copy availability' }).click()
          const styled = await preview.inputValue()
          assert({
            given: 'changing just the day style while the model has polished the email',
            should: 'copy the exact custom lines with the polished introduction',
            actual: [
              styled.startsWith('Here are my openings'),
              styled.split('\n').includes(mondayLine),
              await page.evaluate(() => navigator.clipboard.readText()),
            ],
            expected: [true, true, styled],
          })
          const staleStyle = await page.request.post(origin + '/meetings/_api/availability/template', {
            data: {
              previous: { template: legacy, ...defaultDayLineStyle },
              format: { template: legacy, ...defaultDayLineStyle, timeSeparator: ', ' },
            },
          })
          assert({
            given: 'a stale editor with the same email wording',
            should: 'protect the newer day style',
            actual: staleStyle.status(),
            expected: 409,
          })
          await page.getByRole('button', { name: 'Edit template' }).click()
          const saved = 'I can meet at these times in {{timezone}}.\n\n{{days}}\n\nLet me know.'
          // An unusable model response falls back to the saved wording.
          fast.mockReturnValue({ model: modelReturning('Missing the required placeholders.') })
          await page.getByLabel('Email template', { exact: true }).fill(saved)
          await page.getByRole('button', { name: 'Save template' }).click()
          await previewStarts('I can meet')
          const stale = await page.request.post(origin + '/meetings/_api/availability/template', {
            data: { previous: defaultAvailabilityTemplate, template: defaultAvailabilityTemplate },
          })
          assert({
            given: 'a stale template editor',
            should: 'preserve the newer saved template',
            actual: stale.status(),
            expected: 409,
          })
          await page.setViewportSize({ width: 390, height: 844 })
          await reviewEvent.click()
          await page.getByRole('button', { name: 'Ignore this occurrence' }).click()
          await wholeAfternoon.waitFor()
          await picker.click()
          await work.click()
          await planning.waitFor({ state: 'detached' })
          await page.reload()
          await query.fill(request)
          await wholeAfternoon.waitFor()
          assert({
            given: 'a phone reload with one calendar off and an ignored reminder',
            should: 'remember both choices and allow the occurrence and the calendar to be restored',
            actual: [
              await picker.getAttribute('aria-label'),
              await mondayColumn.getByRole('group', { name: 'Ignored calendar event' }).count(),
              await planning.count(),
            ],
            expected: ['Calendars, 1 of 2 on', 1, 0],
          })
          await reviewEvent.click()
          await page.getByRole('button', { name: 'Count as busy' }).click()
          await afternoon.waitFor()
          await picker.click()
          await work.click()
          await page.keyboard.press('Escape')
          await planning.waitFor()
          await previewStarts('I can meet')
          assert({
            given: 'a reload after changing the wording',
            should: 'restore the saved day style and separator',
            actual: (await preview.inputValue()).split('\n').includes(mondayLine),
            expected: true,
          })
          await page.getByRole('button', { name: 'Edit template' }).click()
          await lineInput.fill('{{day}} {{times}}')
          await editor.getByRole('button', { name: 'Cancel' }).click()
          await editor.waitFor({ state: 'hidden' })
          assert({
            given: 'an unsaved day style on a phone',
            should: 'keep the saved lines when the editor is cancelled',
            actual: (await preview.inputValue()).split('\n').includes(mondayLine),
            expected: true,
          })
          await afternoon.click()
          await maybeScreenshot(page, 'schedule-phone.png', {
            envVar: 'SKY_SCHEDULE_SCREENSHOTS',
            animations: 'disabled',
          })
          const layout = await page
            .locator('.sky-find-day')
            .evaluateAll((days) => days.map((day) => day.getBoundingClientRect().top))
          const horizontal = await grid.evaluate((viewport) => {
            const axis = viewport.querySelector('.sky-grid-axis')!
            const before = axis.getBoundingClientRect().left
            viewport.scrollLeft = viewport.scrollWidth
            const pinned = viewport.scrollLeft > 0 && Math.abs(axis.getBoundingClientRect().left - before) < 1
            viewport.scrollLeft = 0
            return pinned
          })
          assert({
            given: 'a direct load of Find a time on a phone',
            should: 'keep days on one horizontal grid with pinned hours and restore the saved template',
            actual: [
              layout.length,
              new Set(layout).size,
              horizontal,
              await page.evaluate(() => document.documentElement.scrollWidth),
              await page.title(),
            ],
            expected: [3, 1, true, 390, 'sky · Find a time'],
          })
          incomplete = true
          await page.evaluate(() => window.dispatchEvent(new Event('focus')))
          await page.getByText('Could not check Personal.', { exact: false }).first().waitFor()
          assert({
            given: 'a connected calendar that fails during refresh',
            should: 'keep the known events and the typed request while withholding unverified openings',
            actual: [
              await agenda.locator('button[aria-pressed]').count(),
              await planning.isVisible(),
              await page.getByRole('button', { name: 'Copy availability' }).isDisabled(),
              await query.inputValue(),
              sends,
            ],
            expected: [0, true, true, request, 0],
          })
          await picker.click()
          await personal.click()
          await wholeAfternoon.waitFor()
          assert({
            given: 'turning off the failed calendar while the working calendar stays on',
            should: 'release verified openings without waiting for the disabled calendar to recover',
            actual: [
              await planning.count(),
              await agenda.getByText('Could not check Personal.', { exact: false }).count(),
              await wholeAfternoon.getAttribute('aria-pressed'),
            ],
            expected: [1, 0, 'false'],
          })
          await personal.click()
          await page.keyboard.press('Escape')
          await page.getByText('Could not check Personal.', { exact: false }).first().waitFor()
          incomplete = false
          await page.getByRole('button', { name: 'Check again' }).first().click()
          await afternoon.waitFor()
          assert({
            given: 'a previously enabled calendar recovers after retrying the same filters',
            should: 'recover the proposed morning without re-adding the excluded afternoon',
            actual: [
              await mondayColumn.getByRole('button', { name: '10–11:15 am' }).getAttribute('aria-pressed'),
              await afternoon.getAttribute('aria-pressed'),
            ],
            expected: ['true', 'false'],
          })
          await page.getByLabel('Buffer between meetings in minutes').fill('30')
          await mondayColumn.getByRole('button', { name: '1–3 pm', exact: true }).waitFor()
          await page.getByRole('button', { name: 'Adjust search hours and time zone' }).click()
          await page.getByLabel('Until', { exact: true }).fill('16:00')
          await page.getByLabel('Until', { exact: true }).press('Escape')
          await mondayColumn.getByRole('button', { name: '1–2 pm', exact: true }).waitFor()
          await page.getByRole('combobox', { name: 'Display time zone' }).click()
          await page.getByRole('option', { name: 'Eastern', exact: true }).click()
          await mondayColumn.getByRole('button', { name: '4–5 pm', exact: true }).waitFor()
          assert({
            given: 'changing the buffer, search hours and output time zone',
            should: 'apply the edited limits to the calendar and to the copy-ready text',
            actual: [(await preview.inputValue()).includes('Eastern'), (await preview.inputValue()).includes('4–5 pm')],
            expected: [true, true],
          })
          parser.mockReturnValue({ model: modelReturning(JSON.stringify({ ...search, startMinutes: [0, 30] })) })
          await query.fill(request + ' Start on the hour or on the half hour.')
          await mondayColumn.getByRole('button', { name: '1–3 pm', exact: true }).waitFor()
          await page.getByRole('button', { name: 'Copy availability' }).click()
          const copy = await page.evaluate(() => navigator.clipboard.readText())
          assert({
            given: 'an hour-or-half-hour start request with a 15-minute buffer and Pacific output',
            should: 'align the grid and the copied day lines, and state the start rule once in the saved email format',
            actual: [
              await agenda.getByText('Starts on the hour or half hour', { exact: true }).isVisible(),
              await afternoon.count(),
              copy.includes('  - Monday | 10–11:15 am / 1–3 pm'),
              copy.split('I can start on the hour or half hour.').length - 1,
              copy === (await preview.inputValue()),
            ],
            expected: [true, 0, true, 1, true],
          })
          await page.getByRole('button', { name: 'Adjust search hours and time zone' }).click()
          const starts = page.getByLabel('Meeting starts (Pacific)')
          assert({
            given: 'an interpreted half-hour grid',
            should: 'let the user review the allowed start marks',
            actual: await starts.inputValue(),
            expected: '0,30',
          })
          await starts.selectOption('30')
          await mondayColumn.getByRole('button', { name: '1:30–3 pm', exact: true }).waitFor()
          await starts.selectOption('')
          await afternoon.waitFor()
          assert({
            given: 'switching meeting starts back to any minute',
            should: 'restore the buffered 12:45 opening and clear the previous start rule from the message',
            actual: [
              (await preview.inputValue()).includes('12:45–3 pm'),
              (await preview.inputValue()).includes('I can start'),
            ],
            expected: [true, false],
          })
          assert({
            given: 'the calendar available again',
            should: 'recover without browser errors',
            actual: errors,
            expected: [],
          })
        },
      )
    } finally {
      parser.mockRestore()
      fast.mockRestore()
    }
  },
)
