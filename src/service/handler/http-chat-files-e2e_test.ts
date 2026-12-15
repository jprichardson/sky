import sharp from 'sharp'
import { agreementPdf } from '#lib/legalReview/testHelpers.ts'
import { assert, test } from '#test'
import { splitChatFiles } from '#universal/ai/chatFiles.ts'
import { FILE_CHAT_REPLY, fileChatHost } from './chat/filesTestHelpers.ts'
import { imageChatHost } from './chat/imagesTestHelpers.ts'
import {
  caretAtComposerEnd,
  caretOffset,
  composerText,
  maybeScreenshot,
  placeCaret,
  runWysiwygE2e,
  writeInComposer,
} from './httpWysiwygE2eTestHelpers.ts'

test(
  { name: 'chat clips files from drop, picker and paste; uploads read, retry, download and reload', timeout: 60000 },
  async (t) => {
    let fixture: ReturnType<typeof fileChatHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Test notebook\n',
        tempPrefix: 'chat-files-browser-',
        day: true,
        chat: (root) => {
          fixture = fileChatHost(root)
          return fixture.host
        },
      },
      async ({ page, origin, errors }) => {
        await page.goto(`${origin}/thread/attachments`)
        const composer = page.getByRole('textbox', { name: 'Message sky…', exact: true })
        const send = page.getByRole('button', { name: 'Send', exact: true })
        await composer.waitFor()
        await page.waitForFunction(
          () => !(document.querySelector('button[aria-label="Send"]') as HTMLButtonElement)?.disabled,
        )
        const transfer = await page.evaluateHandle(() => {
          const data = new DataTransfer()
          data.items.add(
            new File(['# Atlas proposal\nA two-week pilot.'], 'Atlas [proposal].md', { type: 'text/markdown' }),
          )
          return data
        })
        const surface = page.locator('.sky-chat-drop-target')
        const dropIndicator = surface.locator('.sky-chat-drop[role="status"]')
        await surface.dispatchEvent('dragenter', { dataTransfer: transfer })
        await dropIndicator.waitFor()
        await surface.dispatchEvent('drop', { dataTransfer: transfer })
        await dropIndicator.waitFor({ state: 'hidden' })
        await page.getByRole('button', { name: 'Remove Atlas [proposal].md', exact: true }).waitFor()
        assert({
          given: 'a file dropped anywhere in the conversation',
          should: 'clip it beside the composer without sending or navigating away',
          actual: {
            pending: await page.locator('.sky-composer-zone .sky-chat-file').count(),
            turns: await page.locator('.sky-turn').count(),
            path: new URL(page.url()).pathname,
          },
          expected: { pending: 1, turns: 0, path: '/thread/attachments' },
        })
        await page.getByRole('button', { name: 'Remove Atlas [proposal].md', exact: true }).click()
        const chooser = page.waitForEvent('filechooser')
        await page.getByRole('button', { name: 'Add a file', exact: true }).click()
        await (
          await chooser
        ).setFiles({
          name: 'Atlas [proposal].md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('# Atlas proposal\nA two-week pilot.'),
        })
        await composer.fill('What does the proposal include?')
        await send.click()
        await page.getByText(FILE_CHAT_REPLY, { exact: true }).waitFor()
        const clip = page.locator('.sky-turn-user .sky-chat-file a')
        await clip.waitFor()
        assert({
          given: 'the clipped file is sent with a question',
          should: 'give its contents to the model, clear the draft, and keep a clickable clip on the sent message',
          actual: {
            content: JSON.stringify(fixture!.calls[0]).includes('A two-week pilot.'),
            draft: await composerText(composer),
            pending: await page.locator('.sky-composer-zone .sky-chat-file').count(),
            label: await clip.locator('.sky-chat-file-name').innerText(),
            title: await page.locator('.sky-head .sky-title').innerText(),
          },
          expected: {
            content: true,
            draft: '',
            pending: 0,
            label: 'Atlas [proposal].md',
            title: 'What does the proposal include?',
          },
        })
        await maybeScreenshot(page, 'sky-chat-files-desktop.png')
        const download = page.waitForEvent('download')
        await clip.click()
        assert({
          given: 'the sent clip is clicked',
          should: 'download the notebook copy',
          actual: (await download).suggestedFilename(),
          expected: '2026-01-27_Chat_Atlas-proposal.md',
        })
        await page.reload()
        await page.getByText(FILE_CHAT_REPLY, { exact: true }).waitFor()
        assert({
          given: 'the page reloads',
          should: 'show the same file clipped on its message',
          actual: await clip.locator('.sky-chat-file-name').innerText(),
          expected: 'Atlas [proposal].md',
        })

        await page
          .locator('.sky-composer input[type="file"]')
          .setInputFiles({ name: 'archive.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 1, 2]) })
        await composer.fill('Read this too.')
        await send.click()
        await page.getByRole('alert').filter({ hasText: 'binary file' }).waitFor()
        assert({
          given: 'the server cannot read the uploaded file',
          should: 'keep the text and removable file in the composer for correction',
          actual: {
            draft: await composerText(composer),
            pending: await page.getByRole('button', { name: 'Remove archive.bin', exact: true }).isVisible(),
            turns: await page.locator('.sky-turn-user').count(),
          },
          expected: { draft: 'Read this too.', pending: true, turns: 1 },
        })
        await page.getByRole('button', { name: 'Remove archive.bin', exact: true }).click()
        await composer.fill('')
        await composer.evaluate((element) => {
          const data = new DataTransfer()
          data.items.add(new File(['Pasted notes about the pilot.'], 'notes.txt', { type: 'text/plain' }))
          element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
        })
        await page.getByRole('button', { name: 'Remove notes.txt', exact: true }).waitFor()
        await send.click()
        await page.locator('.sky-turn-user .sky-chat-file-name').filter({ hasText: 'notes.txt' }).waitFor()
        await page.getByText(FILE_CHAT_REPLY, { exact: true }).nth(1).waitFor()
        assert({
          given: 'a pasted file is sent without typed text',
          should: 'read it as an attachment-only message',
          actual: JSON.stringify(fixture!.calls.at(-1)).includes('Pasted notes about the pilot.'),
          expected: true,
        })

        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForFunction(
          () => !(document.querySelector('button[aria-label="Send"]') as HTMLButtonElement)?.disabled,
        )
        await page.waitForFunction(() => document.querySelector('.sky-side')!.getBoundingClientRect().right <= 0)
        await page.locator('.sky-composer input[type="file"]').setInputFiles({
          name: 'Atlas proposal with a very long descriptive filename and review notes.pdf',
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4\n%%EOF'),
        })
        await page
          .getByRole('button', {
            name: 'Remove Atlas proposal with a very long descriptive filename and review notes.pdf',
            exact: true,
          })
          .waitFor()
        await maybeScreenshot(page, 'sky-chat-files-mobile.png')
        assert({
          given: 'a long filename is clipped on a phone',
          should: 'fit the viewport and leave the composer usable',
          actual: {
            overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            addFile: await page.getByRole('button', { name: 'Add a file', exact: true }).isVisible(),
            errors: errors.filter((error) => !error.includes('400')),
          },
          expected: { overflow: false, addFile: true, errors: [] },
        })
        for (const width of [390, 2240]) {
          await page.setViewportSize({ width, height: 1000 })
          const placement = await page.locator('.sky-composer').evaluate((composer) => {
            const field = composer.querySelector('.sky-composer-shell')!.getBoundingClientRect()
            const clip = composer.querySelector('.sky-chat-file')!.getBoundingClientRect()
            const input = composer.querySelector('[role="textbox"]')!.getBoundingClientRect()
            const remove = composer.querySelector('.sky-chat-file button')!.getBoundingClientRect()
            return {
              insideField: clip.left >= field.left && clip.right <= field.right && clip.top >= field.top,
              aboveInput: clip.bottom <= input.top,
              removeVisible: remove.left >= clip.left && remove.right <= clip.right,
            }
          })
          assert({
            given: `a pending file in a ${width}px window`,
            should: 'sit inside the same input surface above the message with its remove button visible',
            actual: placement,
            expected: { insideField: true, aboveInput: true, removeVisible: true },
          })
          await maybeScreenshot(page.locator('.sky-composer-zone'), `sky-chat-files-composer-${width}.png`)
        }
      },
    )
  },
)

