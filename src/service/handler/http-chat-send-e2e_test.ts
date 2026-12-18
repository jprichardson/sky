import { Buffer } from 'node:buffer'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { assert, test } from '#test'
import { ORIGINAL_DRAFT, writingDraftTestHost } from './chat/draftsTestHelpers.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const message = '**Atlas update**\n\n' + ORIGINAL_DRAFT

test(
  { name: 'Ghostwriter opens an existing Gmail conversation as a reply before the picker is clicked', timeout: 45000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock notebook\n',
        tempPrefix: 'sky-gmail-reply-',
        day: true,
        chat: (root) => writingDraftTestHost(root, { medium: 'Email', recipient: 'Jane Doe' }),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const account = 'owner@atlas.example'
        const to = 'jane@example.com'
        const subject = 'Re: Atlas schedule'
        const replyTo = { threadId: 'atlas', messageId: 'original' }
        const url = gmailThreadUrl(account, replyTo.threadId)
        const actions: unknown[] = []
        await page.route('**/settings/_api/connections**', (route) =>
          route.fulfill({
            json: {
              google: {
                accounts: [
                  { email: 'other@example.com', sending: false },
                  { email: account, sending: true },
                ],
              },
            },
          }),
        )
        await page.route('**/chat/*/drafts/*/email-account', (route) =>
          route.fulfill({ json: { account, reply: { account, to, subject, ...replyTo } } }),
        )
        await page.route('**/chat/*/drafts/*/send', (route) => {
          const body = route.request().postDataJSON()
          actions.push(body)
          return route.fulfill({
            json: {
              approvalId: 'preview',
              review: {
                provider: 'gmail',
                account,
                subject,
                to,
                text: ORIGINAL_DRAFT,
                replyTo,
                cc: body.destination.cc,
              },
            },
          })
        })
        const response = await page.request.post(origin + '/chat/main/messages', {
          data: {
            message: 'Help me draft a reply to Jane Doe on Gmail.\n\n[Original conversation](' + url + ')',
            profile: 'test-thread-model',
            contextTokens: 0,
            saves: true,
          },
        })
        if (!response.ok() || (await response.text()).includes('event: error'))
          throw new Error('Could not create draft')
        const lookup = page.waitForResponse((result) => result.url().endsWith('/email-account'))
        await page.goto(origin + '/thread/main')
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        const menu = page.getByRole('group', { name: 'Destination' })
        await lookup
        await card.getByRole('button', { name: 'Send via ' + account }).waitFor()
        await card.getByRole('button', { name: 'Reply…', exact: true }).click()
        const field = menu.getByRole('textbox', { name: 'Subject' })
        await field.waitFor()
        await maybeScreenshot(menu, 'gmail-reply.png', { animations: 'disabled' })
        assert({
          given: 'an existing Gmail reply request with two mailboxes and no subject in the wording',
          should: 'preselect the original mailbox, sender, conversation and subject with no provider write',
          actual: [
            await menu.getByRole('link', { name: /Reply in thread/ }).getAttribute('href'),
            await menu.locator('.sky-email-chip').allTextContents(),
            await field.inputValue(),
            await field.isEditable(),
            actions.length,
          ],
          expected: [url, [to], subject, false, 0],
        })
        await menu.getByRole('button', { name: 'New email' }).click()
        const editable = await field.isEditable()
        await menu.getByRole('button', { name: 'Reply in thread' }).click()
        await menu.getByRole('button', { name: 'Cc', exact: true }).click()
        await menu.getByRole('textbox', { name: 'Cc', exact: true }).fill('sam@example.com')
        await menu.getByRole('button', { name: 'Review reply' }).click()
        const modal = page.locator('.mantine-Modal-content')
        await modal.getByRole('button', { name: 'Reply in thread' }).waitFor()
        assert({
          given: 'a return from New email, an extra Cc and the review action',
          should: 'show the original thread, bind the approved message ID and stop before sending',
          actual: [
            editable,
            await modal.getByRole('link', { name: /Original email/ }).getAttribute('href'),
            actions,
            errors,
          ],
          expected: [
            true,
            url,
            [
              {
                action: 'review',
                revision: 1,
                destination: { kind: 'gmail', account, subject, to, cc: ['sam@example.com'], replyTo },
              },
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
    name: 'inline Ghostwriter menus share destinations, honor connection settings and review only actual sends',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock drafting notebook\n',
        tempPrefix: 'sky-draft-send-',
        day: true,
        chat: (root) => writingDraftTestHost(root, { draft: async () => message }),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const mailbox = 'jane@example.com'
        const recipient = 'alex@example.com'
        const actions: unknown[] = []
        const draftActions: unknown[] = []
        let sending = false
        let slackSending = false
        const otherMailbox = 'second-inbox@example.com'
        let multiple = true
        const predictions: unknown[] = []
        const choices: unknown[] = []
        let suggestion: Promise<string | null> = Promise.resolve(mailbox)
        await page.route('**/chat/*/drafts/*/email-account', async (route) => {
          predictions.push(route.request().postDataJSON())
          return route.fulfill({ json: { account: await suggestion } })
        })
        await page.route('**/settings/_api/settings', (route) =>
          route.fulfill({
            json: { theme: 'system', textSize: 'default', experimental: {}, providers: [], models: [], profiles: [] },
          }),
        )
        await page.route('**/settings/_api/connections**', async (route) => {
          const url = new URL(route.request().url())
          if (url.pathname.endsWith('/sending')) {
            const input = route.request().postDataJSON()
            choices.push(input)
            if (input.sender.provider === 'slack') slackSending = input.enabled
            else sending = input.enabled
            return route.fulfill({ json: { enabled: input.enabled } })
          }
          if (url.pathname.endsWith('/slack/channels'))
            return route.fulfill({
              json: {
                forYou: { dms: false, mentions: false, own: false },
                joined: 0,
                muted: 0,
                kept: 0,
                days: 0,
                channels: [],
                runs: [],
              },
            })
          if (url.pathname.endsWith('/slack/marks')) return route.fulfill({ json: { todos: 0, overdue: 0, saved: 0 } })
          if (url.pathname.endsWith('/slack'))
            return route.fulfill({
              json: {
                installed: true,
                ok: true,
                user: 'jane',
                userId: 'U0SELF0001',
                team: 'Atlas',
                workspace: 'https://atlas.slack.com',
                sending: slackSending,
              },
            })
          if (url.pathname.endsWith('/connections'))
            return route.fulfill({
              json: {
                google: {
                  client: true,
                  accounts: [
                    ...(multiple ? [{ email: otherMailbox, grants: ['Mail'], missing: [], sending: false }] : []),
                    { email: mailbox, grants: ['Mail'], missing: [], sending },
                  ],
                  setup: [],
                  leftovers: [],
                },
                secrets: [],
              },
            })
          return route.fulfill({ status: 404, json: {} })
        })
        await page.route('**/meetings/_api/people?*', (route) =>
          route.fulfill({ json: [{ name: 'Alex Doe', emails: [recipient] }] }),
        )
        await page.route('**/chat/*/drafts/*/slack-destinations', (route) =>
          route.fulfill({
            json: [
              { kind: 'channel', id: 'C0ATLAS001', label: '#atlas' },
              { kind: 'dm', id: 'D0ALEX0001', label: 'Alex Doe' },
              { kind: 'channel', id: 'C0OTHER001', label: '#general' },
            ],
          }),
        )
        const intended = { kind: 'dm', id: 'U0JANE0001', label: 'Jane D', detail: '@janed', likely: true }
        await page.route('**/chat/*/drafts/*/slack-destinations?recipient=1', (route) =>
          route.fulfill({ json: [intended] }),
        )
        await page.route('**/chat/*/drafts/*/slack-destinations?q=*', (route) =>
          new URL(route.request().url()).searchParams.get('q') === 'pat'
            ? route.fulfill({ json: [{ kind: 'dm', id: 'U0PAT00001', label: 'Pat Doe', detail: '@pat' }] })
            : route.fulfill({ status: 503, json: {} }),
        )
        const slackReview = {
          provider: 'slack',
          senderId: 'U0SELF0001',
          sender: 'jane',
          workspace: 'https://atlas.slack.com',
          targetId: 'C0ATLAS001',
          label: '#atlas',
          text: message,
        }
        const gmailReview = { provider: 'gmail', account: mailbox, to: recipient, subject: 'Atlas', text: message }
        const slackUrl = 'https://atlas.slack.com/archives/C0ATLAS001'
        const selfUrl = 'https://atlas.slack.com/archives/D0SELF0001/p1739447467000123'
        const gmailUrl = 'https://mail.google.com/mail/?authuser=jane%40example.com#drafts?compose=m1'
        let conflict = false
        let long = false
        await page.route('**/chat/*/drafts/*/send', async (route) => {
          const request = route.request().postDataJSON()
          const selected = request.destination
          const slackTarget =
            selected?.kind === 'self'
              ? { ...slackReview, targetId: slackReview.senderId, label: 'Yourself' }
              : selected?.to === intended.id
                ? { ...slackReview, targetId: intended.id, label: intended.label }
                : selected?.kind === 'dm'
                  ? { ...slackReview, targetId: 'U0PAT00001', label: 'Pat Doe' }
                  : slackReview
          const review =
            selected?.kind === 'gmail'
              ? { ...gmailReview, account: selected.account, to: selected.to, subject: selected.subject }
              : { ...slackTarget, text: long ? message.repeat(15) : message }
          if (request.action.endsWith('-draft')) {
            draftActions.push(request)
            const slack = request.action.includes('slack')
            if (request.action === 'save-slack-draft' && conflict)
              return route.fulfill({
                status: 400,
                json: {
                  message: 'There is already a draft for Pat Doe. Nothing was replaced or sent.',
                  composerUrl: slackUrl,
                },
              })
            return route.fulfill({
              json: request.action.startsWith('review')
                ? { approvalId: slack ? 'private-slack' : 'private-gmail', review }
                : { id: 'Dr1', url: slack ? slackUrl : gmailUrl },
            })
          }
          actions.push(request)
          return route.fulfill({
            json:
              request.action === 'review'
                ? { approvalId: selected.kind === 'self' ? 'self-review' : 'one-review', review }
                : { url: request.approvalId === 'self-review' ? selfUrl : gmailThreadUrl(mailbox, 't1') },
          })
        })
        const first = await page.request.post(`${origin}/chat/main/messages`, {
          data: { message: 'Draft an email to Jane.', profile: 'test-thread-model', contextTokens: 0, saves: true },
        })
        if (!first.ok() || (await first.text()).includes('event: error')) throw new Error(await first.text())
        const chat = `${origin}/thread/main`
        await page.setViewportSize({ width: 1440, height: 1040 })
        await page.goto(chat)
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        const button = card.getByRole('button', { name: 'Send to…', exact: true })
        const service = card.getByRole('button', { name: /^Send via / })
        const picker = page.getByRole('group', { name: 'Destination' })
        const dialog = page.locator('.mantine-Modal-content')
        const create = picker.getByRole('button', { name: 'Create draft', exact: true })
        const settings = picker.getByRole('link', { name: /Settings/ })
        const settled = (selector: string) =>
          page.waitForFunction((selector) => {
            const menu = document.querySelector(selector)
            return menu && getComputedStyle(menu).opacity === '1' && menu.getBoundingClientRect().width > 0
          }, selector)
        await card.getByRole('button', { name: 'Send via ' + mailbox }).waitFor()
        await service.click()
        const chosen = page.getByRole('menuitem', { name: 'Email · ' + mailbox })
        await chosen.waitFor()
        await settled('.mantine-Menu-dropdown')
        await maybeScreenshot(page, 'email-account-choice.png', { animations: 'disabled' })
        assert({
          given: 'two mailboxes and a suggested sender for the visible email draft',
          should: 'show the second mailbox on the card and check it in the menu before any action',
          actual: [predictions.slice(), (await chosen.innerText()).includes('✓'), actions.length, draftActions.length],
          expected: [[{ revision: 1 }], true, 0, 0],
        })
        await chosen.press('Escape')
        await chosen.waitFor({ state: 'hidden' })
        await button.click()
        await picker.getByText('Sending is off').waitFor()
        const google = await settings.getAttribute('href')
        assert({
          given: 'a connected Gmail inbox with sending off',
          should: 'offer the addressed draft form and settings without a send action',
          actual: [
            await create.isVisible(),
            google,
            await dialog.count(),
            await picker.getByRole('button', { name: 'Review email' }).count(),
            await card.getByText('Save draft').count(),
            actions.length,
            (await page.title()).includes('Draft an email'),
          ],
          expected: [true, '/settings/connections/google', 0, 0, 0, 0, true],
        })
        await picker.getByLabel('Subject').fill('Atlas')
        await picker.getByLabel('To', { exact: true }).fill('Ale')
        const alex = picker.getByRole('button', { name: 'Alex Doe ' + recipient })
        await alex.waitFor()
        await maybeScreenshot(page, 'gmail-destinations.png', { animations: 'disabled' })
        await alex.click()
        await create.click()
        await card.getByRole('link', { name: /Open in Gmail/ }).waitFor()
        assert({
          given: 'an email account and an autocompleted recipient in Create draft',
          should: 'create a private addressed Gmail draft without a separate save button or a send request',
          actual: [draftActions.slice(), actions.length, choices.length],
          expected: [
            [
              {
                action: 'review-gmail-draft',
                revision: 1,
                destination: { kind: 'gmail', account: mailbox, to: recipient, subject: 'Atlas' },
              },
              { action: 'save-gmail-draft', approvalId: 'private-gmail' },
            ],
            0,
            0,
          ],
        })
        await service.click()
        await page.getByRole('menuitem', { name: 'Slack' }).waitFor()
        await settled('.mantine-Menu-dropdown')
        await maybeScreenshot(page, 'service-menu.png', { animations: 'disabled' })
        await page.getByRole('menuitem', { name: 'Slack' }).click()
        await page.getByRole('menuitem', { name: 'Slack' }).waitFor({ state: 'hidden' })
        await maybeScreenshot(card, 'ghostwriter-actions.png', { animations: 'disabled' })
        await button.click()
        const othersOff = picker.getByText('Sending to others is off')
        const self = picker.getByRole('button', { name: 'Self', exact: true })
        const search = picker.getByLabel('Search people or channels')
        const jane = picker.getByRole('button', { name: 'Jane D @janed' })
        await othersOff.waitFor()
        assert({
          given: 'a connected Slack workspace with sending off',
          should: 'offer Self and drafts, with the switch linked in place of other send destinations',
          actual: [
            await create.getByText('Jane Doe', { exact: true }).isVisible(),
            await self.isVisible(),
            await search.count(),
            await settings.getAttribute('href'),
          ],
          expected: [true, true, 0, '/settings/connections/slack'],
        })
        await settled('.sky-send-menu[aria-label="Destination"]')
        await maybeScreenshot(page, 'slack-draft-choice.png', { animations: 'disabled' })
        await create.click()
        const channel = picker.getByRole('button', { name: '#atlas', exact: true })
        await channel.waitFor()
        await jane.waitFor()
        assert({
          given: 'a recipient with an abbreviated Slack profile outside recent conversations and sending off',
          should: 'offer the person first after Back without typing, opening a DM or writing a draft',
          actual: [
            await picker.getByRole('button').nth(1).getAttribute('aria-label'),
            await jane.getByText('Likely match').isVisible(),
            await picker.getByText('Look up').count(),
            await search.inputValue(),
            draftActions.length,
            actions.length,
          ],
          expected: ['Jane D @janed', true, 0, '', 2, 0],
        })
        await maybeScreenshot(page, 'slack-draft-destinations.png', { animations: 'disabled' })
        await search.fill('#at')
        assert({
          given: 'Create draft on Slack',
          should: 'wait for a destination, filtering channels without writing anything',
          actual: [
            await channel.isVisible(),
            await jane.count(),
            await picker.getByText('general').count(),
            draftActions.length,
            actions.length,
          ],
          expected: [true, 0, 0, 2, 0],
        })
        await search.press('ArrowDown')
        await page.keyboard.press('Enter')
        const link = card.getByRole('link', { name: /Open in Slack/ })
        await link.waitFor()
        assert({
          given: 'a channel selected in the private draft submenu',
          should: 'confirm only that draft and link to the conversation',
          actual: [await link.getAttribute('href'), draftActions.slice(2), actions.length, choices.length],
          expected: [
            slackUrl,
            [
              { action: 'review-slack-draft', revision: 1, destination: { kind: 'channel', to: 'C0ATLAS001' } },
              { action: 'save-slack-draft', approvalId: 'private-slack' },
            ],
            0,
            0,
          ],
        })
        multiple = false
        await page.goto(origin + google)
        const toggle = page.getByLabel(`Allow sending in Gmail from ${mailbox}`)
        await toggle.waitFor({ state: 'attached' })
        const initial = await toggle.isChecked()
        await toggle.press('Space')
        await page.getByText(/Sky asks you to review/).waitFor()
        await maybeScreenshot(page, 'sending-google.png')
        await page.goto(`${origin}/settings/connections/slack`)
        const slack = page.getByLabel('Allow sending to others in Slack')
        await slack.waitFor({ state: 'attached' })
        const slackDefault = await slack.isChecked()
        await maybeScreenshot(page, 'sending-slack.png')
        await page.goBack()
        await toggle.waitFor({ state: 'attached' })
        const googleTitle = await page.title()
        await page.goForward()
        await slack.waitFor({ state: 'attached' })
        assert({
          given: 'only Gmail is enabled in connection settings',
          should: 'keep Slack sending to others blocked and identify the connection through browser history',
          actual: [initial, slackDefault, choices, googleTitle, await page.title()],
          expected: [
            false,
            false,
            [{ sender: { provider: 'gmail', email: mailbox }, enabled: true }],
            'sky · Google',
            'sky · Slack',
          ],
        })
        await slack.press('Space')
        await page.getByText(/Sky asks you to review/).waitFor()
        await slack.press('Space')
        await page.getByText(/You can still send to yourself/).waitFor()
        assert({
          given: 'the Slack switch is turned on and back off',
          should: 'change only the active Slack connection',
          actual: [choices.slice(1), sending, slackSending],
          expected: [
            [true, false].map((enabled) => ({
              sender: { provider: 'slack', workspace: 'https://atlas.slack.com', userId: 'U0SELF0001' },
              enabled,
            })),
            true,
            false,
          ],
        })
        await page.goto(chat)
        await button.click()
        const emailInput = picker.getByLabel('To', { exact: true })
        const reviewEmail = picker.getByRole('button', { name: 'Review email' })
        await emailInput.fill(recipient)
        await picker.getByRole('button', { name: recipient, exact: true }).click()
        await reviewEmail.click()
        await picker.getByText('Add a subject before sending.').waitFor()
        await picker.getByLabel('Subject').fill('Atlas')
        await reviewEmail.click()
        const confirm = dialog.getByRole('button', { name: 'Send via Gmail' })
        await confirm.waitFor()
        await maybeScreenshot(page, 'sending-review.png', { animations: 'disabled' })
        const formatted = dialog.locator('.sky-send-message')
        assert({
          given: 'an email address and subject',
          should: 'show the reviewed destination, sender and formatted body and wait for a separate click',
          actual: [
            await dialog.getByText('To ' + recipient).isVisible(),
            await dialog.getByText('From ' + mailbox).isVisible(),
            await formatted.locator('strong').textContent(),
            actions.slice(),
          ],
          expected: [
            true,
            true,
            'Atlas update',
            [
              {
                action: 'review',
                revision: 1,
                destination: { kind: 'gmail', to: recipient, account: mailbox, subject: 'Atlas' },
              },
            ],
          ],
        })
        await dialog.getByRole('button', { name: 'View source' }).click()
        assert({
          given: 'the formatted send review',
          should: 'also let the owner inspect the exact outgoing text',
          actual: await dialog.locator('pre').textContent(),
          expected: message,
        })
        await confirm.click()
        const sentLink = card.getByRole('link', { name: /Sent to .*Open in Gmail/ })
        await sentLink.waitFor()
        assert({
          given: 'the final confirmation',
          should: 'send only the approval ID and link to the thread in the selected Gmail account',
          actual: [actions.slice(1), await sentLink.getAttribute('href'), errors],
          expected: [
            [{ action: 'send', approvalId: 'one-review' }],
            'https://mail.google.com/mail/?authuser=jane%40example.com#all/t1',
            [],
          ],
        })
        slackSending = true
        await page.setViewportSize({ width: 390, height: 780 })
        await service.click()
        await page.getByRole('menuitem', { name: 'Slack' }).click()
        await button.click()
        await channel.waitFor()
        await jane.waitFor()
        await settled('.sky-send-menu[aria-label="Destination"]')
        await maybeScreenshot(page, 'sending-phone.png', { animations: 'disabled' })
        const firstDestination = await picker.getByRole('button').first().getAttribute('aria-label')
        await jane.click()
        await dialog.getByText(intended.label, { exact: true }).waitFor()
        assert({
          given: 'the suggested DM at the top of Send to',
          should: 'review the exact Slack user ID and wait for confirmation',
          actual: [firstDestination, actions.slice(2), draftActions.length],
          expected: [
            'Jane D @janed',
            [{ action: 'review', revision: 1, destination: { kind: 'dm', to: intended.id } }],
            4,
          ],
        })
        await dialog.getByRole('button', { name: 'Back' }).click()
        await create.click()
        await picker.getByRole('button', { name: 'Back to Send to' }).click()
        await channel.click()
        await dialog.getByRole('button', { name: 'Send via Slack' }).waitFor()
        await settled('.mantine-Modal-content')
        await maybeScreenshot(page, 'sending-phone-review.png', { animations: 'disabled' })
        await dialog.getByRole('button', { name: 'Back' }).click()
        await channel.waitFor()
        assert({
          given: 'the same Slack channel in send mode on a narrow screen',
          should: 'open review and return to the picker without sending or creating a draft',
          actual: [
            actions.slice(3),
            draftActions.length,
            await picker.evaluate(
              (el) => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= window.innerWidth,
            ),
            errors,
          ],
          expected: [
            [{ action: 'review', revision: 1, destination: { kind: 'channel', to: 'C0ATLAS001' } }],
            4,
            true,
            [],
          ],
        })
        await search.fill('missing')
        await picker.getByText(/Slack member search is unavailable/).waitFor()
        await search.fill('pat')
        const pat = picker.getByRole('button', { name: 'Pat Doe @pat' })
        await pat.waitFor()
        await create.click()
        conflict = true
        await pat.click()
        const problem = card.getByRole('alert')
        await problem.getByText(/already a draft/).waitFor()
        assert({
          given: 'a recovered member lookup and a private DM with an existing Slack draft',
          should: 'use the selected user ID, explain the conflict and link to the composer without posting',
          actual: [draftActions.slice(4), await problem.getByRole('link').getAttribute('href'), actions.length],
          expected: [
            [
              { action: 'review-slack-draft', revision: 1, destination: { kind: 'dm', to: 'U0PAT00001' } },
              { action: 'save-slack-draft', approvalId: 'private-slack' },
            ],
            slackUrl,
            4,
          ],
        })
        await button.click()
        await create.click()
        await search.fill('https://atlas.slack.com/archives/D0PAT00001')
        await picker.getByRole('button', { name: /https:\/\/atlas/ }).click()
        const identity = picker.getByRole('button', { name: /Pat Doe.*U0PAT00001/ })
        await identity.waitFor()
        assert({
          given: 'a Slack link without a previously identified person',
          should: 'show the resolved person in the picker before writing anything',
          actual: [draftActions.slice(6), actions.length],
          expected: [
            [
              {
                action: 'review-slack-draft',
                revision: 1,
                destination: { kind: 'dm', to: 'https://atlas.slack.com/archives/D0PAT00001' },
              },
            ],
            4,
          ],
        })
        await identity.press('Escape')
        await picker.waitFor({ state: 'hidden' })
        long = true
        slackSending = false
        await button.click()
        await othersOff.waitFor()
        await self.click()
        await dialog.getByText('Yourself', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Send via Slack' }).waitFor()
        await settled('.mantine-Modal-content')
        const scroll = dialog.locator('.sky-send-scroll')
        await scroll.evaluate((element) => {
          element.scrollTop = element.scrollHeight
        })
        assert({
          given: 'a long self DM on a phone with Slack sending off',
          should: 'keep confirmation accessible and let the owner reach the end of the formatted message',
          actual: [
            await scroll.evaluate(
              (element) =>
                element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
            ),
            await dialog
              .getByRole('button', { name: 'Send via Slack' })
              .evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight),
            actions.slice(4),
          ],
          expected: [true, true, [{ action: 'review', revision: 1, destination: { kind: 'self' } }]],
        })
        await dialog.getByRole('button', { name: 'Send via Slack' }).click()
        await link.waitFor()
        assert({
          given: 'the owner confirms the note to themselves',
          should: 'send that approval once and show its receipt without enabling Slack sends to others',
          actual: [actions.slice(5), await link.getAttribute('href'), slackSending, choices.length],
          expected: [[{ action: 'send', approvalId: 'self-review' }], selfUrl, false, 3],
        })
        multiple = true
        await page.emulateMedia({ colorScheme: 'dark' })
        await service.click()
        const other = page.getByRole('menuitem', { name: 'Email · ' + otherMailbox })
        await other.waitFor()
        await settled('.mantine-Menu-dropdown')
        await maybeScreenshot(page, 'service-phone-dark.png', { animations: 'disabled' })
        await other.click()
        await button.click()
        await picker.getByText('Sending is off').waitFor()
        await picker.getByRole('button', { name: 'Remove ' + recipient + ' from To' }).click()
        await picker.getByRole('button', { name: /Self/ }).click()
        await create.click()
        await card.getByRole('link', { name: /Open in Gmail/ }).waitFor()
        // Chromium reports each deliberate provider refusal above as a failed resource.
        for (const response of ['503 (Service Unavailable)', '400 (Bad Request)']) {
          const at = errors.indexOf(
            'console: Failed to load resource: the server responded with a status of ' + response,
          )
          if (at >= 0) errors.splice(at, 1)
        }
        assert({
          given: 'a different, draft-only Gmail account and Self',
          should: 'address the draft to that specific mailbox and keep sending blocked',
          actual: [draftActions.slice(7), actions.length, errors],
          expected: [
            [
              {
                action: 'review-gmail-draft',
                revision: 1,
                destination: { kind: 'gmail', account: otherMailbox, to: otherMailbox, subject: 'Atlas' },
              },
              { action: 'save-gmail-draft', approvalId: 'private-gmail' },
            ],
            6,
            [],
          ],
        })
        await button.click()
        await create.waitFor()
        multiple = false
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await picker.getByText(/is unavailable. Choose another account/).waitFor()
        assert({
          given: 'the selected mailbox disappeared while the picker was open',
          should: 'wait for an explicit replacement, leaving both accounts untouched',
          actual: [await picker.getByText('Self').count(), actions.length, draftActions.length],
          expected: [0, 6, 9],
        })
        multiple = true
        const delayed = Promise.withResolvers<string>()
        suggestion = delayed.promise
        const suggesting = page.waitForRequest('**/chat/*/drafts/*/email-account')
        await page.reload()
        await suggesting
        await button.click()
        await picker.getByText('Checking Gmail…').waitFor()
        delayed.resolve(mailbox)
        await picker.getByLabel('Subject').waitFor()
        assert({
          given: 'Send to opens before the suggestion arrives',
          should: 'go straight to the selected mailbox’s destinations without asking for the account again',
          actual: [
            await service.getAttribute('aria-label'),
            await picker.getByText('Choose a sending account').count(),
          ],
          expected: ['Send via ' + mailbox, 0],
        })
        suggestion = Promise.resolve(null)
        await page.reload()
        await button.click()
        await picker.getByText('Choose a sending account').waitFor()
        await picker.getByRole('button', { name: otherMailbox }).click()
        await picker.getByText('Sending is off').waitFor()
        assert({
          given: 'the model could not choose between two mailboxes',
          should: 'leave both choices available and respect the manually chosen mailbox’s permission',
          actual: [await service.getAttribute('aria-label'), actions.length, draftActions.length, errors],
          expected: ['Send via ' + otherMailbox, 6, 9, []],
        })
      },
    )
  },
)

test(
  { name: 'a Slack DM draft never picks a namesake from recents while resolving the recipient', timeout: 30000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock drafting notebook\n',
        tempPrefix: 'sky-draft-recipient-',
        day: true,
        chat: (root) => writingDraftTestHost(root, { medium: 'Slack DM' }),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const lookup = Promise.withResolvers<void>()
        const actions: unknown[] = []
        let searches = 0
        let missing = false
        await page.route('**/settings/_api/connections/slack', (route) =>
          route.fulfill({
            json: {
              installed: true,
              ok: true,
              userId: 'U0SELF0001',
              workspace: 'https://atlas.slack.com',
              sending: true,
            },
          }),
        )
        await page.route('**/chat/*/drafts/*/send', (route) => {
          actions.push(route.request().postDataJSON())
          return route.fulfill({ json: {} })
        })
        await page.route('**/chat/*/drafts/*/slack-destinations', (route) =>
          route.fulfill({
            json: [
              { kind: 'channel', id: 'C0ATLAS001', label: '#atlas' },
              ...(missing ? [] : [{ kind: 'dm', id: 'D0JANE0001', label: 'Jane Doe' }]),
            ],
          }),
        )
        await page.route('**/chat/*/drafts/*/slack-destinations?recipient=1', async (route) => {
          searches++
          if (missing) return route.fulfill({ json: [] })
          await lookup.promise
          return route.fulfill({
            json: [
              { kind: 'dm', id: 'U0JANE0001', label: 'Jane Doe', detail: '@jdoe' },
              { kind: 'dm', id: 'U0JANE0002', label: 'Jane Doe', detail: '@jane' },
            ],
          })
        })
        const response = await page.request.post(origin + '/chat/main/messages', {
          data: { message: 'Draft a Slack DM to Jane.', profile: 'test-thread-model', contextTokens: 0, saves: true },
        })
        if (!response.ok() || (await response.text()).includes('event: error')) throw new Error(await response.text())
        await page.goto(origin + '/thread/main')
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        await card.getByRole('button', { name: 'Send via Slack' }).waitFor()
        const beforeOpen = searches
        await card.getByRole('button', { name: 'Send to…' }).click()
        const picker = page.getByRole('group', { name: 'Destination' })
        await picker.getByRole('button', { name: '#atlas' }).waitFor()
        const cached = await picker.getByRole('button', { name: 'Jane Doe', exact: true }).isDisabled()
        lookup.resolve()
        await picker.getByRole('button', { name: 'Jane Doe @jane' }).waitFor()
        assert({
          given: 'one cached conversation, then two exact directory matches',
          should: 'look up only on open, wait for both handles and leave the choice to the owner',
          actual: [
            beforeOpen,
            searches,
            cached,
            await picker.getByRole('button').first().innerText(),
            await picker
              .getByRole('button', { name: /^Jane Doe/ })
              .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
            actions,
            errors,
          ],
          expected: [0, 1, true, 'Create draft', ['Jane Doe @jdoe', 'Jane Doe @jane'], [], []],
        })
        await picker.getByRole('button', { name: 'Jane Doe @jane' }).press('Escape')
        await picker.waitFor({ state: 'hidden' })
        missing = true
        await card.getByRole('button', { name: 'Send to…' }).click()
        await picker.getByText(/No Slack match for/).waitFor()
        assert({
          given: 'no matching profile or recent conversation',
          should: 'offer search and keep the unresolved name out of the destinations',
          actual: [
            await picker.getByRole('button', { name: /^Jane Doe/ }).count(),
            await picker.getByText('Look up').count(),
            await picker.getByLabel('Search people or channels').isVisible(),
            actions,
            errors,
          ],
          expected: [0, 0, true, [], []],
        })
        await maybeScreenshot(picker, 'slack-no-match.png', { animations: 'disabled' })
      },
    )
  },
)

