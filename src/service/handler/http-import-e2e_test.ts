import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { Page } from 'playwright'
import {
  actionItemWithSource,
  loadActionItemReview,
  saveActionItemReview,
} from '#commands/all/meeting/lib/actionItemReview.ts'
import type { PromptEvent } from '#commands/lib/core/runCommand.ts'
import type { PlaceAnswer, PlacePrompt, PromptRequest } from '#commands/lib/prompt/Prompter.ts'
import type { DocumentIO } from '#shared/models/Person/write.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { dispatchFileDrop, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'
import type { ImportJob } from './import/jobs.ts'
import { openJournals } from './import/openJournals.ts'
import { readAudio, readSrt, readText, readVideo } from './import/readback.ts'
import { startArgs } from './import/startArgs.ts'

const ACTION_FILE = 'time/2026/W05/01-27/actions/meetings/0930_Atlas-planning.md'
const ACTION_NOTES = `---
summary: Atlas planning
who: Jane Doe, Alex Chen
when: 2026-01-27 09:30 - 10:00
---

# Meeting

## Summary

Keep the release small.

## Action Items (me)

- **Draft** the [checklist](https://example.com/checklist)
- Review the \`budget\`

## Action Items (others)

- **Alex Chen:** check the *timeline*
`
const ACTION_WHEN = { date: '2026-01-28', time: null }