test(
  {
    name: 'chat displays generated images before the reply, downloads them, and retains uploaded edit references',
    timeout: 60000,
  },
  async (t) => {
    let fixture: ReturnType<typeof imageChatHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Test notebook\n',
        tempPrefix: 'chat-images-browser-',
        day: true,
        chat: (root) => {
          fixture = imageChatHost(root)
          return fixture.host
        },
      },
      async ({ page, origin, errors }) => {
        let releasePreview = () => {}
        const previewReady = new Promise<void>((resolve) => {
          releasePreview = resolve
        })
        await page.route('**/chat/files/**?preview=1', async (route) => {
          await previewReady
          await route.continue()
        })
        await page.goto(`${origin}/thread/images`)
        const composer = page.getByRole('textbox', { name: 'Message sky…', exact: true })
        const send = page.getByRole('button', { name: 'Send', exact: true })
        await composer.waitFor()
        await page.waitForFunction(
          () => !(document.querySelector('button[aria-label="Send"]') as HTMLButtonElement)?.disabled,
        )
        await composer.fill('Create a lighthouse illustration.')
        await send.click()
        const images = page.locator('.sky-chat-image img')
        await images.first().waitFor({ state: 'attached' })
        await page.locator('.sky-chat-image-preview').first().waitFor()
        assert({
          given: 'the image tool has completed while the final reply is still pending',
          should: 'show the image immediately',
          actual: [await images.count(), await page.getByText('Here is image 1.', { exact: true }).count()],
          expected: [1, 0],
        })
        fixture!.releaseFirst()
        await page.getByText('Here is image 1.', { exact: true }).waitFor()
        releasePreview()
        await page.waitForFunction(() =>
          [...document.querySelectorAll('.sky-chat-image img')].every(
            (image) => (image as HTMLImageElement).naturalWidth > 0,
          ),
        )
        assert({
          given: 'the final reply also carries the retained image link',
          should: 'display one decoded image without duplicate Markdown previews',
          actual: await page.locator('.sky-turn:not(.sky-turn-user) img').count(),
          expected: 1,
        })
        await page.waitForFunction(() => {
          const scroll = document.querySelector('.sky-scroll')!
          return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 5
        })
        const popup = page.waitForEvent('popup')
        await page.getByRole('link', { name: 'Open lighthouse-1.png at full size', exact: true }).click()
        const full = await popup
        await full.waitForLoadState()
        assert({
          given: 'the preview is clicked',
          should: 'open the original image at full size',
          actual: await full.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth),
          expected: 1,
        })
        await full.close()
        const download = page.waitForEvent('download')
        await page.getByRole('link', { name: 'Download lighthouse-1.png', exact: true }).click()
        assert({
          given: 'Download is clicked',
          should: 'download the retained image file',
          actual: (await download).suggestedFilename(),
          expected: 'lighthouse-1.png',
        })
        await page.reload()
        await page.getByText('Here is image 1.', { exact: true }).waitFor()
        assert({
          given: 'the browser reloads',
          should: 'restore the same inline image',
          actual: await images.count(),
          expected: 1,
        })
        const transfer = await page.evaluateHandle(async () => {
          const data = new DataTransfer()
          const preview = document.querySelector('.sky-chat-image img') as HTMLImageElement
          const bytes = await (await fetch(preview.src)).arrayBuffer()
          data.items.add(new File([bytes], 'family-photo.png', { type: 'image/png' }))
          return data
        })
        await page.locator('.sky-chat-drop-target').dispatchEvent('drop', { dataTransfer: transfer })
        await page.getByRole('button', { name: 'Remove family-photo.png', exact: true }).waitFor()
        await composer.fill('Change the background while keeping the people the same.')
        let releaseUpload = () => {}
        const uploadReady = new Promise<void>((resolve) => {
          releaseUpload = resolve
        })
        await page.route(`${origin}/chat/images/messages`, async (route) => {
          await uploadReady
          await route.continue()
        })
        await send.click()
        const thumbnail = page.locator('.sky-turn-user .sky-chat-file-thumbnail')
        await page.waitForFunction(
          () =>
            (document.querySelector('.sky-turn-user .sky-chat-file-thumbnail') as HTMLImageElement)?.naturalWidth > 0,
        )
        assert({
          given: 'the photo and prompt are sent while the upload is still in flight',
          should: 'keep a decoded local thumbnail inside the same bubble as the prompt',
          actual: [
            (await thumbnail.getAttribute('src'))?.startsWith('blob:'),
            await page.locator('.sky-turn-user').last().locator('.sky-bubble').count(),
            await page.locator('.sky-turn-user').last().locator('.sky-bubble .sky-chat-file-thumbnail').count(),
            await page.locator('.sky-turn-user').last().locator('.sky-bubble-text').innerText(),
          ],
          expected: [true, 1, 1, 'Change the background while keeping the people the same.'],
        })
        releaseUpload()
        await page.getByText('Here is image 2.', { exact: true }).waitFor()
        await page.waitForFunction(() => {
          const image = document.querySelector('.sky-turn-user .sky-chat-file-thumbnail') as HTMLImageElement
          return image?.naturalWidth > 0 && image.src.endsWith('?preview=1')
        })
        assert({
          given: 'a photo is dropped with an editing prompt',
          should: 'give the model native image input and retained edit paths, and display its new image',
          actual: {
            images: await images.count(),
            native: fixture!.calls[1]!.messages.some(
              (message) =>
                Array.isArray(message.content) &&
                message.content.some(
                  (part) =>
                    part.type === 'file' && String((part as { mediaType?: string }).mediaType).startsWith('image/'),
                ),
            ),
            input: fixture!.calls[1]!.files.includes('family-photo.png'),
            previous: fixture!.calls[1]!.files.includes('lighthouse-1.png'),
          },
          expected: { images: 2, native: true, input: true, previous: true },
        })
        const messages = fixture!.calls[1]!.messages.filter((message) => message.role === 'user')
        assert({
          given: 'the chat JSON contains the uploaded photo and text',
          should: 'send both within one user message, with a durable thumbnail after the server accepts it',
          actual: [
            messages.length,
            JSON.stringify(messages.at(-1)).includes('Change the background while keeping the people the same.'),
            JSON.stringify(messages.at(-1)).includes('"type":"file"') &&
              JSON.stringify(messages.at(-1)).includes('"mediaType":"image/'),
            await thumbnail.count(),
          ],
          expected: [2, true, true, 1],
        })
        await page.reload()
        await page.getByText('Here is image 2.', { exact: true }).waitFor()
        await page.waitForFunction(
          () =>
            (document.querySelector('.sky-turn-user .sky-chat-file-thumbnail') as HTMLImageElement)?.naturalWidth > 0,
        )
        await maybeScreenshot(page, 'sky-chat-images-desktop.png')
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForFunction(() => document.querySelector('.sky-side')!.getBoundingClientRect().right <= 0)
        await maybeScreenshot(page, 'sky-chat-images-mobile.png')
        assert({
          given: 'the generated image cards are viewed on a phone',
          should: 'fit without horizontal overflow or browser errors',
          actual: {
            overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            errors,
          },
          expected: { overflow: false, errors: [] },
        })
      },
    )
  },
)

