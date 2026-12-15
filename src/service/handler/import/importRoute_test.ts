import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import type { PromptEvent, RunEvent } from '#commands/lib/core/runCommand.ts'
import type { PromptRequest } from '#commands/lib/prompt/Prompter.ts'
import { readAudioHeader } from '#lib/media/readAudioHeader.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { CAF_TEST_HEADER } from '../../../test/audioFixtures.ts'
import { holding, onRelease } from '../../activity.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import type { ImportEvent, ImportJob, ImportRoutesOptions, Listen, RunOutcome } from './mod.ts'
import { createImportRoutes } from './mod.ts'
import {
  readAudio,
  readDocument,
  readImage,
  readIMessageAudio,
  readSrt,
  readTranscript,
  readText,
  readVideo,
  readUnknown,
  sourceOf,
} from './readback.ts'
import { startArgs } from './startArgs.ts'

// The routes over a scripted world: the read-back is real (it is pure), the
// listen, the calendar and the run are scripted.

const VTT = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
Jane Doe: Morning, everyone.

2
00:00:04.500 --> 00:46:30.000
Alex Chen: Shall we start with pricing?
`

const SRT = `1
00:00:01,000 --> 00:00:04,000
Jane Doe: Morning, everyone.

2
00:00:04,500 --> 00:00:09,000
Alex Chen: Morning. Shall we start with pricing?

3
00:00:09,500 --> 00:12:20,000
Jane Doe: Yes. The floor moves to the usage tier.
`

// A Zoom Clip's transcript: one person talking, so no cue names a speaker.
const CLIP = `WEBVTT

0
00:00:00.800 --> 00:00:03.900
Hi everyone, here is this week's Atlas update.