test(
  {
    name: 'import action review renders Markdown, edits every item, and saves the notes on desktop and phone',
    timeout: 60000,
  },
  async (t) => {
    let file = ''
    let routed: string[] = []
    let editable = true
    let received: PlaceAnswer | null = null
    const io: DocumentIO = {
      read: async () => ({ path: ACTION_FILE, content: await readFile(file, 'utf8'), version: 1 }),
      save: async (_path, content) => {
        await writeFile(file, content)
        return { saved: true }
      },
    }
    await runWysiwygE2e(
      t,
      {
        file: ACTION_FILE,
        initialMarkdown: ACTION_NOTES,
        tempPrefix: 'sky-import-actions-',
        day: true,
        imports: {
          run: async function* () {
            const review = await loadActionItemReview(ACTION_FILE, [], io)
            const prompt: PlacePrompt = {
              editable,
              source: review.source,
              message: 'Accept action items',
              items: review.items.map((item, index) => ({
                value: String(index),
                label: item.text,
                mine: item.mine,
                when: ACTION_WHEN,
              })),
              initial: ['0'],
              today: '2026-01-27',
              createdThrough: '2026-02-01',
              fallback: ACTION_WHEN,
              waiting: 0,
            }
            let reply!: (value: unknown) => void
            const answered = new Promise<PlaceAnswer | null>((resolve) => {
              reply = (value) => resolve(value as PlaceAnswer | null)
            })
            yield {
              type: 'stage',
              id: 'actions',
              label: 'Action items',
              detail: null,
              command: 'meeting:new',
              depth: 1,
            }
            yield { type: 'prompt', id: 'actions', request: { kind: 'place', prompt }, reply }
            const answer = await answered
            received = answer
            if (answer === null) return { ok: false, message: 'Cancelled' }
            const result = await saveActionItemReview(review, answer, io)
            routed = result.accepted.map((item) => actionItemWithSource(item.text, review.source))
            return { ok: true, file: ACTION_FILE }
          },
        },
      },
      async ({ page, origin, file: fixture, errors }) => {
        file = fixture
        await page.emulateMedia({ reducedMotion: 'reduce' })
        const start = async () => {
          const upload = await page.request.post(`${origin}/import`, {
            multipart: {
              file: {
                name: 'recap.txt',
                mimeType: 'text/plain',
                buffer: Buffer.from('Jane Doe: Let us review the Atlas launch.'),
              },
            },
          })
          const { job } = await upload.json()
          await page.request.post(`${origin}/import/${job.id}/start`, {
            data: {
              kind: 'meeting',
              when: '2026-01-27 09:30',
              category: 'Professional',
              fresh: false,
            },
          })
          await page.goto(`${origin}/import/${job.id}`)
          if (editable) await page.getByRole('button', { name: '+ Add action item', exact: true }).waitFor()
          else await page.getByRole('button', { name: 'Accept 1', exact: true }).waitFor()
          await page.waitForFunction((title) => document.title === `sky · ${title}`, job.title)
        }
        await page.setViewportSize({ width: 1440, height: 1100 })
        await start()
        const source = page.locator('.sky-action-source')
        assert({
          given: 'the action review for a memo',
          should: 'show its actual meeting title, date, attendees and notes link',
          actual: [await source.textContent(), await source.getByRole('link').getAttribute('href')],
          expected: [
            'From the meetingAtlas planning ↗2026-01-27 09:30 - 10:00 · Jane Doe, Alex Chen',
            `/explorer/${ACTION_FILE}`,
          ],
        })
        assert({
          given: 'Markdown descriptions from the meeting summary',
          should: 'show formatted owners, emphasis, code and links without raw markup',
          actual: [
            await page.getByRole('textbox', { name: 'Action item 1', exact: true }).innerText(),
            await page.getByRole('textbox', { name: 'Action item 2', exact: true }).innerText(),
            await page.getByRole('textbox', { name: 'Action item 3', exact: true }).innerText(),
            await page.locator('.sky-action-input strong').allTextContents(),
            await page.locator('.sky-action-input em').allTextContents(),
            await page.locator('.sky-action-input code').allTextContents(),
            await page.locator('.sky-action-input a').getAttribute('href'),
          ],
          expected: [
            'Draft the checklist',
            'Review the budget',
            'Alex Chen: check the timeline',
            ['Draft', 'Alex Chen:'],
            ['timeline'],
            ['budget'],
            'https://example.com/checklist',
          ],
        })
        await page
          .getByRole('textbox', { name: 'Action item 1', exact: true })
          .fill('**Draft** the [Atlas release checklist](https://example.com/checklist)')
        await page.getByRole('textbox', { name: 'Action item 2', exact: true }).fill('Review the revised Atlas budget')
        await page
          .getByRole('textbox', { name: 'Action item 3', exact: true })
          .fill('**Alex Chen:** confirm the *release timeline*')
        await page.getByRole('button', { name: '+ Add action item', exact: true }).click()
        await page
          .getByRole('textbox', { name: 'Action item 4', exact: true })
          .fill('Send the launch checklist to the team')
        await page.getByRole('button', { name: '+ Add action item', exact: true }).click()
        await page.getByRole('textbox', { name: 'Action item 5', exact: true }).fill('Discuss support coverage')
        await page.getByRole('checkbox', { name: 'Accept action item 5', exact: true }).click()
        await page.getByRole('button', { name: '+ Add action item', exact: true }).click()
        await page.getByRole('button', { name: 'Remove new action item 6', exact: true }).click()
        const accepted = page.getByRole('button', { name: 'Accept 2', exact: true })
        await accepted.waitFor()
        await page.setViewportSize({ width: 390, height: 844 })
        await page
          .getByRole('textbox', { name: 'Action item 4', exact: true })
          .fill('Send the launch checklist and meeting recap to the team')
        assert({
          given: 'the same review narrowed to a phone while editing',
          should: 'keep all five descriptions editable and fit the viewport',
          actual: [
            await page.getByRole('textbox', { name: /^Action item \d+$/ }).count(),
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ],
          expected: [5, true],
        })
        await accepted.scrollIntoViewIfNeeded()
        await accepted.click()
        await page.locator('.sky-placed').waitFor()
        assert({
          given: 'Accept after editing checked and unchecked rows and adding two items',
          should: 'persist every edit, route only checked tasks with their source, and show the edited placements',
          actual: [
            await readFile(file, 'utf8'),
            routed.map((text) => text.split(' — ')[0]),
            await page.locator('.sky-placed-item').allTextContents(),
          ],
          expected: [
            ACTION_NOTES.replace('the [checklist]', 'the [Atlas release checklist]')
              .replace(
                'Review the `budget`',
                'Review the revised Atlas budget\n- Send the launch checklist and meeting recap to the team\n- Discuss support coverage',
              )
              .replace('check the *timeline*', 'confirm the *release timeline*'),
            [
              '**Draft** the [Atlas release checklist](https://example.com/checklist)',
              'Send the launch checklist and meeting recap to the team',
            ],
            ['Draft the Atlas release checklist', 'Send the launch checklist and meeting recap to the team'],
          ],
        })
        assert({
          given: 'the resulting tasks',
          should: 'retain their meeting link and formatted confirmation',
          actual: [
            routed.every((text) => text.includes(`[Atlas planning · 2026-01-27](/${ACTION_FILE})`)),
            await page.locator('.sky-placed-item strong').textContent(),
            await page.locator('.sky-placed-item a').getAttribute('href'),
          ],
          expected: [true, 'Draft', 'https://example.com/checklist'],
        })

        const importTitle = await page.title()
        await page.getByRole('button', { name: '‹ Today', exact: true }).click()
        await page.waitForFunction(
          (title) => document.title.startsWith('sky · ') && document.title !== title,
          importTitle,
        )
        await page.goBack()
        await page.locator('.sky-placed').waitFor()
        assert({
          given: 'browser Back to the reviewed import',
          should: 'restore its specific page title',
          actual: await page.title(),
          expected: importTitle,
        })
        await page.goForward()
        await page.waitForFunction((title) => document.title !== title, importTitle)

        await writeFile(file, ACTION_NOTES.split('## Action Items')[0])
        await start()
        await page.getByText('No action items were found. Add anything you want to follow up on.').waitFor()
        await page.getByRole('button', { name: '+ Add action item', exact: true }).click()
        await page.getByRole('textbox', { name: 'Action item 1', exact: true }).fill('Check the revised launch date')
        await page.getByRole('button', { name: 'Save without adding tasks', exact: true }).click()
        await page.getByText('No tasks added.', { exact: true }).waitFor()
        assert({
          given: 'an empty summary and a new item saved without adding tasks',
          should: 'save its new notes section with no routed tasks or browser errors',
          actual: [
            (await readFile(file, 'utf8')).includes('## Action Items (me)\n\n- Check the revised launch date'),
            routed,
            errors,
          ],
          expected: [true, [], []],
        })
        editable = false
        await writeFile(file, ACTION_NOTES)
        await start()
        await page.getByRole('button', { name: 'Accept 1', exact: true }).click()
        await page.locator('.sky-placed-item').waitFor()
        assert({
          given: 'a review already waiting on an older server without editing support',
          should: 'send only the checked item in the original format',
          actual: received,
          expected: [{ value: '0', when: ACTION_WHEN }],
        })
      },
    )
  },
)