test(
  { name: 'revised Ghostwriter messages keep one toolbar at full, pane and phone widths', timeout: 60000 },
  async (t) => {
    let host!: ReturnType<typeof writingDraftTestHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock drafting notebook\n',
        tempPrefix: 'sky-draft-toolbar-',
        day: true,
        chat: (root) => (host = writingDraftTestHost(root)),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const mailbox = 'atlas-project-updates@example.com'
        const another = 'home@example.com'
        const pending = Promise.withResolvers<void>()
        let lookups = 0
        await page.route('**/chat/*/drafts/*/email-account', async (route) => {
          lookups++
          await pending.promise
          await route.fulfill({ json: { account: another } })
        })
        await page.route('**/settings/_api/settings', (route) =>
          route.fulfill({ json: { theme: 'system', textSize: 'default' } }),
        )
        await page.route('**/settings/_api/connections?accountsOnly=true', (route) =>
          route.fulfill({
            json: {
              google: {
                accounts: [another, mailbox].map((email) => ({ email, grants: ['Mail'], missing: [], sending: false })),
              },
            },
          }),
        )
        const url = `${origin}/chat/main`
        const response = await page.request.post(url + '/messages', {
          data: { message: 'Draft an email to Jane.', profile: 'test-thread-model', contextTokens: 0, saves: true },
        })
        if (!response.ok() || (await response.text()).includes('event: error')) throw new Error(await response.text())
        const list = await (await page.request.get(url + '/drafts')).json()
        const adopted = await page.request.post(`${url}/drafts/${list.drafts[0].id}`, { data: { action: 'adopt' } })
        const { draft } = await adopted.json()
        for (let revision = 1; revision <= 4; revision++)
          await host.writingDrafts.revise(
            draft.id,
            revision,
            {
              draft: revision === 4 ? message : 'Atlas revision ' + revision,
              agentModel: { model: 'claude-opus-5-5', effort: 'xhigh' },
            },
            'sky',
          )

        await page.setViewportSize({ width: 1440, height: 1050 })
        const thread = origin + '/thread/main'
        const suggesting = page.waitForRequest('**/chat/*/drafts/*/email-account')
        await page.goto(thread)
        await suggesting
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        await card.getByRole('button', { name: 'Use this version' }).waitFor()
        await card
          .locator('.sky-writing-draft-head')
          .getByText('Ghostwriter · Claude Opus 5.5 · X-high effort')
          .waitFor()
        await maybeScreenshot(card, 'ghostwriter-revision.png', { animations: 'disabled' })
        await card.getByRole('button', { name: 'Send via Email' }).click()
        await page.getByRole('menuitem', { name: 'Email · ' + mailbox }).click()
        await card.getByRole('button', { name: 'Send via ' + mailbox }).waitFor()
        pending.resolve()
        await page.getByRole('menuitem', { name: 'Slack' }).waitFor({ state: 'hidden' })
        for (const width of [1440, 1024, 920, 780, 500, 390, 320]) {
          await page.setViewportSize({ width, height: 980 })
          await maybeScreenshot(card, `ghostwriter-v5-${width}.png`, { animations: 'disabled' })
          const layout = await card.evaluate((frame) => {
            const toolbar = frame.querySelector('.sky-writing-toolbar')!
            const buttons = Array.from(toolbar.querySelectorAll('button'), (button) => button.getBoundingClientRect())
            const revisions = Array.from(frame.querySelectorAll('.sky-writing-versions button'), (button) =>
              button.getBoundingClientRect(),
            )
            const bounds = frame.getBoundingClientRect()
            return [
              buttons.length,
              buttons.every(
                ({ x, right, width, y, height }) =>
                  x >= bounds.left &&
                  right <= bounds.right &&
                  width >= 32 &&
                  Math.abs(y + height / 2 - buttons[0]!.y - buttons[0]!.height / 2) < 1,
              ),
              buttons.every((box, i) => i === 0 || box.left >= buttons[i - 1]!.right),
              revisions.length === 3 && revisions.every((box) => box.y === revisions[0]!.y),
              frame.scrollWidth <= frame.clientWidth,
            ]
          })
          assert({
            given: `a fifth revision and a long mailbox at ${width}px`,
            should: 'keep Edit, Work on this, Copy, account and Send to aligned and reachable on one row',
            actual: layout,
            expected: [5, true, true, true, true],
          })
        }
        await card.getByRole('button', { name: /^Versions/ }).click()
        await card.getByRole('region', { name: 'Changes if restored' }).waitFor()
        assert({
          given: 'an explicit mailbox choice during a slow suggestion and the version control on a phone',
          should: 'keep the chosen account and chat title while expanding history without another prediction',
          actual: [
            await card.locator('.sky-writing-draft-head + .sky-writing-draft-history').isVisible(),
            (await page.title()).includes('Draft an email'),
            await card.getByRole('button', { name: 'Send via ' + mailbox }).isVisible(),
            lookups,
            errors,
          ],
          expected: [true, true, true, 1, []],
        })
      },
    )
  },
)