1
00:00:04.600 --> 00:02:10.000
Pricing moved to the usage tier.
`

const FILED = 'time/2026/W05/01-27/actions/meetings/0931_Zoom_Jane-Doe_Atlas-pricing-sync.md'

test('paired video imports retain both files, source identity and accept-all through restart and retry', async () => {
  const w = await world()
  const previousRead = w.options.read
  w.options.read = async (file) =>
    file.name.endsWith('.mp4')
      ? readVideo(90)
      : file.name.endsWith('.txt')
        ? readText(await readFile(file.path, 'utf8'), file.name)
        : previousRead(file)
  w.script.outcome = 'failed'
  const app = new Hono().route('/import', createImportRoutes(w.options))
  const form = new FormData()
  form.append('file', new File(['synthetic recording bytes'], 'Atlas-11111111111111111111111111111111.mp4'))
  form.append(
    'file',
    new File(['Hello Atlas team, this is the complete transcript.'], 'Atlas-11111111111111111111111111111111.txt'),
  )
  const uploaded = await app.request('/import', { method: 'POST', body: form })
  const { job } = (await uploaded.json()) as { job: ImportJob }
  const fields = {
    kind: 'video',
    when: '2031-04-05 09:30',
    recordedAt: '2031-04-05T09:30:45Z',
    acceptAllReviews: true,
  }
  const badFlag = await postJson(app, `/import/${job.id}/start`, { ...fields, acceptAllReviews: 'yes' })
  const started = await postJson(app, `/import/${job.id}/start`, fields)
  await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  const restarted = new Hono().route('/import', createImportRoutes(w.options))
  const { job: restored } = (await (await restarted.request(`/import/${job.id}`)).json()) as { job: ImportJob }
  const args = startArgs(
    { ...restored, source: restored.readback.source },
    restored.fields!,
    (restored.files ?? []).map((file) => path.join(w.dir, job.id, file.name)),
  )
  assert({
    given: 'an MP4/TXT pair followed by a failed run and service restart',
    should: 'infer Loom identity from the filenames and preserve both files and review approval without a URL input',
    actual: {
      status: uploaded.status,
      source: restored.readback.source,
      kinds: restored.readback.kinds,
      files: restored.files?.map((file) => path.extname(file.name)),
      badFlag: badFlag.status,
      started: started.status,
      command: args.command,
      fromText: typeof args.args.fromText,
      videoFile: typeof args.args.videoFile,
      url: args.args.url,
      acceptAll: args.args.acceptAllReviews,
      recordedAt: args.args.recordedAt,
    },
    expected: {
      status: 201,
      source: 'text',
      kinds: ['video'],
      files: ['.txt', '.mp4'],
      badFlag: 400,
      started: 200,
      command: 'video:new',
      fromText: 'string',
      videoFile: 'string',
      url: 'https://www.loom.com/share/11111111111111111111111111111111',
      acceptAll: true,
      recordedAt: fields.recordedAt,
    },
  })
})

test('video transcripts start without a URL, alone or paired with a local recording', async () => {
  for (const paired of [false, true]) {
    const w = await world()
    w.options.read = async (file) =>
      file.name.endsWith('.mp4') ? readVideo(90) : readText(await readFile(file.path, 'utf8'), file.name)
    const app = new Hono().route('/import', createImportRoutes(w.options))
    const form = new FormData()
    form.append('file', new File(['Here is the complete Atlas demonstration.'], 'Atlas.txt'))
    if (paired) form.append('file', new File(['synthetic recording bytes'], 'Atlas.mp4'))
    const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
    const started = await postJson(app, `/import/${job.id}/start`, { kind: 'video', when: '2031-04-05 09:30' })
    await events(
      await app.request(`/import/${job.id}/events`),
      (event) => event.type === 'state' && event.state === 'done',
    )
    const { job: saved } = (await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }
    const command = startArgs(
      { ...saved, source: saved.readback.source },
      saved.fields!,
      (saved.files ?? [saved.file]).map((file) => path.join(w.dir, job.id, file.name)),
    )
    assert({
      given: paired ? 'a TXT transcript and local recording without a provider ID' : 'a standalone TXT transcript',
      should: 'start and run video:new with the available files and no source URL',
      actual: [
        started.status,
        command.command,
        typeof command.args.fromText,
        typeof command.args.videoFile,
        command.args.url,
      ],
      expected: [200, 'video:new', 'string', paired ? 'string' : 'undefined', undefined],
    })
  }
})

test('all journal results survive the event stream and reload, and selected links reach every entry', async () => {
  const w = await world()
  const files = ['time/2031/W11/03-16/journal/Health.md', 'time/2031/W11/03-16/journal/Gratitude.md']
  const linked: string[] = []
  w.options.run = async function* () {
    return { ok: true, file: files[0], files }
  }
  w.options.links = {
    validate: async () => {},
    update: async (file) => {
      linked.push(file)
    },
  }
  const app = new Hono().route('/import', createImportRoutes(w.options))
  const { job } = (await (
    await app.request('/import', { method: 'POST', body: upload('journal.m4a', 'mock recording') })
  ).json()) as { job: ImportJob }
  await postJson(app, `/import/${job.id}/links`, { links: ['Jane Doe'] })
  await postJson(app, `/import/${job.id}/start`, { kind: 'journal', when: '2031-03-16 08:00' })
  const streamed = await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const last = streamed.at(-1)
  const savedAtCompletion = JSON.parse(await readFile(path.join(w.dir, job.id, 'job.json'), 'utf8')) as ImportJob
  const snapshot = (await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }
  await postJson(app, `/import/${job.id}/links`, { links: ['Atlas'] })
  const saved = JSON.parse(await readFile(path.join(w.dir, job.id, 'job.json'), 'utf8')) as ImportJob
  assert({
    given: 'an import that creates two journals',
    should: 'persist and stream every result and apply both link changes to each entry',
    actual: [
      last?.type === 'state' ? last.result?.files : null,
      [savedAtCompletion.state, savedAtCompletion.result?.files],
      snapshot.job.result?.files,
      saved.result?.files,
      linked,
    ],
    expected: [files, ['done', files], files, files, [...files, ...files]],
  })
})

test('journal opening uses stored results, deduplicates automatic requests, and supports explicit reopening', async () => {
  const w = await world()
  const files = ['time/2031/W11/03-16/journal/Health_Walking.md', 'time/2031/W11/03-16/journal/Gratitude_Atlas.md']
  const opened: string[][] = []
  w.options.run = async function* () {
    return { ok: true, file: files[0], files: [...files, files[0]] }
  }
  w.options.openJournals = async (files) => {
    opened.push(files)
    await Promise.resolve()
  }
  // A link save needing retry keeps the completed import available across service restarts.
  w.options.links = {
    validate: async () => {},
    update: async () => {
      throw new Error('Synthetic link save failure.')
    },
  }
  const app = new Hono().route('/import', createImportRoutes(w.options))
  const { job } = (await (
    await app.request('/import', { method: 'POST', body: upload('journal.m4a', 'mock recording') })
  ).json()) as { job: ImportJob }
  const unfinished = await postJson(app, `/import/${job.id}/open`, {})
  await postJson(app, `/import/${job.id}/links`, { links: ['Atlas'] })
  await postJson(app, `/import/${job.id}/start`, { kind: 'journal', when: '2031-03-16 08:00' })
  await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const crossOrigin = await app.request(`/import/${job.id}/open`, {
    method: 'POST',
    headers: { Origin: 'https://example.com' },
    body: '{}',
  })
  const crossSite = await app.request(`/import/${job.id}/open`, {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
    body: '{}',
  })
  const [first, concurrent] = await Promise.all([
    postJson(app, `/import/${job.id}/open`, { once: true }),
    postJson(app, `/import/${job.id}/open`, { once: true }),
  ])
  const replay = await postJson(app, `/import/${job.id}/open`, { once: true })
  const restarted = new Hono().route('/import', createImportRoutes(w.options))
  const afterRestart = await postJson(restarted, `/import/${job.id}/open`, { once: true })
  const explicit = await postJson(restarted, `/import/${job.id}/open`, {
    files: ['https://example.com/ignored'],
    origin: 'https://example.com',
  })
  const missing = await postJson(restarted, '/import/missing/open', {})
  const saved = JSON.parse(await readFile(path.join(w.dir, job.id, 'job.json'), 'utf8')) as ImportJob
  assert({
    given: 'concurrent completion notifications, replay, service restart, and an explicit Open journals action',
    should:
      'open the full stored set once automatically and once explicitly, ignoring caller URLs and rejecting other sites',
    actual: [
      [unfinished, crossOrigin, crossSite, first, concurrent, replay, afterRestart, explicit, missing].map(
        (r) => r.status,
      ),
      opened,
      saved.journalsOpened,
      saved.result?.files,
    ],
    expected: [[409, 403, 403, 200, 200, 200, 200, 200, 404], [files, files], true, [...files, files[0]]],
  })
})

test('journal opening failure preserves the saved result and allows retry, including older single-file results', async () => {
  const w = await world()
  const file = 'time/2031/W11/03-16/journal/Health_Walking.md'
  const attempts: string[][] = []
  w.options.run = async function* () {
    return { ok: true, file }
  }
  w.options.openJournals = async (files) => {
    attempts.push(files)
    if (attempts.length === 1) throw new Error('OS opener unavailable.')
  }
  const app = new Hono().route('/import', createImportRoutes(w.options))
  const { job } = (await (
    await app.request('/import', { method: 'POST', body: upload('journal.m4a', 'mock recording') })
  ).json()) as { job: ImportJob }
  await postJson(app, `/import/${job.id}/start`, { kind: 'journal', when: '2031-03-16 08:00' })
  await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const failed = await postJson(app, `/import/${job.id}/open`, { once: true })
  const snapshot = (await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }
  const retried = await postJson(app, `/import/${job.id}/open`, { once: true })
  const replay = await postJson(app, `/import/${job.id}/open`, { once: true })
  assert({
    given: 'a saved journal and a temporary OS opening failure',
    should: 'retain the result, report the failure, and retry without duplicate tabs after success',
    actual: [
      failed.status,
      await failed.json(),
      snapshot.job.state,
      snapshot.job.result?.file,
      snapshot.job.journalsOpened,
      retried.status,
      replay.status,
      attempts,
    ],
    expected: [503, { message: 'OS opener unavailable.' }, 'done', file, undefined, 200, 200, [[file], [file]]],
  })
})

interface World {
  options: ImportRoutesOptions
  runs: ImportJob[]
  paths: string[][]
  /** The next run asks these questions, in order, and returns this; the record says what an earlier run left */
  script: {
    ask: Array<'text' | 'form' | 'place'>
    outcome: 'filed' | 'failed'
    resume: { step: string; started: string } | null
  }
}

async function world(): Promise<World & { dir: string; notebook: string }> {
  const notebook = await makeTempDir()
  const dir = path.join(notebook, '.user-data', 'imports')
  const runs: ImportJob[] = []
  const paths: string[][] = []
  const script: World['script'] = { ask: [], outcome: 'filed', resume: null }
  const options: ImportRoutesOptions = {
    dir,
    journalTypes: ['Reflection', 'Mood'],
    read: async ({ path: filePath, name, size }) => {
      const source = sourceOf(name, await readAudioHeader(filePath))
      if (source === 'imessage-audio') return readIMessageAudio(size, 90)
      if (name.endsWith('.vtt')) return readTranscript(await readFile(filePath, 'utf8'), name)
      if (name.endsWith('.srt')) return readSrt(await readFile(filePath, 'utf8'), name)
      if (name.endsWith('.m4a')) return readAudio(size, 252)
      if (sourceOf(name) === 'document') return readDocument(name)
      if (sourceOf(name) === 'image') return readImage(size, { width: 1200, height: 2400 })
      return readUnknown(name)
    },
    suggestWhen: () => '2026-01-27 09:31',
    captureWhen: () => '2026-01-29 10:00',
    // Keyed by name here rather than by bytes; what is left to pick up is scripted.
    record: async ({ path: filePath, key }) => ({
      key: key ?? `k-${path.basename(filePath)}`,
      resume: script.resume,
    }),
    listen: async () => ({ kind: 'meeting', opening: 'Okay, quick recap…', guess: 'Sounds like a meeting recap.' }),
    calendar: async () => ({
      title: 'Atlas pricing sync',
      start: '09:30',
      end: '10:15',
      who: ['Jane Doe'],
      relation: 'matches',
    }),
    run: async function* (
      job: ImportJob,
      filePaths: string[],
      signal: AbortSignal,
    ): AsyncGenerator<RunEvent, RunOutcome, void> {
      runs.push(job)
      paths.push(filePaths)
      let n = 0
      // A question the way the runner asks it: an event carrying its reply, answered null on cancel.
      const question = (request: PromptRequest): { event: PromptEvent; answered: Promise<unknown> } => {
        let reply!: (answer: unknown) => void
        const answered = new Promise<unknown>((resolve) => {
          reply = (answer) => resolve(answer)
        })
        signal.addEventListener('abort', () => reply(null), { once: true })
        return { event: { type: 'prompt', id: `p${++n}`, request, reply }, answered }
      }
      yield {
        type: 'plan',
        steps: [
          { id: 'transcribe', label: 'Transcribing' },
          { id: 'file', label: 'Filing' },
        ],
        command: 'meeting:new',
        depth: 1,
      }
      yield {
        type: 'stage',
        id: 'transcribe',
        label: 'Transcribing',
        detail: 'OpenAI',
        command: 'audio:transcript:create',
        depth: 2,
      }
      yield {
        type: 'line',
        text: `Transcribing: ${path.basename(filePaths[0])}`,
        level: 'log',
        command: null,
        depth: 2,
      }
      yield { type: 'text', text: 'Okay, quick recap ', command: null, depth: 2 }
      yield { type: 'tick', done: 1, total: 2, unit: 'parts', command: null, depth: 2 }
      for (const ask of script.ask) {
        const q =
          ask === 'text'
            ? question({ kind: 'text', prompt: { message: 'Any corrections? (Enter to accept, or type changes)' } })
            : ask === 'form'
              ? question({
                  kind: 'form',
                  prompt: {
                    title: 'Interactive Review',
                    items: [
                      {
                        id: '0',
                        label: 'Name spelling',
                        problem: 'Jan Doh',
                        contexts: ['…Jan Doh on…'],
                        occurrences: 1,
                        suggestion: 'Jane Doe',
                        alternatives: [],
                      },
                    ],
                  },
                })
              : question({
                  kind: 'place',
                  prompt: {
                    message: 'Accept action items',
                    items: [
                      { value: '0', label: 'Send the sheet', mine: true, when: { date: '2026-01-28', time: null } },
                    ],
                    initial: ['0'],
                    today: '2026-01-27',
                    createdThrough: '2026-02-01',
                    fallback: { date: '2026-01-28', time: null },
                    waiting: 3,
                  },
                })
        yield q.event
        const answer = await q.answered
        if (answer === null) return { ok: false, message: 'cancelled' }
      }
      yield { type: 'stage', id: 'file', label: 'Filing', detail: null, command: 'meeting:new', depth: 1 }
      return script.outcome === 'filed'
        ? { ok: true, file: FILED }
        : { ok: false, message: "Couldn't write the summary — it timed out after 20 minutes." }
    },
  }
  return { options, runs, paths, script, dir, notebook }
}

function upload(name: string, body: string | Uint8Array, lastModified?: number): FormData {
  const form = new FormData()
  form.append('file', new File([body as BlobPart], name))
  if (lastModified) form.append('lastModified', String(lastModified))
  return form
}

test('POST /import keeps four screenshots together through upload, reopen and start', async () => {
  const w = await world()
  w.options.calendar = undefined
  w.script.outcome = 'failed'
  const app = () => createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const files = ['Atlas-1.png', 'Atlas-2.jpg', 'Atlas-3.webp', 'Atlas-4.PNG']
  const times = files.map((_, i) => 1_700_000_000_000 + i * 60_000)
  const form = new FormData()
  for (const [index, name] of files.entries()) {
    form.append('file', new File([`screenshot ${index + 1}`], name))
    form.append('lastModified', String(times[index]))
  }
  const response = await app().request('/import', { method: 'POST', body: form })
  const { job } = (await response.json()) as { job: ImportJob }
  const reopened = app()
  const loaded = (await (await reopened.request(`/import/${job.id}`)).json()).job as ImportJob
  const paths = files.map((name) => path.join(w.dir, job.id, name))
  assert({
    given: 'four screenshots uploaded in one request and the service reopened',
    should: 'keep one job, all four files and their capture times, and offer one message',
    actual: {
      status: response.status,
      jobs: (await (await reopened.request('/import')).json()).imports.length,
      files: loaded.files?.map((file) => file.name),
      summary: loaded.readback.summary,
      contents: await Promise.all(paths.map((file) => readFile(file, 'utf8'))),
      times: await Promise.all(paths.map(async (file) => (await stat(file)).mtimeMs)),
    },
    expected: {
      status: 201,
      jobs: 1,
      files,
      summary: '4 images',
      contents: ['screenshot 1', 'screenshot 2', 'screenshot 3', 'screenshot 4'],
      times,
    },
  })
  const fields = { kind: 'message', when: loaded.suggestedWhen, category: 'Personal' }
  await postJson(reopened, `/import/${job.id}/start`, fields)
  await events(
    await reopened.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  await postJson(reopened, `/import/${job.id}/start`, fields)
  await events(
    await reopened.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  assert({
    given: 'Start and then a retry of the screenshot group',
    should: 'pass every image together to one message command on each attempt',
    actual: w.runs.map((run, index) => {
      const start = startArgs({ ...run, source: run.readback.source }, run.fields!, w.paths[index])
      return { command: start.command, images: start.args.fromImage, category: start.args.category }
    }),
    expected: [1, 2].map(() => ({ command: 'message:new', images: paths.join(','), category: 'Personal Complete' })),
  })
})

test('CAF groups keep every ordered turn across reload, failure and retry without classification', async () => {
  const w = await world()
  let listens = 0
  let calendars = 0
  w.options.listen = async () => {
    listens++
    return null
  }
  w.options.calendar = async () => {
    calendars++
    return null
  }
  w.script.outcome = 'failed'
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const form = new FormData()
  for (const [index, name] of ['audio.caf', 'audio.caf', 'reply.CAF'].entries()) {
    form.append('file', new File([CAF_TEST_HEADER, `turn ${index + 1}`], name))
  }
  const response = await app.request('/import', { method: 'POST', body: form })
  const { job } = (await response.json()) as { job: ImportJob }
  const speakers = { 'audio.caf': 'Jane Doe', 'audio-2.caf': 'Me', 'reply.CAF': 'Jane Doe' }
  const fields = { kind: 'message', when: job.suggestedWhen, category: 'Personal', audioSpeakers: speakers }
  const invalid = await postJson(app, `/import/${job.id}/start`, {
    ...fields,
    fileOrder: ['audio.caf', 'audio.caf', '../other.caf'],
  })
  const wrongKind = await postJson(app, `/import/${job.id}/start`, { ...fields, kind: 'meeting' })
  for (const audioSpeakers of [
    undefined,
    {},
    { ...speakers, 'reply.CAF': ' ' },
    { ...speakers, 'reply.CAF': 'Jane\nDoe' },
    { ...speakers, 'extra.caf': 'Me' },
  ]) {
    const invalidNames = await postJson(app, `/import/${job.id}/start`, { ...fields, audioSpeakers })
    assert({
      given: 'missing or invalid speaker names',
      should: 'ask for a name for each file before starting',
      actual: [invalidNames.status, w.runs.length],
      expected: [400, 0],
    })
  }
  assert({
    given: 'three CAF clips, including identical filenames',
    should: 'create one message import, preserve each clip, and reject invalid order or kind',
    actual: [
      response.status,
      job.files?.map((file) => file.name),
      job.readback.summary,
      job.readback.kinds,
      listens,
      calendars,
      invalid.status,
      wrongKind.status,
    ],
    expected: [
      201,
      ['audio.caf', 'audio-2.caf', 'reply.CAF'],
      '3 audio turns → 1 message',
      ['message'],
      0,
      0,
      400,
      400,
    ],
  })
  const order = ['reply.CAF', 'audio.caf', 'audio-2.caf']
  await postJson(app, `/import/${job.id}/start`, { ...fields, fileOrder: order })
  await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  const reopened = createTestHttpApp([w.notebook], { imports: w.options })
  const loaded = (await (await reopened.request(`/import/${job.id}`)).json()).job as ImportJob
  await postJson(reopened, `/import/${job.id}/start`, fields)
  await events(
    await reopened.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  assert({
    given: 'a reordered conversation reopened after failure',
    should: 'retry the same ordered clips through one iMessage Audio command',
    actual: [
      loaded.files?.map((file) => file.name),
      loaded.fields?.audioSpeakers,
      w.runs.map((run, index) => {
        const start = startArgs({ ...run, source: run.readback.source }, run.fields!, w.paths[index])
        return [
          start.command,
          start.args.medium,
          (start.args.fromAudioTurns as string[]).map((file) => path.basename(file)),
          start.args.audioSpeakers,
        ]
      }),
    ],
    expected: [
      order,
      speakers,
      [1, 2].map(() => ['message:new', 'iMessage Audio', order, ['Jane Doe', 'Jane Doe', 'Me']]),
    ],
  })
})

test('a later oversized CAF blocks the whole conversation; a single CAF uses the same door', async () => {
  const w = await world()
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const form = new FormData()
  form.append('file', new File([CAF_TEST_HEADER, 'one turn'], 'audio.caf'))
  const single = (await (await app.request('/import', { method: 'POST', body: form })).json()).job as ImportJob
  form.append('file', new File([CAF_TEST_HEADER, new Uint8Array(26 * 1024 * 1024)], 'reply.caf'))
  const group = (await (await app.request('/import', { method: 'POST', body: form })).json()).job as ImportJob
  const started = await postJson(app, `/import/${group.id}/start`, { kind: 'message', when: group.suggestedWhen })
  assert({
    given: 'a single CAF and a group whose second CAF exceeds the cap',
    should: 'recognize the single message and refuse the entire oversized conversation',
    actual: [single.readback.source, single.readback.kinds, group.readback.refusal, started.status, w.runs.length],
    expected: [
      'imessage-audio',
      ['message'],
      'reply.caf: The recording is 26 MB, over the 25 MB limit. Trim it, or record shorter parts.',
      400,
      0,
    ],
  })
})

test('POST /import preserves same-named screenshots without ambiguous command paths', async () => {
  const w = await world()
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const form = new FormData()
  for (const [index, name] of ['chat.png', 'chat.png', 'CHAT.png', 'chat,4.png'].entries()) {
    form.append('file', new File([`part ${index + 1}`], name))
  }
  const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
  assert({
    given: 'duplicate screenshot names, including a case-only collision and a comma',
    should: 'stage distinct files that the comma-separated image command can read',
    actual: await Promise.all(
      (job.files ?? []).map(async (file) => ({
        name: file.name,
        content: await readFile(path.join(w.dir, job.id, file.name), 'utf8'),
      })),
    ),
    expected: ['chat.png', 'chat-2.png', 'CHAT-3.png', 'chat-4.png'].map((name, index) => ({
      name,
      content: `part ${index + 1}`,
    })),
  })
})

test('POST /import refuses an entire screenshot group when a later image exceeds the limit', async () => {
  const w = await world()
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const form = new FormData()
  form.append('file', new File(['small screenshot'], 'chat-1.png'))
  form.append('file', new File([new Uint8Array(8 * 1024 * 1024)], 'chat-2.png'))
  const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
  const start = await postJson(app, `/import/${job.id}/start`, { kind: 'message', when: job.suggestedWhen })
  assert({
    given: 'a valid screenshot followed by an oversized screenshot',
    should: 'identify the refused file and prevent a partial import',
    actual: [job.files?.length, job.state, job.readback.refusal, start.status, w.runs.length],
    expected: [
      2,
      'failed',
      'chat-2.png: The image is 8 MB, over the 7.5 MB limit. Crop it, or save it as a JPEG.',
      400,
      0,
    ],
  })
})

test('POST /import rejects mixed and empty groups before staging', async () => {
  const w = await world()
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  for (const second of [new File(['memo'], 'memo.m4a'), new File([], 'empty.png')]) {
    const form = new FormData()
    form.append('file', new File(['screenshot'], 'chat.png'))
    form.append('file', second)
    const response = await app.request('/import', { method: 'POST', body: form })
    assert({
      given: 'a screenshot grouped with a recording or an empty image',
      should: 'reject the group without staging a partial import',
      actual: [response.status, (await (await app.request('/import')).json()).imports.length],
      expected: [400, 0],
    })
  }
})

/** Read the SSE stream until an event satisfies `until`, or the stream ends. */
async function events(response: Response, until: (e: ImportEvent) => boolean): Promise<ImportEvent[]> {
  const seen: ImportEvent[] = []
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let cut: number
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut)
      buffer = buffer.slice(cut + 2)
      const data = frame
        .split('\n')
        .find((l) => l.startsWith('data:'))
        ?.slice(5)
        .trim()
      if (!data) continue
      const event = JSON.parse(data) as ImportEvent
      seen.push(event)
      if (until(event)) {
        await reader.cancel()
        return seen
      }
    }
  }
  return seen
}

async function postJson(app: ReturnType<typeof createTestHttpApp>, url: string, body: unknown): Promise<Response> {
  return app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('POST /import stages a transcript and reads it back', async () => {
  const w = await world()
  const app = createTestHttpApp([path.join(w.notebook, 'time')], {
    imports: w.options,
    userDataDir: path.join(w.notebook, '.user-data'),
  })
  const response = await app.request('/import', {
    method: 'POST',
    body: upload('atlas-pricing-sync.vtt', VTT, 1_700_000_000_000),
  })
  const body = (await response.json()) as { job: ImportJob; options: { journalTypes: string[] } }
  // A write may be in flight; only what has landed counts.
  const staged = (await readdir(path.join(w.dir, body.job.id))).filter((f) => !f.endsWith('.tmp'))
  assert({
    given: 'a .vtt dropped',
    should: 'stage it, read it back, and offer it as a new meeting first, or a video',
    actual: {
      status: response.status,
      state: body.job.state,
      summary: body.job.readback.summary,
      detail: body.job.readback.detail,
      kinds: body.job.readback.kinds,
      title: body.job.title,
      when: body.job.suggestedWhen,
      lastModified: body.job.file.lastModified,
      staged: staged.sort(),
      journalTypes: body.options.journalTypes,
    },
    expected: {
      status: 201,
      state: 'new',
      summary: 'Zoom transcript · 47 minutes · 2 turns',
      detail: 'Jane Doe, Alex Chen',
      kinds: ['meeting', 'video', 'journal'],
      title: 'atlas-pricing-sync',
      when: '2026-01-27 09:31',
      lastModified: 1_700_000_000_000,
      staged: ['atlas-pricing-sync.vtt', 'job.json'],
      journalTypes: ['Reflection', 'Mood'],
    },
  })
  const list = (await (await app.request('/import')).json()) as { imports: ImportJob[] }
  assert({
    given: 'the list afterwards',
    should: 'hold the one job',
    actual: list.imports.map((j) => [j.id, j.state]),
    expected: [[body.job.id, 'new']],
  })
})

test('document and image captures default to current time and retain tags through retries and restart', async () => {
  for (const image of [false, true]) {
    const w = await world()
    const filed = 'time/2026/W05/01-27/actions/notes/Atlas-report.md'
    let attempts = 0
    w.options.run = async function* () {
      yield { type: 'line', text: 'The note is saved.', level: 'log', command: 'notes:new', depth: 1 }
      return ++attempts === 1
        ? { ok: false, file: filed, message: 'Synthetic summary failure' }
        : { ok: true, file: filed }
    }
    let app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
    const form = upload(image ? 'Atlas-plan.png' : 'Atlas-report.pdf', 'synthetic document', 1_000_000)
    form.append('day', '2026-01-27')
    const uploaded = await app.request('/import', { method: 'POST', body: form })
    const { job } = (await uploaded.json()) as { job: ImportJob }
    const start = {
      kind: 'note',
      when: '2026-01-27 15:30 - 16:30',
      summary: 'Worked on the Atlas report',
      body: 'Revised the recommendations.',
      tags: 'Reference; Planning',
    }
    const invalid = await postJson(app, `/import/${job.id}/start`, { ...start, when: '2026-01-27 16:30 - 15:30' })
    assert({
      given: `${image ? 'an image' : 'a PDF'} with an old modified time and a selected filing day`,
      should: 'retain the selected day, propose the current capture time, and reject a reversed range',
      actual: [job.readback.source, job.readback.kinds, job.day, job.captureWhen, job.suggestedWhen, invalid.status],
      expected: [
        image ? 'image' : 'document',
        image ? ['message', 'note'] : ['note'],
        '2026-01-27',
        '2026-01-29 10:00',
        image ? '2026-01-27 09:31' : '2026-01-27 10:00',
        400,
      ],
    })
    const invalidTags = await postJson(app, `/import/${job.id}/start`, { ...start, tags: ['Planning'] })
    assert({
      given: 'invalid capture tags',
      should: 'explain how to supply them before saving anything',
      actual: [invalidTags.status, await invalidTags.json()],
      expected: [400, { message: 'Enter tags separated by semicolons.' }],
    })
    await postJson(app, `/import/${job.id}/start`, start)
    await events(
      await app.request(`/import/${job.id}/events`),
      (event) => event.type === 'state' && event.state === 'failed',
    )
    const failed = (await (await app.request(`/import/${job.id}`)).json()).job as ImportJob
    assert({
      given: 'a failure after the note is saved',
      should: 'retain the saved path, capture wording, and tags for retry',
      actual: [failed.result, failed.fields?.when, failed.fields?.summary, failed.fields?.tags],
      expected: [{ file: filed }, start.when, start.summary, start.tags],
    })
    app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
    const changed = await postJson(app, `/import/${job.id}/start`, { ...start, summary: 'Changed capture' })
    const changedTags = await postJson(app, `/import/${job.id}/start`, { ...start, tags: 'Changed' })
    const switched = await postJson(app, `/import/${job.id}/start`, { kind: 'message', when: '2026-01-27 15:30' })
    assert({
      given: 'a saved note reopened after a service restart',
      should: 'reject changed capture details or switching the saved note to a message',
      actual: [changed.status, changedTags.status, switched.status],
      expected: [400, 400, 400],
    })
    const retry = await postJson(app, `/import/${job.id}/start`, start)
    await events(
      await app.request(`/import/${job.id}/events`),
      (event) => event.type === 'state' && event.state === 'done',
    )
    const duplicate = await postJson(app, `/import/${job.id}/start`, start)
    assert({
      given: 'retrying then starting an already completed import',
      should: 'allow the retry and reject a duplicate start',
      actual: [retry.status, duplicate.status, attempts],
      expected: [200, 409, 2],
    })
  }
})

test('POST /import refuses a file sky does not take, and start refuses it too', async () => {
  const w = await world()
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const response = await app.request('/import', { method: 'POST', body: upload('archive.zip', 'not really a pdf') })
  const { job } = (await response.json()) as { job: ImportJob }
  const start = await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  assert({
    given: 'a .zip',
    should: 'be a failed job with the sentence, which cannot be started',
    actual: [job.state, job.error, start.status],
    expected: [
      'failed',
      "Sky doesn't take .zip files. Drop a PDF, Office or Markdown document, a Zoom transcript (.vtt or .txt), a video recording or .srt, a voice memo, a notetaker's .txt, or an image of a conversation or notes.",
      400,
    ],
  })
  const empty = await app.request('/import', { method: 'POST', body: upload('empty.vtt', '') })
  assert({ given: 'an empty file', should: 'be refused outright', actual: empty.status, expected: 400 })
})

test('POST /import takes text dragged onto the day, and starts it as a message', async () => {
  const w = await world()
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const text = 'Jane Doe: Are we still on for Thursday?\nAlex Chen: Yes, 7 at the usual place.\n'
  const form = new FormData()
  form.append('text', text)
  const response = await app.request('/import', { method: 'POST', body: form })
  const { job } = (await response.json()) as { job: ImportJob }
  const staged = (await readdir(path.join(w.dir, job.id))).filter((f) => !f.endsWith('.tmp'))
  const video = await postJson(app, `/import/${job.id}/start`, { kind: 'video', when: job.suggestedWhen })
  const message = await postJson(app, `/import/${job.id}/start`, { kind: 'message', when: job.suggestedWhen })
  const start = startArgs({ ...w.runs[0], source: w.runs[0].readback.source }, w.runs[0].fields!, w.paths[0])
  assert({
    given: 'a conversation dragged onto the day',
    should: 'stage it as a file, read it back as text offering a message first, and start message:new on it',
    actual: {
      status: response.status,
      source: job.readback.source,
      summary: job.readback.summary,
      kinds: job.readback.kinds,
      title: job.title,
      lastModified: job.file.lastModified,
      staged: staged.sort(),
      content: await readFile(path.join(w.dir, job.id, 'selection.txt'), 'utf8'),
      video: video.status,
      message: message.status,
      command: [start.command, start.args.fromText],
    },
    expected: {
      status: 201,
      source: 'selection',
      summary: 'Text · 2 lines',
      kinds: ['message', 'meeting'],
      title: 'Text 9:31',
      lastModified: null,
      staged: ['job.json', 'selection.txt'],
      content: text,
      video: 400,
      message: 200,
      command: ['message:new', path.join(w.dir, job.id, 'selection.txt')],
    },
  })
  const blank = new FormData()
  blank.append('text', '  \n')
  const empty = await app.request('/import', { method: 'POST', body: blank })
  assert({
    given: 'nothing but whitespace dragged in',
    should: 'be refused outright',
    actual: [empty.status, ((await empty.json()) as { message: string }).message],
    expected: [400, 'the text is empty'],
  })
})

test("POST /import reads a video's .srt, offers it as a video only, and starts it as one", async () => {
  const w = await world()
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const response = await app.request('/import', { method: 'POST', body: upload('atlas-walkthrough.srt', SRT) })
  const { job } = (await response.json()) as { job: ImportJob }
  const meeting = await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  const refused = (await meeting.json()) as { message: string }
  const video = await postJson(app, `/import/${job.id}/start`, { kind: 'video', when: '2026-01-27 09:31' })
  assert({
    given: 'an .srt dropped',
    should: 'read it as a transcript, offer a video, refuse a meeting, and start as a video',
    actual: {
      state: job.state,
      summary: job.readback.summary,
      kinds: job.readback.kinds,
      title: job.title,
      meeting: [meeting.status, refused.message],
      video: video.status,
      started: w.runs.map((run) => run.fields?.kind),
    },
    expected: {
      state: 'new',
      summary: 'Transcript · 12 minutes · 3 turns',
      kinds: ['video'],
      title: 'atlas-walkthrough',
      meeting: [400, 'this file cannot be filed as a meeting'],
      video: 200,
      started: ['video'],
    },
  })
})

test("POST /import offers a Zoom Clip's .vtt as a video first, and starts it as one", async () => {
  const w = await world()
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const response = await app.request('/import', { method: 'POST', body: upload('atlas-update.vtt', CLIP) })
  const { job } = (await response.json()) as { job: ImportJob }
  const video = await postJson(app, `/import/${job.id}/start`, { kind: 'video', when: '2026-01-27 09:31' })
  assert({
    given: "a Zoom Clip's .vtt dropped",
    should: 'read it as a transcript, offer a video before a meeting, and start as a video',
    actual: {
      summary: job.readback.summary,
      kinds: job.readback.kinds,
      video: video.status,
      started: w.runs.map((run) => run.fields?.kind),
    },
    expected: {
      summary: 'Zoom transcript · 2 minutes · 2 turns',
      kinds: ['video', 'meeting', 'journal'],
      video: 200,
      started: ['video'],
    },
  })
})

test('a recording is heard and matched to the calendar before it starts', async () => {
  const w = await world()
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const response = await app.request('/import', { method: 'POST', body: upload('memo.m4a', new Uint8Array(1000)) })
  const { job } = (await response.json()) as { job: ImportJob }
  const seen = await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'calendar')
  const snapshot = (await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }
  assert({
    given: 'an audio file',
    should: 'offer every kind, then say what it heard and what the calendar says',
    actual: {
      kinds: job.readback.kinds.length,
      title: job.title,
      types: seen.map((e) => e.type).sort(),
      listen: snapshot.job.listen?.guess,
      calendar: snapshot.job.calendar?.title,
    },
    expected: {
      kinds: 5,
      title: 'Voice memo 9:31',
      types: ['calendar', 'listen'],
      listen: 'Sounds like a meeting recap.',
      calendar: 'Atlas pricing sync',
    },
  })
  const started = await postJson(app, `/import/${job.id}/start`, { kind: 'journal', when: '2026-01-27 09:31' })
  assert({
    given: 'a journal before its recording has been transcribed',
    should: 'start without requiring a type up front',
    actual: started.status,
    expected: 200,
  })
})

test('start runs the door, streams its output, parks its questions, and files', async () => {
  const w = await world()
  w.script.ask = ['form', 'text', 'place']
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const { job } = (await (await app.request('/import', { method: 'POST', body: upload('atlas.vtt', VTT) })).json()) as {
    job: ImportJob
  }

  const started = await postJson(app, `/import/${job.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:31',
    category: 'Personal',
  })
  const startedJob = ((await started.json()) as { job: ImportJob }).job
  const again = await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })

  // The stream replays everything so far and waits at the first question.
  const first = await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'prompt')
  const prompt = first.find((e) => e.type === 'prompt')
  const waiting = ((await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }).job
  assert({
    given: 'a started import',
    should: "carry the dialog's fields, refuse a second start, and be waiting at its first question",
    actual: {
      state: waiting.state,
      fields: startedJob.fields,
      again: again.status,
      types: first.map((e) => e.type),
      stage: first.find((e) => e.type === 'stage'),
      promptKind: prompt?.type === 'prompt' ? prompt.prompt.kind : null,
      run: w.runs[0]?.fields?.category,
      plan: waiting.plan?.map((s) => s.id) ?? null,
      line: waiting.line,
    },
    expected: {
      // Read after the first question arrived: the run's events land over the stream, after the start answers.
      state: 'needs-you',
      fields: { kind: 'meeting', when: '2026-01-27 09:31', category: 'Personal', journalType: null, fresh: false },
      again: 409,
      // The calendar match arrived before the start and stays at the head of the replay.
      types: ['calendar', 'state', 'plan', 'stage', 'line', 'text', 'tick', 'prompt'],
      stage: { seq: 4, type: 'stage', stage: { id: 'transcribe', label: 'Transcribing', detail: 'OpenAI' } },
      promptKind: 'form',
      run: 'Personal',
      // The plan and the progress line land on the job as the stream is read.
      plan: ['transcribe', 'file'],
      line: 'Needs you · Interactive Review',
    },
  })

  const wrong = await postJson(app, `/import/${job.id}/answer`, { promptId: 'nope', answer: {} })
  const promptId = prompt?.type === 'prompt' ? prompt.prompt.id : ''
  const answered = await postJson(app, `/import/${job.id}/answer`, {
    promptId,
    answer: { '0': { action: 'accept', value: 'Jane Doe' } },
  })
  const second = await events(
    await app.request(`/import/${job.id}/events`),
    (e) => e.type === 'prompt' && e.prompt.kind === 'text',
  )
  const textPrompt = second.filter((e) => e.type === 'prompt').at(-1)
  await postJson(app, `/import/${job.id}/answer`, {
    promptId: textPrompt?.type === 'prompt' ? textPrompt.prompt.id : '',
    answer: '',
  })
  const third = await events(
    await app.request(`/import/${job.id}/events`),
    (e) => e.type === 'prompt' && e.prompt.kind === 'place',
  )
  const place = third.filter((e) => e.type === 'prompt').at(-1)
  const placed = [{ value: '0', when: { date: '2026-01-30', time: '09:30' } }]
  await postJson(app, `/import/${job.id}/answer`, {
    promptId: place?.type === 'prompt' ? place.prompt.id : '',
    answer: placed,
  })
  const settled = await events(
    await app.request(`/import/${job.id}/events`),
    (e) => e.type === 'state' && e.state === 'done',
  )
  const done = settled.at(-1)
  const snapshot = ((await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }).job
  assert({
    given: 'answers to each question in turn',
    should: 'refuse an unknown id, carry each answer in, and settle as done with what was filed',
    actual: {
      wrong: wrong.status,
      answered: answered.status,
      done: done?.type === 'state' ? [done.state, done.result?.file] : null,
      state: snapshot.state,
      line: snapshot.line,
      replay: settled.filter((e) => e.type === 'answered').length,
      carried: settled.filter((e) => e.type === 'answered').at(-1)?.answer,
    },
    expected: {
      wrong: 404,
      answered: 200,
      done: ['done', FILED],
      state: 'done',
      line: 'Filed · 0931_Zoom_Jane-Doe_Atlas-pricing-sync',
      replay: 3,
      carried: placed,
    },
  })
})

