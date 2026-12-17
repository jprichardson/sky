import { spyOn } from 'bun:test'
import { Buffer } from 'node:buffer'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import sharp from 'sharp'
import { slackConnection } from '#commands/all/slack/lib/agentSlack.ts'
import ChatEngine from '#shared/models/Chat/ChatEngine/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { readFile as readChatFile } from './fileTools.ts'
import { ImageReader, type ImageReading } from './imageReader.ts'
import { createChatFileTools } from './localFileTools.ts'

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
}
const first = { path: 'Atlas.png' }
const second = { path: 'Update.png' }
const call = { toolCallId: 'read', messages: [], context: {} }
const opening = [
  { sender: 'Jane Doe', time: '1 min ago', text: 'Ship Atlas on Tuesday.' },
  { sender: 'Jane Doe', time: null, text: 'Keep the draft.' },
]
const latest = [
  { ...opening[0]!, time: '3 min ago', text: 'Ship Atlas\non Tuesday.' },
  opening[1]!,
  { sender: 'Jane Doe', time: null, text: 'Also send 12 copies.' },
]

const screenshot = (messages: ImageReading['messages']) =>
  sharp(
    Buffer.from(`<svg width="500" height="120" xmlns="http://www.w3.org/2000/svg">
    <rect width="500" height="120" fill="white"/>
    ${messages.map((line, i) => `<text x="10" y="${(i + 1) * 32}">${line.sender} ${line.time ?? ''} ${line.text}</text>`).join('')}
    </svg>`),
  )
    .png()
    .toBuffer()