test(
  { name: 'Ghostwriter prefills the addressed email, keeps group edits and reviews every field', timeout: 30000 },
  async (t) => {
    const body = 'Hi Jane and Alex,\n\nPlease review Atlas together.'
    const subject = 'Jane <> Alex'
    const sender = 'owner@example.com'
    const one = 'jane@atlas-studio.example'
    const two = 'alex.doe@example.com'
    const copy = 'sam@example.com'
    const hidden = 'private@example.com'
    const message = `Subject: ${subject}\n\n${body}`
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock notebook\n',
        tempPrefix: 'sky-addressed-mail-',
        day: true,
        chat: (root) =>
          writingDraftTestHost(root, {
            recipient: 'Jane Doe, Alex Doe',
            draft: async () => message,
            reply: (text) =>
              '> ' +
              text.replaceAll('\n', '\n> ') +
              '\n\nLet me know if you want me to save this as a Gmail draft to `' +
              one +
              '` and `' +
              two +
              '`.',
          }),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const actions: unknown[] = []
        await page.route('**/chat/*/drafts/*/email-account', (route) => route.fulfill({ json: { account: sender } }))
        await page.route('**/settings/_api/connections**', (route) =>
          route.fulfill({ json: { google: { accounts: [{ email: sender, grants: ['Mail'], sending: true }] } } }),
        )
        await page.route('**/meetings/_api/people?*', (route) =>
          route.fulfill({ json: [{ name: 'Sam Doe', emails: [copy] }] }),
        )
        await page.route('**/chat/*/drafts/*/send', (route) => {
          const input = route.request().postDataJSON()
          actions.push(input)
          return route.fulfill({
            json: { approvalId: 'review-one', review: { ...input.destination, provider: 'gmail', text: body } },
          })
        })
        const response = await page.request.post(origin + '/chat/main/messages', {
          data: {
            message: 'Write an introduction for Jane and Alex.',
            profile: 'test-thread-model',
            contextTokens: 0,
            saves: true,
          },
        })
        if (!response.ok() || (await response.text()).includes('event: error')) throw new Error(await response.text())
        await page.goto(origin + '/thread/main')
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        await card.getByRole('button', { name: 'Send to…' }).click()
        const picker = page.getByRole('group', { name: 'Destination' })
        const remove = (name: string, field = 'To') =>
          picker.getByRole('button', { name: 'Remove ' + name + ' from ' + field })
        const field = (name: string) => picker.getByRole('textbox', { name, exact: true })
        const waitForPicker = async () => {
          await page.waitForFunction(
            (el) => {
              const bounds = el.getBoundingClientRect()
              return getComputedStyle(el).opacity === '1' && bounds.left >= 0 && bounds.right <= window.innerWidth
            },
            await picker.elementHandle(),
          )
        }
        const placeholderFits = () =>
          field('To').evaluate((el: HTMLInputElement) => {
            const style = getComputedStyle(el, '::placeholder')
            const canvas = document.createElement('canvas').getContext('2d')!
            canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
            return el.clientWidth >= canvas.measureText(el.placeholder).width
          })
        await field('Subject').waitFor()
        await waitForPicker()
        await maybeScreenshot(picker, 'email-prefilled.png', { animations: 'disabled' })
        assert({
          given: 'the assistant offered to draft to two specific addresses after a quoted letter',
          should: 'show both recipients, the subject and a fully readable input before any action',
          actual: [
            await field('Subject').inputValue(),
            await remove(one).count(),
            await remove(two).count(),
            await placeholderFits(),
            actions.length,
          ],
          expected: [subject, 1, 1, true, 0],
        })
        await remove(two).click()
        await field('To').fill('alex@atlas.example')
        await field('To').press('Enter')
        await picker.getByRole('button', { name: 'Cc', exact: true }).click()
        await field('Cc').fill('Sam')
        await picker.getByRole('button', { name: 'Sam Doe ' + copy }).waitFor()
        await field('Cc').press('ArrowDown')
        await page.keyboard.press('Enter')
        await picker.getByRole('button', { name: 'Bcc', exact: true }).click()
        await field('Bcc').fill(one.toUpperCase() + ', ' + hidden)
        await field('Bcc').press('Enter')
        assert({
          given: 'a pasted blind copy list includes someone already in To',
          should: 'explain the conflict and keep the entries editable',
          actual: [await picker.getByRole('alert').innerText(), await field('Bcc').inputValue(), actions.length],
          expected: ['Remove ' + one + ' from To before adding it to Bcc.', one.toUpperCase() + ', ' + hidden, 0],
        })
        await field('Bcc').fill(hidden + ', temp@example.com')
        await field('Bcc').press('Enter')
        await remove('temp@example.com', 'Bcc').click()
        await field('Subject').fill('Introduction')
        await maybeScreenshot(picker, 'email-group.png', { animations: 'disabled' })
        await picker.getByRole('button', { name: 'Review email' }).click()
        const dialog = page.locator('.mantine-Modal-content')
        await dialog.getByRole('button', { name: 'Send via Gmail' }).waitFor()
        await maybeScreenshot(dialog, 'email-group-review.png', { animations: 'disabled' })
        assert({
          given: 'edits to all fields including private and public copies',
          should: 'ask for approval once, retaining the exact edited roles and the message body',
          actual: [
            actions.slice(),
            await dialog.getByText('To ' + one + ', alex@atlas.example', { exact: true }).count(),
            await dialog.getByText('Cc ' + copy, { exact: true }).count(),
            await dialog.getByText('Bcc ' + hidden, { exact: true }).count(),
            await dialog.locator('.sky-send-message').innerText(),
          ],
          expected: [
            [
              {
                action: 'review',
                revision: 1,
                destination: {
                  kind: 'gmail',
                  account: sender,
                  to: [one, 'alex@atlas.example'],
                  cc: [copy],
                  bcc: [hidden],
                  subject: 'Introduction',
                },
              },
            ],
            1,
            1,
            1,
            body,
          ],
        })
        await dialog.getByRole('button', { name: 'Back' }).click()
        await remove(hidden, 'Bcc').waitFor()
        await page.setViewportSize({ width: 390, height: 800 })
        await waitForPicker()
        await maybeScreenshot(page, 'email-group-phone.png', { animations: 'disabled' })
        assert({
          given: 'the owner returns to editing on a phone',
          should: 'keep edits without repopulating a removed address, posting or overflowing',
          actual: [
            await remove(two).count(),
            await remove(copy, 'Cc').count(),
            await field('Subject').inputValue(),
            await picker.evaluate((el) => el.scrollWidth <= el.clientWidth),
            actions.length,
            errors,
          ],
          expected: [0, 1, 'Introduction', true, 1, []],
        })
        await page.setViewportSize({ width: 320, height: 800 })
        await page.reload()
        await card.getByRole('button', { name: 'Send to…' }).click()
        await field('Subject').waitFor()
        await waitForPicker()
        await maybeScreenshot(picker, 'email-prefilled-phone.png', { animations: 'disabled' })
        assert({
          given: 'a narrow phone with two long recipients and Self, Cc and Bcc visible',
          should: 'leave room for the full placeholder without horizontal scrolling',
          actual: [await placeholderFits(), await picker.evaluate((el) => el.scrollWidth <= el.clientWidth)],
          expected: [true, true],
        })
      },
    )
  },
)

