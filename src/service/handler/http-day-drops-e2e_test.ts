import { readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { Page } from 'playwright'
import {
  TRANSCRIPTION_MODELS,
  transcriptionUploadLimit,
  type TranscriptionModel,
} from '#commands/all/audio/transcript/lib/models.ts'
import { resolveTimeField } from '#commands/all/audio/transcript/lib/timeField.ts'
import {
  type AudioAppendUndo,
  appendAudioConversation,
  undoAudioAppend,
} from '#commands/all/message/_lib/savedAudioConversation.ts'
import { notesFromDocument } from '#commands/all/notes/lib/fromDocument.ts'
import { hash } from '#lib/outbox/files.ts'
import { exists } from '#shared/fs/mod.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { CAF_TEST_HEADER } from '../../test/audioFixtures.ts'
import { dispatchFileDrag, dispatchFileDrop, runWysiwygE2e, waitForSettle } from './httpWysiwygE2eTestHelpers.ts'
import type { ImportJob } from './import/jobs.ts'
import { readAudio, readDocument, readImage, readIMessageAudio, readText, readTranscript } from './import/readback.ts'
import { type StartArgs, startArgs } from './import/startArgs.ts'

const AUG_DAY = new PlainDate('2026-08-05')
const AUG_DAY_DOC = path.posix.join('time', dayFile(AUG_DAY))
const AUG_DAY_MARKDOWN = `---
created: 2026-08-05 07:00
---

# **2026-08-05**

## Most important

- [ ] Ship the Atlas deck
`
const TRANSCRIPT = `WEBVTT

00:00:00.000 --> 00:00:04.000
<v Jane Doe>Morning, all. A quick recap of the Atlas plan.

00:00:04.000 --> 00:00:09.000
<v Jamal Reyes>Launch in September, and the pricing sync is next week.
`

test(
  {
    name: 'day — dropped files import everywhere except the rail pad, and spaced filenames keep clean tab titles',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: AUG_DAY_MARKDOWN, tempPrefix: 'day-drop-', file: AUG_DAY_DOC, day: true },
      async ({ page, origin, userDataDir, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/${AUG_DAY.ymd}`)
        await page.waitForSelector('.sky-rail-pad[data-drop-pad]')
        const dayTitle = await page.title()
        const dir = path.join(userDataDir, 'attachments', dayAttachmentsDir(AUG_DAY))
        const listDir = async () => ((await exists(dir)) ? (await readdir(dir)).sort() : [])
        const dialogOpen = () => page.evaluate(() => document.querySelector('.sky-confirm') !== null)
        const recap = { name: 'recap.vtt', type: 'text/vtt', text: TRANSCRIPT }

        // Held over the page: the overlay, and no dialog.
        await dispatchFileDrag(page, '.sky-day .sky-col', recap)
        const overlayShown = await page.isVisible('.sky-drop')
        const openedByDrag = await dialogOpen()

        // Let go on the page: the import dialog, and nothing in the directory.
        await dispatchFileDrop(page, '.sky-day .sky-col', recap)
        await page.waitForSelector('.sky-confirm-title:has-text("from a transcript")')
        const dropTitle = await page.textContent('.sky-confirm-title')
        const dropFile = (await page.textContent('.sky-confirm-file'))?.split(' · ')[0]
        const dirAfterDrop = await listDir()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await page.waitForSelector('.sky-confirm', { state: 'detached' })

        // A drop on the rail's pad keeps, with no dialog.
        await dispatchFileDrop(page, '.sky-rail-pad[data-drop-pad]', {
          name: 'atlas-deck.pdf',
          type: 'application/pdf',
          text: '%PDF-1.4 deck',
        })
        await page.waitForSelector('.sky-undo-text:has-text("atlas-deck.pdf")')
        const toast = await page.textContent('.sky-undo-text')
        const dirAfterPad = await listDir()
        const dialogAfterPad = await dialogOpen()

        // A drop on the rail beside the pad is an import like anywhere else.
        await dispatchFileDrop(page, '.sky-rail-sec[data-section="meetings"]', {
          name: 'notes.txt',
          type: 'text/plain',
          text: 'A few notes from the call.',
        })
        await page.waitForSelector('.sky-confirm-title:has-text("from a text file")')
        const railTitle = await page.textContent('.sky-confirm-title')
        const railFile = (await page.textContent('.sky-confirm-file'))?.split(' · ')[0]
        const dirAfterRail = await listDir()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await page.waitForSelector('.sky-confirm', { state: 'detached' })

        // A file with a trailing space before its extension must not trigger an infinite title rewrite loop.
        await dispatchFileDrop(page, '.sky-day .sky-col', {
          name: '2026-08-05_Atlas Sync .txt',
          type: 'text/plain',
          text: 'A few notes from the call.',
        })
        await page.waitForSelector('.sky-confirm-title:has-text("from a text file")', { timeout: 10000 })
        await page.waitForFunction((title) => document.title === title, 'sky · Import 2026-08-05_Atlas Sync', {
          timeout: 10000,
        })
        const dialogTitle = await page.title()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await page.waitForSelector('.sky-confirm', { state: 'detached' })

        assert({
          given: 'page drag/drop, rail pad keep, rail section drop, and a file named with a space before its extension',
          should: 'route each drop to the right target, keep only from the pad, and keep tab titles in sync',
          actual: [
            overlayShown,
            openedByDrag,
            dropTitle,
            dropFile,
            dirAfterDrop,
            toast,
            dirAfterPad,
            dialogAfterPad,
            railTitle,
            railFile,
            dirAfterRail,
            dialogTitle,
            await page.title(),
            errors,
          ],
          expected: [
            true,
            false,
            'New meeting from a transcript',
            'recap.vtt',
            [],
            'Kept a copy of “atlas-deck.pdf” with 2026-08-05',
            ['atlas-deck.pdf'],
            false,
            'New meeting from a text file',
            'notes.txt',
            ['atlas-deck.pdf'],
            'sky · Import 2026-08-05_Atlas Sync',
            dayTitle,
            [],
          ],
        })
      },
    )
  },
)

const JAN_DAY = new PlainDate('2026-01-27')
const JAN_DAY_DOC = path.posix.join('time', dayFile(JAN_DAY))
const CLIPS = ['audio.m4a', 'reply.CAF', 'follow-up.caf'].map((name, index) => ({
  name,
  type: 'audio/x-caf',
  text: `${CAF_TEST_HEADER}Synthetic turn ${index + 1}`,
}))

test(
  {
    name: 'CAF drops keep speaker names across reordering, responsive layouts, and upload size limits',
    timeout: 60000,
  },
  async (t) => {
    const runs: { start: StartArgs; contents: string[] }[] = []
    let listens = 0
    let transcriptionChoice: TranscriptionModel = TRANSCRIPTION_MODELS[0]
    const readSizes: number[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\ncreated: 2026-01-27 07:00\n---\n\n# Day\n',
        tempPrefix: 'day-audio-drop-',
        file: JAN_DAY_DOC,
        day: true,
        now: new ZonedDateTime('2026-01-27 10:00', 'America/Chicago'),
        imports: {
          read: async ({ size }) => {
            readSizes.push(size)
            return readIMessageAudio(size, 30, transcriptionUploadLimit(transcriptionChoice.value))
          },
          suggestWhen: () => '2026-01-27 09:30',
          listen: async () => {
            listens++
            return null
          },
          opening: async (filePath) => `Synthetic opening of ${path.basename(filePath)}`,
          run: async function* (job, files) {
            runs.push({
              start: startArgs({ ...job, source: job.readback.source }, job.fields!, files),
              contents: await Promise.all(files.map((file) => readFile(file, 'utf8'))),
            })
            yield {
              type: 'line',
              text: 'Filed one audio conversation.',
              level: 'log',
              command: 'message:new',
              depth: 1,
            }
            return { ok: true, file: JAN_DAY_DOC }
          },
        },
      },
      async ({ page, origin, errors }) => {
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: false, errors: [], meetings: [] } }),
        )
        for (const count of [3, 1]) {
          await page.setViewportSize(count === 3 ? { width: 1400, height: 1000 } : { width: 390, height: 844 })
          await page.goto(`${origin}/${JAN_DAY}`)
          await page.waitForSelector('.sky-day .sky-col')
          await dispatchFileDrop(page, '.sky-day .sky-col', CLIPS.slice(0, count))
          const dialog = page.locator('.sky-confirm')
          await dialog.getByText('New iMessage Audio conversation', { exact: true }).waitFor()
          await dialog.getByRole('button', { name: 'Start', exact: true }).click()
          await dialog.getByText("Enter who's speaking in each audio file.", { exact: true }).waitFor()
          for (const [index, file] of CLIPS.slice(0, count).entries()) {
            const speaker = dialog.getByRole('combobox', { name: `Who's speaking in ${file.name}?`, exact: true })
            assert({
              given: 'a newly dropped file',
              should: 'ask for its speaker without carrying over another import',
              actual: await speaker.inputValue(),
              expected: '',
            })
            await speaker.fill(index === 1 ? 'Me' : 'Jane Doe')
            await speaker.press('Escape')
          }
          await dialog
            .locator('.sky-audio-opening')
            .nth(count - 1)
            .waitFor()
          if (count === 1) {
            await dialog.getByRole('button', { name: 'Start', exact: true }).click()
            await dialog.getByText('Enter who the message is to.', { exact: true }).waitFor()
            const to = dialog.getByRole('combobox', { name: 'Who is it to?', exact: true })
            await to.fill('Joe Smith')
            await to.press('Escape')
          }
          if (count === 3) {
            await dialog.getByRole('button', { name: 'Move follow-up.caf up', exact: true }).click()
            await page.setViewportSize({ width: 390, height: 844 })
            await page.waitForSelector('.sky-confirm.sky-sheet')
            await dialog
              .locator('.sky-audio-opening')
              .nth(count - 1)
              .waitFor()
            assert({
              given: 'three clips dropped together, with the last moved up',
              should: 'show one conversation in the chosen order and fit the phone viewport',
              actual: [
                await dialog.locator('.sky-audio-file > span').allTextContents(),
                await dialog.locator('.sky-audio-opening').allTextContents(),
                await dialog
                  .locator('.sky-audio-files input')
                  .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value)),
                await dialog.getByRole('button', { name: 'Meeting', exact: true }).count(),
                await dialog
                  .locator('.sky-confirm-files')
                  .evaluate((element) => element.getBoundingClientRect().right <= innerWidth),
              ],
              expected: [
                ['audio.m4a', 'follow-up.caf', 'reply.CAF'],
                ['audio.m4a', 'follow-up.caf', 'reply.CAF'].map((name) => `Starts: “Synthetic opening of ${name}”`),
                ['Jane Doe', 'Jane Doe', 'Me'],
                0,
                true,
              ],
            })
          }
          await dialog.getByRole('button', { name: 'Start', exact: true }).click()
          await page.waitForSelector('.sky-filed-doc')
          await dialog.waitFor({ state: 'detached' })
        }
        assert({
          given: 'a group drop and a single-file drop',
          should: 'start exactly one audio message per drop, with the group ordered and no classifier',
          actual: [
            runs.map(({ start, contents }) => [
              start.command,
              start.args.medium,
              (start.args.fromAudioTurns as string[]).map((file) => path.basename(file)),
              start.args.audioSpeakers,
              start.args.to,
              contents,
            ]),
            listens,
            await page.locator('.sky-confirm').count(),
            errors,
          ],
          expected: [
            [
              [
                'message:new',
                'iMessage Audio',
                ['audio.m4a', 'follow-up.caf', 'reply.CAF'],
                ['Jane Doe', 'Jane Doe', 'Me'],
                undefined,
                [CLIPS[0].text, CLIPS[2].text, CLIPS[1].text],
              ],
              ['message:new', 'iMessage Audio', ['audio.m4a'], ['Jane Doe'], 'Joe Smith', [CLIPS[0].text]],
            ],
            0,
            0,
            [],
          ],
        })
        await page.route('**/settings/_api/settings', (route) =>
          route.fulfill({
            json: {
              theme: 'light',
              textSize: 'default',
              transcription: { value: transcriptionChoice.value, choices: TRANSCRIPTION_MODELS },
            },
          }),
        )
        await page.goto(`${origin}/${JAN_DAY}`)
        await page.waitForSelector('.sky-day .sky-col')
        const dropLargeRecording = () =>
          page.evaluate(() => {
            const files = new DataTransfer()
            files.items.add(new File([new Uint8Array(26 * 1024 * 1024)], 'large.caf', { type: 'audio/x-caf' }))
            document
              .querySelector('.sky-day .sky-col')!
              .dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: files }))
          })
        await dropLargeRecording()
        const dialog = page.locator('.sky-confirm')
        await dialog
          .getByText('The recording is 26 MB, over the 25 MB limit. Trim it, or record shorter parts.', { exact: true })
          .waitFor()
        assert({
          given: 'a large recording with OpenAI selected',
          should: 'refuse before uploading its bytes',
          actual: readSizes.includes(26 * 1024 * 1024),
          expected: false,
        })
        await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        transcriptionChoice = TRANSCRIPTION_MODELS[1]
        await dropLargeRecording()
        await dialog.getByText('New iMessage Audio conversation', { exact: true }).waitFor()
        assert({
          given: 'the same recording after choosing Mistral without reloading',
          should: 'pass both browser and server checks',
          actual: readSizes.includes(26 * 1024 * 1024),
          expected: true,
        })
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        transcriptionChoice = {
          ...TRANSCRIPTION_MODELS[2],
          value: 'macwhisper/whisperkit:sample-small',
          model: 'whisperkit:sample-small',
        }
        const previousReads = readSizes.length
        await dropLargeRecording()
        await dialog.getByText('New iMessage Audio conversation', { exact: true }).waitFor()
        assert({
          given: 'a large recording with MacWhisper selected',
          should: 'pass browser and server checks without a cloud upload cap',
          actual: readSizes.slice(previousReads),
          expected: [26 * 1024 * 1024],
        })
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      },
    )
  },
)