test(
  { name: 'unsent text and five attachment bytes survive refresh, navigation and a rejected upload', timeout: 60000 },
  async (t) => {
    let fixture: ReturnType<typeof fileChatHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock draft notebook\n',
        tempPrefix: 'sky-chat-drafts-',
        day: true,
        chat: (root) => {
          fixture = fileChatHost(root)
          return fixture.host
        },
      },
      async ({ page, origin, errors }) => {
        await page.goto(`${origin}/thread/draft-a`)
        const composer = page.locator('.sky-composer')
        const input = composer.getByRole('textbox', { name: 'Message sky…', exact: true })
        const send = composer.getByRole('button', { name: 'Send', exact: true })
        const prompt = '  Review these together.\n\nKeep my exact line breaks — and this unfinished thought…  '
        await writeInComposer(input, prompt)
        await page.reload()
        await input.waitFor()
        assert({
          given: 'text typed before the first message',
          should: 'restore the exact draft on an immediate refresh with the cursor at its end',
          actual: { text: await composerText(input), atEnd: await caretAtComposerEnd(input) },
          expected: { text: prompt, atEnd: true },
        })
        await placeCaret(page, '.sky-composer-text .end-block', 2)
        await input.press('x')
        assert({
          given: 'an edit in the middle of the restored draft',
          should: 'keep the cursor at the edit instead of moving it back to the end',
          actual: (await caretOffset(page)).offset,
          expected: 3,
        })
        await input.press('Backspace')

        const files = [
          { name: 'Atlas.md', mimeType: 'text/markdown', buffer: Buffer.from('# Atlas\nOriginal mock terms.') },
          {
            name: 'Schedule.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(agreementPdf('Synthetic schedule.')),
          },
          {
            name: 'Definitions.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('Widget means the synthetic service.'),
          },
          {
            name: 'Notes.md',
            mimeType: 'text/markdown',
            buffer: Buffer.from('# Notes\nFollow up on the mock schedule.'),
          },
          {
            name: 'Diagram.png',
            mimeType: 'image/png',
            buffer: Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4VQAAAAASUVORK5CYII=',
              'base64',
            ),
          },
        ]
        const dropped = await page.evaluateHandle(
          (files) => {
            const transfer = new DataTransfer()
            for (const file of files)
              transfer.items.add(
                new File([Uint8Array.from(atob(file.bytes), (char) => char.charCodeAt(0))], file.name, {
                  type: file.type,
                }),
              )
            return transfer
          },
          files.map((file) => ({ name: file.name, type: file.mimeType, bytes: file.buffer.toString('base64') })),
        )
        await page.locator('.sky-chat-drop-target').dispatchEvent('drop', { dataTransfer: dropped })
        await composer.getByText('5 files attached', { exact: true }).waitFor()
        await composer.locator('.sky-chat-draft-status').waitFor({ state: 'detached' })
        await page.reload()
        await composer.getByText('5 files attached', { exact: true }).waitFor()
        await page.waitForFunction(
          () => (document.querySelector('.sky-composer img') as HTMLImageElement)?.naturalWidth > 0,
        )
        assert({
          given: 'five dropped files and an unsent prompt after refresh',
          should: 'restore the text, filenames, count, PDF icon and image preview without invoking Sky',
          actual: {
            text: await composerText(input),
            names: await composer.locator('.sky-chat-file-name').allTextContents(),
            pdfs: await composer.locator('svg[data-kind="pdf"]').count(),
            calls: fixture!.calls.length,
            atEnd: await caretAtComposerEnd(input),
          },
          expected: {
            text: prompt,
            names: files.map((file) => file.name),
            pdfs: 1,
            calls: 0,
            atEnd: true,
          },
        })

        await page.getByRole('button', { name: 'Chat', exact: true }).click()
        const otherUrl = page.url()
        await input.fill('A separate unfinished conversation.')
        assert({
          given: 'a new chat',
          should: 'keep the previous attachment draft out of this chat',
          actual: await composer.locator('.sky-chat-file').count(),
          expected: 0,
        })
        await page.goBack()
        await composer.getByText('5 files attached', { exact: true }).waitFor()
        assert({
          given: 'back navigation to the original chat ID',
          should: 'restore its own unsent text',
          actual: await composerText(input),
          expected: prompt,
        })

        let upload: { name: string; type: string; bytes: string }[] = []
        await page.route(
          '**/chat/draft-a/messages',
          async (route) => {
            const request = route.request()
            const form = await new Response(new Uint8Array(request.postDataBuffer()!), {
              headers: { 'content-type': request.headers()['content-type']! },
            }).formData()
            upload = await Promise.all(
              (form.getAll('files') as File[]).map(async (file) => ({
                name: file.name,
                type: file.type.split(';')[0]!,
                bytes: Buffer.from(await file.arrayBuffer()).toString('base64'),
              })),
            )
            await route.fulfill({ status: 400, json: { message: 'Mock upload refused.' } })
          },
          { times: 1 },
        )
        await send.click()
        await composer.getByRole('alert').filter({ hasText: 'Mock upload refused.' }).waitFor()
        assert({
          given: 'files restored from the draft are submitted',
          should: 'upload every original byte and MIME type in the original order',
          actual: upload,
          expected: files.map((file) => ({
            name: file.name,
            type: file.mimeType,
            bytes: file.buffer.toString('base64'),
          })),
        })
        await page.reload()
        await composer.getByText('5 files attached', { exact: true }).waitFor()
        assert({
          given: 'a rejected upload followed by refresh',
          should: 'keep the unsent message',
          actual: await composerText(input),
          expected: prompt,
        })

        await composer.getByRole('button', { name: 'Remove Atlas.md', exact: true }).click()
        await composer.locator('input[type="file"]').setInputFiles({
          name: 'Atlas.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('# Atlas\nReplacement mock terms.'),
        })
        await input.fill('Review the replacement terms.')
        await composer.locator('.sky-chat-draft-status').waitFor({ state: 'detached' })
        await page.reload()
        await composer.getByText('5 files attached', { exact: true }).waitFor()
        await send.click()
        await page.getByText(FILE_CHAT_REPLY, { exact: true }).waitFor()
        assert({
          given: 'a same-name replacement was saved, reloaded and accepted',
          should: 'submit its new contents and clear only the accepted draft',
          actual: {
            replacement: JSON.stringify(fixture!.calls[0]).includes('Replacement mock terms.'),
            stale: JSON.stringify(fixture!.calls[0]).includes('Original mock terms.'),
            text: await composerText(input),
            pending: await composer.locator('.sky-chat-file').count(),
          },
          expected: { replacement: true, stale: false, text: '', pending: 0 },
        })
        await page.reload()
        await page.getByText(FILE_CHAT_REPLY, { exact: true }).waitFor()
        assert({
          given: 'refresh after acceptance',
          should: 'leave the composer empty',
          actual: { text: await composerText(input), files: await composer.locator('.sky-chat-file').count() },
          expected: { text: '', files: 0 },
        })
        await page.goto(otherUrl)
        await input.waitFor()
        assert({
          given: 'the other chat is reopened',
          should: 'still hold its own draft',
          actual: await composerText(input),
          expected: 'A separate unfinished conversation.',
        })
        await input.fill('')
        await page.reload()
        await input.waitFor()
        assert({
          given: 'the user erased the whole draft',
          should: 'keep it erased after refresh',
          actual: { text: await composerText(input), errors: errors.filter((error) => !error.includes('400')) },
          expected: { text: '', errors: [] },
        })
      },
    )
  },
)