const JOURNAL_FILES = [
  'time/2031/W11/03-16/journal/Health_Feeling-Rested-After-A-Long-Walk.md',
  'time/2031/W11/03-16/journal/Gratitude_Grateful-For-Help-With-Atlas-Today.md',
]
const JOURNAL =
  '---\ntags: Journal/Health\nsummary: Feeling Rested After A Long Walk\n---\n\n# Health\n\nThe walk helped me feel rested.\n'

/** Deliver OS-opened URLs to the isolated test browser, keeping the owner's browser out of tests. */
function journalTabOpener() {
  const requests: string[][] = []
  let launch = async (_files: string[]): Promise<void> => {
    throw new Error('The test browser is not connected.')
  }
  return {
    requests,
    open: (files: string[]) => launch(files),
    connect: (page: Page, origin: string) => {
      launch = async (files) => {
        requests.push(files)
        await openJournals(files, Number(new URL(origin).port), async (_command, urls = []) => {
          for (const url of urls) {
            const tab = await page.context().newPage()
            await tab.goto(url)
          }
          return { success: true, code: 0, stdout: '', stderr: '' }
        })
      }
    },
  }
}

test(
  {
    name: 'audio journal import reviews names before types and opens separate browser tabs once',
    timeout: 60000,
  },
  async (t) => {
    const native = journalTabOpener()
    let chosen: unknown
    const replies: string[] = []
    const ask = (id: string, request: PromptRequest) => {
      let reply!: (answer: unknown) => void
      const answer = new Promise<unknown>((resolve) => {
        reply = resolve
      })
      const event: PromptEvent = { type: 'prompt', id, request, reply }
      return { answer, event }
    }
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'sky-journal-import-',
        file: JOURNAL_FILES[0],
        initialMarkdown: JOURNAL,
        files: {
          [JOURNAL_FILES[1]]: JOURNAL.replaceAll('Health', 'Gratitude').replace(
            'Feeling Rested After A Long Walk',
            'Grateful For Help With Atlas Today',
          ),
        },
        day: true,
        imports: {
          openJournals: native.open,
          read: async ({ size }) => readAudio(size, 90),
          run: async function* () {
            yield {
              type: 'stage',
              id: 'names',
              label: 'Checking names',
              detail: null,
              command: 'audio:transcript:clean',
              depth: 2,
            }
            const names = ask('names', {
              kind: 'form',
              prompt: {
                title: 'Interactive Review',
                items: [
                  {
                    id: 'name',
                    label: 'Name spelling',
                    problem: 'Jain Doe',
                    contexts: ['Jain Doe helped with Atlas.'],
                    occurrences: 1,
                    suggestion: 'Jane Doe',
                    alternatives: [],
                  },
                ],
              },
            })
            yield names.event
            await names.answer
            replies.push('names')
            yield {
              type: 'stage',
              id: 'journal-types',
              label: 'Choosing journal types',
              detail: null,
              command: 'journal:new',
              depth: 1,
            }
            const types = ask('types', {
              kind: 'multiselect-at',
              prompt: {
                message: 'Choose journal types',
                initial: ['Health', 'Gratitude'],
                options: [
                  { value: 'Health', label: 'Health', hint: 'Rest and walking.' },
                  { value: 'Gratitude', label: 'Gratitude', hint: 'Jane Doe helped with Atlas.' },
                  { value: 'Leadership', label: 'Leadership' },
                ],
                when: '2031-03-16 08:00',
                whenNote: 'suggested',
              },
            })
            yield types.event
            chosen = await types.answer
            replies.push('types')
            return { ok: true, file: JOURNAL_FILES[0], files: JOURNAL_FILES }
          },
        },
      },
      async ({ page, origin, errors }) => {
        native.connect(page, origin)
        const upload = await page.request.post(`${origin}/import`, {
          multipart: {
            file: {
              name: 'journal.m4a',
              mimeType: 'audio/mp4',
              buffer: Buffer.from('synthetic recording'),
            },
          },
        })
        const { job } = await upload.json()
        await page.request.post(`${origin}/import/${job.id}/start`, {
          data: { kind: 'journal', when: '2031-03-16 08:00' },
        })
        await page.goto(`${origin}/import/${job.id}`)
        await page.getByRole('button', { name: 'Apply 1', exact: true }).waitFor()
        assert({
          given: 'an import opened directly while names review is waiting',
          should: 'identify the recording in the browser title and withhold journal-type selection',
          actual: [await page.title(), await page.getByRole('region', { name: 'Journal types', exact: true }).count()],
          expected: [`sky · ${job.title}`, 0],
        })
        await page.getByRole('button', { name: 'Apply 1', exact: true }).click()
        const types = page.getByRole('region', { name: 'Journal types', exact: true })
        await types.waitFor()
        const when = types.getByRole('textbox', { name: 'When', exact: true })
        const whenNote = types.locator('.sky-when-note')
        const create = types.getByRole('button', { name: /^Create /, exact: false })
        const outcome = types.getByRole('status')
        assert({
          given: 'corrected speech read into the type review',
          should: 'offer checked detected types, weekday, source, and live journal count',
          actual: [
            await types.getByRole('checkbox', { name: 'Health', exact: true }).isChecked(),
            await types.getByRole('checkbox', { name: 'Gratitude', exact: true }).isChecked(),
            await when.inputValue(),
            await whenNote.textContent(),
            await create.textContent(),
            await outcome.textContent(),
          ],
          expected: [
            true,
            true,
            '2031-03-16 08:00',
            'Sunday · suggested',
            'Create 2 journals',
            'Creates 2 journals: Health, Gratitude. The original recording is kept with every journal.',
          ],
        })
        await when.fill('Thursday')
        assert({
          given: 'a When that is not a date and time',
          should: 'show the form it takes and hold the journals back',
          actual: [await whenNote.textContent(), await create.isDisabled()],
          expected: ['Write it like 2031-03-16 08:00', true],
        })
        await when.fill('2031-03-14 21:30')
        assert({
          given: 'a corrected When',
          should: 'name its weekday and call it yours',
          actual: [await whenNote.textContent(), await create.isDisabled()],
          expected: ['Friday · yours', false],
        })
        await types.getByRole('checkbox', { name: 'Health', exact: true }).uncheck()
        const healthDestination = types.getByRole('combobox', { name: 'Where Health goes', exact: true })
        assert({
          given: 'Health unchecked while Gratitude stays checked',
          should: 'show inline that Health merges into Gratitude and creates one journal',
          actual: [await healthDestination.inputValue(), await create.textContent(), await outcome.textContent()],
          expected: [
            'Merge into Gratitude',
            'Create 1 journal',
            'Creates 1 journal: Gratitude. The original recording is kept with it.',
          ],
        })
        await healthDestination.click()
        await page.getByRole('option', { name: 'Separate Misc journal', exact: true }).click()
        assert({
          given: 'an unchecked topic switched to a separate Misc journal',
          should: 'reflect both Gratitude and Misc in the live summary and button',
          actual: [await healthDestination.inputValue(), await create.textContent(), await outcome.textContent()],
          expected: [
            'Separate Misc journal',
            'Create 2 journals',
            'Creates 2 journals: Gratitude, Misc. The original recording is kept with every journal.',
          ],
        })
        await types.getByRole('button', { name: 'Keep as one journal', exact: true }).click()
        assert({
          given: 'Keep as one journal clicked',
          should: 'fold unchecked topics back into the checked journal type',
          actual: [await healthDestination.inputValue(), await create.textContent(), await outcome.textContent()],
          expected: [
            'Merge into Gratitude',
            'Create 1 journal',
            'Creates 1 journal: Gratitude. The original recording is kept with it.',
          ],
        })
        const customType = types.getByRole('combobox', { name: 'Journal type for Gratitude', exact: true })
        await customType.fill('')
        await create.click()
        await types
          .getByRole('alert')
          .getByText('Enter a type for each selected journal, or uncheck it.', { exact: true })
          .waitFor()
        assert({
          given: 'a selected journal type cleared before submission',
          should: 'keep the review open without answering or losing the field',
          actual: [replies, await customType.inputValue()],
          expected: [['names'], ''],
        })
        await customType.pressSequentially('Atlas Notes')
        assert({
          given: 'the missing type has been entered',
          should: 'clear the validation message and update merged destinations live',
          actual: [
            await types.getByRole('alert').count(),
            await customType.inputValue(),
            await healthDestination.inputValue(),
          ],
          expected: [0, 'Atlas Notes', 'Merge into Atlas Notes'],
        })
        await types.getByText('Other journal types', { exact: true }).click()
        await types.getByRole('checkbox', { name: 'Leadership', exact: true }).check()
        await types.getByRole('combobox', { name: 'Journal type for Leadership', exact: true }).fill('Hea')
        await page.getByRole('option', { name: 'Health', exact: true }).click()
        await page.setViewportSize({ width: 390, height: 844 })
        await page.getByRole('navigation', { name: 'Main' }).waitFor()
        await page.locator('.sky-side').waitFor({ state: 'hidden' })
        assert({
          given: 'a phone-sized type checklist',
          should: 'fit without horizontal overflow',
          actual: await page.evaluate(() =>
            ['.sky-app', '.sky-main', '.sky-col', '.sky-journal-types'].map((selector) => {
              const box = document.querySelector(selector)!.getBoundingClientRect()
              return [selector, Math.round(box.width), Math.round(box.right)]
            }),
          ),
          expected: [
            ['.sky-app', 390, 390],
            ['.sky-main', 390, 390],
            ['.sky-col', 390, 390],
            ['.sky-journal-types', 362, 376],
          ],
        })
        const opening = page.waitForResponse((response) => response.url().endsWith(`/import/${job.id}/open`))
        await types.getByRole('button', { name: 'Create journals', exact: true }).click()
        const response = await opening
        assert({
          given: 'the completed journal import',
          should: 'successfully ask the OS opener for every saved journal',
          actual: [response.status(), await response.json()],
          expected: [200, { opened: true, files: JOURNAL_FILES }],
        })
        await page.locator('.sky-journal-results a').first().waitFor()
        await page.waitForFunction(
          () =>
            sessionStorage.getItem(
              Object.keys(sessionStorage).find((key) => key.startsWith('sky:journal-import:')) ?? '',
            ) === 'opened',
        )
        const explorer = page
          .context()
          .pages()
          .find((tab) => tab !== page)!
        await explorer.waitForURL('**/explorer/**')
        const journals = page
          .context()
          .pages()
          .filter((tab) => tab !== page)
        assert({
          given: 'the accepted type checklist',
          should:
            'submit the selected types at the corrected time and open each result in its own browser tab through the OS',
          actual: [
            replies,
            chosen,
            journals.map((tab) => new URL(tab.url()).pathname),
            journals.map((tab) => new URL(tab.url()).search),
            native.requests,
          ],
          expected: [
            ['names', 'types'],
            {
              values: ['Atlas Notes', 'Health'],
              when: '2031-03-14 21:30',
              assignments: { Health: 'Atlas Notes', Gratitude: 'Atlas Notes' },
            },
            JOURNAL_FILES.map((file) => `/explorer/${file}`),
            ['', ''],
            [JOURNAL_FILES],
          ],
        })
        await explorer.waitForFunction(() => document.title === 'sky · Feeling Rested After A Long Walk')
        await journals[1].waitForFunction(() => document.title === 'sky · Grateful For Help With Atlas Today')
        await explorer.goto(`${origin}/explorer/${JOURNAL_FILES[1]}`)
        await explorer.waitForFunction(() => document.title === 'sky · Grateful For Help With Atlas Today')
        await explorer.reload()
        await explorer.waitForFunction(() => document.title === 'sky · Grateful For Help With Atlas Today')
        await explorer.goBack()
        await explorer.waitForFunction(() => document.title === 'sky · Feeling Rested After A Long Walk')
        await explorer.goForward()
        await explorer.waitForFunction(() => document.title === 'sky · Grateful For Help With Atlas Today')
        await page.reload()
        await page.locator('.sky-journal-results a').first().waitFor()
        assert({
          given: 'reopening a completed import',
          should: 'keep every link without opening duplicate tabs',
          actual: [
            page.context().pages().length,
            await page.locator('.sky-journal-results a').count(),
            native.requests,
            errors,
          ],
          expected: [3, 2, [JOURNAL_FILES], []],
        })
      },
    )
  },
)

