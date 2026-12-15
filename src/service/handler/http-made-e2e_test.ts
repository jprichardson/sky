// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-made-e2e_test.ts.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Locator, Page } from 'playwright'
import { writeWav } from '#lib/podcast/wav.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'
import type { MadeHostOptions } from './made/createMadeHost.ts'
import { madeFixture, SHEET } from './made/testHelpers.ts'

const EPISODE = '2026-12-06_091400_Week-49-in-review.wav'
const PODCAST_TITLE = 'Week 49 in review'
const PODCAST_PARTS = [
  { title: 'Atlas', start: 0 },
  { title: 'Hiring', start: 4 },
  { title: 'Budget', start: 8 },
]

/** Quiet sine hum in PCM WAV format: sound a browser will really play. */
function hum(seconds: number): Uint8Array {
  const rate = 8000
  const bytes = new Uint8Array(seconds * rate * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < seconds * rate; index++) {
    view.setInt16(index * 2, Math.round(Math.sin((index / rate) * 2 * Math.PI * 220) * 2000), true)
  }
  return writeWav({ bytes, rate })
}

type MadeFixture = Awaited<ReturnType<typeof madeFixture>>

async function withMadePage(
  options: {
    more?: Parameters<typeof madeFixture>[0]
    host?: MadeHostOptions
    routes?: (app: Hono) => void
  },
  run: (ctx: { f: MadeFixture; page: Page; base: string; errors: string[] }) => Promise<void>,
): Promise<void> {
  const f = await madeFixture(options.more, options.host)
  const app = new Hono()
  app.get('/settings/_api/settings', (c) =>
    c.json({
      theme: 'system',
      textSize: 'default',
      models: [{ role: 'chat', label: 'New chats', value: '', profile: 'sol' }],
      profiles: [{ name: 'sol', builtin: true, provider: 'openai', model: 'gpt-6.1-sol', roles: ['chat'] }],
      experimental: { contextPreflight: false },
    }),
  )
  app.get('/settings/_api/writing-voice/edits', (c) => c.json({ edits: [] }))
  options.routes?.(app)
  app.route('/', f.app)
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  let browser
  try {
    browser = await launchSharedBrowser()
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await run({ f, page, base: `http://127.0.0.1:${address.port}`, errors })
  } finally {
    await browser?.close()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    await f.dispose()
  }
}