const AUDIO_CONVERSATION = path.posix.join(
  path.posix.dirname(JAN_DAY_DOC),
  'actions/messages/09-30_iMessage-Audio_Atlas.md',
)
const AUDIO_ORIGINAL =
  '---\nfrom: Jane Doe\nto: Me\nwhen: 2026-01-27 09:30\nmedium: iMessage Audio\nsummary: Atlas plan\n---\n\n**Jane Doe:**\n\nCan we review the Atlas plan?\n'
const audioClip = (name: string, text: string) => ({ name, text: CAF_TEST_HEADER + text, type: 'audio/mp4' })

test(
  {
    name: 'CAF imports choose new or existing conversations and direct drops append safely on desktop and phone',
    timeout: 90000,
  },
  async (t) => {
    const starts: StartArgs[] = []
    let notebook = ''
    const receipts = new Map<string, AudioAppendUndo>()
    const paths = () => ({
      DIR_BASE: notebook,
      DIR_TIME: path.join(notebook, 'time'),
      DIR_STATE: path.join(notebook, 'state'),
    })
    await runWysiwygE2e(
      t,
      {
        initialMarkdown:
          '---\ncreated: 2026-01-27 07:00\n---\n\n# Day\n\n## Personal Complete\n\n09:30 > Jane Doe iMessage Audio -> [Atlas plan](actions/messages/09-30_iMessage-Audio_Atlas.md)\n',
        tempPrefix: 'sky-audio-append-e2e-',
        file: JAN_DAY_DOC,
        files: { [AUDIO_CONVERSATION]: AUDIO_ORIGINAL },
        day: true,
        store: true,
        now: new ZonedDateTime('2026-01-28 10:00', 'America/Chicago'),
        imports: {
          read: async ({ size }) => readIMessageAudio(size, 30),
          suggestWhen: () => '2026-01-28 09:45',
          opening: async (file) => (await readFile(file, 'utf8')).slice(CAF_TEST_HEADER.length),
          run: async function* (job, files) {
            const start = startArgs({ ...job, source: job.readback.source }, job.fields!, files)
            starts.push(start)
            const additions = await Promise.all(
              files.map(async (file) => {
                const words = (await readFile(file, 'utf8')).slice(CAF_TEST_HEADER.length)
                const speaker = job.fields!.audioSpeakers![path.basename(file)]
                return { hash: hash(words), speaker, body: `**${speaker}:**\n\n${words}` }
              }),
            )
            const result = await appendAudioConversation(paths(), job.fields!.appendTo!, additions)
            job.audioAdded = result.added
            job.canUndo = Boolean(result.undo)
            if (result.undo) receipts.set(job.id, result.undo)
            yield { type: 'line', text: 'Audio added.', level: 'log', command: 'message:append', depth: 1 }
            return { ok: true, file: AUDIO_CONVERSATION }
          },
          undoAudio: (job) => undoAudioAppend(paths(), job.fields!.appendTo!, receipts.get(job.id)!),
        },
      },
      async ({ page, origin, file, errors }) => {
        notebook = path.resolve(file.slice(0, -JAN_DAY_DOC.length))
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: false, errors: [], meetings: [] } }),
        )
        await page.setViewportSize({ width: 1400, height: 1000 })
        await page.goto(`${origin}/${JAN_DAY}`)
        await page.waitForSelector('.sky-day .sky-col')
        await dispatchFileDrop(page, '.sky-day .sky-col', [audioClip('reply.m4a', 'Yes, on Friday.')])
        const dialog = page.locator('.sky-confirm')
        await dialog.getByText('New iMessage Audio conversation', { exact: true }).waitFor()
        const destination = dialog.getByRole('combobox', { name: 'Conversation destination', exact: true })
        await destination.waitFor()
        assert({
          given: 'a CAF dropped on a past day with a saved conversation',
          should: 'default to creating on the viewed day and offer an existing destination',
          actual: [
            await destination.inputValue(),
            await dialog.getByRole('textbox', { name: 'When', exact: true }).inputValue(),
          ],
          expected: ['Create a new conversation', '2026-01-27 09:45'],
        })
        await destination.click()
        await page.getByRole('option', { name: 'Add to 09:30 · Jane Doe, Me — Atlas plan', exact: true }).click()
        await dialog.getByText('Add audio to conversation', { exact: true }).waitFor()
        const speaker = dialog.getByRole('combobox', { name: "Who's speaking in reply.m4a?", exact: true })
        await speaker.click()
        await page.getByRole('option', { name: 'Me', exact: true }).click()
        assert({
          given: 'an existing destination',
          should: 'offer its participants and inherit recipient and time',
          actual: [
            await speaker.inputValue(),
            await dialog.getByRole('combobox', { name: 'Who is it to?', exact: true }).count(),
            await dialog.getByRole('textbox', { name: 'When', exact: true }).count(),
          ],
          expected: ['Me', 0, 0],
        })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForSelector('.sky-confirm.sky-sheet')
        await dialog.locator('.sky-audio-context a').waitFor()
        assert({
          given: 'the same dialog resized to a phone',
          should: 'retain destination and speaker',
          actual: [(await destination.inputValue()).includes('Atlas plan'), await speaker.inputValue()],
          expected: [true, 'Me'],
        })
        await dialog.getByRole('button', { name: 'Add to conversation', exact: true }).click()
        await page.waitForSelector('.sky-filed-doc')
        const first = await readFile(path.join(notebook, AUDIO_CONVERSATION), 'utf8')
        assert({
          given: 'an accepted addition',
          should: 'append one turn to the original conversation',
          actual: first.endsWith('**Me:**\n\nYes, on Friday.\n'),
          expected: true,
        })

        await page.setViewportSize({ width: 1400, height: 1000 })
        await page.goto(`${origin}/${JAN_DAY}`)
        await page.waitForSelector('.sky-day .sky-col')
        const show = page.getByRole('button', { name: 'Show', exact: true })
        if (await show.count()) await show.first().click()
        await page.locator('[data-conversation-drop]').first().waitFor()
        await page
          .locator('[data-conversation-drop]')
          .first()
          .evaluate((row) => {
            const dataTransfer = new DataTransfer()
            dataTransfer.items.add(new File(['More words'], 'more.caf', { type: 'audio/x-caf' }))
            row.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer }))
            row.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer }))
          })
        await page.getByText('Add to this conversation', { exact: true }).waitFor()
        assert({
          given: 'a drag over an existing audio row',
          should: 'highlight the row without showing the page drop overlay',
          actual: await page.locator('.sky-drop').count(),
          expected: 0,
        })
        await dispatchFileDrop(page, '[data-conversation-drop]', [
          audioClip('renamed.m4a', 'Yes, on Friday.'),
          audioClip('next.caf', 'Great, see you then.'),
        ])
        await dialog.getByText('Add audio to conversation', { exact: true }).waitFor()
        await dialog.getByRole('combobox', { name: "Who's speaking in renamed.m4a?", exact: true }).fill('Me')
        await dialog.getByRole('combobox', { name: "Who's speaking in next.caf?", exact: true }).fill('Jane Doe')
        await dialog.getByRole('combobox', { name: "Who's speaking in next.caf?", exact: true }).press('Escape')
        await dialog.getByRole('button', { name: 'Add to conversation', exact: true }).click()
        await page.waitForSelector('.sky-filed-doc')
        const extended = await readFile(path.join(notebook, AUDIO_CONVERSATION), 'utf8')
        assert({
          given: 'a direct drop with a repeated clip and a new clip',
          should: 'start one append and add only the new turn',
          actual: [
            starts.map((start) => [start.command, start.args.file]),
            extended.split('Yes, on Friday.').length - 1,
            extended.endsWith('Great, see you then.\n'),
          ],
          expected: [
            [
              ['message:append', AUDIO_CONVERSATION],
              ['message:append', AUDIO_CONVERSATION],
            ],
            1,
            true,
          ],
        })
        await page.getByRole('button', { name: 'Undo audio addition', exact: true }).click()
        await page.getByText(/audio addition undone/).waitFor()
        assert({
          given: 'Undo immediately after an addition',
          should: 'restore the previous conversation',
          actual: await readFile(path.join(notebook, AUDIO_CONVERSATION), 'utf8'),
          expected: first,
        })

        await page.goto(`${origin}/explorer/${AUDIO_CONVERSATION}`)
        const addAudio = page.getByRole('button', { name: 'Add audio…', exact: true })
        await addAudio.waitFor()
        const chooserPromise = page.waitForEvent('filechooser')
        await addAudio.click()
        await (
          await chooserPromise
        ).setFiles({
          name: 'picker.m4a',
          mimeType: 'audio/mp4',
          buffer: Buffer.from(CAF_TEST_HEADER + 'Another reply.'),
        })
        await dialog.getByText('Add audio to conversation', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        await dispatchFileDrop(page, '.sky-scroll[data-conversation-drop]', [
          audioClip('document.m4a', 'Another reply.'),
        ])
        await dialog.getByText('Add audio to conversation', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })

        await page.goto(`${origin}/2026-01-29`)
        await page.waitForSelector('.sky-day .sky-col')
        await dispatchFileDrop(page, '.sky-day .sky-col', [audioClip('new.caf', 'A new conversation.')])
        await dialog.getByText('New iMessage Audio conversation', { exact: true }).waitFor()
        await dialog.getByRole('combobox', { name: 'Who is it to?', exact: true }).waitFor()
        assert({
          given: 'an empty day after adding to an existing conversation',
          should: 'create a new conversation without retaining the old destination',
          actual: [
            await dialog.getByRole('combobox', { name: 'Conversation destination', exact: true }).count(),
            await dialog.getByRole('textbox', { name: 'When', exact: true }).inputValue(),
            errors,
          ],
          expected: [0, '2026-01-29 09:45', []],
        })
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      },
    )
  },
)

