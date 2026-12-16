/**
 * The app, and what its pages read, kept for when the Mac is out of reach.
 *
 * A phone opens Sky from the Mac that runs it. On a plane, or with the Mac asleep, nothing answers,
 * and without a saved copy the app does not open at all. The worker (worker.ts) keeps the last page
 * shell, script and stylesheet the Mac served, and the Mac's last answer to each thing a page read,
 * and hands them back when the Mac does not answer.
 *
 * Keep the shell, script and stylesheet together for the lifetime of this worker. A new worker
 * stages its own set and waits until this one has no more pages. For the notebook's data, the Mac's
 * own answer wins whenever it comes. Most answers come within a moment, and then no copy is even looked
 * at. A slow answer is still an answer: the copy stands in only when a request fails, or when the
 * Mac stays silent to a small request sent beside it. A plain time limit on the request itself
 * could not tell a sleeping Mac from one that is rebuilding the script or writing a long document.
 *
 * A saved answer is marked as one, and the pages are told when the Mac goes out of reach and comes
 * back, so every screen can say what it is showing. Changes a page makes still go to the Mac
 * untouched; the day keeps its own for later (waiting.ts).
 */

import { APP_MARKER, BUILD_HEADER } from '../../protocol.ts'

/** The page every screen shares. */
export const SHELL = '/'

/** The app as kept: the shell and the two files it loads (renderAppHtml names the same two). */
export const SAVED: readonly string[] = [SHELL, '/_assets/main.js', '/_assets/main.css']

/** The open day, as Today reads it. */
export const OPEN_DAY = '/day'

/**
 * Reads that are only true the moment they are made: the clock, the service's own state, the day
 * review's prompt, and what is running now. A copy of one would be wrong, so none is kept.
 */
const LIVE = [
  /^\/clock\//,
  /^\/service\//,
  /^\/settings\/_api\/updates/,
  /^\/day-review\/_api\/status$/,
  /^\/day\/[^/]+\/mi\//,
  /^\/chat$/,
  /^\/import$/,
]

/** Reads that may say something about how an account signs in. Nothing of theirs is written to the device. */
const GUARDED = /connection|credential|secret|token|password|oauth|sign-?in|session/i

/** The header that marks an answer as a saved copy handed back in the Mac's place. */
export const SAVED_COPY = 'x-sky-saved'

/** A saved answer as the worker hands it back: what the Mac gave, marked as a copy. */
export function savedCopy(text: string): Response {
  return new Response(text, { headers: { 'content-type': 'application/json', [SAVED_COPY]: '1' } })
}

/** A small address, asked only to hear whether the Mac answers at all. */
export const SIGN_OF_LIFE = '/manifest.webmanifest'

/** How long the Mac may stay silent before a saved copy stands in. */
export const SILENT_MS = 3000

/** How long an answer is simply waited for. Past it, the copy is looked up and the Mac asked for a sign of life. */
export const QUICK_MS = 1000

/** How long that word is trusted, so the requests of one page load ask once. */
export const WORD_MS = 5000

/** The longest answer kept, in characters. A page's data is far shorter; a file's contents are not kept here. */
export const LONGEST_READ = 2_000_000

/** How many answers are kept; past it, the ones not refreshed for the longest go. */
export const MOST_ANSWERS = 1500

/** The worker's reach: the Mac, its saved copies, the pages, and a clock. Tests script all of it. */
export interface Reach {
  /** A production worker only uses the complete app staged for its own version. */
  build?: string
  fetch(request: Request | string, init?: RequestInit): Promise<Response>
  /** The app's own files, each kept whole as the Mac served it */
  app: {
    saved(path: string): Promise<Response | undefined>
    save(path: string, response: Response): Promise<void>
  }
  /** The Mac's last answer to each thing a page read, by its address with its query */
  reads: {
    saved(address: string): Promise<string | undefined>
    save(address: string, text: string): Promise<void>
  }
  wait(ms: number): Promise<void>
  /** A steady clock, in milliseconds */
  now(): number
  /** Tell a page that what it reads stopped coming from the Mac, or comes from it again */
  tell(page: string, away: boolean): void
}