test(
  {
    name: 'Sky Made — the list, a thing in full, what is new, and the ways in from the sidebar, a chat and a phone',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    await withMadePage({}, async ({ f, page, base, errors }) => {
      const rows = page.locator('.sky-made-row')
      const details = page.getByRole('complementary', { name: 'Details' })
      const loaded = (selector: string) =>
        page.waitForFunction((css) => {
          const picture = document.querySelector<HTMLImageElement>(css)
          return Boolean(picture?.complete && picture.naturalWidth > 0)
        }, selector)

      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      const made = page.getByRole('link', { name: /Sky Made/ })
      await made.locator('.sky-meta').waitFor()
      assert({
        given: 'Sky Made opened on a notebook with a PDF, an image and a sheet',
        should: 'title the tab, list the three newest first with the words that asked, and mark its row in the sidebar',
        actual: [
          await page.title(),
          await rows.locator('.sky-made-title').allTextContents(),
          await rows.first().locator('.sky-made-ask').textContent(),
          await made.getAttribute('aria-current'),
          await made.locator('.sky-meta').textContent(),
        ],
        expected: [
          'sky · Sky Made',
          ['Atlas board one-pager', 'Beach house invitation', 'Widget-V2 launch budget'],
          '“turn the Q4 numbers into a one-pager for the board”',
          'page',
          '3',
        ],
      })

      await details.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
      await loaded('.sky-made-rail img.sky-made-page')
      assert({
        given: 'a wide screen with nothing picked yet',
        should: "show the newest thing's details: its first page, the ask, where it is kept, and the way to open it",
        actual: [
          await details.getByText('You asked').count(),
          await details.getByText('Saved to the Desktop.').count(),
          await details.getByRole('link', { name: 'Open', exact: true }).getAttribute('href'),
          await details.getByRole('button', { name: 'Show in Finder' }).count(),
        ],
        expected: [1, 1, `/made/_api/file/${encodeURIComponent(f.record.id)}`, 1],
      })

      await page.getByRole('button', { name: /Beach house invitation/ }).click()
      await page.waitForFunction(() => document.title === 'sky · Sky Made · Beach house invitation')
      await loaded('.sky-made-rail .sky-made-preview img')
      assert({
        given: 'the image picked',
        should: 'name it in the address and the tab, show the image, and give its prompt since Sky never heard the ask',
        actual: [
          new URL(page.url()).searchParams.has('item'),
          await details.getByRole('heading', { name: 'Beach house invitation' }).count(),
          await details.getByText('What Sky was asked to make').count(),
          await page.getByRole('button', { name: /Beach house invitation/ }).getAttribute('aria-pressed'),
        ],
        expected: [true, 1, 1, 'true'],
      })

      await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Spreadsheets' }).click()
      const filtered = await rows.locator('.sky-made-title').allTextContents()
      await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'All' }).click()
      assert({
        given: 'the Spreadsheets filter, then All again',
        should: 'show the sheet alone, then all three',
        actual: [filtered, await rows.count()],
        expected: [['Widget-V2 launch budget'], 3],
      })

      await page.evaluate(() => localStorage.setItem('sky-made-seen', '2026-12-05 09:30'))
      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      const fresh = await page.getByRole('img', { name: 'New' }).count()
      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      assert({
        given: 'a browser that last saw the image, opening the page twice',
        should: 'mark the PDF made since as new on the first visit, and nothing on the second',
        actual: [fresh, await page.getByRole('img', { name: 'New' }).count()],
        expected: [1, 0],
      })

      await page.goto(`${base}/made?call=call-1`)
      await page.waitForFunction(() => document.title === 'sky · Sky Made · Atlas board one-pager')
      assert({
        given: "the address a chat's run points with: the tool call that made the thing",
        should: 'open the page on that thing',
        actual: await details.getByRole('heading', { name: 'Atlas board one-pager' }).count(),
        expected: 1,
      })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      const chatTab = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Chat', exact: true })
      const tab = await chatTab.getAttribute('aria-current')
      await page.getByRole('button', { name: /Widget-V2 launch budget/ }).click()
      const sheet = page.getByRole('dialog')
      await sheet.getByRole('heading', { name: 'Widget-V2 launch budget' }).waitFor()
      const opens = await sheet.getByRole('link', { name: 'Open in Google Sheets' }).getAttribute('href')
      const finder = await sheet.getByRole('button', { name: 'Show in Finder' }).count()
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden' })
      assert({
        given: 'a phone, where a thing is picked and then put away',
        should:
          'mark Chat in the bar, open the details as a sheet with the way to Google and no Finder, and return to the list',
        actual: [tab, opens, finder, new URL(page.url()).search],
        expected: ['page', SHEET, 0, ''],
      })

      await page.goto(`${base}/thread/11111111-1111-4111-8111-111111111111`)
      const row = page.getByRole('link', { name: /Sky Made/ })
      await row.waitFor()
      const holds = await row.locator('.sky-list-value').textContent()
      await row.click()
      await page.waitForFunction(() => document.title === 'sky · Sky Made')
      assert({
        given: "the phone's Chat page",
        should: 'lead with a Sky Made row that says how much it holds and opens the page in place',
        actual: [holds, new URL(page.url()).pathname, errors],
        expected: ['3', '/made', []],
      })
    })
  },
)