test(
  { name: 'attachment draft storage failures keep the input usable and can be retried', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock notebook\n',
        tempPrefix: 'sky-draft-storage-',
        day: true,
        chat: (root) => fileChatHost(root).host,
      },
      async ({ page, origin, errors }) => {
        await page.goto(`${origin}/thread/storage-retry`)
        const composer = page.locator('.sky-composer')
        const input = composer.getByRole('textbox', { name: 'Message sky…', exact: true })
        await input.fill('An unfinished message.')
        await page.evaluate(() => {
          const original = IDBObjectStore.prototype.put
          IDBObjectStore.prototype.put = function (...args) {
            IDBObjectStore.prototype.put = original
            if (this.name === 'files') throw new DOMException('Mock storage is full', 'QuotaExceededError')
            return original.apply(this, args)
          }
        })
        await composer
          .locator('input[type="file"]')
          .setInputFiles({ name: 'Notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep these mock notes.') })
        await composer.getByRole('alert').filter({ hasText: 'attachments could not be saved' }).waitFor()
        assert({
          given: 'the browser refuses an attachment write',
          should: 'retain the text and attachment while making the failure visible',
          actual: { text: await composerText(input), files: await composer.locator('.sky-chat-file').count() },
          expected: { text: 'An unfinished message.', files: 1 },
        })
        await composer.getByRole('button', { name: 'Retry', exact: true }).click()
        await composer.getByRole('alert').waitFor({ state: 'detached' })
        await composer.locator('.sky-chat-draft-status').waitFor({ state: 'detached' })
        await page.reload()
        await composer.getByText('Notes.txt', { exact: true }).waitFor()
        await input.fill('')
        await page.reload()
        await composer.getByText('Notes.txt', { exact: true }).waitFor()
        assert({
          given: 'retry succeeded and the text was erased',
          should: 'restore an attachment-only draft',
          actual: await composerText(input),
          expected: '',
        })
        await page.addInitScript(() => {
          const original = IDBObjectStore.prototype.get
          IDBObjectStore.prototype.get = function (...args) {
            IDBObjectStore.prototype.get = original
            if (this.name === 'files') throw new DOMException('Mock attachment read failed', 'UnknownError')
            return original.apply(this, args)
          }
        })
        await page.reload()
        await composer.getByRole('alert').filter({ hasText: 'could not be restored' }).waitFor()
        assert({
          given: 'restoring the saved attachment temporarily fails',
          should: 'prevent Send from silently omitting it',
          actual: await composer.getByRole('button', { name: 'Send', exact: true }).isDisabled(),
          expected: true,
        })
        await composer.getByRole('button', { name: 'Retry', exact: true }).click()
        await composer.getByText('Notes.txt', { exact: true }).waitFor()
        await composer.getByRole('alert').waitFor({ state: 'detached' })
        await composer.getByRole('button', { name: 'Remove Notes.txt', exact: true }).click()
        await page.reload()
        await input.waitFor()
        assert({
          given: 'the last file was removed immediately before refresh',
          should: 'keep the draft empty',
          actual: { files: await composer.locator('.sky-chat-file').count(), errors },
          expected: { files: 0, errors: [] },
        })
      },
    )
  },
)