/** The saved copy that can stand in for a request, and whether the request is that copy's own address. */
export interface StandIn {
  path: string
  /** A fresh answer to the copy's own address replaces the copy */
  own: boolean
  /** Something a page read, kept as text; absent for the app's own files */
  read?: boolean
}

/** What the worker looks at in a request. */
export type Asked = Pick<Request, 'method' | 'url' | 'mode' | 'destination'> & {
  headers: Pick<Headers, 'get' | 'has'>
}

/**
 * The copy that stands in for a request: its own for one of the app's files or for something a
 * page reads, the shell for a page (every screen starts from the same shell). Null leaves the
 * request alone: another site's, a write, a picture or a sound, a stream, or a read that is only
 * true the moment it is made.
 */
export function standInFor(request: Asked, origin: string): StandIn | null {
  if (request.method !== 'GET') return null
  const url = new URL(request.url)
  if (url.origin !== origin) return null
  if (SAVED.includes(url.pathname)) return { path: url.pathname, own: true }
  if (request.mode === 'navigate') return { path: SHELL, own: false }
  // What page code asks for itself. A picture, a sound or a script is the browser's own to fetch and keep.
  if (request.destination !== '' || url.pathname.startsWith('/_assets/')) return null
  // A stream of events, or a part of a file, is not an answer to keep.
  if (request.headers.get('accept')?.includes('text/event-stream') || request.headers.has('range')) return null
  if (LIVE.some((live) => live.test(url.pathname)) || GUARDED.test(url.pathname)) return null
  return { path: url.pathname + url.search, own: true, read: true }
}

/** A short print of a text: enough to tell an unchanged answer, and to name a file. */
export function printOf(text: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b + code, 0x85ebca6b) ^ (b >>> 13)
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

/**
 * The file an answer is kept in: the address made readable, and its print, since an address with a
 * query is not a file name. `/day/2030-04-08` is `day_2030-04-08~1a2b….answer`. Two addresses could
 * share a name, so the file also holds its address and is read only by that one (worker.ts).
 */
export function answerName(address: string): string {
  const readable = address
    .slice(1)
    .replace(/[^A-Za-z0-9.-]+/g, '_')
    .slice(0, 60)
  return `${readable || 'home'}~${printOf(address)}.answer`
}

/** Which kept answers to drop: any file that is not one, and past the limit the ones not refreshed for the longest. */
export function toDrop(files: ReadonlyArray<{ name: string; modified: number }>, most = MOST_ANSWERS): string[] {
  const strays = files.filter((file) => !file.name.endsWith('.answer')).map((file) => file.name)
  const answers = files.filter((file) => file.name.endsWith('.answer'))
  if (answers.length <= most) return strays
  // Down to four fifths, so the folder is not gone through again on the very next save.
  const oldest = answers.toSorted((a, b) => a.modified - b.modified).slice(0, answers.length - Math.floor(most * 0.8))
  return [...strays, ...oldest.map((file) => file.name)]
}