test(
  {
    name: 'Sky Made — a thing kept with its day links to its chat, copies to the Desktop, and is deleted with an Undo',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    let episode = ''
    let clock = 0
    await withMadePage(
      {
        more: async ({ attachments, store }) => {
          episode = path.join(attachments, '2026/12/06/sky-made', EPISODE)
          await mkdir(path.dirname(episode), { recursive: true })
          await writeFile(episode, hum(6))
          await store.add({
            kind: 'podcast',
            title: PODCAST_TITLE,
            action: 'created',
            created: '2026-12-06 09:14',
            at: 2,
            ask: 'make me a podcast about my week',
            thread: 'thread-2',
            call: 'call-2',
            paths: [episode],
            seconds: 6,
            tool: 'ai_podcast',
          })
        },
        host: { now: () => clock },
      },
      async ({ f, page, base, errors }) => {
        const rows = page.locator('.sky-made-row')
        const titles = () => rows.locator('.sky-made-title').allTextContents()
        const details = page.getByRole('complementary', { name: 'Details' })
        const notice = page.locator('.sky-made > .sky-doc-undo')
        const bar = page.getByRole('group', { name: 'Now playing' })

        await page.goto(`${base}/made`)
        await rows.first().waitFor()
        await details.getByRole('heading', { name: PODCAST_TITLE }).waitFor()
        const dayFiles = details.getByRole('link', { name: "Open the day's files" })
        assert({
          given: 'an episode kept in its day’s Sky Made folder',
          should: 'say whose files it is with, lead to that folder, and offer the Finder, a Desktop copy and Delete',
          actual: [
            await details.getByText("Saved to today's files.").count(),
            await dayFiles.getAttribute('href'),
            await details.getByRole('button', { name: 'Show in Finder' }).count(),
            await details.getByRole('button', { name: 'Copy to the Desktop' }).count(),
            await details.getByRole('button', { name: 'Delete', exact: true }).count(),
          ],
          expected: [1, '/2026-12-06/files/sky-made', 1, 1, 1],
        })

        await details.getByRole('button', { name: 'Copy to the Desktop' }).click()
        await details.getByText(`Copied to the Desktop as ${EPISODE}.`).waitFor()
        assert({
          given: 'Copy to the Desktop pressed',
          should: 'put a copy on the Desktop and leave the episode with its day',
          actual: [
            (await readdir(f.desktop)).includes(EPISODE),
            (await readdir(path.dirname(episode))).includes(EPISODE),
          ],
          expected: [true, true],
        })

        // The PDF's chat was saved and is still there: the way back to it is offered.
        await page.getByRole('button', { name: /Atlas board one-pager/ }).click()
        await details.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
        const chatLink = details.getByRole('link', { name: 'Open the chat' })
        assert({
          given: 'a PDF on the Desktop whose chat was saved',
          should: 'link back to the saved chat, and offer no Desktop copy of what is already there',
          actual: [
            (await chatLink.getAttribute('href'))?.includes('08-40_chat_Board-one-pager'),
            await details.getByText('Saved to the Desktop.').count(),
            await details.getByRole('button', { name: 'Copy to the Desktop' }).count(),
          ],
          expected: [true, 1, 0],
        })

        // Deleting what is playing: the sound stops, the file goes to the Trash, and Undo is offered.
        await rows
          .first()
          .getByRole('button', { name: `Play ${PODCAST_TITLE}` })
          .click()
        await bar.waitFor()
        await page.getByRole('button', { name: /Week 49 in review.*Podcast/s }).click()
        await details.getByRole('heading', { name: PODCAST_TITLE }).waitFor()
        await details.getByRole('button', { name: 'Delete', exact: true }).click()
        await notice.waitFor()
        await bar.waitFor({ state: 'hidden' })
        assert({
          given: 'Delete pressed on the episode while it plays',
          should:
            'say it went to the Trash with an Undo, stop the player, list it no more, and move the file out of its day',
          actual: [
            await notice.locator('.sky-undo-text').textContent(),
            await notice.getByRole('button', { name: 'Undo' }).count(),
            await titles(),
            await readdir(f.trash),
            await readdir(path.dirname(episode)),
            new URL(page.url()).search,
          ],
          expected: [
            'Moved “Week 49 in review” to the Trash',
            1,
            ['Atlas board one-pager', 'Beach house invitation', 'Widget-V2 launch budget'],
            [EPISODE],
            [],
            '',
          ],
        })

        await notice.getByRole('button', { name: 'Undo' }).click()
        await rows.filter({ hasText: PODCAST_TITLE }).waitFor()
        assert({
          given: 'Undo pressed',
          should: 'put the episode back in its day and on the list, and take the notice away',
          actual: [await titles(), await readdir(path.dirname(episode)), await notice.count()],
          expected: [
            [PODCAST_TITLE, 'Atlas board one-pager', 'Beach house invitation', 'Widget-V2 launch budget'],
            [EPISODE],
            0,
          ],
        })

        // From the list itself: a hover shows an × after the title, and it deletes without opening the thing.
        const beach = rows.filter({ hasText: 'Beach house invitation' })
        const cross = beach.getByRole('button', { name: 'Move to the Trash' })
        const hidden = await cross.evaluate((element) => getComputedStyle(element).opacity)
        await beach.hover()
        await page.waitForFunction((element) => getComputedStyle(element!).opacity === '1', await cross.elementHandle())
        await cross.click()
        await notice.locator('.sky-undo-text', { hasText: 'Beach house invitation' }).waitFor()
        assert({
          given: 'the × that a hover shows after a row’s title, pressed while another thing’s details are open',
          should:
            'be hidden until the hover, move that row’s file to the Trash with an Undo, and leave the open details as they were',
          actual: [
            hidden,
            await notice.locator('.sky-undo-text').textContent(),
            await notice.getByRole('button', { name: 'Undo' }).count(),
            await titles(),
            (await readdir(f.trash)).includes('beach-house-invitation.png'),
            await details.getByRole('heading', { name: PODCAST_TITLE }).count(),
          ],
          expected: [
            '0',
            'Moved “Beach house invitation” to the Trash',
            1,
            [PODCAST_TITLE, 'Atlas board one-pager', 'Widget-V2 launch budget'],
            true,
            1,
          ],
        })
        await notice.getByRole('button', { name: 'Undo' }).click()
        await rows.filter({ hasText: 'Beach house invitation' }).waitFor()

        // A thing that lives in Google only leaves the list, and the notice says so.
        await page.getByRole('button', { name: /Widget-V2 launch budget/ }).click()
        await details.getByRole('heading', { name: 'Widget-V2 launch budget' }).waitFor()
        const remove = details.getByRole('button', { name: 'Remove from Sky Made' })
        const offered = [
          await remove.count(),
          await details.getByRole('button', { name: 'Delete', exact: true }).count(),
        ]
        await remove.click()
        await notice.waitFor()
        assert({
          given: 'a sheet that lives in Google, taken off the list',
          should:
            'offer Remove in place of Delete, say the sheet itself is still in Google Sheets, and list it no more',
          actual: [offered, await notice.locator('.sky-undo-text').textContent(), (await titles()).length],
          expected: [[1, 0], 'Removed “Widget-V2 launch budget” from Sky Made. It is still in Google Sheets.', 3],
        })

        // The saved chat deleted since: expire the host's report cache via the injected clock instead of sleeping.
        await rm(f.filedChat)
        clock += 2000
        await page.goto(`${base}/made?call=call-1`)
        await details.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
        assert({
          given: 'the PDF once its saved chat has been deleted',
          should: 'say the chat was deleted and offer no link to it',
          actual: [
            await details.getByText('The chat it came from was deleted.').count(),
            await details.getByRole('link', { name: 'Open the chat' }).count(),
          ],
          expected: [1, 0],
        })

        // On a phone the details are a sheet: Delete is there, the Mac's own actions are not.
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(`${base}/made`)
        await rows.first().waitFor()
        await page.getByRole('button', { name: /Atlas board one-pager/ }).click()
        const sheet = page.getByRole('dialog')
        await sheet.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
        const onPhone = [
          await sheet.getByRole('button', { name: 'Show in Finder' }).count(),
          await sheet.getByRole('button', { name: 'Copy to the Desktop' }).count(),
        ]
        await sheet.getByRole('button', { name: 'Delete', exact: true }).click()
        await notice.waitFor()
        await sheet.waitFor({ state: 'hidden' })
        assert({
          given: 'a phone, where the PDF is deleted from its sheet',
          should:
            'offer neither the Finder nor a Desktop copy, close the sheet, say where the PDF went, and report no page error',
          actual: [
            onPhone,
            await notice.locator('.sky-undo-text').textContent(),
            (await readdir(f.trash)).includes('atlas-board-one-pager.pdf'),
            errors,
          ],
          expected: [[0, 0], 'Moved “Atlas board one-pager” to the Trash', true, []],
        })
      },
    )
  },
)