test(
  {
    name: 'dropped photos keep editable markup across refreshes, upload failures and sending on mobile',
    timeout: 60000,
  },
  async (t) => {
    let fixture: ReturnType<typeof fileChatHost>
    const photo = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#dad1c0' } })
      .composite([
        {
          input: Buffer.from(
            '<svg width="320" height="240"><rect width="320" height="120" fill="#e6dfd2"/><rect y="120" width="320" height="120" fill="#b9a28a"/><path d="M130 95h60l-8 65H138Z" fill="#6c8392"/></svg>',
          ),
        },
      ])
      .png()
      .toBuffer()
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Test notebook\n',
        tempPrefix: 'chat-markup-browser-',
        day: true,
        chat: (root) => {
          fixture = fileChatHost(root)
          return fixture.host
        },
      },
      async ({ page, origin, errors }) => {
        await page.goto(`${origin}/thread/markup`)
        const composer = page.getByRole('textbox', { name: 'Message sky…', exact: true })
        await composer.waitFor()
        await composer.fill('Update this room.')
        const transfer = await page.evaluateHandle(
          (bytes) => {
            const data = new DataTransfer()
            data.items.add(new File([new Uint8Array(bytes)], 'Atlas-room.png', { type: 'image/png' }))
            return data
          },
          [...photo],
        )
        await page.locator('.sky-chat-drop-target').dispatchEvent('drop', { dataTransfer: transfer })
        await page.getByRole('button', { name: 'Mark up Atlas-room.png', exact: true }).click()
        const canvas = page.getByRole('img', { name: 'Photo annotation canvas.', exact: false })
        await canvas.waitFor()
        const box = (await canvas.boundingBox())!
        await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.3)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.75, { steps: 10 })
        await page.mouse.up()
        await page
          .getByRole('textbox', { name: 'Instruction for mark 1', exact: true })
          .fill('Make the vase cobalt blue.')
        await page
          .getByRole('textbox', { name: 'Overall instructions', exact: true })
          .fill('Keep the light and table unchanged.')
        await maybeScreenshot(page, 'sky-photo-markup-desktop.png', { fullPage: true })
        assert({
          given: 'a photo dropped into the composer and marked without sending',
          should: 'open the titled editor and keep the original prompt unsent',
          actual: [await page.title(), fixture!.calls.length],
          expected: ['sky · Mark up Atlas-room.png', 0],
        })
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.waitForFunction(() => !document.querySelector('.sky-chat-draft-status'))
        await page.reload()
        await page.getByRole('button', { name: 'Edit markup for Atlas-room.png', exact: true }).click()
        await canvas.waitFor()
        assert({
          given: 'a refresh before Send',
          should: 'restore editable geometry and each instruction with the same photo',
          actual: [
            await page.getByRole('textbox', { name: 'Instruction for mark 1' }).inputValue(),
            await page.getByRole('textbox', { name: 'Overall instructions' }).inputValue(),
            await canvas.locator('path').count(),
          ],
          expected: ['Make the vase cobalt blue.', 'Keep the light and table unchanged.', 1],
        })
        await page.getByRole('button', { name: '↗ Arrow', exact: true }).click()
        await page.getByRole('button', { name: 'Add mark', exact: true }).click()
        await page.getByRole('textbox', { name: 'Instruction for mark 2', exact: true }).waitFor()
        await page.getByRole('button', { name: 'Undo', exact: true }).click()
        assert({
          given: 'an extra arrow is undone',
          should: 'keep the earlier mark and instruction',
          actual: [
            await page.getByRole('textbox', { name: 'Instruction for mark 2', exact: true }).count(),
            await page.getByRole('textbox', { name: 'Instruction for mark 1' }).inputValue(),
          ],
          expected: [0, 'Make the vase cobalt blue.'],
        })
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        const baseTitle = await page.title()
        await page.route(
          '**/chat/markup/messages',
          (route) =>
            route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({ message: 'Atlas-room.png: test upload failed. Try again.' }),
            }),
          { times: 1 },
        )
        await page.getByRole('button', { name: 'Send', exact: true }).click()
        await page.getByText('Atlas-room.png: test upload failed. Try again.', { exact: true }).waitFor()
        assert({
          given: 'the service rejects an upload',
          should: 'preserve the draft text, photo and mark for retry',
          actual: [
            (await composer.innerText()).trim(),
            await page.getByRole('button', { name: 'Edit markup for Atlas-room.png', exact: true }).count(),
            fixture!.calls.length,
          ],
          expected: ['Update this room.', 1, 0],
        })
        await page.setViewportSize({ width: 390, height: 844 })
        const closeNavigation = page.getByRole('button', { name: 'Close', exact: true })
        if (await closeNavigation.isVisible()) await closeNavigation.click()
        await maybeScreenshot(page, 'sky-photo-markup-composer.png', { fullPage: true })
        await page.getByRole('button', { name: 'Edit markup for Atlas-room.png', exact: true }).click()
        await page.getByRole('textbox', { name: 'Instruction for mark 1' }).waitFor()
        await canvas.waitFor()
        await page.getByRole('button', { name: '〰 Draw', exact: true }).click()
        const phoneCanvas = (await canvas.boundingBox())!
        await page.mouse.move(phoneCanvas.x + phoneCanvas.width * 0.1, phoneCanvas.y + phoneCanvas.height * 0.2)
        await page.mouse.down()
        await page.mouse.move(phoneCanvas.x + phoneCanvas.width * 0.25, phoneCanvas.y + phoneCanvas.height * 0.4, {
          steps: 8,
        })
        await page.mouse.up()
        await page.getByRole('textbox', { name: 'Instruction for mark 2', exact: true }).waitFor()
        await page.getByRole('button', { name: 'Undo', exact: true }).click()
        await maybeScreenshot(page, 'sky-photo-markup-mobile.png', { fullPage: true })
        assert({
          given: 'the same draft on a phone',
          should: 'fit the editor without horizontal overflow',
          actual: await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          expected: true,
        })
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        assert({
          given: 'the markup dialog closes',
          should: 'restore the chat page title',
          actual: await page.title(),
          expected: baseTitle,
        })
        await page.getByRole('button', { name: 'Send', exact: true }).click()
        await page.getByText(FILE_CHAT_REPLY, { exact: true }).waitFor()
        const turn = fixture!.sessions.get('markup')!.turns[0]!
        assert({
          given: 'ordinary Send succeeds',
          should: 'submit the photo, numbered instruction and separate overlay once, then clear the accepted draft',
          actual: [
            fixture!.calls.length,
            splitChatFiles(turn.content).files[0]?.markup?.count,
            turn.content.includes('Make the vase cobalt blue.'),
            JSON.stringify(fixture!.calls[0]).includes('markup='),
            (await composer.innerText()).trim(),
            await page.locator('.sky-composer-shell .sky-chat-file').count(),
            errors.filter(
              (error) =>
                error !== 'console: Failed to load resource: the server responded with a status of 400 (Bad Request)',
            ),
          ],
          expected: [1, 1, true, true, '', 0, []],
        })
        await page.reload()
        await page.getByText(FILE_CHAT_REPLY, { exact: true }).waitFor()
        assert({
          given: 'the sent conversation is reloaded',
          should: 'keep the sent mark badge without reviving the draft',
          actual: [
            await page.locator('.sky-turn-user .sky-chat-markup-count').innerText(),
            await page.locator('.sky-composer-shell .sky-chat-file').count(),
          ],
          expected: [' · 1 mark', 0],
        })
        const picker = page.locator('.sky-composer-shell input[type="file"]')
        await picker.setInputFiles([
          { name: 'Atlas-room.png', mimeType: 'image/png', buffer: photo },
          { name: 'Atlas-room.png', mimeType: 'image/png', buffer: photo },
        ])
        await page.getByRole('button', { name: 'Mark up Atlas-room.png', exact: true }).last().click()
        await canvas.waitFor()
        await page.getByRole('button', { name: 'Add mark', exact: true }).click()
        await page
          .getByRole('textbox', { name: 'Instruction for mark 1', exact: true })
          .fill('Only edit the second copy.')
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.getByRole('button', { name: 'Remove Atlas-room.png', exact: true }).first().click()
        await page.waitForFunction(() => !document.querySelector('.sky-chat-draft-status'))
        await page.reload()
        await page.getByRole('button', { name: 'Edit markup for Atlas-room.png', exact: true }).click()
        assert({
          given: 'two identically named photos, with only the second annotated and the first removed',
          should: 'restore marks on the remaining photo rather than associate them by filename or old index',
          actual: await page.getByRole('textbox', { name: 'Instruction for mark 1', exact: true }).inputValue(),
          expected: 'Only edit the second copy.',
        })
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.getByRole('button', { name: 'Remove Atlas-room.png', exact: true }).click()
      },
    )
  },
)