const SCREENSHOTS = ['Atlas-1.png', 'Atlas-2.jpg', 'Atlas-3.webp', 'Atlas-4.PNG'].map((name, index) => ({
  name,
  type: name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.webp') ? 'image/webp' : 'image/png',
  text: `screenshot ${index + 1}`,
  lastModified: 1_700_000_000_000 + index * 60_000,
}))

test({ name: 'day — four dropped screenshots become one message on desktop and phone', timeout: 60000 }, async (t) => {
  const runs: { start: StartArgs; contents: string[] }[] = []
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: '---\ncreated: 2026-08-05 07:00\n---\n\n# Day\n',
      tempPrefix: 'day-images-drop-',
      file: AUG_DAY_DOC,
      day: true,
      imports: {
        read: async ({ size }) => readImage(size, { width: 1200, height: 2400 }),
        run: async function* (job, files) {
          if (!job.fields) throw new Error('Missing import fields')
          runs.push({
            start: startArgs({ ...job, source: job.readback.source }, job.fields, files),
            contents: await Promise.all(files.map((file) => readFile(file, 'utf8'))),
          })
          yield { type: 'line', text: 'Filed one message.', level: 'log', command: 'message:new', depth: 1 }
          return { ok: true, file: AUG_DAY_DOC }
        },
      },
    },
    async ({ page, origin, errors }) => {
      const jobs = async () => (await (await page.request.get(`${origin}/import`)).json()).imports as unknown[]
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.goto(`${origin}/${AUG_DAY.ymd}`)
      await page.waitForSelector('.sky-day button[aria-label="Add a file"]:not([disabled])')
      const before = (await jobs()).length
      await dispatchFileDrop(page, '.sky-day .sky-col', SCREENSHOTS)
      await page.waitForSelector('.sky-confirm-title:has-text("New message from 4 screenshots")')
      const desktopFits = await page
        .locator('.sky-confirm-files')
        .evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForSelector('.sky-confirm.sky-sheet')
      assert({
        given: 'four screenshots dropped on Today and viewed across desktop and phone',
        should: 'list every file, say they become one message, fit both viewports, and create only one import',
        actual: [
          await page.locator('.sky-confirm-files li span:first-child').allTextContents(),
          await page.textContent('.sky-confirm-read'),
          await page.textContent('.sky-confirm-next'),
          (await jobs()).length - before,
          desktopFits,
          await page
            .locator('.sky-confirm-files')
            .evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth),
        ],
        expected: [
          SCREENSHOTS.map((file) => file.name),
          '4 images',
          'Sky reads all 4 screenshots as one conversation, checks what it read with you, and files one message under the day.',
          1,
          true,
          true,
        ],
      })
      await page.getByRole('button', { name: 'Start', exact: true }).click()
      await page.waitForSelector('.sky-filed-doc')
      await page.waitForSelector('.sky-confirm', { state: 'detached' })
      await page.goto(`${origin}/${AUG_DAY.ymd}`)
      await page.getByRole('button', { name: 'Show details', exact: true }).click()
      await page.waitForSelector('.sky-day button[aria-label="Add a file"]:not([disabled])')
      assert({
        given: 'Start on the four-screenshot drop',
        should:
          'run one message command with all four images, leave no queued extra imports, and keep mobile Add a file ready',
        actual: [
          runs.map(({ start, contents }) => ({
            command: start.command,
            files: String(start.args.fromImage)
              .split(',')
              .map((file) => path.basename(file)),
            contents,
          })),
          await page.locator('.sky-confirm').count(),
          errors,
        ],
        expected: [
          [
            {
              command: 'message:new',
              files: SCREENSHOTS.map((file) => file.name),
              contents: SCREENSHOTS.map((file) => file.text),
            },
          ],
          0,
          [],
        ],
      })
    },
  )
})