test(
  { name: 'Ghostwriter lets the owner review Slack mentions for sends and private drafts', timeout: 45000 },
  async (t) => {
    const text =
      '**Launch plan**\n\n@Alex Lane, please review the copy.\n\n@Pat, could you check with @Alex Lane before Friday?'
    const alex = { id: 'U0ALEX0001', name: 'Alexander Lane', handle: '@lane' }
    const pat = { id: 'U0PAT00001', name: 'Pat Doe', handle: '@pat.d' }
    const other = { id: 'U0PAT00002', name: 'Pat Roe', handle: '@pat.r' }
    const workspace = 'https://atlas.slack.com'
    const senderId = 'U0SELF0001'
    const channel = { kind: 'channel', id: 'C0ATLAS001', label: '#atlas' }
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock notebook\n',
        tempPrefix: 'sky-slack-mentions-',
        day: true,
        chat: (root) => writingDraftTestHost(root, { medium: 'Slack', recipient: channel.label, draft: () => text }),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const actions: unknown[] = []
        await page.route('**/settings/_api/connections/slack', (route) =>
          route.fulfill({ json: { installed: true, ok: true, userId: senderId, workspace, sending: true } }),
        )
        await page.route('**/chat/*/drafts/*/slack-destinations', (route) => route.fulfill({ json: [channel] }))
        await page.route('**/chat/*/drafts/*/send', (route) => {
          const input = route.request().postDataJSON()
          actions.push(input)
          if (input.action === 'save-slack-draft' || input.action === 'send')
            return route.fulfill({ json: { url: workspace } })
          const review = {
            provider: 'slack',
            senderId,
            sender: 'owner',
            workspace,
            targetId: channel.id,
            label: channel.label,
            text,
            mentions: [
              {
                token: '@Alex Lane',
                offsets: [text.indexOf('@Alex'), text.lastIndexOf('@Alex')],
                selected: alex,
                candidates: [alex],
              },
              {
                token: '@Pat',
                offsets: [text.indexOf('@Pat')],
                selected: input.personId === 'text' ? 'text' : input.personId === other.id ? other : undefined,
                candidates: [pat, other],
              },
            ],
          }
          return route.fulfill({ json: { approvalId: `review-${actions.length}`, review } })
        })
        const response = await page.request.post(origin + '/chat/main/messages', {
          data: { message: 'Write an Atlas update.', profile: 'test-thread-model', contextTokens: 0, saves: true },
        })
        if (!response.ok() || (await response.text()).includes('event: error')) throw new Error(await response.text())
        await page.goto(origin + '/thread/main')
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        const picker = page.getByRole('group', { name: 'Destination' })
        const dialog = page.locator('.sky-send-review')
        const missing = dialog.getByRole('button', { name: 'Choose who to mention for @Pat' })
        const target = picker.getByRole('button', { name: channel.label, exact: true })
        await card.getByRole('button', { name: 'Send to…' }).click()
        await target.click()
        await missing.waitFor()
        const send = dialog.getByRole('button', { name: 'Send via Slack' })
        assert({
          given: 'two occurrences of a known person and an ambiguous first name',
          should: 'show both verified names inline and stop before sending',
          actual: [
            await dialog.getByText('@Alexander Lane').count(),
            (await dialog.innerText()).includes('Lane Lane'),
            await send.isDisabled(),
            actions.length,
          ],
          expected: [2, false, true, 1],
        })
        await missing.click()
        const choose = page.getByRole('menuitem', { name: /Pat Roe/ })
        await choose.waitFor()
        await page.waitForFunction(() => {
          const menu = document.querySelector('.sky-mention-menu')
          return menu && getComputedStyle(menu).opacity === '1'
        })
        await maybeScreenshot(page, 'slack-mention-choice.png', { animations: 'disabled' })
        await choose.click()
        await dialog.getByText('@Pat Roe').waitFor()
        await maybeScreenshot(dialog, 'slack-mentions.png', { animations: 'disabled' })
        await send.click()
        await card.getByRole('link', { name: /Open in Slack/ }).waitFor()
        assert({
          given: 'the owner selects one of two people and confirms',
          should: 'request a new review and send only that approval',
          actual: actions.slice(1),
          expected: [
            { action: 'choose-slack-mention', approvalId: 'review-1', index: 1, personId: other.id },
            { action: 'send', approvalId: 'review-2' },
          ],
        })
        await page.setViewportSize({ width: 360, height: 720 })
        await card.getByRole('button', { name: 'Send to…' }).click()
        await picker.getByRole('button', { name: 'Create draft' }).click()
        await target.click()
        await missing.waitFor()
        const save = dialog.getByRole('button', { name: 'Create draft' })
        const blocked = await save.isDisabled()
        await missing.click()
        await page.getByRole('menuitem', { name: 'Keep as plain text' }).click()
        await dialog.getByRole('button', { name: '@Pat as plain text' }).waitFor()
        await maybeScreenshot(dialog, 'slack-mentions-phone.png', { animations: 'disabled' })
        const fits = await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)
        await save.click()
        await dialog.waitFor({ state: 'hidden' })
        assert({
          given: 'a known private draft destination and an explicit decision to keep the token literal',
          should: 'require review even on a phone and never use the draft approval to send',
          actual: [blocked, fits, actions.slice(3), errors],
          expected: [
            true,
            true,
            [
              { action: 'review-slack-draft', revision: 1, destination: { kind: 'channel', to: channel.id } },
              { action: 'choose-slack-mention', approvalId: 'review-4', index: 1, personId: 'text' },
              { action: 'save-slack-draft', approvalId: 'review-5' },
            ],
            [],
          ],
        })
      },
    )
  },
)