test(
  {
    name: 'Sky Made — a podcast plays from the chat that made it, carries on into the list, and is worked from the docked player',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const seconds = 12
    let episode = ''
    await withMadePage(
      {
        more: async ({ desktop, store }) => {
          episode = path.join(desktop, EPISODE)
          await writeFile(episode, hum(seconds))
          await store.add({
            kind: 'podcast',
            title: PODCAST_TITLE,
            action: 'created',
            created: '2026-12-06 09:14',
            at: 2,
            ask: 'make me a podcast about my week',
            thread: 'podcast-thread',
            call: 'call-pod',
            paths: [episode],
            seconds,
            parts: PODCAST_PARTS,
            tool: 'ai_podcast',
          })
        },
        routes: (app) => {
          const chatOf = (call: string) => ({
            turns: [
              { role: 'user', content: 'make me a podcast about my week' },
              { role: 'assistant', content: 'Done. It runs twelve seconds, with two hosts.' },
            ],
            documents: 0,
            kept: 0,
            busy: false,
            runs: [
              {
                tool: 'ai_podcast',
                callId: call,
                input: { title: PODCAST_TITLE, script: 'A: So, the week?\nB: Atlas shipped.' },
                output: {
                  success: true,
                  path: episode,
                  title: PODCAST_TITLE,
                  seconds,
                  length: '12 s',
                  parts: PODCAST_PARTS,
                },
                at: 1,
                started: 1,
                finished: 2,
                status: 'success',
                lines: [],
              },
            ],
          })
          app.get('/chat/podcast-thread', (c) => c.json(chatOf('call-pod')))
          app.get('/chat/podcast-lost', (c) => c.json(chatOf('call-lost')))
        },
      },
      async ({ page, base, errors }) => {
        const bar = page.getByRole('group', { name: 'Now playing' })
        const details = page.getByRole('complementary', { name: 'Details' })
        const sound = () =>
          page.evaluate(() => {
            const audio = document.querySelector<HTMLAudioElement>('audio.sky-player-sound')!
            return {
              paused: audio.paused,
              time: audio.currentTime,
              rate: audio.playbackRate,
              src: audio.getAttribute('src'),
            }
          })
        const playing = (past = 0.2) =>
          page.waitForFunction((target) => {
            const audio = document.querySelector<HTMLAudioElement>('audio.sky-player-sound')
            return Boolean(audio && !audio.paused && audio.currentTime > target)
          }, past)
        const box = async (locator: Locator) => (await locator.boundingBox())!

        // In the chat that made it: the reply carries the episode, playable in place.
        await page.goto(`${base}/thread/podcast-thread`)
        const card = page.locator('.sky-run-podcast')
        await card.waitFor()
        assert({
          given: 'a chat whose tool run recorded a podcast',
          should:
            'show the episode under the run with its length, a way to play it and the way to Sky Made, and no player yet',
          actual: [
            await card.locator('.sky-run-podcast-title').textContent(),
            await card.locator('.sky-run-podcast-kind').textContent(),
            await card.getByRole('button', { name: `Play ${PODCAST_TITLE}` }).count(),
            await card.getByRole('link', { name: 'In Sky Made →' }).getAttribute('href'),
            await bar.count(),
          ],
          expected: [PODCAST_TITLE, 'Podcast, 12 s', 1, '/made?call=call-pod', 0],
        })

        await card.getByRole('button', { name: `Play ${PODCAST_TITLE}` }).click()
        await bar.waitFor()
        await playing()
        const overChat = await box(bar)
        const composer = await box(page.locator('.sky-composer-shell'))
        assert({
          given: 'Play pressed in the chat',
          should: 'play what that call made, show the player above the message box, and turn the control into Pause',
          actual: [
            (await sound()).src,
            await bar.locator('.sky-player-title').textContent(),
            await bar.locator('.sky-player-part').textContent(),
            overChat.y + overChat.height <= composer.y,
            await card.getByRole('button', { name: `Pause ${PODCAST_TITLE}` }).count(),
          ],
          expected: ['/made/_api/call/call-pod', PODCAST_TITLE, 'Atlas', true, 1],
        })

        // Into Sky Made by the player's own title: the sound carries on and the list knows it is the same episode.
        const before = (await sound()).time
        await bar.locator('a.sky-player-text').click()
        await page.waitForFunction((title) => document.title === `sky · Sky Made · ${title}`, PODCAST_TITLE)
        const row = page.locator('.sky-made-row').first()
        await row.getByRole('button', { name: `Pause ${PODCAST_TITLE}` }).waitFor()
        const covers = details.getByRole('list', { name: 'What it covers' })
        const carried = await sound()
        assert({
          given: "the player's title pressed while the episode plays",
          should:
            'keep playing from where it was, list the episode first with its length, and show Pause on its row and in its details',
          actual: [
            !carried.paused && carried.time >= before,
            await row.locator('.sky-made-title').textContent(),
            await row.locator('.sky-made-kind').textContent(),
            await details.getByRole('button', { name: 'Pause', exact: true }).count(),
            await covers.getByRole('button').allTextContents(),
            await bar.count(),
          ],
          expected: [true, PODCAST_TITLE, 'Podcast, 12 s', 1, ['0:00Atlas', '0:04Hiring', '0:08Budget'], 1],
        })

        await covers.getByRole('button', { name: /Budget/ }).click()
        await playing(8)
        await bar.locator('.sky-player-part', { hasText: 'Budget' }).waitFor()
        assert({
          given: 'the last part pressed',
          should: 'jump to where it starts and mark it as the part playing',
          actual: [
            await covers.getByRole('button', { name: /Budget/ }).getAttribute('aria-current'),
            await covers.getByRole('button', { name: /Atlas/ }).getAttribute('aria-current'),
          ],
          expected: ['true', null],
        })

        await bar.getByRole('button', { name: 'Pause', exact: true }).click()
        await row.getByRole('button', { name: `Play ${PODCAST_TITLE}` }).waitFor()
        await bar.getByRole('button', { name: /Change the speed/ }).click()
        await bar.getByRole('slider', { name: 'Position' }).fill('5')
        await bar.locator('.sky-player-part', { hasText: 'Hiring' }).waitFor()
        const paused = await sound()
        assert({
          given: 'Pause, a step up in speed, and the line dragged to five seconds',
          should: 'stay paused at that moment in the second part, at the new speed',
          actual: [
            paused.paused,
            Math.round(paused.time),
            paused.rate,
            await bar.locator('.sky-player-speed').textContent(),
            await bar.locator('.sky-player-time').textContent(),
          ],
          expected: [true, 5, 1.25, '1.25×', '0:05 of 0:12'],
        })

        await details.getByRole('button', { name: 'Play', exact: true }).click()
        await playing(5)
        await bar.getByRole('button', { name: 'Close the player' }).click()
        await bar.waitFor({ state: 'hidden' })
        const closed = await sound()
        assert({
          given: 'the player closed while it plays',
          should: 'stop the sound, put the player away, and offer Play again on the row',
          actual: [closed.paused, closed.src, await row.getByRole('button', { name: `Play ${PODCAST_TITLE}` }).count()],
          expected: [true, null, 1],
        })

        // An episode Sky has no file for: the player says so instead of sitting silent.
        await page.goto(`${base}/thread/podcast-lost`)
        await card.getByRole('button', { name: `Play ${PODCAST_TITLE}` }).click()
        await bar.getByRole('alert').waitFor()
        assert({
          given: 'Play pressed in a chat whose episode Sky kept no record of',
          should: 'say plainly that it could not be played and why, and not show it as playing',
          actual: [
            await bar.getByRole('alert').textContent(),
            await card.getByRole('button', { name: `Play ${PODCAST_TITLE}` }).count(),
          ],
          expected: ['Sky could not play this. Its file may have been moved or deleted.', 1],
        })

        // On a phone the player sits just above the bar and keeps to the essentials.
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(`${base}/made`)
        await row.getByRole('button', { name: `Play ${PODCAST_TITLE}` }).click()
        await bar.waitFor()
        await playing()
        const onPhone = await box(bar)
        const tabs = await box(page.getByRole('navigation', { name: 'Main' }))
        assert({
          given: 'a phone with an episode playing',
          should: 'dock the player just above the bar, with play, the title, the speed and close, and no line or clock',
          actual: [
            onPhone.y + onPhone.height <= tabs.y,
            await bar.locator('.sky-player-track').isVisible(),
            await bar.locator('.sky-player-time').isVisible(),
            await bar.getByRole('button', { name: 'Pause', exact: true }).isVisible(),
            await bar.getByRole('button', { name: /Change the speed/ }).isVisible(),
            errors,
          ],
          expected: [true, false, false, true, true, []],
        })
      },
    )
  },
)