test('a failed run is a sentence, and Start again reuses the file', async () => {
  const w = await world()
  w.script.outcome = 'failed'
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const { job } = (await (await app.request('/import', { method: 'POST', body: upload('atlas.vtt', VTT) })).json()) as {
    job: ImportJob
  }
  await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  const failed = await events(
    await app.request(`/import/${job.id}/events`),
    (e) => e.type === 'state' && e.state === 'failed',
  )
  w.script.outcome = 'filed'
  const restarted = await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 10:00' })
  const doneAgain = await events(
    await app.request(`/import/${job.id}/events`),
    (e) => e.type === 'state' && e.state === 'done',
  )
  const lastFailed = failed.at(-1)
  const lastDone = doneAgain.at(-1)
  assert({
    given: 'a run that fails, then a second start',
    should: 'show the failure sentence, then run again from the same file with the new when',
    actual: [
      lastFailed?.type === 'state' ? lastFailed.error : null,
      restarted.status,
      w.runs.length,
      w.runs[1]?.fields?.when,
      lastDone?.type === 'state' ? lastDone.state : null,
    ],
    expected: ["Couldn't write the summary — it timed out after 20 minutes.", 200, 2, '2026-01-27 10:00', 'done'],
  })
})

test('cancel answers the parked question with nothing, remove forgets the job', async () => {
  const w = await world()
  w.script.ask = ['text']
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const { job } = (await (await app.request('/import', { method: 'POST', body: upload('atlas.vtt', VTT) })).json()) as {
    job: ImportJob
  }
  await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'prompt')
  const early = await postJson(app, `/import/${job.id}/remove`, {})
  const cancelled = await postJson(app, `/import/${job.id}/cancel`, {})
  const removed = await postJson(app, `/import/${job.id}/remove`, {})
  const gone = await app.request(`/import/${job.id}`)
  let dirLeft = true
  try {
    await readdir(path.join(w.dir, job.id))
  } catch {
    dirLeft = false
  }
  assert({
    given: 'a job waiting on a question',
    should: 'refuse removal while it waits, cancel cleanly, then remove the job and its file',
    actual: [
      early.status,
      ((await cancelled.json()) as { job: ImportJob }).job.state,
      removed.status,
      gone.status,
      dirLeft,
    ],
    expected: [409, 'cancelled', 200, 404, false],
  })
})