for (const kind of ['group', 'channel'] as const) {
  test(
    { name: `Ghostwriter offers the original Slack ${kind} thread before searching for recipients`, timeout: 45000 },
    async (t) => {
      const group = kind === 'group'
      const workspace = 'https://atlas.slack.com'
      const senderId = 'U0SELF0001'
      const id = group ? 'C0GROUP001' : 'G0ATLAS001'
      const label = group ? 'Group DM with Jane Doe and Pat Doe' : '#atlas'
      const memberIds = group ? ['U0JANE0001', 'U0PAT00001'] : undefined
      const source = {
        channel: id,
        ts: '1739447467.000123',
        url: `${workspace}/archives/${id}/p1739447467000123`,
        excerpt: 'Could you review the Atlas launch plan before tomorrow?',
        fromSelf: false,
      }
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '# Mock notebook\n',
          tempPrefix: 'sky-slack-thread-',
          day: true,
          chat: (root) => writingDraftTestHost(root, { medium: 'Slack reply', recipient: 'Jane Doe and Pat Doe' }),
        },
        async ({ page, origin, errors }) => {
          page.setDefaultTimeout(6000)
          const reads: unknown[] = []
          const actions: unknown[] = []
          let unavailable = false
          await page.route('**/settings/_api/connections/slack', (route) =>
            route.fulfill({ json: { installed: true, ok: true, userId: senderId, workspace, sending: true } }),
          )
          await page.route('**/chat/*/drafts/*/slack-destinations*', (route) => {
            reads.push('unexpected directory lookup')
            return route.fulfill({ json: [] })
          })
          await page.route('**/chat/*/drafts/*/slack-replies', (route) => {
            reads.push(route.request().postDataJSON())
            if (unavailable)
              return route.fulfill({ status: 400, json: { message: 'The original Slack message is unavailable.' } })
            return route.fulfill({
              json: { senderId, workspace, recipient: { id, kind, label, memberIds }, messages: [source] },
            })
          })
          await page.route('**/chat/*/drafts/*/send', (route) => {
            const request = route.request().postDataJSON()
            actions.push(request)
            const review = {
              provider: 'slack',
              senderId,
              sender: 'alex',
              workspace,
              targetId: id,
              label,
              memberIds,
              text: ORIGINAL_DRAFT,
              thread: request.destination?.replyTo ? source : undefined,
            }
            return route.fulfill({ json: { approvalId: 'prepared', review } })
          })
          const response = await page.request.post(origin + '/chat/main/messages', {
            data: { message: `Respond to ${source.url}.`, profile: 'test-thread-model', contextTokens: 0, saves: true },
          })
          if (!response.ok() || (await response.text()).includes('event: error')) throw new Error(await response.text())
          await page.goto(origin + '/thread/main')
          const button = page
            .locator('.sky-split-main .sky-writing-draft')
            .first()
            .getByRole('button', { name: 'Send to…' })
          const picker = page.getByRole('group', { name: 'Destination' })
          const options = picker.getByRole('group', { name: `Reply options for ${label}` })
          const thread = options.getByRole('button', { name: 'Reply in thread', exact: true })
          const main = options.getByRole('button', {
            name: group ? 'Send to group DM' : 'Send to channel',
            exact: true,
          })
          const review = page.locator('.mantine-Modal-content')
          await button.click()
          await thread.getByText(/Atlas launch plan/).waitFor()
          await maybeScreenshot(picker, `slack-${kind}-thread.png`, { animations: 'disabled' })
          assert({
            given: 'a multi-person draft with a single original Slack link',
            should: 'lead with that thread and skip directory and recent-conversation lookups',
            actual: [await thread.getAttribute('aria-description'), reads.slice(), actions.slice()],
            expected: ['Default for replies', [{ link: source.url }], []],
          })
          await thread.click()
          const original = await review.getByRole('link', { name: /Atlas launch plan/ }).getAttribute('href')
          await review.getByRole('button', { name: 'Back' }).click()
          await main.click()
          await review.getByText(group ? 'Main group DM' : 'Main channel').waitFor()
          assert({
            given: 'a thread review followed by an explicit choice to post outside the thread',
            should: 'retain the exact conversation and wait for approval in either case',
            actual: [original, actions.slice(), await review.getByRole('link').count()],
            expected: [
              source.url,
              [
                { action: 'review', revision: 1, destination: { kind, to: id, replyTo: source.url } },
                { action: 'review', revision: 1, destination: { kind, to: id } },
              ],
              0,
            ],
          })
          unavailable = true
          await review.getByRole('button', { name: 'Back' }).click()
          await picker.getByRole('alert').waitFor()
          const fallback = await main.count()
          unavailable = false
          await page.setViewportSize({ width: 360, height: 720 })
          await picker.getByRole('button', { name: 'Try again' }).click()
          await thread.getByText(/Atlas launch plan/).waitFor()
          await maybeScreenshot(picker, `slack-${kind}-thread-phone.png`, { animations: 'disabled' })
          // Chromium may log the single deliberately refused thread lookup.
          const refusal = errors.indexOf(
            'console: Failed to load resource: the server responded with a status of 400 (Bad Request)',
          )
          if (refusal >= 0) errors.splice(refusal, 1)
          assert({
            given: 'a failed source check followed by a retry on a narrow screen',
            should: 'keep the original thread, fit the menu and never substitute a new post',
            actual: [
              fallback,
              await picker.evaluate((node) => node.scrollWidth <= node.clientWidth),
              actions.length,
              errors,
            ],
            expected: [0, true, 2, []],
          })
        },
      )
    },
  )
}

