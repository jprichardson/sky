import { assert, test } from '#test'
import {
  answerName,
  type Asked,
  createSavedApp,
  LONGEST_READ,
  OPEN_DAY,
  QUICK_MS,
  type Reach,
  SAVED,
  SAVED_COPY,
  SHELL,
  SIGN_OF_LIFE,
  SILENT_MS,
  standInFor,
  toDrop,
  WORD_MS,
} from './savedApp.ts'

const ORIGIN = 'https://mac.example.ts.net'
const SCRIPT = '/_assets/main.js'
const DAY = '/day/2030-04-08'
const STREAKS = '/streaks/_api/report'
const never = new Promise<Response>(() => {})
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5))
const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'application/json' } })
const offline = () => Promise.reject(new TypeError('Failed to fetch'))

const asked = (path: string, more: Partial<Asked> & { accept?: string; range?: string } = {}): Asked => ({
  method: more.method ?? 'GET',
  url: path.startsWith('http') ? path : ORIGIN + path,
  mode: more.mode ?? 'cors',
  destination: more.destination ?? '',
  headers: new Headers({
    ...(more.accept ? { accept: more.accept } : {}),
    ...(more.range ? { range: more.range } : {}),
  }),
})

/** A Mac whose every answer the test scripts, what is kept so far, the waits under way, and what the pages were told. */
function scripted(
  answers: (path: string) => Promise<Response>,
  kept: { app?: Record<string, string>; reads?: Record<string, string>; build?: string } = {},
) {
  const app = new Map(Object.entries(kept.app ?? {}).map(([path, body]) => [path, new Response(body)]))
  const reads = new Map(Object.entries(kept.reads ?? {}))
  const requested: string[] = []
  const lookedUp: string[] = []
  const written: string[] = []
  const told: Array<boolean | [string, boolean]> = []
  const waits: Array<{ ms: number; done: () => void }> = []
  const clock = { now: 0 }
  const reach: Reach = {
    build: kept.build,
    fetch(request) {
      const url = typeof request === 'string' ? new URL(ORIGIN + request) : new URL(request.url)
      requested.push(url.pathname + url.search)
      return answers(url.pathname + url.search)
    },
    app: {
      saved: async (path) => app.get(path)?.clone(),
      save: async (path, response) => void app.set(path, response),
    },
    reads: {
      saved: async (address) => {
        lookedUp.push(address)
        return reads.get(address)
      },
      save: async (address, text) => {
        written.push(address)
        reads.set(address, text)
      },
    },
    wait: (ms) => new Promise<void>((done) => waits.push({ ms, done })),
    now: () => clock.now,
    // Most tests ask from one page; another page's word is recorded with its name.
    tell: (page, away) => void told.push(page === 'page-1' ? away : [page, away]),
  }
  const saved = createSavedApp(reach)
  const lasting: Promise<unknown>[] = []
  /** Lets every wait of that length run out */
  const pass = (ms: number) => {
    for (const wait of waits.splice(0).filter((wait) => (wait.ms === ms ? (wait.done(), false) : true)))
      waits.push(wait)
  }
  return {
    requested,
    lookedUp,
    written,
    told,
    clock,
    lasting,
    reads,
    saveAll: saved.saveAll,
    appCopy: async (path: string) => app.get(path)?.clone().text(),
    /** The moment an answer is simply waited for runs out */
    aMomentPasses: () => pass(QUICK_MS),
    /** The rest of the silence limit runs out */
    staysSilent: () => pass(SILENT_MS - QUICK_MS),
    ask: (path: string, more: { navigate?: boolean; signal?: AbortSignal; page?: string } = {}) => {
      const request = new Request(ORIGIN + path, { signal: more.signal })
      const standIn = standInFor(asked(path, { mode: more.navigate ? 'navigate' : 'cors' }), ORIGIN)!
      return saved.answer(request, standIn, (work) => lasting.push(work), more.page ?? 'page-1')
    },
    body: (response: Promise<Response>) => response.then((answer) => answer.text()),
  }
}