test('a running import holds restarts under its file name until its run ends', async () => {
  const w = await world()
  w.script.ask = ['text']
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const { job } = (await (await app.request('/import', { method: 'POST', body: upload('atlas.vtt', VTT) })).json()) as {
    job: ImportJob
  }
  const label = `file import: ${job.file.name}`
  await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'prompt')
  const during = holding().filter((held) => held === label)
  const released = new Promise<void>((resolve) => {
    const stop = onRelease(() => {
      if (holding().includes(label)) return
      stop()
      resolve()
    })
  })
  await postJson(app, `/import/${job.id}/cancel`, {})
  await released
  assert({
    given: 'an import waiting on a question, then cancelled',
    should: 'hold restarts under its file name, and let go once the run ends',
    actual: { during, after: holding().filter((held) => held === label) },
    expected: { during: [label], after: [] },
  })
})

test('a file dropped again while its import waits opens that import, and stages nothing', async () => {
  const w = await world()
  w.script.ask = ['text']
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const { job } = (await (
    await app.request('/import', { method: 'POST', body: upload('roadmap.vtt', VTT) })
  ).json()) as {
    job: ImportJob
  }
  await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'prompt')
  const again = await app.request('/import', { method: 'POST', body: upload('roadmap.vtt', VTT) })
  const body = (await again.json()) as { job?: ImportJob; existing?: ImportJob }
  const staged = await readdir(w.dir)
  await postJson(app, `/import/${job.id}/cancel`, {})
  assert({
    given: 'a file dropped again while its first import waits on a question',
    should: 'answer with that import, and stage no second one',
    actual: { status: again.status, existing: body.existing?.id, job: body.job, staged },
    expected: { status: 200, existing: job.id, job: undefined, staged: [job.id] },
  })
})