test(
  {
    name: 'Ghostwriter offers the original DM thread, a remembered default and an explicit message picker',
    timeout: 45000,
  },
  async (t) => {
    const workspace = 'https://atlas.slack.com'
    const channel = 'D0JANE0001'
    const senderId = 'U0SELF0001'
    const to = 'U0JANE0001'
    const source = {
      channel,
      ts: '1739447467.000123',
      url: workspace + '/archives/' + channel + '/p1739447467000123',
      excerpt: 'Could you look over the two quotes for the Atlas launch before Friday?',
      fromSelf: false,
    }
    const other = {
      ...source,
      ts: '1739447470.000123',
      url: source.url.replace('467000123', '470000123'),
      excerpt: 'How is the timeline looking?',
    }
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock drafting notebook\n',
        tempPrefix: 'sky-dm-thread-',
        day: true,
        chat: (root) => writingDraftTestHost(root, { medium: 'Slack DM', slackReplyTo: source.url }),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const calls: unknown[] = []
        const reads: unknown[] = []
        let sending = true
        const recipient = { kind: 'dm', id: channel, peerId: to, label: 'Jane Doe', detail: '@jane' }
        await page.route('**/settings/_api/connections/slack', (route) =>
          route.fulfill({
            json: { installed: true, ok: true, userId: senderId, workspace, sending },
          }),
        )
        await page.route('**/chat/*/drafts/*/slack-destinations*', (route) =>
          route.fulfill({
            json: route.request().url().endsWith('?recipient=1')
              ? [recipient]
              : [{ kind: 'channel', id: 'C0ATLAS001', label: '#atlas' }],
          }),
        )
        await page.route('**/chat/*/drafts/*/slack-replies', (route) => {
          const request = route.request().postDataJSON()
          reads.push(request)
          const messages =
            request.link === source.url ? [source] : request.link === other.url ? [other] : [other, source]
          return route.fulfill({ json: { senderId, workspace, messages, ...(!request.to && { recipient }) } })
        })
        await page.route('**/chat/*/drafts/*/send', (route) => {
          const request = route.request().postDataJSON()
          calls.push(request)
          const thread =
            request.destination?.replyTo === source.url
              ? source
              : request.destination?.replyTo === other.url
                ? other
                : undefined
          const review = {
            provider: 'slack',
            senderId,
            sender: 'alex',
            workspace,
            targetId: to,
            dmChannel: thread ? undefined : channel,
            label: recipient.label,
            text: ORIGINAL_DRAFT,
            thread,
          }
          return route.fulfill({
            json: request.action.startsWith('review') ? { approvalId: 'prepared', review } : { url: source.url },
          })
        })
        const response = await page.request.post(origin + '/chat/main/messages', {
          data: { message: 'Reply to Jane in Slack.', profile: 'test-thread-model', contextTokens: 0, saves: true },
        })
        if (!response.ok() || (await response.text()).includes('event: error')) throw new Error(await response.text())
        await page.goto(origin + '/thread/main')
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        const button = card.getByRole('button', { name: 'Send to…' })
        const picker = page.getByRole('group', { name: 'Destination' })
        const options = picker.getByRole('group', { name: 'Reply options for Jane Doe' })
        const thread = options.getByRole('button', { name: 'Reply in thread', exact: true })
        const dm = options.getByRole('button', { name: 'Send via DM', exact: true })
        const review = page.locator('.mantine-Modal-content')
        await button.click()
        await thread.getByText(/two quotes/).waitFor()
        await maybeScreenshot(picker, 'dm-thread-default.png', { animations: 'disabled' })
        assert({
          given: 'a draft answering a specific DM',
          should: 'show the verified original and put the thread first without opening history or preparing a send',
          actual: [await thread.getAttribute('aria-description'), reads.slice(), calls.slice()],
          expected: ['Default for replies', [{ link: source.url }], []],
        })
        await thread.click()
        const original = review.getByRole('link', { name: /two quotes/ })
        await original.waitFor()
        await maybeScreenshot(review, 'dm-thread-review.png', { animations: 'disabled' })
        const parent = await original.getAttribute('href')
        await review.getByRole('button', { name: 'Back' }).click()
        await options.getByRole('button', { name: /Make Send via DM/ }).click()
        await options.getByText('✓ Default').waitFor()
        await page.reload()
        await button.click()
        await thread.getByText(/two quotes/).waitFor()
        const preferred = await dm.getAttribute('aria-description')
        await dm.click()
        await review.getByText('Direct message').waitFor()
        assert({
          given: 'a thread review, a change of default and a reload',
          should: 'show the exact parent and keep a regular DM free of reply metadata with both awaiting approval',
          actual: [parent, preferred, await review.getByRole('link').count(), calls.slice()],
          expected: [
            source.url,
            'Default for replies',
            0,
            [
              { action: 'review', revision: 1, destination: { kind: 'dm', to: channel, replyTo: source.url } },
              { action: 'review', revision: 1, destination: { kind: 'dm', to: channel } },
            ],
          ],
        })
        await review.getByRole('button', { name: 'Back' }).click()
        await options.getByRole('button', { name: 'Change message' }).waitFor()
        await page.waitForFunction(() => {
          const menu = document.querySelector('.sky-send-menu[aria-label="Destination"]')
          return menu && getComputedStyle(menu).opacity === '1' && menu.getBoundingClientRect().top >= 0
        })
        await maybeScreenshot(page, 'dm-thread-back.png', { animations: 'disabled' })
        await options.getByRole('button', { name: 'Change message' }).click()
        await picker.getByRole('button', { name: /timeline looking/ }).waitFor()
        await maybeScreenshot(picker, 'dm-thread-list.png', { animations: 'disabled' })
        await picker.getByLabel('Slack message link').fill(other.url)
        await picker.getByRole('button', { name: 'Find' }).click()
        await picker.getByRole('button', { name: /two quotes/ }).waitFor({ state: 'hidden' })
        await picker.getByRole('button', { name: /timeline looking/ }).click()
        await review.getByRole('link', { name: /timeline looking/ }).waitFor()
        await review.getByRole('button', { name: 'Reply in thread' }).click()
        await card.getByRole('link', { name: /Open in Slack/ }).waitFor()
        sending = false
        await page.setViewportSize({ width: 360, height: 720 })
        await page.reload()
        await button.click()
        await picker.getByRole('button', { name: 'Create draft', exact: true }).click()
        await thread.getByText(/two quotes/).waitFor()
        await maybeScreenshot(picker, 'dm-thread-phone.png', { animations: 'disabled' })
        const fits = await picker.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= window.innerWidth,
        )
        await thread.click()
        await card.getByRole('link', { name: /Open in Slack/ }).waitFor()
        assert({
          given: 'a manually selected message, followed by a private thread draft with sending off on a phone',
          should: 'keep each choice bound to its own parent, send only on approval and fit the menu',
          actual: [calls.slice(2), fits, errors],
          expected: [
            [
              { action: 'review', revision: 1, destination: { kind: 'dm', to: channel, replyTo: other.url } },
              { action: 'send', approvalId: 'prepared' },
              {
                action: 'review-slack-draft',
                revision: 1,
                destination: { kind: 'dm', to: channel, replyTo: source.url },
              },
              { action: 'save-slack-draft', approvalId: 'prepared' },
            ],
            true,
            [],
          ],
        })
      },
    )
  },
)