const IMAGE_NOTE_TEXT =
  '## Atlas plan\n\n- [ ] Ship Widget-V2\n- [x] Review scope\n\n| Item | Count |\n| --- | --- |\n| Widgets | 12 |\n\n[illegible]'

test(
  {
    name: 'day image notes preserve capture choices, save before reading, and retry on desktop and phone',
    timeout: 60000,
  },
  async (t) => {
    let root = ''
    let userData = ''
    let reads = 0
    let failFirstRead = () => {}
    const firstRead = new Promise<void>((resolve) => {
      failFirstRead = resolve
    })
    const runs: ImportJob[] = []
    const originals: string[][] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\ncreated: 2026-01-27 07:00\n---\n\n# Day\n\n## Professional Complete\n',
        tempPrefix: 'sky-image-notes-web-',
        file: path.join('time', dayFile(JAN_DAY)),
        day: true,
        now: new ZonedDateTime('2026-01-29 10:00', 'America/Chicago'),
        imports: {
          read: async ({ size }) => readImage(size, { width: 1200, height: 2400 }),
          suggestWhen: () => '2025-06-01 08:00',
          captureWhen: () => '2026-01-29 10:00',
          run: async function* (job, files, signal) {
            runs.push(job)
            const start = startArgs({ ...job, source: job.readback.source }, job.fields!, files)
            let markSaved = () => {}
            const saved = new Promise<void>((resolve) => {
              markSaved = resolve
            })
            const work = notesFromDocument({
              source: String(start.args.fromImage).split(','),
              summary: String(start.args.summary),
              body: String(start.args.body),
              tags: start.args.tags as string | undefined,
              when: String(start.args.workWhen),
              category: String(start.args.category),
              run: job.id,
              signal,
              config: {
                DIR_BASE: root,
                DIR_TIME: path.join(root, 'time'),
                DIR_DAY_ATTACHMENTS: path.join(userData, 'attachments'),
                DIR_USER_DATA: userData,
                DIR_STATE: path.join(root, 'state'),
              },
              stage: (id) => {
                if (id === 'summary') markSaved()
              },
              summarize: async () => {
                throw new Error('Image notes must use the text reader')
              },
              transcribe: async (attachments) => {
                originals.push(await Promise.all(attachments.map((file) => readFile(file, 'utf8'))))
                if (++reads === 1) {
                  await firstRead
                  throw new Error('Synthetic read timeout')
                }
                return { title: 'Atlas launch plan and widget counts', body: IMAGE_NOTE_TEXT }
              },
              enrich: async () => ({ tags: 'Planning' }),
            })
            await Promise.race([saved, work])
            yield {
              type: 'stage',
              id: 'summary',
              label: 'Reading the image text',
              detail: null,
              command: 'notes:new',
              depth: 1,
            }
            const result = await work
            const file = result.data ? path.relative(root, result.data.filePath) : null
            return result.ok ? { ok: true, file } : { ok: false, file, message: result.message! }
          },
        },
      },
      async ({ page, origin, userDataDir, errors }) => {
        root = path.dirname(userDataDir)
        userData = userDataDir
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: false, errors: [], meetings: [] } }),
        )
        for (const [index, viewport] of [
          { width: 1400, height: 1000 },
          { width: 390, height: 844 },
        ].entries()) {
          await page.setViewportSize(viewport)
          await page.goto(`${origin}/${JAN_DAY}`)
          if (index === 1) await page.getByRole('button', { name: 'Show details', exact: true }).click()
          await page.waitForSelector('.sky-day button[aria-label="Add a file"]:not([disabled])')
          const title = 'sky · Tuesday, January 27, 2026 · Day record'
          await page.waitForFunction((title) => document.title === title, title)
          if (index === 0) {
            await dispatchFileDrop(page, '.sky-day .sky-col', [
              { name: 'Atlas-1.png', type: 'image/png', text: 'synthetic page 1', lastModified: 1_700_000_000_000 },
              { name: 'Atlas-2.heic', type: 'image/heic', text: 'synthetic page 2', lastModified: 1_700_000_060_000 },
            ])
          } else {
            await page.getByRole('button', { name: 'Add a file', exact: true }).click()
            await page.locator('input[type="file"][accept*=".vtt"]').setInputFiles({
              name: 'Atlas-3.jpg',
              mimeType: 'image/jpeg',
              buffer: Buffer.from('synthetic page 3'),
            })
          }
          const dialog = page.locator('.sky-confirm')
          await dialog.getByRole('button', { name: 'Notes', exact: true }).waitFor()
          await dialog.getByLabel('When', { exact: true }).fill('2026-01-27 12:00')
          await dialog.getByRole('button', { name: 'Notes', exact: true }).click()
          assert({
            given: `an image chosen as notes at ${viewport.width}px`,
            should: 'keep the viewed day and prefill the current time independently of the image clock',
            actual: [
              await dialog.getByLabel('Day', { exact: true }).inputValue(),
              await dialog.getByLabel('When', { exact: true }).inputValue(),
            ],
            expected: [JAN_DAY.toString(), '10:00'],
          })
          const activity = `Planned Atlas ${index + 1}`
          await dialog.getByLabel('Title', { exact: true }).fill(activity)
          await dialog.getByLabel('When', { exact: true }).fill('15:30 - 16:30')
          await dialog.getByLabel('Additional notes').fill('Reviewed the scope.')
          await dialog.getByRole('button', { name: 'Message', exact: true }).click()
          assert({
            given: 'switching back to Message',
            should: 'retain its edited time',
            actual: await dialog.getByLabel('When', { exact: true }).inputValue(),
            expected: '2026-01-27 12:00',
          })
          await dialog.getByRole('button', { name: 'Notes', exact: true }).click()
          assert({
            given: 'switching back to Notes',
            should: 'preserve the activity, range, and additional notes',
            actual: [
              await dialog.getByLabel('Title', { exact: true }).inputValue(),
              await dialog.getByLabel('When', { exact: true }).inputValue(),
              await dialog.getByLabel('Additional notes').inputValue(),
            ],
            expected: [activity, '15:30 - 16:30', 'Reviewed the scope.'],
          })
          await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
          if (index === 0) {
            await dialog.getByText('Reading the image text…', { exact: true }).waitFor()
            await dialog.getByText('Your note and attachments are saved.', { exact: true }).waitFor()
            await dialog.getByRole('button', { name: 'Close', exact: true }).click()
            await dialog.waitFor({ state: 'detached' })
            await page.getByRole('link', { name: activity, exact: true }).waitFor()
            assert({
              given: 'closing while the image reader works',
              should: 'stay on the day and preserve its page title',
              actual: [new URL(page.url()).pathname, await page.title()],
              expected: [`/${JAN_DAY}`, title],
            })
            failFirstRead()
            await page.locator('.sky-document-toast[data-failed="true"]').waitFor()
            await page.locator('.sky-document-toast').getByRole('button', { name: 'View', exact: true }).click()
            await page.getByRole('button', { name: 'Retry reading', exact: true }).click()
            await dialog.getByRole('button', { name: 'Retry reading', exact: true }).waitFor()
            assert({
              given: 'reopening a failed image note',
              should: 'lock its capture details for retry',
              actual: [
                await dialog.getByLabel('Title', { exact: true }).isDisabled(),
                await dialog.getByRole('button', { name: 'Message', exact: true }).isDisabled(),
              ],
              expected: [true, true],
            })
            await dialog.getByRole('button', { name: 'Retry reading', exact: true }).click()
          }
          await dialog.getByText('Notes ready', { exact: true }).waitFor()
          const previousPath = new URL(page.url()).pathname
          await dialog.getByRole('link', { name: 'Open note', exact: true }).click()
          await page.waitForSelector('.sky-doc-body')
          await page.getByRole('heading', { name: 'Atlas plan', exact: true }).waitFor()
          const completed = (await (await page.request.get(`${origin}/import/${runs.at(-1)!.id}`)).json())
            .job as ImportJob
          const previousTitle = index === 0 ? `sky · ${completed.title}` : title
          const markdown = Document.fromMarkdown(await readFile(path.join(root, completed.result!.file), 'utf8'))
          assert({
            given: 'opening the completed image note',
            should: 'render the original structured text, retain attachments, and title the page for this note',
            actual: [
              markdown.markdown.includes(IMAGE_NOTE_TEXT),
              markdown.yaml.when,
              markdown.attachments.length,
              markdown.attachments.every(({ file }) =>
                /^\d{4}-\d{2}-\d{2}_\d{6}_Atlas-launch-plan-and-widget-counts(?:-[12])?\.(png|heic|jpg)$/.test(file),
              ),
              await page.locator('.sky-doc-body table').count(),
              (await page.title()).includes(activity),
            ],
            expected: [true, '2026-01-27 15:30 - 16:30', index === 0 ? 2 : 1, true, 1, true],
          })
          const noteTitle = await page.title()
          await page.reload()
          await page.getByRole('heading', { name: 'Atlas plan', exact: true }).waitFor()
          await page.goBack()
          await page.waitForSelector(index === 0 ? '.sky-import .sky-title' : '.sky-day .sky-col')
          await page.waitForFunction((title) => document.title === title, previousTitle)
          assert({
            given: 'browser back to the day or import that opened the note',
            should: 'restore that screen and its title',
            actual: [new URL(page.url()).pathname, await page.title()],
            expected: [previousPath, previousTitle],
          })
          await page.goForward()
          await page.waitForSelector('.sky-doc-body')
          await page.waitForFunction((title) => document.title === title, noteTitle)
        }
        assert({
          given: 'a grouped desktop capture, its retry, and a phone capture',
          should: 'read the retained images with no browser errors',
          actual: [originals, errors],
          expected: [
            [['synthetic page 1', 'synthetic page 2'], ['synthetic page 1', 'synthetic page 2'], ['synthetic page 3']],
            [],
          ],
        })
      },
    )
  },
)