test('two uploads of one file start one at a time', async () => {
  const w = await world()
  w.script.ask = ['text']
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const uploadBudget = async () =>
    (
      (await (await app.request('/import', { method: 'POST', body: upload('budget.vtt', VTT) })).json()) as {
        job: ImportJob
      }
    ).job
  const first = await uploadBudget()
  const second = await uploadBudget()
  await postJson(app, `/import/${first.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  await events(await app.request(`/import/${first.id}/events`), (e) => e.type === 'prompt')
  const refused = await postJson(app, `/import/${second.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  const { message } = (await refused.json()) as { message: string }
  await postJson(app, `/import/${first.id}/cancel`, {})
  assert({
    given: 'two uploads of one file, the first started and waiting on a question',
    should: 'refuse to start the second, naming the import that has the file',
    actual: { status: refused.status, message, runs: w.runs.length },
    expected: {
      status: 409,
      message: 'This file is already importing as budget. Finish or cancel that import first.',
      runs: 1,
    },
  })
})

test('a service restart reads a running job as failed, file kept', async () => {
  const w = await world()
  w.script.ask = ['text']
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const { job } = (await (await app.request('/import', { method: 'POST', body: upload('atlas.vtt', VTT) })).json()) as {
    job: ImportJob
  }
  try {
    await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
    await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'prompt')

    // The same directory, read by a fresh service.
    const reborn = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
    const list = (await (await reborn.request('/import')).json()) as { imports: ImportJob[] }
    const staged = await readdir(path.join(w.dir, job.id))
    assert({
      given: 'a job that was mid-way when the service died',
      should: 'read as failed with the restart sentence, the upload still there',
      actual: [list.imports[0]?.state, list.imports[0]?.error, staged.includes('atlas.vtt')],
      expected: ['failed', 'Sky restarted while this was running. The file is still here.', true],
    })
  } finally {
    // Recreating the router does not stop the original runner or release its service hold.
    await postJson(app, `/import/${job.id}/cancel`, {})
  }
})

test('an earlier run of the file shows on the job, and Start over reaches the command', async () => {
  const w = await world()
  w.script.resume = { step: 'Writing it up', started: '2026-01-27 00:06' }
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const response = await app.request('/import', { method: 'POST', body: upload('atlas-pricing-sync.vtt', VTT) })
  const { job } = (await response.json()) as { job: ImportJob }
  const started = await postJson(app, `/import/${job.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:31',
    fresh: true,
  })
  await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'state' && e.state === 'done')
  assert({
    given: 'a file an earlier run got part way through, started over',
    should: 'carry the key and the earlier run on the job, and hand the command fresh',
    actual: {
      status: started.status,
      key: job.runKey,
      resume: job.resume,
      fresh: w.runs[0]?.fields?.fresh,
    },
    expected: {
      status: 200,
      key: 'k-atlas-pricing-sync.vtt',
      resume: { step: 'Writing it up', started: '2026-01-27 00:06' },
      fresh: true,
    },
  })
})

test('a run that stopped is looked at again when the job is opened', async () => {
  const w = await world()
  w.script.outcome = 'failed'
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const response = await app.request('/import', { method: 'POST', body: upload('atlas-pricing-sync.vtt', VTT) })
  const { job } = (await response.json()) as { job: ImportJob }
  await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
  await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'state' && e.state === 'failed')
  // What the run left behind is on disk by now; the next look at the job finds it.
  w.script.resume = { step: 'Checking names', started: '2026-01-27 09:31' }
  const opened = (await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }
  assert({
    given: 'a run that failed, then the job opened again',
    should: 'show nothing to pick up at upload and the earlier run afterwards, with the key kept',
    actual: [job.resume, opened.job.resume, opened.job.runKey, w.runs[0]?.fields?.fresh],
    expected: [null, { step: 'Checking names', started: '2026-01-27 09:31' }, 'k-atlas-pricing-sync.vtt', false],
  })
})

test('a filed import and a refused file leave after their moment, and at a restart; a stopped run stays', async () => {
  const w = await world()
  let offset = 0
  w.options.now = () => Date.now() + offset
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const stage = async (name: string, body: string) =>
    ((await (await app.request('/import', { method: 'POST', body: upload(name, body) })).json()) as { job: ImportJob })
      .job
  const run = async (job: ImportJob, until: ImportJob['state']) => {
    await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: '2026-01-27 09:31' })
    await events(await app.request(`/import/${job.id}/events`), (e) => e.type === 'state' && e.state === until)
  }
  const filed = await stage('atlas.vtt', VTT)
  await run(filed, 'done')
  const refused = await stage('notes.xyz', 'not a thing sky takes')
  w.script.outcome = 'failed'
  const stopped = await stage('second.vtt', VTT)
  await run(stopped, 'failed')
  const listed = async () =>
    ((await (await app.request('/import')).json()) as { imports: ImportJob[] }).imports.map((j) => j.id).sort()
  const dirs = async () => (await readdir(w.dir)).sort()

  const soon = { listed: await listed(), dirs: await dirs() }
  offset = 11 * 60 * 1000
  const later = { listed: await listed(), dirs: await dirs() }

  // Fresh ones, then a restart over the same directory.
  const filedAgain = await stage('atlas.vtt', VTT)
  w.script.outcome = 'filed'
  await run(filedAgain, 'done')
  const refusedAgain = await stage('later.xyz', 'still not a thing')
  const restarted = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const afterRestart = ((await (await restarted.request('/import')).json()) as { imports: ImportJob[] }).imports.map(
    (j) => j.id,
  )

  const all = [filed.id, refused.id, stopped.id].sort()
  assert({
    given: 'a filed import, a refused file, and a run that failed; eleven minutes; then fresh ones and a restart',
    should:
      'list and keep all three at first, then only the failed run — upload and all — and drop the fresh filed and refused ones at the restart',
    actual: {
      soon,
      later,
      settledStamped: typeof refused.settled,
      afterRestart,
      onDiskAfterRestart: (await dirs()).includes(filedAgain.id) || (await dirs()).includes(refusedAgain.id),
    },
    expected: {
      soon: { listed: all, dirs: all },
      later: { listed: [stopped.id], dirs: [stopped.id] },
      settledStamped: 'string',
      afterRestart: [stopped.id],
      onDiskAfterRestart: false,
    },
  })
})

test('CAF clips are heard for their opening words, each kept with its file', async () => {
  const w = await world()
  w.options.opening = async (filePath) => `Starts with ${path.basename(filePath)}`
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const form = new FormData()
  for (const name of ['audio.caf', 'reply.CAF']) form.append('file', new File([CAF_TEST_HEADER, 'turn'], name))
  const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
  // The clips are heard after the upload answers.
  let openings: Array<string | undefined> = [undefined]
  for (let attempt = 0; attempt < 200 && !openings.every(Boolean); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    const { job: now } = (await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }
    openings = (now.files ?? [now.file]).map((file) => file.opening)
  }
  assert({
    given: 'two CAF clips heard after upload',
    should: 'keep each clip’s opening words on its own file',
    actual: openings,
    expected: ['Starts with audio.caf', 'Starts with reply.CAF'],
  })
})

test('one CAF clip needs who it is to before starting', async () => {
  const w = await world()
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const form = new FormData()
  form.append('file', new File([CAF_TEST_HEADER, 'turn'], 'audio.caf'))
  const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
  const fields = {
    kind: 'message',
    when: job.suggestedWhen,
    category: 'Personal',
    audioSpeakers: { 'audio.caf': 'Jane Doe' },
  }
  const missing = await postJson(app, `/import/${job.id}/start`, fields)
  const blank = await postJson(app, `/import/${job.id}/start`, { ...fields, to: ' ' })
  const started = await postJson(app, `/import/${job.id}/start`, { ...fields, to: 'Joe Smith' })
  assert({
    given: 'a single clip, then the same with a recipient',
    should: 'refuse until someone is named, then start with it',
    actual: [missing.status, blank.status, started.status, w.runs.length, w.runs[0]?.fields?.to],
    expected: [400, 400, 200, 1, 'Joe Smith'],
  })
})

test('CAF additions validate the destination and retain it across failures and reloads without a recipient', async () => {
  const w = await world()
  const destination = {
    path: 'time/2026/W05/01-27/actions/messages/09-30_iMessage-Audio_Atlas.md',
    title: 'Atlas plan',
    when: '2026-01-27 09:30',
    participants: ['Jane Doe', 'Me'],
    preview: 'Can we review it?',
  }
  const days: string[] = []
  w.options.audioConversations = {
    list: async (day) => {
      days.push(day)
      return [destination]
    },
    get: async (file) => {
      if (file !== destination.path) throw new Error('Choose a saved iMessage Audio conversation.')
      return destination
    },
  }
  w.script.outcome = 'failed'
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const listing = await app.request('/import/audio-conversations?day=2026-01-27')
  const invalidDay = await app.request('/import/audio-conversations?day=not-a-day')
  const form = new FormData()
  form.append('file', new File([CAF_TEST_HEADER, 'one reply'], 'reply.caf'))
  form.append('day', '2026-01-28')
  const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
  const fields = {
    kind: 'message',
    when: job.suggestedWhen,
    audioSpeakers: { 'reply.caf': 'Me' },
    appendTo: destination.path,
  }
  const invalid = await postJson(app, `/import/${job.id}/start`, { ...fields, appendTo: '../private.md' })
  const started = await postJson(app, `/import/${job.id}/start`, fields)
  await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  const reopened = createTestHttpApp([w.notebook], { imports: w.options })
  const loaded = (await (await reopened.request(`/import/${job.id}`)).json()).job as ImportJob
  await postJson(reopened, `/import/${job.id}/start`, fields)
  await events(
    await reopened.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  assert({
    given: 'a day drop with an existing destination, followed by a failed run and a service restart',
    should:
      'use the viewed day for a new conversation but inherit the selected conversation time and preserve its destination on retry',
    actual: [
      await listing.json(),
      days,
      invalidDay.status,
      job.suggestedWhen,
      invalid.status,
      started.status,
      loaded.fields?.appendTo,
      loaded.fields?.when,
      loaded.fields?.to,
      w.runs.map(
        (run, index) => startArgs({ ...run, source: run.readback.source }, run.fields!, w.paths[index]).command,
      ),
    ],
    expected: [
      { conversations: [destination] },
      ['2026-01-27'],
      400,
      '2026-01-28 09:31',
      400,
      200,
      destination.path,
      destination.when,
      undefined,
      ['message:append', 'message:append'],
    ],
  })
})

test('POST /import/:id/start validates and preserves calendarDurationMinutes for meetings', async () => {
  const w = await world()
  w.script.outcome = 'failed'
  const app = createTestHttpApp([w.notebook], { imports: w.options })
  const form = new FormData()
  form.append('file', new File(['mock recording'], 'memo.m4a', { type: 'audio/mp4' }))
  const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
  const badZero = await postJson(app, `/import/${job.id}/start`, {
    kind: 'meeting',
    when: job.suggestedWhen,
    calendarDurationMinutes: 0,
  })
  const badFloat = await postJson(app, `/import/${job.id}/start`, {
    kind: 'meeting',
    when: job.suggestedWhen,
    calendarDurationMinutes: 30.5,
  })
  const started = await postJson(app, `/import/${job.id}/start`, {
    kind: 'meeting',
    when: job.suggestedWhen,
    whenStated: true,
    calendarDurationMinutes: 45,
  })
  await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  const reopened = createTestHttpApp([w.notebook], { imports: w.options })
  const loaded = (await (await reopened.request(`/import/${job.id}`)).json()).job as ImportJob
  assert({
    given: 'invalid calendarDurationMinutes followed by a valid meeting slot duration across restart',
    should: 'reject invalid values and persist valid minutes on job.fields for retries',
    actual: [
      badZero.status,
      badFloat.status,
      started.status,
      loaded.fields?.calendarDurationMinutes,
      startArgs({ ...w.runs[0], source: w.runs[0].readback.source }, w.runs[0].fields!, w.paths[0]).args
        .defaultDuration,
    ],
    expected: [400, 400, 200, 45, 45],
  })
})

test('voice memo category suggestions stream over SSE and preserve manual choices across failure, restart, and retry', async () => {
  const cases = [
    {
      suggestion: 'Personal' as const,
      category: 'Personal' as const,
      categoryStated: false,
      expectedArg: 'Personal Complete',
    },
    {
      suggestion: 'Personal' as const,
      category: 'Professional' as const,
      categoryStated: true,
      expectedArg: 'Professional Complete',
    },
    {
      suggestion: 'Professional' as const,
      category: 'Personal' as const,
      categoryStated: true,
      expectedArg: 'Personal Complete',
    },
    {
      suggestion: undefined,
      category: 'Professional' as const,
      categoryStated: false,
      expectedArg: 'Professional Complete',
    },
  ]
  for (const [index, example] of cases.entries()) {
    const w = await world()
    const heard = Promise.withResolvers<Listen>()
    w.options.read = async ({ size }) => readAudio(size, 60)
    w.options.listen = () => heard.promise
    w.script.outcome = 'failed'
    const app = new Hono().route('/import', createImportRoutes(w.options))
    const { job } = (await (
      await app.request('/import', { method: 'POST', body: upload(`memo-${index}.m4a`, 'mock recording') })
    ).json()) as { job: ImportJob }
    const listenStream = events(await app.request(`/import/${job.id}/events`), (event) => event.type === 'listen')
    heard.resolve({
      kind: 'meeting',
      opening: 'A recap of the weekend.',
      guess: 'Sounds like a meeting recap.',
      category: example.suggestion,
    })
    const seen = await listenStream
    const listenEvent = seen.find((event) => event.type === 'listen')
    const submitted = {
      kind: 'note' as const,
      when: '2025-03-15 09:00',
      category: example.category,
      categoryStated: example.categoryStated,
    }
    const started = await postJson(app, `/import/${job.id}/start`, submitted)
    await events(
      await app.request(`/import/${job.id}/events`),
      (event) => event.type === 'state' && event.state === 'failed',
    )
    const reopened = new Hono().route('/import', createImportRoutes(w.options))
    const loaded = ((await (await reopened.request(`/import/${job.id}`)).json()) as { job: ImportJob }).job
    const retried = await postJson(reopened, `/import/${job.id}/start`, {
      kind: loaded.fields!.kind,
      when: loaded.fields!.when,
      category: loaded.fields!.category,
      categoryStated: loaded.fields!.categoryStated,
    })
    await events(
      await reopened.request(`/import/${job.id}/events`),
      (event) => event.type === 'state' && event.state === 'failed',
    )
    assert({
      given: `voice memo with suggestion ${example.suggestion ?? 'unavailable'} submitted as ${example.category} (stated=${example.categoryStated})`,
      should:
        'stream the suggestion, preserve submitted category and stated flag across failure/restart, and pass the door category on retry',
      actual: {
        streamedCategory: listenEvent?.type === 'listen' ? listenEvent.listen.category : null,
        statuses: [started.status, retried.status],
        persistedListenCategory: loaded.listen?.category,
        persistedFields: [
          loaded.fields?.kind,
          loaded.fields?.when,
          loaded.fields?.category,
          loaded.fields?.categoryStated,
        ],
        doorCategories: w.runs.map(
          (run, runIndex) =>
            startArgs({ ...run, source: run.readback.source }, run.fields!, w.paths[runIndex]).args.category,
        ),
        statedFlags: w.runs.map((run) => run.fields?.categoryStated),
      },
      expected: {
        streamedCategory: example.suggestion,
        statuses: [200, 200],
        persistedListenCategory: example.suggestion,
        persistedFields: ['note', '2025-03-15 09:00', example.category, example.categoryStated],
        doorCategories: [example.expectedArg, example.expectedArg],
        statedFlags: [example.categoryStated, example.categoryStated],
      },
    })
  }
})

test('a waiting text import strips prompt hints in its status line and deduplicates identical re-dropped text', async () => {
  const w = await world()
  const chat = 'Jane Doe 10:32 AM\nAre we still on for Thursday?\n\nAlex Chen 10:34 AM\nYes, 7 at the usual place.\n'
  w.options.record = async ({ path: filePath, key }) => ({
    key:
      key ??
      createHash('sha256')
        .update(await readFile(filePath))
        .digest('hex'),
    resume: null,
  })
  w.script.ask = ['text']
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const dropText = (text: string) => {
    const form = new FormData()
    form.append('text', text)
    return app.request('/import', { method: 'POST', body: form })
  }
  const { job } = (await (await dropText(chat)).json()) as { job: ImportJob }
  await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: job.suggestedWhen })
  await events(await app.request(`/import/${job.id}/events`), (event) => event.type === 'prompt')
  const waitingList = ((await (await app.request('/import')).json()) as { imports: ImportJob[] }).imports
  const redropSame = await dropText(chat)
  const redropCrlf = await dropText(chat.replaceAll('\n', '\r\n'))
  const sameBody = (await redropSame.json()) as { existing?: ImportJob; job?: ImportJob }
  const crlfBody = (await redropCrlf.json()) as { existing?: ImportJob; job?: ImportJob }
  const afterRedrop = ((await (await app.request('/import')).json()) as { imports: ImportJob[] }).imports
  const dirs = await readdir(w.dir)
  await postJson(app, `/import/${job.id}/cancel`, {})
  assert({
    given: 'dragged text started as a meeting and waiting on its write-up check, then dropped again (LF and CRLF)',
    should:
      'expose the clean Needs you status line and return the existing import without staging or running a second one',
    actual: {
      title: waitingList[0]?.title,
      state: waitingList[0]?.state,
      line: waitingList[0]?.line,
      redropStatuses: [redropSame.status, redropCrlf.status],
      existingIds: [sameBody.existing?.id, crlfBody.existing?.id],
      newJobs: [sameBody.job, crlfBody.job],
      listed: afterRedrop.map((item) => item.id),
      stagedDirs: dirs,
      runs: w.runs.length,
    },
    expected: {
      title: 'Text 9:31',
      state: 'needs-you',
      line: 'Needs you · Any corrections?',
      redropStatuses: [200, 200],
      existingIds: [job.id, job.id],
      newJobs: [undefined, undefined],
      listed: [job.id],
      stagedDirs: [job.id],
      runs: 1,
    },
  })
})

test('clarifying questions stream quotes and support skip, answer, and Skip the rest (null) without cancelling', async () => {
  const w = await world()
  const questions = [
    { quote: 'I want to move the whole launch', question: 'Decided, or still a thought?' },
    { quote: 'the whole launch', question: 'The public launch, or just the beta?' },
    { quote: 'maybe go back to the Friday demos', question: 'Was that about the demos for the whole team?' },
  ]
  const answers: unknown[] = []
  w.options.run = async function* (_job, _files, signal) {
    let n = 0
    const ask = (request: PromptRequest): { event: RunEvent; answered: Promise<unknown> } => {
      let reply!: (answer: unknown) => void
      const answered = new Promise<unknown>((resolve) => {
        reply = resolve
      })
      signal.addEventListener('abort', () => reply(null), { once: true })
      return { event: { type: 'prompt', id: `p${++n}`, request, reply }, answered }
    }
    yield {
      type: 'plan',
      steps: [
        { id: 'writeup', label: 'Writing it up' },
        { id: 'questions', label: 'A few questions' },
        { id: 'file', label: 'Filing' },
      ],
      command: 'meeting:new',
      depth: 1,
    }
    yield {
      type: 'stage',
      id: 'questions',
      label: 'A few questions',
      detail: null,
      command: 'meeting:new',
      depth: 1,
    }
    for (const q of questions) {
      const prompt = ask({
        kind: 'text',
        prompt: {
          message: q.question,
          hint: [`“${q.quote}”`, 'Enter skips this one · Esc ends the questions'],
          placeholder: 'A phrase is enough',
        },
      })
      yield prompt.event
      const answer = await prompt.answered
      answers.push(answer)
      if (answer === null) break
    }
    yield { type: 'stage', id: 'file', label: 'Filing', detail: null, command: 'meeting:new', depth: 1 }
    return { ok: true, file: FILED }
  }
  const app = createTestHttpApp([path.join(w.notebook, 'time')], { imports: w.options })
  const form = new FormData()
  form.append('text', 'Jane Doe 10:32 AM\nAre we still on for Thursday?\n')
  const { job } = (await (await app.request('/import', { method: 'POST', body: form })).json()) as { job: ImportJob }
  await postJson(app, `/import/${job.id}/start`, { kind: 'meeting', when: job.suggestedWhen })

  const waitPrompt = async (id: string) => {
    const stream = await events(
      await app.request(`/import/${job.id}/events`),
      (event) => event.type === 'prompt' && event.prompt.id === id,
    )
    const found = stream.findLast((event) => event.type === 'prompt' && event.prompt.id === id)
    return found?.type === 'prompt' && found.prompt.kind === 'text' ? found.prompt.prompt : null
  }
  const firstPrompt = await waitPrompt('p1')
  await postJson(app, `/import/${job.id}/answer`, { promptId: 'p1', answer: '' })
  const secondPrompt = await waitPrompt('p2')
  await postJson(app, `/import/${job.id}/answer`, { promptId: 'p2', answer: 'Just the beta' })
  const thirdPrompt = await waitPrompt('p3')
  const skipRestRes = await postJson(app, `/import/${job.id}/answer`, { promptId: 'p3', answer: null })
  const settled = await events(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const finalJob = ((await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }).job

  assert({
    given: 'three clarifying questions answered with skip (empty), a phrase, and Skip the rest (null)',
    should:
      'stream quotes and placeholders, deliver each answer including null without cancelling, and file the result',
    actual: {
      firstQuote: firstPrompt?.hint?.[0],
      firstPlaceholder: firstPrompt?.placeholder,
      questionsSeen: [firstPrompt?.message, secondPrompt?.message, thirdPrompt?.message],
      skipRestStatus: skipRestRes.status,
      answers,
      streamedAnswers: settled.filter((event) => event.type === 'answered').map((event) => event.answer),
      finalState: finalJob.state,
      filed: finalJob.result?.file,
    },
    expected: {
      firstQuote: '“I want to move the whole launch”',
      firstPlaceholder: 'A phrase is enough',
      questionsSeen: questions.map((q) => q.question),
      skipRestStatus: 200,
      answers: ['', 'Just the beta', null],
      streamedAnswers: ['', 'Just the beta', null],
      finalState: 'done',
      filed: FILED,
    },
  })
})