export function createSavedApp(reach: Reach) {
  /** The last word on whether the Mac answers */
  let word: { answers: boolean; until: number } | null = null
  let asking: Promise<boolean> | null = null
  /** What each open page was last told. A page opened later has heard nothing yet, whatever the others know. */
  const told = new Map<string, boolean>()
  /** A print of the last answer kept for each read, so one that has not changed is not written again */
  const prints = new Map<string, string>()

  const hear = (answers: boolean): void => {
    word = { answers, until: reach.now() + WORD_MS }
  }
  const recent = (): boolean | null => (word && reach.now() < word.until ? word.answers : null)

  /**
   * Whether the Mac answers: the recent word, else a small request of its own. A request that fails
   * outright says no without being remembered: with no connection the next one fails as fast, and a
   * Mac that is back is heard at once. Silence is remembered, so a page load waits it out once.
   */
  const macAnswers = (): Promise<boolean> => {
    const known = recent()
    if (known !== null) return Promise.resolve(known)
    asking ??= Promise.race([
      reach.fetch(SIGN_OF_LIFE, { cache: 'no-store' }).then(
        () => 'yes' as const,
        () => 'no' as const,
      ),
      // The request has been waited for a moment already; together they make the silence limit.
      reach.wait(SILENT_MS - QUICK_MS).then(() => 'silent' as const),
    ]).then((sign) => {
      asking = null
      if (sign !== 'no') hear(sign === 'yes')
      return sign === 'yes'
    })
    return asking
  }

  /** A page hears it once when what it reads stops coming from the Mac, and once when it does again. */
  const say = (standIn: StandIn, page: string, away: boolean): void => {
    if (!standIn.read || !page || told.get(page) === away) return
    // Pages come and go; forgetting them all now and then only costs a word said twice.
    if (told.size > 200) told.clear()
    told.set(page, away)
    reach.tell(page, away)
  }

  const copyOf = async (standIn: StandIn): Promise<Response | undefined> => {
    if (!standIn.read) return reach.app.saved(standIn.path)
    const text = await reach.reads.saved(standIn.path)
    return text === undefined ? undefined : savedCopy(text)
  }

  /** Keeps a good answer to a copy's own address. An error page must not become the app, or a day. */
  const keep = async (standIn: StandIn, response: Response): Promise<void> => {
    if (!standIn.own || !response.ok) return
    if (!standIn.read) return reach.app.save(standIn.path, response.clone())
    // Page data is JSON. A file's contents, or a stream, pass through without a copy.
    if (!(response.headers.get('content-type') ?? '').startsWith('application/json')) return
    // An answer that says it is far too long is not even read a second time here.
    if (Number(response.headers.get('content-length')) > LONGEST_READ * 4) return
    const text = await response.clone().text()
    if (text.length > LONGEST_READ) return
    // Pages ask again and again for answers that have not changed; those are not written again.
    const print = printOf(text)
    if (prints.get(standIn.path) === print) return
    await reach.reads.save(standIn.path, text)
    if (prints.size > MOST_ANSWERS) prints.clear()
    prints.set(standIn.path, print)
  }

  /**
   * The Mac's answer, or the saved copy when the Mac does not answer. `lasting` keeps the worker
   * running until a fresh answer is saved; it is called before anything is awaited, as a worker's
   * event requires. `page` is the page that asked, which is told what its reads are answered from.
   */
  function answer(
    request: Request,
    standIn: StandIn,
    lasting: (work: Promise<unknown>) => void,
    page = '',
  ): Promise<Response> {
    if (reach.build && !standIn.read && standIn.own) {
      // Never replace a script or stylesheet independently underneath a running page.
      return reach.app.saved(standIn.path).then(
        (saved) =>
          saved ??
          reach.fetch(request).then((response) => {
            if (response.headers.get(BUILD_HEADER) !== reach.build)
              throw new Error('The saved Sky build is incomplete.')
            return response
          }),
      )
    }
    const fresh = reach.fetch(request).then(async (response) => {
      if (!reach.build) return response
      if (response.status === 503 && response.headers.has('retry-after')) {
        // During the brief write pause, read saved data and let queued writes retry after startup.
        if (await copyOf(standIn)) throw new Error('Sky is upgrading.')
      }
      if (!standIn.own && response.ok && response.headers.get('content-type')?.startsWith('text/html')) {
        // Keep a route's address, but pair its shell with the script and CSS already in use.
        // Inspect only a short prefix. Documents and sign-in responses are separate pages.
        const reader = response.clone().body?.getReader()
        if (reader) {
          let prefix = ''
          const decoder = new TextDecoder()
          try {
            while (prefix.length < 512 && !prefix.includes(APP_MARKER)) {
              const { done, value } = await reader.read()
              if (done) break
              prefix += decoder.decode(value.subarray(0, 512), { stream: true })
            }
          } finally {
            void reader.cancel().catch(() => {})
          }
          if (prefix.includes(APP_MARKER)) {
            const shell = await reach.app.saved(SHELL)
            if (!shell) throw new Error('The saved Sky shell is incomplete.')
            return shell
          }
        }
      }
      return response
    })
    lasting(
      fresh
        .then((response) => {
          hear(true)
          return keep(standIn, response)
        })
        // A copy that could not be kept costs nothing now; the next good answer tries again.
        .catch(() => undefined),
    )
    /** The Mac's answer, or how the request failed. It never rejects, so each wait below can share it. */
    const mac = fresh.then(
      (response) => ({ response }),
      (error: unknown) => ({ error }),
    )
    const fromMac = (response: Response): Response => {
      say(standIn, page, false)
      return response
    }
    const fromCopy = (kept: Response): Response => {
      say(standIn, page, true)
      return kept
    }
    /** A request the page itself gave up on says nothing about the Mac, and wants no copy. */
    const givenUp = (): boolean => request.signal?.aborted === true

    return (async () => {
      // The Mac was silent a moment ago: its copy at once, so one page load waits out a silent Mac once.
      if (recent() === false) {
        const kept = await copyOf(standIn)
        if (kept) return fromCopy(kept)
      }
      // Most answers come within a moment, and then no copy is looked at and nothing else is asked.
      const first = await Promise.race([mac, reach.wait(QUICK_MS).then(() => null)])
      if (first && 'response' in first) return fromMac(first.response)
      if (first && givenUp()) throw first.error
      const kept = await copyOf(standIn)
      if (first) {
        // The request failed outright: there is no connection to the Mac.
        say(standIn, page, true)
        if (kept) return kept
        throw first.error
      }
      if (!kept) {
        // With nothing saved there is only the Mac to wait for.
        const late = await mac
        if ('response' in late) return fromMac(late.response)
        if (!givenUp()) say(standIn, page, true)
        throw late.error
      }
      const late = mac.then((settled) => {
        if ('response' in settled) return fromMac(settled.response)
        if (givenUp()) throw settled.error
        return fromCopy(kept)
      })
      // Whichever way the wait for a sign of life ends, a late failure of the request is already dealt with here.
      late.catch(() => undefined)
      return Promise.race([late, macAnswers().then((answers) => (answers ? late : fromCopy(kept)))])
    })()
  }

  /**
   * Saves the app's own files afresh; the worker starts only with all of them in hand. The open day
   * is read once here too: the page that starts the worker read its day before the worker could keep
   * it, and would otherwise have nothing saved until its next read. A day that cannot be read does
   * not hold the worker back.
   */
  async function saveAll(): Promise<void> {
    const files = await Promise.all(
      SAVED.map(async (path) => {
        // Past the browser's own cache: the copy must be what the Mac serves now.
        const response = await reach.fetch(path, {
          cache: 'reload',
          ...(reach.build ? { headers: { 'x-sky-stage': reach.build } } : {}),
        })
        if (!response.ok) throw new Error(`Could not save ${path} (${response.status}).`)
        if (reach.build && response.headers.get(BUILD_HEADER) !== reach.build)
          throw new Error('Sky changed during download. Retry the whole app.')
        return { path, response }
      }),
    )
    await Promise.all(files.map(({ path, response }) => reach.app.save(path, response)))
    await reach
      .fetch(OPEN_DAY, { cache: 'no-store' })
      .then((response) => keep({ path: OPEN_DAY, own: true, read: true }, response))
      .catch(() => undefined)
  }

  return { answer, saveAll }
}