test('a worker stages one entire version and never mixes its files with an active page', async () => {
  const mac = scripted(
    async (path) => new Response('other', { headers: { 'x-sky-build': path === SCRIPT ? 'different' : 'staged' } }),
    { build: 'staged', app: { [SCRIPT]: 'verified' } },
  )
  const rejected = await mac.saveAll().then(
    () => false,
    () => true,
  )
  const script = await mac.body(mac.ask(SCRIPT))
  assert({
    given: 'a different SPA arrives while the worker is downloading the stylesheet',
    should: 'refuse installation, keep the verified script and leave the staged shell unpublished',
    actual: [rejected, script, await mac.appCopy(SHELL)],
    expected: [true, 'verified', undefined],
  })
})

test('the worker stands in for pages, the app’s files, and what pages read', () => {
  const standIn = (path: string, more?: Parameters<typeof asked>[1]) => standInFor(asked(path, more), ORIGIN)

  assert({
    given: 'the shell, the script and the stylesheet',
    should: 'stand in for each with its own copy, whatever the query',
    actual: [standIn('/', { mode: 'navigate' }), standIn('/?view=record', { mode: 'navigate' }), standIn(SCRIPT)],
    expected: [
      { path: SHELL, own: true },
      { path: SHELL, own: true },
      { path: SCRIPT, own: true },
    ],
  })

  assert({
    given: 'any other page of the app',
    should: 'stand in with the shell every page shares, without making it that page’s copy',
    actual: [standIn('/2030-04-08', { mode: 'navigate' }), standIn('/people/jane-doe', { mode: 'navigate' })],
    expected: [
      { path: SHELL, own: false },
      { path: SHELL, own: false },
    ],
  })

  assert({
    given: 'what a page reads: a day, a report, a report for a range, a chat',
    should: 'stand in for each with its own saved answer, the query being part of the address',
    actual: [standIn(DAY), standIn(STREAKS), standIn('/tracking/_api/report?days=30'), standIn('/chat/new/settings')],
    expected: [
      { path: DAY, own: true, read: true },
      { path: STREAKS, own: true, read: true },
      { path: '/tracking/_api/report?days=30', own: true, read: true },
      { path: '/chat/new/settings', own: true, read: true },
    ],
  })

  assert({
    given: 'reads that are only true the moment they are made, and one about how accounts sign in',
    should: 'leave each alone, so no copy of it is ever kept',
    actual: [
      standIn('/clock/_api/now'),
      standIn('/service/status'),
      standIn('/day-review/_api/status'),
      standIn('/chat'),
      standIn('/import'),
      standIn('/settings/_api/connections'),
    ],
    expected: [null, null, null, null, null, null],
  })

  assert({
    given: 'a write, another site, a picture, a stream of events, a part of a file, and another script',
    should: 'leave each request alone',
    actual: [
      standIn(`${DAY}/item`, { method: 'POST' }),
      standIn('https://example.com/', { mode: 'navigate' }),
      standIn('/favicon.png', { destination: 'image' }),
      standIn('/import/abc/events', { accept: 'text/event-stream' }),
      standIn(`${DAY}/files/talk.m4a`, { range: 'bytes=0-' }),
      standIn('/_assets/other.js'),
    ],
    expected: [null, null, null, null, null, null],
  })
})

test('a quick answer from the Mac is used, and kept, without a look at the copy', async () => {
  const mac = scripted(async () => json('{"streaks":"as the Mac has them"}'), {
    reads: { [STREAKS]: '{"streaks":"older"}' },
  })
  const answer = await mac.ask(STREAKS)
  await Promise.all(mac.lasting)

  assert({
    given: 'a Mac that answers a read at once',
    should: 'hand back its answer unmarked, keep it as the copy, never read the old copy, and ask for no sign of life',
    actual: [await answer.text(), answer.headers.has(SAVED_COPY), mac.reads.get(STREAKS), mac.lookedUp, mac.requested],
    expected: ['{"streaks":"as the Mac has them"}', false, '{"streaks":"as the Mac has them"}', [], [STREAKS]],
  })

  await mac.body(mac.ask(STREAKS))
  await Promise.all(mac.lasting)
  assert({
    given: 'the same answer again, as a page that asks over and over gets',
    should: 'not write the copy a second time',
    actual: mac.written,
    expected: [STREAKS],
  })
})