test(
  {
    name: 'Beeper network selection, private drafts and reviewed replies respect per-account settings',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock notebook\n',
        tempPrefix: 'sky-beeper-picker-',
        day: true,
        chat: (root) => writingDraftTestHost(root, { medium: 'Signal', recipient: 'Jane Doe' }),
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(5500)
        const first = {
          id: 'signal-one',
          network: 'Signal',
          identity: 'alex',
          userId: 'owner',
          sending: false,
          status: 'connected',
          save: false,
          chosen: true,
          groups: false,
          holdUnknown: true,
          chats: 0,
        }
        const other = { ...first, id: 'telegram-two', identity: 'work', network: 'Telegram' }
        const choices: unknown[] = []
        const actions: unknown[] = []
        const jane = { label: 'Jane Doe', detail: '@jane', id: '!jane', group: false, canReply: true }
        const reply = { id: 'ask', author: 'Jane', excerpt: 'Could you check the new schedule?' }
        await page.route('**/settings/_api/settings', (route) =>
          route.fulfill({
            json: { theme: 'system', textSize: 'default', experimental: {}, providers: [], models: [], profiles: [] },
          }),
        )
        await page.route('**/settings/_api/connections**', (route) => {
          const url = new URL(route.request().url())
          if (url.pathname.endsWith('/beeper'))
            return route.fulfill({ json: { running: true, connected: true, accounts: [first, other], held: [] } })
          if (url.pathname.endsWith('/sending')) {
            const change = route.request().postDataJSON()
            choices.push(change)
            first.sending = change.enabled
            return route.fulfill({ json: { enabled: first.sending } })
          }
          if (url.pathname.endsWith('/mac-messages')) return route.fulfill({ json: { supported: false } })
          return route.fulfill({ json: { google: { accounts: [], leftovers: [], setup: [] }, secrets: [] } })
        })
        await page.route('**/chat/*/drafts/*/beeper-destinations', (route) => {
          const body = route.request().postDataJSON()
          return route.fulfill({
            json: body.chatID
              ? { messages: [reply] }
              : { chats: body.query === 'Jane Doe' || body.query === 'jan' ? [jane] : [] },
          })
        })
        await page.route('**/chat/*/drafts/*/send', async (route) => {
          const req = route.request()
          const type = req.headers()['content-type'] ?? ''
          const form = type.startsWith('multipart/form-data')
            ? await new Response(new Uint8Array(req.postDataBuffer()!), {
                headers: { 'Content-Type': type },
              }).formData()
            : null
          const body = form ? JSON.parse(String(form.get('input'))) : req.postDataJSON()
          const file = form?.get('file')
          actions.push(body)
          const review = {
            provider: 'beeper',
            attachment: file instanceof File ? { name: file.name, size: file.size } : undefined,
            network: first.network,
            accountID: first.id,
            userId: first.userId,
            sender: first.identity,
            targetId: jane.id,
            label: jane.label,
            detail: jane.detail,
            group: false,
            text: ORIGINAL_DRAFT,
            reply: body.destination?.replyTo ? reply : undefined,
          }
          return route.fulfill({
            json: body.action.startsWith('review')
              ? { review, approvalId: 'mock' }
              : { id: jane.id, beeperMessageID: 'confirmed' },
          })
        })
        const response = await page.request.post(origin + '/chat/main/messages', {
          data: { message: 'Write Jane a Signal message', profile: 'test-thread-model', contextTokens: 0, saves: true },
        })
        if (!response.ok() || (await response.text()).includes('event: error'))
          throw new Error('Could not create test draft')
        await page.goto(origin + '/thread/main')
        const card = page.locator('.sky-split-main .sky-writing-draft').first()
        const service = card.getByRole('button', { name: 'Send via Signal' })
        const send = card.getByRole('button', { name: 'Send to…' })
        const menu = page.getByRole('group', { name: 'Destination' })
        await service.click()
        await page.getByRole('menuitem', { name: 'Telegram · work' }).waitFor()
        await maybeScreenshot(page.locator('.mantine-Menu-dropdown').last(), 'beeper-services.png', {
          animations: 'disabled',
        })
        await page.getByRole('menuitem', { name: 'Signal · alex' }).click()
        await send.click()
        const settings = await menu.getByRole('link', { name: /Settings/ }).getAttribute('href')
        await menu.getByRole('button', { name: 'Create draft' }).click()
        await menu.getByRole('button', { name: /Jane Doe/ }).click()
        await card.getByRole('button', { name: /Draft for Jane Doe/ }).waitFor()
        await page.goto(origin + settings)
        const toggle = page.getByLabel('Allow sending via Beeper from Signal · alex')
        await toggle.waitFor({ state: 'attached' })
        const off = await toggle.isChecked()
        await toggle.press('Space')
        await toggle.and(page.locator(':checked')).waitFor({ state: 'attached' })
        await maybeScreenshot(page, 'beeper-settings.png', { animations: 'disabled' })
        await page.goBack()
        await send.waitFor()
        const title = await page.title()
        await page.goForward()
        await toggle.waitFor({ state: 'attached' })
        assert({
          given: 'a Signal draft while sending is off, then explicit opt-in and navigation',
          should: 'save a private copy, keep other networks blocked and identify both screens',
          actual: [
            off,
            settings,
            choices,
            actions.slice(),
            await toggle.isChecked(),
            await page.getByLabel('Allow sending via Beeper from Telegram · work').isChecked(),
            await page.title(),
            title.includes('Write Jane'),
          ],
          expected: [
            false,
            '/settings/connections/beeper',
            [{ sender: { provider: 'beeper', accountID: first.id, userId: first.userId }, enabled: true }],
            [
              {
                action: 'review-beeper-draft',
                revision: 1,
                destination: { kind: 'beeper', account: first.id, to: jane.id },
              },
              { action: 'save-beeper-draft', approvalId: 'mock' },
            ],
            true,
            false,
            'sky · Beeper',
            true,
          ],
        })
        await page.goBack()
        await page.setViewportSize({ width: 360, height: 750 })
        await send.click()
        const query = menu.getByRole('textbox', { name: 'Search Beeper chats' })
        await query.fill('jan')
        const choose = menu.getByRole('button', { name: /Reply to a message in Jane/ })
        await choose.waitFor()
        const picker = page.waitForEvent('filechooser')
        await menu.getByRole('button', { name: 'Attach a file' }).click()
        await (await picker).setFiles({ name: 'schedule.txt', mimeType: 'text/plain', buffer: Buffer.from('Example') })
        await menu.getByRole('button', { name: 'Remove schedule.txt' }).waitFor()
        await maybeScreenshot(menu, 'beeper-chat-phone.png', { animations: 'disabled' })
        const fits = await menu.evaluate(
          (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth,
        )
        await choose.click()
        await menu.getByRole('button', { name: /new schedule/ }).click()
        const modal = page.locator('.mantine-Modal-content')
        await modal.getByText(/new schedule/).waitFor()
        await modal.getByText(/schedule\.txt/).waitFor()
        const before = actions.length
        await maybeScreenshot(modal, 'beeper-review.png', { animations: 'disabled' })
        await modal.getByRole('button', { name: 'Send via Signal' }).click()
        await card.getByRole('button', { name: /Sent to Jane Doe/ }).waitFor()
        assert({
          given: 'the owner selects an existing message and approves a reply',
          should: 'prefill the right network on reload and require review before dispatch, even on a phone',
          actual: [fits, before, actions.slice(2), errors],
          expected: [
            true,
            3,
            [
              {
                action: 'review',
                revision: 1,
                destination: { kind: 'beeper', account: first.id, to: jane.id, replyTo: reply.id },
              },
              { action: 'send', approvalId: 'mock' },
            ],
            [],
          ],
        })
      },
    )
  },
)