test(
  {
    name: 'video journal import opens separate browser tabs through the OS with popup blocking enabled',
    timeout: 60000,
  },
  async (t) => {
    const native = journalTabOpener()
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'sky-journal-popup-',
        file: JOURNAL_FILES[0],
        initialMarkdown: JOURNAL,
        files: {
          [JOURNAL_FILES[1]]: JOURNAL.replaceAll('Health', 'Gratitude').replace(
            'Feeling Rested After A Long Walk',
            'Grateful For Help With Atlas Today',
          ),
        },
        day: true,
        popupBlocking: true,
        now: new ZonedDateTime('2031-03-16 09:00', 'UTC'),
        imports: {
          openJournals: native.open,
          read: async () => readVideo(90),
          run: async function* () {
            return { ok: true, file: JOURNAL_FILES[0], files: JOURNAL_FILES }
          },
        },
      },
      async ({ page, origin, errors }) => {
        native.connect(page, origin)
        await page.addInitScript(() => {
          window.open = () => {
            throw new Error('Journal tabs must use the OS opener.')
          }
        })
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: false, errors: [], meetings: [] } }),
        )
        await page.goto(origin)
        await page.waitForSelector('.sky-day .sky-col')
        const choosing = page.waitForEvent('filechooser')
        await page.getByRole('button', { name: 'Add a file', exact: true }).click()
        const picker = await choosing
        await picker.setFiles({
          name: 'journal.mov',
          mimeType: 'video/quicktime',
          buffer: Buffer.from('synthetic video'),
        })
        await page.getByRole('button', { name: 'Journal', exact: true }).click()
        await page.getByText('New journal from a video recording', { exact: true }).waitFor({ timeout: 5000 })
        await page.getByRole('button', { name: 'Start', exact: true }).click()
        await page.getByRole('button', { name: 'Open journals', exact: true }).waitFor()
        await page.waitForFunction(
          () =>
            sessionStorage.getItem(
              Object.keys(sessionStorage).find((key) => key.startsWith('sky:journal-import:')) ?? '',
            ) === 'opened',
        )
        const automatic = page
          .context()
          .pages()
          .filter((tab) => tab !== page)
        const opening = page.waitForResponse((response) => /\/import\/[^/]+\/open$/.test(response.url()))
        await page.getByRole('button', { name: 'Open journals', exact: true }).click()
        const response = await opening
        assert({
          given: 'an explicit Open journals click',
          should: 'successfully open the complete stored set',
          actual: [response.status(), await response.json()],
          expected: [200, { opened: true, files: JOURNAL_FILES }],
        })
        await page.waitForFunction(
          () => !document.querySelector<HTMLButtonElement>('.sky-tabs button:last-child')?.disabled,
        )
        const journals = page
          .context()
          .pages()
          .filter((tab) => tab !== page && !automatic.includes(tab))
        const explorer = journals[0]
        await explorer.waitForFunction(() => document.title === 'sky · Feeling Rested After A Long Walk')
        await journals[1].waitForFunction(() => document.title === 'sky · Grateful For Help With Atlas Today')
        assert({
          given: 'a video journal imported through the picker with popup restrictions enabled',
          should: 'open separate tabs automatically and reopen every journal from one Open journals click',
          actual: [automatic.length, journals.map((tab) => new URL(tab.url()).pathname), native.requests, errors],
          expected: [2, JOURNAL_FILES.map((file) => `/explorer/${file}`), [JOURNAL_FILES, JOURNAL_FILES], []],
        })
        await explorer.setViewportSize({ width: 390, height: 844 })
        await explorer.getByRole('navigation', { name: 'Main' }).waitFor()
        await explorer.locator('.sky-side').waitFor({ state: 'hidden' })
        assert({
          given: 'a journal opened on a phone-sized screen',
          should: 'keep the document within the viewport',
          actual: await explorer
            .locator('.sky-doc-column')
            .evaluate(
              (element) =>
                Math.round(element.getBoundingClientRect().right) <= window.innerWidth &&
                element.scrollWidth <= element.clientWidth,
            ),
          expected: true,
        })
      },
    )
  },
)