test('only page data is kept: not an error, not a file’s contents, not an answer too long', async () => {
  const mac = scripted(async (path) =>
    path === '/a'
      ? json('{"error":"Bundle failed"}', 500)
      : path === '/b'
        ? new Response('plain text', { headers: { 'content-type': 'text/markdown' } })
        : json(`"${'x'.repeat(LONGEST_READ)}"`),
  )
  const bodies = [await mac.body(mac.ask('/a')), await mac.body(mac.ask('/b')), (await mac.body(mac.ask('/c'))).length]
  await Promise.all(mac.lasting)

  assert({
    given: 'an error, an answer that is not JSON, and one longer than a page’s data ever is',
    should: 'pass each on to the page and keep none of them',
    actual: [bodies, mac.written],
    expected: [['{"error":"Bundle failed"}', 'plain text', LONGEST_READ + 2], []],
  })
})

test('with no connection the saved answer comes at once, marked, and the pages are told', async () => {
  const mac = scripted(offline, { reads: { [DAY]: '{"day":"as last saved"}' }, app: { [SHELL]: 'saved shell' } })
  const day = await mac.ask(DAY)

  assert({
    given: 'a read that fails outright, with a saved answer',
    should: 'hand back that answer marked as a copy, and tell the pages the Mac is out of reach',
    actual: [await day.text(), day.headers.get(SAVED_COPY), day.headers.get('content-type'), mac.told],
    expected: ['{"day":"as last saved"}', '1', 'application/json', [true]],
  })

  assert({
    given: 'another page opened, and a read this device never made',
    should: 'open the page from the saved shell, fail the read as the browser would, and not tell the pages twice',
    actual: [
      await mac.body(mac.ask('/people', { navigate: true })),
      await mac.ask('/people/_api').then(
        () => 'answered',
        (error: Error) => error.message,
      ),
      mac.told,
    ],
    expected: ['saved shell', 'Failed to fetch', [true]],
  })
})

test('a read the page itself gave up on brings no copy and no word', async () => {
  const gaveUp = new AbortController()
  gaveUp.abort()
  const mac = scripted(() => Promise.reject(new DOMException('The operation was aborted.', 'AbortError')), {
    reads: { [DAY]: '{"day":"as last saved"}' },
  })

  assert({
    given: 'a read cancelled by the page that made it',
    should: 'fail as it would without the worker, and say nothing about the Mac',
    actual: [
      await mac.ask(DAY, { signal: gaveUp.signal }).then(
        () => 'answered',
        (error: Error) => error.name,
      ),
      mac.told,
    ],
    expected: ['AbortError', []],
  })
})

test('a silent Mac is waited out once per page load', async () => {
  const mac = scripted(() => never, { reads: { [DAY]: '{"day":"saved"}', [STREAKS]: '{"streaks":"saved"}' } })
  const day = mac.body(mac.ask(DAY))
  let opened = false
  void day.then(() => (opened = true))
  await settle()
  mac.aMomentPasses()
  await settle()

  assert({
    given: 'a Mac that has not answered within a moment',
    should: 'ask it for a sign of life, and still be waiting',
    actual: [opened, mac.requested],
    expected: [false, [DAY, SIGN_OF_LIFE]],
  })

  mac.staysSilent()
  assert({
    given: 'the silence limit passing with no answer to the read or to the small request beside it',
    should: 'hand back the saved day and tell the pages',
    actual: [await day, mac.told],
    expected: ['{"day":"saved"}', [true]],
  })

  const before = mac.requested.filter((path) => path === SIGN_OF_LIFE).length
  assert({
    given: 'another read a moment later by that same page',
    should: 'come from its copy at once, without waiting or asking for a sign of life again',
    actual: [await mac.body(mac.ask(STREAKS)), mac.requested.filter((path) => path === SIGN_OF_LIFE).length - before],
    expected: ['{"streaks":"saved"}', 0],
  })

  mac.clock.now += WORD_MS + 1
  const later = mac.body(mac.ask(STREAKS))
  await settle()
  mac.aMomentPasses()
  await settle()
  assert({
    given: 'a read after that word has grown old',
    should: 'ask the Mac for a sign of life again',
    actual: mac.requested.filter((path) => path === SIGN_OF_LIFE).length - before,
    expected: 1,
  })
  mac.staysSilent()
  await later
})