async function fixture(work: (data: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-read-image-'))
  try {
    await work(await setup(root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function setup(root: string) {
  const a = await screenshot(opening)
  const b = await screenshot(latest)
  await writeFile(path.join(root, first.path), a)
  await writeFile(path.join(root, second.path), b)
  const files = {
    cwd: root,
    today: new PlainDate('2026-01-27'),
    attachmentsRoot: path.join(root, 'attachments'),
    onAttachments: () => {},
  }
  const control = { fail: false, save: true }
  const vision = new MockLanguageModelV4({
    modelId: 'mock-vision',
    doGenerate: async ({ prompt }) => {
      if (control.fail) throw new Error('Vision unavailable')
      const user = prompt.find((item) => item.role === 'user')
      const file = user?.content.find((item) => item.type === 'file')
      if (!file || file.data.type !== 'data') throw new Error('Missing pixels')
      const data =
        typeof file.data.data === 'string' ? Buffer.from(file.data.data, 'base64') : Buffer.from(file.data.data)
      const reading: ImageReading = {
        description: 'A chat window.',
        text: '',
        messages: data.equals(a) ? opening : latest,
        uncertainties: ['Header cropped.'],
        answer: JSON.stringify(prompt).includes('Which day?') ? 'Tuesday' : null,
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(reading) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      }
    },
  })
  const stateDir = path.join(root, 'state')
  const newReader = () =>
    new ImageReader({ stateDir, canPersist: () => control.save, model: () => ({ model: vision }) })
  const tools = createChatFileTools(files, newReader())
  return { root, files, tools, newReader, vision, control, cache: path.join(stateDir, 'ai', 'image-reads') }
}

test('read_image joins a conversation while retaining evidence from each screenshot', () =>
  fixture(async ({ tools, vision }) => {
    const input = { images: [first, second] }
    const output = await tools.read_image.execute(input, call)
    if (!('dialogue' in output)) throw new Error('Missing dialogue')
    const model = await tools.read_image.toModelOutput!({ ...call, input, output })
    assert({
      given: 'a forwarded chat with overlapping messages, different relative timestamps and a new instruction',
      should:
        'keep both source labels, exact wording and uncertainty in plain JSON, without sending file paths to vision',
      actual: [
        output.success,
        output.dialogue,
        model.type,
        JSON.stringify(model).includes('Header cropped.'),
        vision.doGenerateCalls.some((request) => JSON.stringify(request.prompt).includes(first.path)),
      ],
      expected: [
        true,
        [
          {
            sender: 'Jane Doe',
            text: opening[0]!.text,
            sources: [
              { image: 1, time: '1 min ago' },
              { image: 2, time: '3 min ago', text: 'Ship Atlas\non Tuesday.' },
            ],
          },
          {
            sender: 'Jane Doe',
            text: opening[1]!.text,
            sources: [
              { image: 1, time: null },
              { image: 2, time: null },
            ],
          },
          { sender: 'Jane Doe', text: 'Also send 12 copies.', sources: [{ image: 2, time: null }] },
        ],
        'json',
        true,
        false,
      ],
    })
  }))

test('image readings use the content across aliases and sessions, isolating questions and temporary chats', () =>
  fixture(async ({ root, newReader, cache, control, vision }) => {
    const image = async (file: string) => ({
      kind: 'image' as const,
      mediaType: 'image/png',
      data: await readFile(path.join(root, file)),
    })
    await copyFile(path.join(root, first.path), path.join(root, 'Copy.png'))
    const reader = newReader()
    const a = await image(first.path)
    await Promise.all([reader.read(a), reader.read(await image('Copy.png'))])
    const reused = await newReader().read(a)
    const once = vision.doGenerateCalls.length
    const answer = await reader.read(a, undefined, 'Which day?')
    const generic = await newReader().read(a)
    const entries = await readdir(cache)
    const disk = await readFile(path.join(cache, entries[0]!), 'utf8')
    await writeFile(path.join(cache, entries[0]!), '{')
    await newReader().read(a)
    await copyFile(path.join(root, second.path), path.join(root, first.path))
    control.save = false
    const changed = await reader.read(await image(first.path))
    assert({
      given: 'concurrent copies, a new chat, a focused question, a corrupt cache and different bytes at the same path',
      should: 'share only validated general readings, retry corruption and keep temporary data off disk',
      actual: [
        once,
        reused.messages,
        answer.answer,
        generic.answer,
        disk.includes('Which day?'),
        disk.includes(root),
        vision.doGenerateCalls.length,
        changed.messages,
        (await readdir(cache)).length,
      ],
      expected: [1, opening, 'Tuesday', null, false, false, 4, latest, 1],
    })
  }))

test('image reads share the active model and isolate cached results across effort changes', () =>
  fixture(async ({ files, vision }) => {
    let effort = 'low'
    const reader = new ImageReader({ model: () => ({ model: vision, providerOptions: { mock: { effort } } }) })
    const tools = createChatFileTools(files, reader)
    await tools.read_image.execute({ images: [first] }, call)
    await readChatFile(first, files, { reader })
    effort = 'high'
    await readChatFile(first, files, { reader })
    await tools.read_image.execute({ images: [first] }, call)
    assert({
      given: 'the same file opened by both tools before and after an effort change',
      should: 'read the image once for each effective configuration',
      actual: vision.doGenerateCalls.map((request) => request.providerOptions?.mock?.effort),
      expected: ['low', 'high'],
    })
  }))

test('read_image keeps successful files and supports direct visual fallback and cancellation', () =>
  fixture(async ({ root, tools, control, vision }) => {
    await writeFile(path.join(root, 'notes.md'), 'Not an image.')
    const read = tools.read_image
    const partial = await read.execute({ images: [first, { path: 'missing.png' }, { path: 'notes.md' }] }, call)
    if (!('dialogue' in partial)) throw new Error('Missing partial result')
    control.fail = true
    const failed = await read.execute({ images: [second] }, call)
    const input = { images: [first, second], originals: true }
    const original = await read.execute(input, call)
    if (!('images' in original)) throw new Error('Missing original receipt')
    const model = await read.toModelOutput!({ ...call, input, output: original })
    control.fail = false
    const retried = await read.execute({ images: [second] }, call)
    const aborted = await Promise.resolve(read.execute(input, { ...call, abortSignal: AbortSignal.abort() })).then(
      () => false,
      () => true,
    )
    assert({
      given: 'a mixed batch and a failed vision request',
      should: 'identify failed inputs, keep the good dialogue, show original pixels on demand and retry only failures',
      actual: [
        partial.success,
        partial.dialogue.length,
        JSON.stringify(partial).includes('missing.png'),
        JSON.stringify(partial).includes('notes.md'),
        JSON.stringify(failed).includes('originals=true'),
        JSON.stringify(original).includes('iVBOR'),
        model.type === 'content' && model.value.filter((part) => part.type === 'file').length,
        'success' in retried && retried.success,
        vision.doGenerateCalls.length,
        aborted,
      ],
      expected: [false, 2, true, true, true, false, 2, true, 3, true],
    })
  }))

test('a chat keeps the text after intervening steps, including a third identical read', () =>
  fixture(async ({ tools, vision }) => {
    const sequence = [
      ['read_file', first],
      ['read_file', second],
      ['read_file', first],
      ['read_file', first],
      ['read_image', { images: [first, second] }],
      ['read_image', { images: [first, second], originals: true }],
    ] as const
    let step = 0
    const model = new MockLanguageModelV4({
      doStream: async () => {
        const next = sequence[step++]
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              ...(next
                ? [
                    {
                      type: 'tool-call' as const,
                      toolCallId: `read-${step}`,
                      toolName: next[0],
                      input: JSON.stringify(next[1]),
                    },
                  ]
                : [
                    { type: 'text-start' as const, id: 't' },
                    { type: 'text-delta' as const, id: 't', delta: 'Done.' },
                    { type: 'text-end' as const, id: 't' },
                  ]),
              {
                type: 'finish' as const,
                finishReason: { unified: next ? ('tool-calls' as const) : ('stop' as const), raw: undefined },
                usage,
              },
            ],
          }),
        }
      },
    })
    const engine = new ChatEngine({ model: { model }, approvalHandler: async () => ({ approved: false, reason: '' }) })
    engine.appendUserMessage('Compare the screenshots.')
    const result = await engine.runTurn({ tools, toolApproval: {}, instructions: [] })
    const beforeOriginals = JSON.stringify(model.doStreamCalls[5]?.prompt)
    const last = JSON.stringify(model.doStreamCalls[6]?.prompt)
    assert({
      given: 'automatic image reads through read_file, a repeated lookup and an explicit visual check through the SDK',
      should: 'retain both transcripts and make only two vision calls, supplying pixels only for the requested check',
      actual: [
        result.text,
        result.toolRecords.map((r) => r.outcome),
        vision.doGenerateCalls.length,
        beforeOriginals.includes('Ship Atlas on Tuesday.'),
        beforeOriginals.includes('Also send 12 copies.'),
        beforeOriginals.includes('image/png') && !beforeOriginals.includes('iVBOR'),
        last.includes('Error: refused'),
        (last.match(/"type":"file"/g) ?? []).length,
      ],
      expected: ['Done.', sequence.map(() => 'ok'), 2, true, true, true, false, 2],
    })
  }))

test('read_image downloads, saves, transcribes, and exposes originals for Slack images with per-image failure isolation', () =>
  fixture(async ({ root, tools, vision }) => {
    const a = await readFile(path.join(root, first.path))
    const workspace = 'https://atlas.slack.com'
    const creds = spyOn(slackConnection, 'credentials').mockResolvedValue({
      workspace,
      token: 'mock-xoxc',
      cookie: 'mock-xoxd',
    })
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.origin === workspace && url.pathname === '/api/files.info') {
        const id = init?.body instanceof URLSearchParams ? init.body.get('file') : null
        if (id === 'F0ATLAS0001') {
          return Response.json({
            ok: true,
            file: {
              id,
              name: 'chart-one.png',
              title: 'Daily Chart',
              mimetype: 'image/png',
              size: a.byteLength,
              url_private: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0001/chart-one.png',
              permalink: `${workspace}/files/U0JANE0001/${id}/chart-one.png`,
            },
          })
        }
        return Response.json({ ok: false, error: 'file_not_found' })
      }
      if (url.href === 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0001/chart-one.png') {
        return new Response(new Uint8Array(a), { status: 200, headers: { 'content-type': 'image/png' } })
      }
      throw new Error(`Unexpected fetch: ${url.href}`)
    }) as typeof fetch)

    try {
      const read = tools.read_image
      const transcribed = await read.execute(
        {
          images: [
            { slackFile: 'F0ATLAS0001', workspace },
            { slackFile: 'F0MISSING01', workspace },
          ],
        },
        call,
      )
      if (!('dialogue' in transcribed)) throw new Error('Expected dialogue output')
      const originalInput = {
        images: [{ path: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0001/chart-one.png' }],
        originals: true,
      }
      const original = await read.execute(originalInput, call)
      if (!('images' in original)) throw new Error('Expected images receipt')
      const model = await read.toModelOutput!({ ...call, input: originalInput, output: original })
      const firstResult = transcribed.images[0]
      const savedCopy = firstResult && 'attachmentPath' in firstResult ? firstResult.attachmentPath : undefined

      assert({
        given:
          'a Slack file ID, a missing Slack file in the same batch, and an originals=true read via files.slack.com URL',
        should:
          'transcribe and cache the valid image, isolate the missing one, save a deduplicated local copy, and attach pixels on demand',
        actual: {
          batchSuccess: transcribed.success,
          dialogue: transcribed.dialogue.map((line) => line.text),
          missingReported: JSON.stringify(transcribed.images[1]).includes('could not find'),
          slackMeta: firstResult && 'slack' in firstResult ? firstResult.slack : undefined,
          savedExists: Boolean(savedCopy && (await readFile(savedCopy)).equals(a)),
          originalSuccess: original.success,
          originalHasNoBase64: !JSON.stringify(original).includes('iVBOR'),
          modelContentType: model.type,
          modelHasSlackHeader:
            model.type === 'content' && JSON.stringify(model.value).includes('Slack file: chart-one.png (F0ATLAS0001)'),
          modelFiles: model.type === 'content' ? model.value.filter((part) => part.type === 'file').length : 0,
          visionCalls: vision.doGenerateCalls.length,
        },
        expected: {
          batchSuccess: false,
          dialogue: opening.map((line) => line.text),
          missingReported: true,
          slackMeta: {
            fileId: 'F0ATLAS0001',
            name: 'chart-one.png',
            title: 'Daily Chart',
            link: `${workspace}/files/U0JANE0001/F0ATLAS0001/chart-one.png`,
            workspace,
          },
          savedExists: true,
          originalSuccess: true,
          originalHasNoBase64: true,
          modelContentType: 'content',
          modelHasSlackHeader: true,
          modelFiles: 1,
          visionCalls: 1,
        },
      })
    } finally {
      fetchMock.mockRestore()
      creds.mockRestore()
    }
  }))