const VIDEO_DAY = new PlainDate('2031-04-05')
const VIDEO_DAY_DOC = path.posix.join('time', dayFile(VIDEO_DAY))
const VIDEO_IDS = [
  '11111111111111111111111111111111',
  '22222222222222222222222222222222',
  '33333333333333333333333333333333',
]
const SRT = '1\n00:00:00,000 --> 00:00:03,000\nHello Atlas team, here is the complete demonstration.\n'
const VIDEO_LABEL = 'Accept all reviews for the selected videos'

test(
  {
    name: 'video pairs share a scoped review choice, retain edits after errors, and keep meaningful page titles',
    timeout: 60000,
  },
  async (t) => {
    const jobs: ImportJob[] = []
    const commands: ReturnType<typeof startArgs>[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: `---\ncreated: ${VIDEO_DAY.ymd} 07:00\n---\n\n# Day\n`,
        file: VIDEO_DAY_DOC,
        day: true,
        tempPrefix: 'import-video-',
        imports: {
          read: async (file) =>
            file.name.endsWith('.mp4')
              ? readVideo(90)
              : file.name.endsWith('.srt')
                ? readSrt(await readFile(file.path, 'utf8'), file.name)
                : readText(await readFile(file.path, 'utf8'), file.name),
          run: async function* (job, files) {
            jobs.push(job)
            commands.push(startArgs({ ...job, source: job.readback.source }, job.fields!, files))
            yield {
              type: 'line',
              text: 'Completed the synthetic video import.',
              level: 'log',
              command: 'video:new',
              depth: 1,
            }
            return { ok: true, file: VIDEO_DAY_DOC }
          },
        },
      },
      async ({ page, origin, errors }) => {
        let releaseDay!: () => void
        const dayReady = new Promise<void>((resolve) => (releaseDay = resolve))
        await page.route(`${origin}/day/${VIDEO_DAY.ymd}`, async (route) => {
          await dayReady
          await route.continue()
        })
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
        )
        await page.setViewportSize({ width: 1400, height: 1000 })
        await page.goto(`${origin}/${VIDEO_DAY.ymd}`)
        await page.waitForSelector('.sky-day .sky-col')
        await dispatchFileDrop(
          page,
          '.sky-day .sky-col',
          VIDEO_IDS.flatMap((id, i) => [
            { name: `Atlas-${id}.mp4`, type: 'video/mp4', text: 'synthetic video bytes' },
            {
              name: `Atlas-${id}.${i === 1 ? 'txt' : 'srt'}`,
              type: 'text/plain',
              text: i === 1 ? 'Hello Atlas team, here is the complete demonstration.' : SRT,
            },
          ]),
        )
        for (let i = 0; i < 3; i++) {
          await page.getByRole('checkbox', { name: VIDEO_LABEL }).waitFor()
          if (i === 0) {
            releaseDay()
            await page.locator('.sky-day .sky-title').filter({ hasText: 'Saturday, April 5, 2031' }).waitFor()
            await page.getByRole('checkbox', { name: VIDEO_LABEL }).check()
            await page.getByLabel('When', { exact: true }).fill('')
            await page.getByRole('button', { name: 'Start', exact: true }).click()
            await page.getByText('when must be YYYY-MM-DD HH:MM', { exact: true }).waitFor()
          }
          assert({
            given: `selected video ${i + 1}`,
            should: 'keep the batch approval choice without asking for a source URL',
            actual: [
              await page.getByRole('checkbox', { name: VIDEO_LABEL }).isChecked(),
              await page.getByLabel('Source video URL', { exact: true }).count(),
              await page.title(),
            ],
            expected: [true, 0, `sky · Import Atlas-${VIDEO_IDS[i]}`],
          })
          await page.locator('input[aria-label="When"]').fill(`${VIDEO_DAY.ymd} 09:30`)
          await page.getByRole('button', { name: 'Start', exact: true }).click()
          await page.waitForFunction(
            () => ![...document.querySelectorAll('button')].some((button) => button.textContent === 'Starting…'),
          )
        }
        await page.getByRole('checkbox', { name: VIDEO_LABEL }).waitFor({ state: 'hidden' })
        await page.goto(`${origin}/${VIDEO_DAY.ymd}`)
        await page.waitForSelector('.sky-day button[aria-label="Add a file"]:not([disabled])')
        const freshId = '44444444444444444444444444444444'
        await dispatchFileDrop(page, '.sky-day .sky-col', [
          { name: `Other-${freshId}.mp4`, type: 'video/mp4', text: 'synthetic video bytes' },
          { name: `Other-${freshId}.srt`, type: 'text/plain', text: SRT },
        ])
        await page.getByRole('checkbox', { name: VIDEO_LABEL }).waitFor()
        assert({
          given: 'a separate file selection',
          should: 'require its own review choice',
          actual: await page.getByRole('checkbox', { name: VIDEO_LABEL }).isChecked(),
          expected: false,
        })
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await page.waitForFunction(() => document.title === 'sky · Saturday, April 5, 2031 · Day record')
        await page.goto(`${origin}/import/${jobs[0].id}`)
        await page.waitForFunction((title) => document.title === title, `sky · ${jobs[0].title}`)
        await page.goto(`${origin}/import/${jobs[1].id}`)
        await page.waitForFunction((title) => document.title === title, `sky · ${jobs[1].title}`)
        await page.goBack()
        await page.waitForFunction((title) => document.title === title, `sky · ${jobs[0].title}`)
        await page.goForward()
        await page.waitForFunction((title) => document.title === title, `sky · ${jobs[1].title}`)
        assert({
          given: 'three source pairs started from the browser',
          should: 'run the shared video command with both files and scoped approval, without browser errors',
          actual: [
            commands.map((command) => ({
              name: command.command,
              approval: command.args.acceptAllReviews,
              video: typeof command.args.videoFile,
              source: typeof (command.args.fromSrt ?? command.args.fromText),
              url: command.args.url,
            })),
            errors.filter((error) => !error.includes('status of 400 (Bad Request)')),
          ],
          expected: [
            VIDEO_IDS.map((id) => ({
              name: 'video:new',
              approval: true,
              video: 'string',
              source: 'string',
              url: `https://www.loom.com/share/${id}`,
            })),
            [],
          ],
        })
        await page.goto(`${origin}/${VIDEO_DAY.ymd}`)
        await page.waitForSelector('.sky-day .sky-col')
        await dispatchFileDrop(page, '.sky-day .sky-col', [
          { name: 'Atlas demo.mp4', type: 'video/mp4', text: 'synthetic video bytes' },
        ])
        await page.getByText('Import video', { exact: true }).waitFor()
        assert({
          given: 'a recording dropped on its own',
          should: 'select Video, also offer Journal, and show no source URL field',
          actual: [
            await page.getByRole('button', { name: 'Video', exact: true }).getAttribute('data-on'),
            await page.getByRole('button', { name: 'Journal', exact: true }).getAttribute('data-on'),
            await page.getByLabel('Source video URL', { exact: true }).count(),
            await page.title(),
          ],
          expected: ['true', 'false', 0, 'sky · Import Atlas demo'],
        })
        await page.getByRole('button', { name: 'Start', exact: true }).click()
        await page.getByRole('button', { name: 'Start', exact: true }).waitFor({ state: 'hidden' })
        await page.waitForFunction(() => document.title === 'sky · Atlas demo')
        const raw = commands.at(-1)!
        assert({
          given: 'Start with only the dropped video',
          should: 'send its recording to the video command for transcription',
          actual: [
            raw.command,
            path.basename(String(raw.args.videoFile)),
            raw.args.url,
            raw.args.fromZoomVtt,
            raw.args.fromText,
            raw.args.fromSrt,
          ],
          expected: ['video:new', 'Atlas demo.mp4', undefined, undefined, undefined, undefined],
        })
        await page.goto(`${origin}/${VIDEO_DAY.ymd}`)
        await page.waitForSelector('.sky-day .sky-col')
        await dispatchFileDrop(page, '.sky-day .sky-col', [
          { name: 'Atlas transcript.txt', type: 'text/plain', text: 'Here is the complete Atlas demonstration.' },
        ])
        await page.getByRole('button', { name: 'Video', exact: true }).click()
        await page.getByText('New video from a text file', { exact: true }).waitFor()
        assert({
          given: 'a standalone TXT transcript chosen as a video',
          should: 'allow import without a source URL field and identify the transcript in the tab title',
          actual: [await page.getByLabel('Source video URL', { exact: true }).count(), await page.title()],
          expected: [0, 'sky · Import Atlas transcript'],
        })
        await page.getByRole('button', { name: 'Start', exact: true }).click()
        await page.getByRole('button', { name: 'Start', exact: true }).waitFor({ state: 'hidden' })
        await page.waitForFunction(() => document.title === 'sky · Atlas transcript')
        const text = commands.at(-1)!
        assert({
          given: 'Start with only the dropped TXT transcript',
          should: 'send the transcript to video:new without a URL or recording',
          actual: [text.command, path.basename(String(text.args.fromText)), text.args.url, text.args.videoFile],
          expected: ['video:new', 'Atlas transcript.txt', undefined, undefined],
        })
      },
    )
  },
)