test('a slow Mac is waited for, however long it takes', async () => {
  const report = Promise.withResolvers<Response>()
  const mac = scripted((path) => (path === SIGN_OF_LIFE ? Promise.resolve(json('{}')) : report.promise), {
    reads: { [STREAKS]: '{"streaks":"older"}' },
  })
  const read = mac.body(mac.ask(STREAKS))
  let answered = false
  void read.then(() => (answered = true))
  await settle()
  mac.aMomentPasses()
  await settle()
  mac.staysSilent()
  await settle()

  assert({
    given: 'a Mac that answers the small request while the read is still being worked out, past the silence limit',
    should: 'keep waiting for the Mac rather than hand out the older copy',
    actual: [answered, mac.told],
    expected: [false, []],
  })

  report.resolve(json('{"streaks":"worked out"}'))
  assert({
    given: 'the answer arriving',
    should: 'be what the page gets',
    actual: await read,
    expected: '{"streaks":"worked out"}',
  })
})

test('the pages hear it once when the Mac comes back', async () => {
  let reachable = false
  const mac = scripted((path) => (reachable ? Promise.resolve(json(`{"from":"${path}"}`)) : offline()), {
    reads: { [DAY]: '{"day":"saved"}', [STREAKS]: '{"streaks":"saved"}' },
  })
  await mac.ask(DAY)
  await mac.ask(STREAKS)
  reachable = true
  await mac.ask(DAY)
  await mac.ask(STREAKS)

  assert({
    given: 'two reads answered from copies, then two answered by the Mac',
    should: 'tell the page once that it is out of reach and once that it is back',
    actual: mac.told,
    expected: [true, false],
  })

  reachable = false
  await mac.ask(DAY)
  await mac.ask(STREAKS, { page: 'page-2' })
  await mac.ask(DAY, { page: 'page-2' })
  assert({
    given: 'the Mac out of reach again, and a second page opened only then',
    should: 'tell each page once: a page opened later has heard nothing, whatever the first one knows',
    actual: mac.told.slice(2),
    expected: [true, ['page-2', true]],
  })
})

test('the app’s own files are kept whole, and an error never becomes the app', async () => {
  const mac = scripted(async (path) => new Response(`fresh ${path}`), { app: { [SCRIPT]: 'old script' } })
  const body = await mac.body(mac.ask(SCRIPT))
  await Promise.all(mac.lasting)
  assert({
    given: 'a Mac that answers for the script',
    should: 'hand back its answer and keep it as the new copy',
    actual: [body, await mac.appCopy(SCRIPT)],
    expected: [`fresh ${SCRIPT}`, `fresh ${SCRIPT}`],
  })

  const broken = scripted(async () => new Response('Bundle failed', { status: 500 }), {
    app: { [SCRIPT]: 'good script' },
  })
  const error = await broken.body(broken.ask(SCRIPT))
  await Promise.all(broken.lasting)
  assert({
    given: 'a Mac that answers the script’s address with an error',
    should: 'show that error and leave the good copy in place',
    actual: [error, await broken.appCopy(SCRIPT)],
    expected: ['Bundle failed', 'good script'],
  })

  const away = scripted(offline, { app: { [SHELL]: 'saved shell', [SCRIPT]: 'saved script' } })
  assert({
    given: 'no connection, for the start page, another page and the script',
    should: 'answer each from the saved app, without a word to the pages: only what they read tells them',
    actual: [
      await away.body(away.ask('/', { navigate: true })),
      await away.body(away.ask('/2030-04-08', { navigate: true })),
      await away.body(away.ask(SCRIPT)),
      away.told,
    ],
    expected: ['saved shell', 'saved shell', 'saved script', []],
  })

  const other = scripted(async (path) => new Response(`fresh ${path}`), { app: { [SHELL]: 'saved shell' } })
  await other.body(other.ask('/made/report.pdf', { navigate: true }))
  await Promise.all(other.lasting)
  assert({
    given: 'a Mac that answers a page other than the start page',
    should: 'keep the shell as it was',
    actual: await other.appCopy(SHELL),
    expected: 'saved shell',
  })
})