const MEETING_TRANSCRIPT = 'WEBVTT\n\n00:00:00.000 --> 00:00:04.000\n<v Jane Doe>Let us review the Atlas plan.\n'
const MEETING_ROW = '.sky-rail [data-section="meetings"] [data-meeting-drop]'
const MEETING_SECTION = '.sky-rail [data-meetings-drop]'

test(
  { name: 'day — drop on an unrecorded meeting highlights the row and imports at its time', timeout: 60000 },
  async (t) => {
    const runs: StartArgs[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\ncreated: 2026-08-05 07:00\n---\n\n# Day\n\n## Most important\n\n- Ship the Atlas deck\n',
        tempPrefix: 'day-meeting-drop-',
        file: AUG_DAY_DOC,
        day: true,
        imports: {
          read: async ({ path: file, name, size }) =>
            name.endsWith('.m4a')
              ? readAudio(size, 60)
              : name.endsWith('.txt')
                ? readText(await readFile(file, 'utf8'), name)
                : readTranscript(await readFile(file, 'utf8'), name),
          listen: async () => ({ kind: 'journal', opening: 'A few thoughts.', guess: 'Sounds like a journal.' }),
          run: async function* (job, file) {
            if (!job.fields) throw new Error('Missing import fields')
            runs.push(startArgs({ ...job, source: job.readback.source }, job.fields, file))
            yield { type: 'line', text: 'Filed the meeting.', level: 'log', command: 'meeting:new', depth: 1 }
            return { ok: true, file: AUG_DAY_DOC }
          },
        },
      },
      async ({ page, origin, errors }) => {
        const meeting = {
          title: 'Atlas sync',
          start: '09:30',
          end: '10:00',
          allDay: false,
          who: ['Jane Doe'],
          joinUrl: null,
          state: 'past',
          record: null,
        }
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({
            json: {
              read: true,
              errors: [],
              meetings: [
                meeting,
                {
                  ...meeting,
                  title: 'Widget review',
                  start: '11:00',
                  end: '11:30',
                  record: { path: AUG_DAY_DOC, title: 'Widget review', inline: true },
                },
                { ...meeting, title: 'Atlas retro', start: '16:00', end: '16:30', state: 'next' },
              ],
            },
          }),
        )
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/${AUG_DAY.ymd}`)
        await page.waitForSelector(MEETING_ROW)
        const filing = (title: string) =>
          page
            .locator('.sky-rail [data-section="meetings"] .sky-dr-item', { hasText: title })
            .locator('.sky-dr-filing')
            .evaluate((mark) => [mark.textContent, mark.getAttribute('data-filing'), getComputedStyle(mark).color])
        const [due, filed, waiting] = [
          await filing('Atlas sync'),
          await filing('Widget review'),
          await filing('Atlas retro'),
        ]
        assert({
          given: 'a past meeting without notes, a past one with notes and one still to come',
          should: 'end each people line with filed or not filed, amber only once the meeting is over',
          actual: [due.slice(0, 2), filed.slice(0, 2), waiting.slice(0, 2), due[2] !== waiting[2]],
          expected: [['not filed', 'due'], ['filed', 'filed'], ['not filed', 'waiting'], true],
        })
        const recap = { name: 'recap.vtt', type: 'text/vtt', text: MEETING_TRANSCRIPT }

        await dispatchFileDrag(page, '.sky-day .sky-col', recap)
        await page.waitForSelector('.sky-drop')
        await dispatchFileDrag(page, `${MEETING_ROW} .sky-dr-label`, recap)
        await page.waitForSelector(`${MEETING_ROW}[data-dragging]`)
        await page.waitForSelector('.sky-drop', { state: 'detached' })
        const highlight = await page.locator(MEETING_ROW).evaluate((row) => {
          const css = getComputedStyle(row)
          return { background: css.backgroundColor, outline: css.outlineStyle, width: css.outlineWidth }
        })
        const hint = await page.textContent(`${MEETING_ROW} .sky-dr-mark`)
        await page.locator(`${MEETING_ROW} .sky-dr-label`).evaluate((target) => {
          const transfer = new DataTransfer()
          transfer.items.add(new File([''], 'recap.vtt', { type: 'text/vtt' }))
          target.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: transfer }))
        })
        await page.waitForSelector(`${MEETING_ROW}[data-dragging]`, { state: 'detached' })
        assert({
          given: 'a file dragged from the page into an unrecorded meeting, then out again',
          should: 'highlight only that row in blue, show a drop hint, and clear on leaving',
          actual: [
            highlight.background !== 'rgba(0, 0, 0, 0)',
            highlight.outline,
            highlight.width,
            hint,
            await page.locator(MEETING_ROW).count(),
            await page.locator(`${MEETING_SECTION}[data-dragging]`).count(),
          ],
          expected: [true, 'solid', '2px', 'drop to import', 1, 0],
        })

        for (const file of [
          recap,
          { name: 'recap.txt', type: 'text/plain', text: MEETING_TRANSCRIPT },
          { name: 'memo.m4a', type: 'audio/mp4', text: 'mock recording' },
        ]) {
          await dispatchFileDrop(page, `${MEETING_ROW} .sky-dr-who`, file)
          await page.waitForSelector('.sky-confirm-title:has-text("New meeting")')
          if (file.name.endsWith('.m4a'))
            await page.waitForSelector('.sky-confirm-guess:has-text("Sounds like a journal")')
          assert({
            given: `${file.name} dropped on the Atlas slot, including an audio guess of journal`,
            should: 'open the shared meeting import dialog with the selected day, time and meeting',
            actual: [
              await page.inputValue('input[aria-label="When"]'),
              await page.textContent('.sky-confirm-title'),
              await page.textContent('.sky-when-cal'),
              await page.locator('.sky-drop').count(),
              await page.locator(`${MEETING_ROW}[data-dragging]`).count(),
            ],
            expected: [
              '2026-08-05 09:30',
              file.name.endsWith('.m4a') ? 'New meeting from a voice memo' : 'New meeting from a transcript',
              'For “Atlas sync” on your calendar',
              0,
              0,
            ],
          })
          await page.getByRole('button', { name: 'Start', exact: true }).click()
          await page.waitForSelector('.sky-filed-doc')
          await page.waitForSelector('.sky-confirm', { state: 'detached' })
          assert({
            given: 'the drop has started',
            should: 'leave no duplicate import waiting',
            actual: await page.locator('.sky-confirm').count(),
            expected: 0,
          })
          await page.goto(`${origin}/${AUG_DAY.ymd}`)
          await page.waitForSelector(MEETING_ROW)
        }
        assert({
          given: 'VTT, TXT and audio imports started from the slot',
          should: 'run meeting:new through the correct source door with the chosen time and scheduled duration',
          actual: runs.map((run) => ({
            command: run.command,
            file: path.basename(String(run.args.fromZoomVtt ?? run.args.fromVoiceMemo)),
            when: String(run.args.when),
            clock: run.args.clock,
            defaultDuration: run.args.defaultDuration,
            rawArgs: run.rawArgs,
          })),
          expected: ['recap.vtt', 'recap.txt', 'memo.m4a'].map((file) => ({
            command: 'meeting:new',
            file,
            when: '2026-08-05 09:30',
            clock: undefined,
            defaultDuration: 30,
            rawArgs: { _: [], when: '2026-08-05 09:30' },
          })),
        })

        await dispatchFileDrop(page, '.sky-day .sky-col', recap)
        await page.waitForSelector('.sky-confirm-title:has-text("New meeting")')
        assert({
          given: 'a subsequent ordinary page drop',
          should: 'keep the normal time proposal without a selected slot',
          actual: [
            await page.inputValue('input[aria-label="When"]'),
            await page.locator('.sky-when-cal').count(),
            errors,
          ],
          expected: ['2026-08-05 10:00', 0, []],
        })
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      },
    )
  },
)

test(
  { name: 'day — the Meetings section imports unscheduled meetings on the viewed day', timeout: 60000 },
  async (t) => {
    const runs: StartArgs[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\ncreated: 2026-08-05 07:00\n---\n\n# Day\n',
        tempPrefix: 'day-meetings-section-drop-',
        file: AUG_DAY_DOC,
        day: true,
        imports: {
          read: async ({ path: file, name, size }) =>
            name.endsWith('.m4a')
              ? readAudio(size, 60)
              : name.endsWith('.txt')
                ? readText(await readFile(file, 'utf8'), name)
                : readTranscript(await readFile(file, 'utf8'), name),
          suggestWhen: () => '2026-08-09 15:45',
          listen: async () => ({ kind: 'journal', opening: 'A few thoughts.', guess: 'Sounds like a journal.' }),
          run: async function* (job, file) {
            if (!job.fields) throw new Error('Missing import fields')
            runs.push(startArgs({ ...job, source: job.readback.source }, job.fields, file))
            yield { type: 'line', text: 'Filed the meeting.', level: 'log', command: 'meeting:new', depth: 1 }
            return { ok: true, file: AUG_DAY_DOC }
          },
        },
      },
      async ({ page, origin, errors }) => {
        const scheduled = {
          title: 'Atlas sync',
          start: '09:30',
          end: '10:00',
          allDay: false,
          who: ['Jane Doe'],
          joinUrl: null,
          state: 'past',
          record: null,
        }
        let calendar = { read: true, meetings: [scheduled], errors: [] as string[] }
        await page.route('**/day/*/schedule', (route) => route.fulfill({ json: calendar }))
        await page.setViewportSize({ width: 1400, height: 900 })
        const transcript = { name: 'unscheduled.vtt', type: 'text/vtt', text: MEETING_TRANSCRIPT }
        const textTranscript = { name: 'unscheduled.txt', type: 'text/plain', text: MEETING_TRANSCRIPT }
        const audio = { name: 'unscheduled.m4a', type: 'audio/mp4', text: 'mock recording' }
        const cases = [
          { calendar, target: `${MEETING_SECTION} .sky-rail-sec-h`, file: transcript, time: '15:45', stated: false },
          {
            calendar,
            target: `${MEETING_SECTION} .sky-rail-sec-h`,
            file: textTranscript,
            time: '15:45',
            stated: false,
          },
          {
            calendar: { read: true, meetings: [], errors: [] },
            target: MEETING_SECTION,
            file: audio,
            time: '15:45',
            stated: false,
          },
          {
            calendar: { read: true, meetings: [], errors: [] },
            target: MEETING_SECTION,
            file: audio,
            time: '16:20',
            stated: true,
          },
          {
            calendar: { read: false, meetings: [], errors: ['Calendar unavailable'] },
            target: `${MEETING_SECTION} .sky-rail-sec-h`,
            file: transcript,
            time: '15:45',
            stated: false,
          },
        ]
        for (const [index, example] of cases.entries()) {
          calendar = example.calendar
          await page.goto(`${origin}/${AUG_DAY.ymd}`)
          await page.waitForSelector(`${MEETING_SECTION} .sky-dr-item, ${MEETING_SECTION} .sky-rail-empty`)
          await dispatchFileDrag(page, example.target, example.file)
          await page.waitForSelector(`${MEETING_SECTION}[data-dragging]`)
          const blue = await page.locator(MEETING_SECTION).evaluate((section) => {
            const css = getComputedStyle(section)
            return css.backgroundColor !== 'rgba(0, 0, 0, 0)' && css.boxShadow !== 'none'
          })
          assert({
            given: 'a file held over the Meetings heading or its open drop area',
            should: 'highlight the whole section without the page overlay or a row highlight',
            actual: [
              blue,
              await page.locator('.sky-drop').count(),
              await page.locator(`${MEETING_ROW}[data-dragging]`).count(),
            ],
            expected: [true, 0, 0],
          })
          if (index === 0) {
            const move = async (from: string, to: string) =>
              page.evaluate(
                ({ from, to }) => {
                  const transfer = new DataTransfer()
                  transfer.items.add(new File([''], 'unscheduled.vtt', { type: 'text/vtt' }))
                  for (const [selector, type] of [
                    [to, 'dragenter'],
                    [from, 'dragleave'],
                    [to, 'dragover'],
                  ]) {
                    document.querySelector(selector)!.dispatchEvent(
                      new DragEvent(type, {
                        bubbles: true,
                        cancelable: true,
                        dataTransfer: transfer,
                      }),
                    )
                  }
                },
                { from, to },
              )
            await move(example.target, `${MEETING_ROW} .sky-dr-label`)
            await page.waitForSelector(`${MEETING_ROW}[data-dragging]`)
            await page.waitForSelector(`${MEETING_SECTION}[data-dragging]`, { state: 'detached' })
            await move(`${MEETING_ROW} .sky-dr-label`, example.target)
            await page.waitForSelector(`${MEETING_SECTION}[data-dragging]`)
            await page.waitForSelector(`${MEETING_ROW}[data-dragging]`, { state: 'detached' })
          }
          await dispatchFileDrop(page, example.target, example.file)
          await page.waitForSelector('.sky-confirm-title:has-text("New meeting")')
          if (example.file === audio) await page.waitForSelector('.sky-confirm-guess:has-text("Sounds like a journal")')
          assert({
            given: 'an unscheduled file whose proposed date differs from the viewed day',
            should: 'select Meeting, use the viewed day with the suggested clock time, and clear the highlight',
            actual: [
              await page.inputValue('input[aria-label="When"]'),
              await page.textContent('.sky-pill[data-on="true"]'),
              await page.locator('.sky-when-cal').count(),
              await page.locator(`${MEETING_SECTION}[data-dragging]`).count(),
            ],
            expected: ['2026-08-05 15:45', 'Meeting', 0, 0],
          })
          if (example.time !== '15:45')
            await page.locator('input[aria-label="When"]').fill(`${AUG_DAY.ymd} ${example.time}`)
          await page.getByRole('button', { name: 'Start', exact: true }).click()
          await page.waitForSelector('.sky-filed-doc')
          await page.waitForSelector('.sky-confirm', { state: 'detached' })
        }
        assert({
          given: 'drops with a populated, empty, or unavailable calendar, including an adjusted time',
          should: 'keep the viewed day and the extracted meeting time unless the clock time was edited',
          actual: [
            runs.map((run) => ({
              command: run.command,
              when: String(run.args.when),
              day: run.args.day,
              clock: run.args.clock,
              defaultDuration: run.args.defaultDuration,
              rawArgs: run.rawArgs,
              meetingTime: resolveTimeField({
                time: '2026-08-09 09:30',
                kept: false,
                stated: run.rawArgs.when ?? null,
                day: run.args.day as string,
                clock: (run.args.clock as string | undefined) ?? null,
              }),
            })),
            errors,
          ],
          expected: [
            cases.map(({ time, stated }) => ({
              command: 'meeting:new',
              when: `${AUG_DAY.ymd} ${time}`,
              day: AUG_DAY.ymd,
              clock: stated ? undefined : '2026-08-09 15:45',
              defaultDuration: undefined,
              rawArgs: stated ? { _: [], when: `${AUG_DAY.ymd} ${time}` } : { _: [] },
              meetingTime: `${AUG_DAY.ymd} ${stated ? time : '09:30'}`,
            })),
            [],
          ],
        })
      },
    )
  },
)

const CHAT_TEXT = 'Jane Doe 10:32 AM\nAre we still on for Thursday?\n\nAlex Chen 10:34 AM\nYes, 7 at the usual place.\n'

async function dispatchTextDrag(
  page: Page,
  selector: string,
  data: Record<string, string>,
  steps: string[] = ['dragenter', 'dragover', 'drop'],
) {
  await page.evaluate(
    ({ selector, data, steps }) => {
      const target = document.querySelector(selector)
      if (!target) throw new Error(`No element at ${selector}`)
      const transfer = new DataTransfer()
      for (const [type, value] of Object.entries(data)) transfer.setData(type, value)
      for (const type of steps) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
      }
    },
    { selector, data, steps },
  )
}

test({ name: 'day — text dragged onto the day is asked about, and files as a message', timeout: 60000 }, async (t) => {
  const runs: { start: StartArgs; text: string }[] = []
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: '---\ncreated: 2026-08-05 07:00\n---\n\n# Day\n',
      tempPrefix: 'day-text-drop-',
      file: AUG_DAY_DOC,
      day: true,
      imports: {
        run: async function* (job, files) {
          if (!job.fields) throw new Error('Missing import fields')
          runs.push({
            start: startArgs({ ...job, source: job.readback.source }, job.fields, files),
            text: await readFile(files[0], 'utf8'),
          })
          yield { type: 'line', text: 'Filed one message.', level: 'log', command: 'message:new', depth: 1 }
          return { ok: true, file: AUG_DAY_DOC }
        },
      },
    },
    async ({ page, origin, errors }) => {
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
      )
      let importPosts = 0
      page.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/import') importPosts++
      })
      await page.goto(`${origin}/${AUG_DAY.ymd}`)
      await page.waitForSelector('.sky-day button[aria-label="Add a file"]:not([disabled])')
      const jobs = async () => (await (await page.request.get(`${origin}/import`)).json()).imports as unknown[]
      const dialogOpen = () => page.evaluate(() => document.querySelector('.sky-confirm') !== null)

      await dispatchTextDrag(page, '.sky-day .sky-col', { 'text/plain': CHAT_TEXT }, ['dragenter', 'dragover'])
      const overlay = await page.textContent('.sky-drop')

      await dispatchTextDrag(page, '.sky-day .sky-col', { 'text/plain': CHAT_TEXT }, ['drop'])
      await page.waitForSelector('.sky-confirm-title:has-text("New message from dropped text")')
      const read = {
        file: await page.textContent('.sky-confirm-file'),
        summary: await page.textContent('.sky-confirm-read'),
        opening: await page.textContent('.sky-confirm-opening'),
        kinds: await page.locator('.sky-choice .sky-pill').allTextContents(),
        chosen: await page.textContent('.sky-choice .sky-pill[data-on="true"]'),
        whenNote: (await page.textContent('.sky-when-note'))?.split(' · ')[0],
        next: await page.textContent('.sky-confirm-next'),
      }
      await page.click('.sky-choice .sky-pill:has-text("Meeting")')
      const asMeeting = await page.textContent('.sky-confirm-title')
      await page.click('.sky-choice .sky-pill:has-text("Message")')
      await page.getByRole('button', { name: 'Start', exact: true }).click()
      await page.waitForSelector('.sky-confirm', { state: 'detached' })
      await page.waitForSelector('.sky-filed-doc')

      assert({
        given: 'a conversation dragged from another app and let go on the day',
        should: 'say what it becomes, then ask what it is with a message chosen, and say how a message is made',
        actual: { overlay, read, asMeeting },
        expected: {
          overlay: 'Drop the text on the daySky asks what it is — a conversation or a meeting — then files it.',
          read: {
            file: 'Dropped text · 1 KB',
            summary: 'Text · 4 lines',
            opening:
              'Starts: “Jane Doe 10:32 AM Are we still on for Thursday? Alex Chen 10:34 AM Yes, 7 at the usual place.”',
            kinds: ['Message', 'Meeting'],
            chosen: 'Message',
            whenNote: 'when you dropped it',
            next: 'Sky reads the conversation out of the text, checks what it read with you, and files it as a message under the day.',
          },
          asMeeting: 'New meeting from dropped text',
        },
      })
      assert({
        given: 'Start with Message chosen',
        should: 'run the message door on the text exactly as it was dragged',
        actual: runs.map(({ start, text }) => ({
          command: start.command,
          file: path.basename(String(start.args.fromText)),
          text,
        })),
        expected: [{ command: 'message:new', file: 'selection.txt', text: CHAT_TEXT }],
      })

      // What is not an import: a drag that began on the page, a link, a drop into a field.
      await page.goto(`${origin}/${AUG_DAY.ymd}`)
      await page.waitForSelector('.sky-day button[aria-label="Add a file"]:not([disabled])')
      const before = (await jobs()).length
      const beforePosts = importPosts
      await page.evaluate(() => {
        document.querySelector('.sky-day .sky-col')!.dispatchEvent(new DragEvent('dragstart', { bubbles: true }))
      })
      await dispatchTextDrag(page, '.sky-day .sky-col', { 'text/plain': 'Ship the Atlas deck' })
      await waitForSettle(page)
      const fromPage = await dialogOpen()
      await page.evaluate(() => {
        document.querySelector('.sky-day .sky-col')!.dispatchEvent(new DragEvent('dragend', { bubbles: true }))
      })
      await dispatchTextDrag(page, '.sky-day .sky-col', {
        'text/uri-list': 'https://example.com/atlas',
        'text/plain': 'https://example.com/atlas',
      })
      await waitForSettle(page)
      const link = await dialogOpen()
      await page.evaluate(() => {
        const field = document.createElement('textarea')
        field.className = 'test-field'
        document.querySelector('.sky-day .sky-col')!.append(field)
      })
      await dispatchTextDrag(page, '.sky-day .sky-col .test-field', { 'text/plain': CHAT_TEXT })
      await waitForSettle(page)
      const intoField = await dialogOpen()
      assert({
        given: 'a drag begun on the page, a dragged link, and text let go in a field',
        should: 'leave each alone: no dialog, no upload request, no import',
        actual: [fromPage, link, intoField, importPosts - beforePosts, (await jobs()).length - before, errors],
        expected: [false, false, false, 0, 0, []],
      })
    },
  )
})

test(
  { name: 'document capture supports work, archiving, current time, tags, and saved-note retry', timeout: 60000 },
  async (t) => {
    let root = ''
    let userData = ''
    let summaryCalls = 0
    let finishFirstSummary = () => {}
    const firstSummary = new Promise<void>((resolve) => {
      finishFirstSummary = resolve
    })
    const runs: ImportJob[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: `---\ncreated: 2026-01-27 07:00\n---\n# **2026-01-27**\n\n## Professional Complete\n`,
        tempPrefix: 'sky-document-web-',
        file: path.join('time', dayFile(JAN_DAY)),
        day: true,
        now: new ZonedDateTime('2026-01-29 10:00', 'America/Chicago'),
        imports: {
          read: async ({ name }) => readDocument(name),
          suggestWhen: () => '2025-06-01',
          captureWhen: () => '2026-01-29 10:00',
          run: async function* (job, files, signal) {
            runs.push(job)
            const start = startArgs({ ...job, source: job.readback.source }, job.fields!, files)
            yield { type: 'stage', id: 'save', label: 'Saving the note', detail: null, command: 'notes:new', depth: 1 }
            let markSaved = () => {}
            const saved = new Promise<void>((resolve) => {
              markSaved = resolve
            })
            const work = notesFromDocument({
              source: String(start.args.fromFile),
              summary: String(start.args.summary),
              body: String(start.args.body),
              tags: start.args.tags as string | undefined,
              when: String(start.args.workWhen),
              category: String(start.args.category),
              run: job.id,
              signal,
              config: {
                DIR_BASE: root,
                DIR_TIME: path.join(root, 'time'),
                DIR_DAY_ATTACHMENTS: path.join(userData, 'attachments'),
                DIR_USER_DATA: userData,
                DIR_STATE: path.join(root, 'state'),
              },
              stage: (id) => {
                if (id === 'summary') markSaved()
              },
              summarize: async () => {
                if (++summaryCalls === 1) {
                  await firstSummary
                  throw new Error('Synthetic timeout')
                }
                return '# Summary: Atlas report\n\n## Key points\n\nThe pilot is ready for review.'
              },
              enrich: async () => ({ tags: 'Planning' }),
            })
            await Promise.race([saved, work])
            yield {
              type: 'stage',
              id: 'summary',
              label: 'Summarizing the attachment',
              detail: null,
              command: 'notes:new',
              depth: 1,
            }
            const result = await work
            const file = result.data ? path.relative(root, result.data.filePath) : null
            return result.ok ? { ok: true, file } : { ok: false, file, message: result.message! }
          },
        },
      },
      async ({ page, origin, userDataDir, errors }) => {
        userData = userDataDir
        root = path.dirname(userDataDir)
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: false, errors: [], meetings: [] } }),
        )
        await page.route('**/docs/_api/complete?kind=tags&**', (route) => {
          const search = new URL(route.request().url()).searchParams.get('q')?.toLowerCase() ?? ''
          return route.fulfill({
            json: {
              items: [{ value: 'Planning', type: 'tag' }].filter((tag) => tag.value.toLowerCase().includes(search)),
            },
          })
        })
        page.on('response', async (response) => {
          if (response.status() >= 500) errors.push(`${new URL(response.url()).pathname}: ${await response.text()}`)
        })
        await page.setViewportSize({ width: 1400, height: 1000 })
        await page.goto(`${origin}/${JAN_DAY}`)
        await page.waitForSelector('.sky-day .sky-col')
        await page.getByRole('button', { name: 'Hide details', exact: true }).click()
        await dispatchFileDrop(page, '.sky-day .sky-col', {
          name: 'Atlas-report.pdf',
          type: 'application/pdf',
          text: '%PDF-1.4 synthetic report',
        })
        const dialog = page.locator('.sky-confirm')
        await dialog.getByText('Capture document', { exact: true }).waitFor()
        assert({
          given: 'a PDF dropped onto an earlier day',
          should: 'propose a neutral title, retain that day, and prefill the current time',
          actual: [
            await dialog.getByLabel('Title', { exact: true }).inputValue(),
            await dialog.getByLabel('Day', { exact: true }).inputValue(),
            await dialog.getByLabel('When', { exact: true }).inputValue(),
          ],
          expected: ['Atlas report', JAN_DAY.toString(), '10:00'],
        })
        const tags = dialog.getByLabel('Tags', { exact: true })
        await tags.fill('Pl')
        await page.getByRole('option', { name: 'Planning', exact: true }).click()
        await tags.fill('Temporary')
        await tags.press('Enter')
        await tags.press('Backspace')
        await tags.evaluate((input) => {
          const dataTransfer = new DataTransfer()
          dataTransfer.setData('text/plain', 'Reference; Strategy; Planning')
          input.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
        })
        await dialog.getByLabel('Title', { exact: true }).fill('Revised the Atlas report')
        await dialog.getByLabel('When', { exact: true }).fill('15:30 - 16:30')
        await dialog.getByLabel('Additional notes').fill('Reworked the recommendations.')
        await dialog.getByText('1 hour', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
        await dialog.getByText('Summarizing the document…', { exact: true }).waitFor()
        await dialog.getByText('Your note and attachment are saved.', { exact: true }).waitFor()
        await dialog.getByText('It’s safe to close this dialog.', { exact: false }).waitFor()
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        const notesDir = path.join(root, 'time', dayDir(JAN_DAY), 'actions/notes')
        const initialNote = Document.fromMarkdown(
          await readFile(path.join(notesDir, (await readdir(notesDir))[0]), 'utf8'),
        )
        assert({
          given: 'the summarizing dialog is closed after choosing, removing, and dropping tags',
          should: 'keep working with chosen tags already saved and no permanent status card on the day',
          actual: [
            (await (await page.request.get(`${origin}/import/${runs[0].id}`)).json()).job.state,
            await page.locator('.sky-document-imports, .sky-document-status').count(),
            initialNote.yaml.tags,
          ],
          expected: ['running', 0, 'Planning; Reference; Strategy'],
        })
        await page.getByRole('link', { name: 'Revised the Atlas report', exact: true }).waitFor()
        assert({
          given: 'Add to day with the summary still running',
          should: 'stay on the day with the saved note and its duration visible',
          actual: [new URL(page.url()).pathname, await page.getByText('1 hour', { exact: true }).count()],
          expected: [`/${JAN_DAY}`, 1],
        })
        finishFirstSummary()
        await page.waitForFunction(
          async (id) => (await (await fetch(`/import/${id}`)).json()).job.state === 'failed',
          runs[0].id,
        )
        const job = (await (await page.request.get(`${origin}/import/${runs[0].id}`)).json()).job as ImportJob
        assert({
          given: 'the summary failed',
          should: 'retain an openable note and retry state',
          actual: [job.state, Boolean(job.result)],
          expected: ['failed', true],
        })
        const notice = page.locator('.sky-document-toast')
        await notice.getByText('Summary needs attention', { exact: false }).waitFor()
        await notice.getByRole('button', { name: 'View', exact: true }).click()
        await page.getByRole('button', { name: 'Retry summary', exact: true }).click()
        assert({
          given: 'reopening a saved document capture',
          should: 'retain its tags and lock them for retry',
          actual: [await tags.isDisabled(), await dialog.getByText('Reference', { exact: true }).count()],
          expected: [true, 1],
        })
        await dialog.getByRole('button', { name: 'Retry summary', exact: true }).click()
        await dialog.getByText('Summary ready', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        await page.waitForFunction(
          async (id) => (await (await fetch(`/import/${id}`)).json()).job.state === 'done',
          job.id,
        )
        await page.getByText('The pilot is ready for review.', { exact: true }).waitFor({ timeout: 5000 })
        const saved = Document.fromMarkdown(await readFile(path.join(root, job.result!.file), 'utf8'))
        assert({
          given: 'retrying the summary through the web',
          should: 'finish the same note with its time, personal words, attachment, and tags',
          actual: [
            saved.yaml.summary,
            saved.yaml.when,
            saved.markdown.includes('Reworked the recommendations.'),
            saved.yaml.attachments,
            saved.yaml.tags,
            summaryCalls,
          ],
          expected: [
            'Revised the Atlas report',
            '2026-01-27 15:30 - 16:30',
            true,
            [{ file: 'Atlas-report.pdf' }],
            'Planning; Reference; Strategy',
            2,
          ],
        })

        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(`${origin}/${JAN_DAY}`)
        await page.getByRole('link', { name: 'Revised the Atlas report', exact: true }).waitFor()
        await page.getByRole('button', { name: 'Show details', exact: true }).click()
        const choosing = page.waitForEvent('filechooser')
        await page.getByRole('button', { name: 'Add a file', exact: true }).click()
        await (
          await choosing
        ).setFiles({
          name: 'Widget-plan.pdf',
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4 synthetic plan'),
        })
        await dialog.getByText('Capture document', { exact: true }).waitFor()
        const chosenDay = JAN_DAY.addDays(-1).toString()
        await dialog.getByLabel('Day', { exact: true }).fill(chosenDay)
        await dialog.getByLabel('Tags', { exact: true }).fill('Archive')
        await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
        await dialog.getByText('Summary ready', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        await page.getByRole('link', { name: 'Widget plan', exact: true }).waitFor()
        await notice.getByRole('link', { name: 'Open note', exact: true }).waitFor()
        assert({
          given: 'a document archived from the mobile dialog with a different day and an uncommitted tag',
          should: 'use the current time, save the tag, and open the chosen day with a completion popup',
          actual: [
            new URL(page.url()).pathname,
            runs.at(-1)!.fields?.when,
            Document.fromMarkdown(await readFile(path.join(root, runs.at(-1)!.result!.file), 'utf8')).yaml.tags,
            await notice.evaluate((element) => {
              const rect = element.getBoundingClientRect()
              return rect.top > window.innerHeight / 2 && rect.bottom <= window.innerHeight
            }),
          ],
          expected: [`/${chosenDay}`, `${chosenDay} 10:00`, 'Archive; Planning', true],
        })
        await notice.getByRole('button', { name: 'Dismiss summary notification', exact: true }).click()
        await page.reload()
        await page.getByRole('link', { name: 'Widget plan', exact: true }).waitFor()
        assert({
          given: 'the day is reopened after completion',
          should: 'leave the note in the record without replaying old notifications',
          actual: await notice.count(),
          expected: 0,
        })

        const kept = await page.request.put(`${origin}/day/${JAN_DAY}/files?name=Atlas-budget.pdf`, {
          data: '%PDF-1.4 synthetic budget',
          headers: { 'Content-Type': 'application/pdf' },
        })
        assert({ given: 'a kept PDF', should: 'save it to the day', actual: kept.ok(), expected: true })
        await page.goto(`${origin}/${JAN_DAY}/files`)
        await page.getByRole('button', { name: 'Create note', exact: true }).click()
        await dialog.getByText('Capture document', { exact: true }).waitFor()
        await dialog.getByLabel('When', { exact: true }).fill('17:00 - 17:30')
        await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
        await dialog.getByText('Summary ready', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        await page.getByRole('link', { name: /Atlas budget/ }).waitFor()
        await notice.getByRole('link', { name: 'Open note', exact: true }).waitFor()
        const listing = await (await page.request.get(`${origin}/day/${JAN_DAY}/files`)).json()
        assert({
          given: 'desktop drop, retry, mobile picker, and a kept attachment',
          should: 'reuse the kept attachment and complete without browser errors',
          actual: [runs.length, listing.files.length, errors],
          expected: [4, 2, []],
        })
      },
    )
  },
)