test('the worker starts only with the whole app saved, and keeps the open day from the start', async () => {
  const mac = scripted(async (path) => (path === OPEN_DAY ? json('{"day":"open"}') : new Response(`fresh ${path}`)))
  await mac.saveAll()

  assert({
    given: 'a Mac that serves the shell, the script, the stylesheet and the open day',
    should: 'save the three files, and the day the starting page had already read',
    actual: [await Promise.all(SAVED.map((path) => mac.appCopy(path))), mac.reads.get(OPEN_DAY)],
    expected: [SAVED.map((path) => `fresh ${path}`), '{"day":"open"}'],
  })

  const noDay = scripted(async (path) => (path === OPEN_DAY ? json('{}', 404) : new Response(`fresh ${path}`)))
  assert({
    given: 'a Mac whose open day cannot be read',
    should: 'start all the same, with the app saved and no day',
    actual: [await noDay.saveAll().then(() => 'started'), await noDay.appCopy(SHELL), noDay.reads.get(OPEN_DAY)],
    expected: ['started', `fresh ${SHELL}`, undefined],
  })

  const broken = scripted(async (path) => new Response('Bundle failed', { status: path === SCRIPT ? 500 : 200 }))
  assert({
    given: 'a script that fails to build',
    should: 'refuse to start, naming the file, so the next visit tries again',
    actual: await broken.saveAll().then(
      () => 'started',
      (error: Error) => error.message,
    ),
    expected: `Could not save ${SCRIPT} (500).`,
  })
})

test('an answer’s file is named for its address, and the oldest make room', () => {
  const names = [
    answerName(DAY),
    answerName('/tracking/_api/report?days=30'),
    answerName('/tracking/_api/report?days=7'),
  ]
  assert({
    given: 'a day, and one report asked for two ranges',
    should: 'give each a readable name of its own that is safe as a file name',
    actual: [
      names.map((name) => name.replace(/~[0-9a-f]{16}\.answer$/, '~….answer')),
      new Set(names).size,
      names.every((name) => /^[A-Za-z0-9._~-]+$/.test(name)),
    ],
    expected: [
      ['day_2030-04-08~….answer', 'tracking_api_report_days_30~….answer', 'tracking_api_report_days_7~….answer'],
      3,
      true,
    ],
  })

  const files = [
    { name: 'day.json', modified: 9 },
    { name: 'a~1.answer', modified: 3 },
    { name: 'b~2.answer', modified: 1 },
    { name: 'c~3.answer', modified: 2 },
    { name: 'd~4.answer', modified: 4 },
    { name: 'e~5.answer', modified: 5 },
  ]
  assert({
    given: 'a folder within its limit, and the same folder one answer over a limit of four',
    should: 'drop only what is not an answer, then also the answers not refreshed for the longest',
    actual: [toDrop(files, 5), toDrop(files, 4)],
    expected: [['day.json'], ['day.json', 'b~2.answer', 'c~3.answer']],
  })
})
