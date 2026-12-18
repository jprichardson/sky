/**
 * Hono app factory for the notebook service.
 *
 * Used by both run.ts (production) and server.ts (testing).
 */

import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { YogaServerInstance } from 'graphql-yoga'
import { Hono } from 'hono'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { CalendarSchedulerHost } from '#lib/calendarScheduler/types.ts'
import { createDictationNames, type DictationNames } from '#lib/dictation/names.ts'
import type { MostImportantAI } from '#lib/mostImportant/types.ts'
import { planningDate } from '#lib/nbfs/taskDestination.ts'
import { createGrammar } from '#lib/proofread/grammar.ts'
import { createSpelling } from '#lib/proofread/spelling.ts'
import { dayReviewConfig, loadSkyConfig, proofreadConfig, remindersConfig } from '#shared/config/loader.ts'
import type { DayReviewConfig } from '#shared/config/types.ts'
import { createChatActivityReader } from '#shared/models/Chat/ChatStore/dayActivity.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import type { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  APP_ICONS,
  APP_ICONS_DIR,
  APP_MANIFEST,
  assetBody,
  getThemeAsset,
  OFFLINE_WORKER,
  renderAppHtml as renderShell,
} from '../../web/bundle.ts'
import { API_HEADER, API_VERSION, BUILD_HEADER, SUPPORTED_QUEUES } from '../../web/protocol.ts'
import { parseDocumentPageRequests, readDocumentPages } from '../context/document.ts'
import { resolveContext } from '../context/mod.ts'
import * as jsend from '../jsend.ts'
import { createContactLookup, createScoreLookup } from '../scoring/contacts.ts'
import type { Store } from '../store.ts'
import { createAgentRoutes } from './agents/mod.ts'
import type { KeepOptions } from './attachments/keep.ts'
import { attachmentCandidates } from './attachments/mod.ts'
import { createAttachmentRoutes } from './attachments/routes.ts'
import { serveVideo } from './attachments/serveVideo.ts'
import { type AutomationsRoutesOptions, createAutomationRoutes } from './automations/mod.ts'
import { type ChatRoutesOptions, createChatRoutes } from './chat/mod.ts'
import { type ClockRoutesOptions, createClockRoutes } from './clock/mod.ts'
import { collections } from './collections/mod.ts'
import { createDayRoutes } from './day/mod.ts'
import { loadOwnerNames } from './day/record.ts'
import { createReviewRoutes } from './day/review/routes.ts'
import type { ReviewRuntime } from './day/review/types.ts'
import { createDayScheduleHost } from './day/schedule.ts'
import { createExplorerRoutes, explorerHref } from './explorer/mod.ts'
import { type ExtensionRoutesOptions, createExtensionRoutes } from './extensions/routes.ts'
import { createFutureRoutes, type FutureRoutesOptions } from './future/mod.ts'
import { searchNotebook } from './home/mod.ts'
import { createImportRoutes, type ImportRoutesOptions } from './import/mod.ts'
import { createImportSourceFilesHost } from './import/sourceFiles.ts'
import { createJournalRoutes, type JournalOptions } from './journal/mod.ts'
import { createLinks } from './links/mod.ts'
import { localRequestsOnly } from './localRequest.ts'
import { createMadeRoutes, type MadeRoutesOptions } from './made/mod.ts'
import {
  decodeRoutePath,
  exportMarkdownPreviewPdf,
  MarkdownSaveConflictError,
  readMarkdownContent,
  resolveMarkdownPreviewRequest,
  saveMarkdownContent,
  isPathWithinRoot,
  isPathWithinRoots,
} from './markdown-preview/mod.ts'
import { createMeetingRoutes } from './meetings/mod.ts'
import { type OutboxRoutesOptions, createOutboxRoutes } from './outbox/mod.ts'
import { createPeopleRoutes } from './people/mod.ts'
import { createPeopleStore } from './people/store.ts'
import { profileHref, type PeopleOptions } from './people/types.ts'
import { createPlacesRoutes } from './places/mod.ts'
import { createPlacesStore } from './places/store.ts'
import type { PlacesOptions } from './places/types.ts'
import { createProofreadRoutes, type ProofreadRoutesOptions } from './proofread/mod.ts'
import { createRecurringRoutes } from './recurring/mod.ts'
import { RecurringStore } from './recurring/store.ts'
import { createSearchRoutes } from './search/mod.ts'
import { createSettingsRoutes, type SettingsRoutesOptions } from './settings/mod.ts'
import { createStreaksRoutes, type StreaksRoutesOptions } from './streaks/mod.ts'
import { createTrackingRoutes, type TrackingRoutesOptions } from './tracking/mod.ts'
import {
  backlinksOf,
  COMPLETION_KINDS,
  complete,
  type CompletionKind,
  resolveNames,
  scoresFrom,
  suggest,
  vocabularyOf,
} from './vocabulary/mod.ts'
import { createVoiceRoutes, type VoiceRoutesOptions } from './voice/mod.ts'
import { createWeekRoutes, type WeekCommands } from './week/mod.ts'
import { createWhiteboardRoutes } from './whiteboard/mod.ts'
import { createWorkstreamFileRoutes } from './workstreams/files.ts'
import { createWorkstreamRoutes, type WorkstreamsRoutesOptions } from './workstreams/mod.ts'

/**
 * Options for creating the HTTP app.
 */
export interface HttpHandlerOptions {
  /** Optional notebook clock, shared by day and week planning. */
  now?: () => ZonedDateTime
  /** Store instance for data access */
  store: Store
  /** GraphQL yoga instance */
  yoga: YogaServerInstance<object, object>
  /** MarkdownStore for context resolution (null if not ready) */
  markdownStore: MarkdownStore | null
  /** Base notebook directory that preview paths are relative to */
  markdownBaseDir: string
  /** Directories containing markdown files that can be previewed */
  markdownDirs: string[]
  /** Additional route handlers (e.g., /site-html for production) */
  customRoutes?: Map<string, (req: Request) => Promise<Response>>
  /** The browser's chat host; absent, /chat is not served */
  chat?: ChatRoutesOptions
  /** The browser's voice host; absent, /voice is not served */
  voice?: VoiceRoutesOptions
  /** The settings page's host; absent, /settings/_api is not served */
  settings?: SettingsRoutesOptions
  /** The clock page's host; absent, /clock/_api is not served */
  clock?: ClockRoutesOptions
  meetings?: CalendarSchedulerHost
  mostImportant?: MostImportantAI
  /** Test seam: production reads the notebook's names from the stores below */
  dictation?: DictationNames
  /** Test seam: production checks spelling with Harper and the notebook's own names, and grammar with a model */
  proofread?: ProofreadRoutesOptions
  needsResponse?: import('./day/needsResponse.ts').ServiceNeedsResponseHost
  todoPriority?: import('./day/mod.ts').DayRoutesOptions['todoPriority']
  reminderPriority?: import('./day/mod.ts').DayRoutesOptions['reminderPriority']
  journal?: JournalOptions
  /** The automations page's host; absent, /automations/_api is not served */
  automations?: AutomationsRoutesOptions
  agents?: AgentsHost
  collectionsService?: ReturnType<typeof collections>
  outbox?: OutboxRoutesOptions
  /** Installed extensions and their commands, for the extensions' screens; absent, /extensions/_api is not served */
  extensions?: ExtensionRoutesOptions
  people?: PeopleOptions
  places?: PlacesOptions
  workstreams?: WorkstreamsRoutesOptions
  dayReview?: ReviewRuntime
  /** Test seam — production reads `~/.sky/config.jsonc` live. */
  dayReviewSettings?: () => DayReviewConfig
  /** Test seam — production reads `~/.sky/config.jsonc` live. */
  remindersSettings?: () => import('#shared/config/types.ts').RemindersConfig
  tracking?: TrackingRoutesOptions
  streaks?: StreaksRoutesOptions
  /** What Sky has made, for the Sky Made page; without it the page says it is unavailable */
  made?: MadeRoutesOptions
  future?: FutureRoutesOptions
  /** The week page's command host; without it the page reads, but starts, ends and creates nothing */
  week?: WeekCommands
  /** The file-import host — a transcript or recording dropped on the day; absent, /import is not served */
  imports?: ImportRoutesOptions
  /** The owner's email addresses, for the day page's messages; absent, only the owner's names count */
  ownerAddresses?: () => Promise<string[]>
  /** The user-data directory: day attachments and the media mirror of the notebook's directories (CLP-16) */
  userDataDir: string
  /** Where a file's original is looked for before its bytes are copied in: the Desktop and Downloads, then Spotlight, unless said */
  keep?: KeepOptions
  /** Where a deleted file goes — the Mac's Trash by default; a test points this at its own folder */
  trashDir?: string
}

/**
 * Create a Hono app with all service routes.
 */
export function createHttpApp(options: HttpHandlerOptions): Hono {
  const renderAppHtml = (title: string) => renderShell(title, options.agents?.identity())
  const {
    store,
    yoga,
    markdownStore,
    markdownBaseDir,
    markdownDirs,
    customRoutes,
    chat,
    voice,
    settings,
    clock,
    automations,
    week,
    imports,
    userDataDir,
    keep,
    trashDir,
  } = options

  const app = new Hono()
  const links = createLinks(markdownStore, markdownBaseDir, markdownDirs, {
    scores: () => scoresFrom(store.getPeopleWithScores(), store.getOrganizationsWithScores(), []),
    owner: async () => (await loadOwnerNames(chat?.aboutMePath))[0],
  })
  const importRoutes = imports
    ? createImportRoutes({
        ...imports,
        links: links.host,
        sourceFiles:
          imports.sourceFiles ?? createImportSourceFilesHost({ markdownBaseDir, userDataDir, keep, trashDir }),
      })
    : null
  const placesStore =
    options.places && markdownStore
      ? createPlacesStore(markdownStore, markdownBaseDir, markdownDirs, options.places)
      : null
  const peopleOptions = options.people
    ? {
        ...options.people,
        filesRoot: options.people.filesRoot ?? path.join(userDataDir, 'files'),
      }
    : undefined
  const profiles =
    peopleOptions && markdownStore
      ? createPeopleStore(markdownStore, markdownBaseDir, markdownDirs, {
          ...peopleOptions,
          // A person saved with a location that is not a saved place yet gets the place saved too
          addPlace: placesStore ? async (text) => (await placesStore.addLocationNamed(text))?.ref ?? null : undefined,
          scores:
            peopleOptions.scores ??
            (() => scoresFrom(store.getPeopleWithScores(), store.getOrganizationsWithScores(), [])),
        })
      : null

  const collectionService =
    options.collectionsService ??
    collections({
      base: markdownBaseDir,
      roots: markdownDirs,
      store: markdownStore,
      scoreFor: createScoreLookup(options.store),
      data: userDataDir,
      host: options.agents,
      trashDir,
    })
  app.route('/shared', collectionService.connections)

  // Sky's own pages and programs on this Mac; see localRequest.ts
  app.use('*', localRequestsOnly())
  app.use('*', async (c, next) => {
    const api = c.req.header(API_HEADER)
    if (api !== undefined && api !== String(API_VERSION)) {
      return c.json(
        { error: 'This version of Sky cannot read the request. Keep it on this device for review.', review: true },
        409,
      )
    }
    c.header(API_HEADER, String(API_VERSION))
    await next()
  })
  app.get('/service/compatibility', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ api: API_VERSION, queue: SUPPORTED_QUEUES })
  })

  app.route(
    '/recurring/_api',
    createRecurringRoutes(
      new RecurringStore(
        {
          notebookDir: markdownBaseDir,
          timeDir: chat?.timeDir ?? path.join(markdownBaseDir, 'time'),
          stateDir: path.join(userDataDir, 'state/recurring'),
        },
        options.now ? () => planningDate(options.now!()) : undefined,
      ),
    ),
  )

  app.route(
    '/journal/_api',
    createJournalRoutes(
      {
        notebookDir: markdownBaseDir,
        timeDir: chat?.timeDir ?? path.join(markdownBaseDir, 'time'),
        stateDir: path.join(userDataDir, 'state/journal'),
      },
      options.journal,
      options.now,
    ),
  )

  app.route(
    '/whiteboard/_api',
    createWhiteboardRoutes({
      markdownBaseDir,
      timeDir: chat?.timeDir ?? path.join(markdownBaseDir, 'time'),
      markdownStore,
    }),
  )

  // Spelling and grammar for every rich text input. The people, organizations and projects the notebook names
  // are known words; grammar goes to a model and is skipped when the model is down.
  app.route(
    '/proofread/_api',
    createProofreadRoutes(
      options.proofread ?? {
        spelling: createSpelling({
          names: () => [
            ...store.getPeopleWithScores().map((person) => person.name),
            ...store.getOrganizationsWithScores().map((org) => org.name),
            ...(markdownStore?.projects
              .getAll()
              .getAllItems()
              .map(({ doc }) => doc.name) ?? []),
          ],
          wordsFile: path.join(userDataDir, 'state/proofread/words.json'),
        }),
        grammar: createGrammar(),
        settings: () => proofreadConfig(loadSkyConfig()),
      },
    ),
  )

  // GraphQL HTTP queries (WebSocket upgrades handled at server level)
  app.all('/graphql', async (c) => {
    return await yoga.handleRequest(c.req.raw, {})
  })

  // Chat over HTTP: a session per thread, each turn streamed as SSE — and
  // the day the threads live in
  const chatRoutes = chat ? createChatRoutes(chat) : undefined
  if (chat && chatRoutes) {
    app.route('/chat', chatRoutes)
    options.needsResponse?.connectChats?.(chatRoutes.liveChats)
    const readDayReviewSettings = options.dayReviewSettings ?? (() => dayReviewConfig(loadSkyConfig()))
    const dayOptions = {
      chatActivity: createChatActivityReader({
        timeDir: chat.timeDir,
        baseDir: markdownBaseDir,
        documents: markdownStore
          ? () => markdownStore.time.paths.map((file) => ({ path: file, doc: markdownStore.time.findByPath(file)! }))
          : undefined,
      }),
      markdownBaseDir,
      timeDir: chat.timeDir,
      aboutMePath: chat.aboutMePath,
      ownerAddresses: options.ownerAddresses,
      today: options.now ? () => options.now!().plainDateTime.plainDate : undefined,
      planningToday: options.now ? () => planningDate(options.now!()) : undefined,
      now: options.now,
      // Start on the day page runs the same in-process day:start as the week page.
      commands: week,
      files: { userDataDir, timeDir: chat.timeDir, markdownBaseDir, trashDir },
      schedule: createDayScheduleHost({
        timeDir: chat.timeDir,
        markdownBaseDir,
        people: markdownStore?.people,
        scores: store,
        aboutMePath: chat.aboutMePath,
      }),
      workstreams: options.workstreams?.store,
      mostImportant: options.mostImportant,
      // Live dictation hears the notebook's own names: the people and companies it scores, and its projects.
      dictation:
        options.dictation ??
        createDictationNames({
          people: () => store.getPeopleWithScores(),
          orgs: () => store.getOrganizationsWithScores(),
          projects: () =>
            markdownStore?.projects
              .getAll()
              .getAllItems()
              .map(({ doc }) => doc.name) ?? [],
          today: options.now ? () => options.now!().plainDateTime.plainDate : undefined,
        }),
      needsResponse: options.needsResponse,
      dayReviewSettings: readDayReviewSettings,
      reminders: {
        stateDir: path.join(userDataDir, 'state'),
        remindersFile: path.join(chat.timeDir, 'reminders.md'),
        settings: options.remindersSettings ?? (() => remindersConfig(loadSkyConfig())),
      },
      refreshSummary: options.dayReview
        ? (ymd: string, signal: AbortSignal) => options.dayReview!.summarize(ymd, signal, { force: true })
        : undefined,
      todoPriority: options.todoPriority,
      reminderPriority: options.reminderPriority,
    }
    const dayRoutes = createDayRoutes(dayOptions)
    app.route('/day', dayRoutes)
    if (options.dayReview)
      app.route(
        '/day-review/_api',
        createReviewRoutes({
          day: dayOptions,
          dayRoutes,
          decisions: options.future?.review,
          stateDir: path.join(userDataDir, 'state/day-review'),
          runtime: options.dayReview,
          reminderRollover: () => remindersConfig(loadSkyConfig()).autoRollover,
          dayReviewSettings: readDayReviewSettings,
          tracking: options.tracking?.store,
          streaks: options.streaks?.store,
          chats: {
            list: async () => {
              const response = await chatRoutes.request('/')
              return ((await response.json()) as { threads: import('./chat/mod.ts').ThreadSummary[] }).threads
            },
            close: async (id) => {
              const response = await chatRoutes.request(`/${encodeURIComponent(id)}/end`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ save: true }),
              })
              const result = (await response.json().catch(() => ({}))) as {
                message?: string
                saved?: { path: string; aborted?: { reason: string } }
              }
              if (result.saved?.aborted)
                throw new Error(
                  `${result.saved.aborted.reason} A recovery copy was kept at ${result.saved.path}. Refresh the review to check the chat's current state.`,
                )
              if (!response.ok)
                throw new Error(result.message ?? 'The chat could not be saved. Open it to review the problem.')
            },
          },
          schedule: dayOptions.schedule,
          imports: importRoutes
            ? async () => {
                const response = await importRoutes.request('/')
                const body = (await response.json()) as { imports: import('./import/jobs.ts').ImportJob[] }
                return body.imports
              }
            : undefined,
        }),
      )
    // The week the days live in: its days, its plan, what waits for the next one. The page itself is /week, below.
    app.route(
      '/week/_api',
      createWeekRoutes({
        markdownBaseDir,
        timeDir: chat.timeDir,
        commands: week,
        now: options.now,
        captureStateDir: path.join(userDataDir, 'week-capture'),
        taskStateDir: options.workstreams?.store.stateDir,
      }),
    )
  }

  // Voice over the web: the browser holds the call; the service mints its
  // secret and runs its tools. The page itself is /voice, below.
  if (voice) {
    app.route(
      '/voice',
      createVoiceRoutes({
        ...voice,
        openChat: chatRoutes?.openVoice,
        fileResult: chatRoutes?.fileBackgroundResult,
      }),
    )
  }

  // The settings page's data: the configuration as the service reads it.
  // The page itself is /settings, below.
  if (settings) {
    app.route('/settings/_api', createSettingsRoutes(settings))
  }
  if (peopleOptions) {
    app.route('/people/_api', createPeopleRoutes(profiles, peopleOptions))
  }
  if (options.places) {
    app.route('/places/_api', createPlacesRoutes(placesStore, options.places))
  }

  // The clock page's data: the two clocks and the converter. The page itself is /clock, below.
  if (clock) {
    app.route('/clock/_api', createClockRoutes(clock))
  }
  if (options.meetings) {
    const calendar = createMeetingRoutes(options.meetings)
    app.route('/calendar/_api', calendar)
    app.route('/meetings/_api', calendar)
  }

  app.route('/collections/_api', collectionService.routes)
  app.on(
    'GET',
    [
      '/collections',
      '/collections/new',
      '/collections/connections',
      '/collections/share',
      '/collections/view/:id',
      '/collections/edit/:id',
    ],
    (c) => c.html(renderAppHtml('sky · Collections')),
  )
  if (options.agents) app.route('/agents/_api', createAgentRoutes(options.agents, options.workstreams))

  // The automations page's data: the status report. The page itself is /automations, below.
  if (automations) {
    app.route('/automations/_api', createAutomationRoutes(automations))
  }
  if (options.outbox) app.route('/outbox/_api', createOutboxRoutes(options.outbox))
  if (options.extensions) app.route('/extensions/_api', createExtensionRoutes(options.extensions))
  if (options.workstreams) {
    app.route('/workstreams/_api', createWorkstreamRoutes(options.workstreams))
    app.route('/', createWorkstreamFileRoutes(options.workstreams.store, contentTypeOf, keep, userDataDir))
  }
  if (options.tracking) app.route('/tracking/_api', createTrackingRoutes(options.tracking))
  if (options.streaks) app.route('/streaks/_api', createStreaksRoutes(options.streaks))
  if (options.made) app.route('/made/_api', createMadeRoutes(options.made))
  if (options.future) app.route('/future/_api', createFutureRoutes(options.future))

  // A file dropped on the day: the upload, its read-back, the run, its questions.
  // A navigation opens the page; a fetch of the same path reads the job.
  app.get('/import/:id{[0-9a-f-]+}', (c, next) =>
    c.req.header('accept')?.includes('text/html') ? c.html(renderAppHtml('sky')) : next(),
  )
  if (importRoutes) app.route('/import', importRoutes)

  // Context resolution endpoint (GraphQL query + relationship traversal).
  // People come ranked by interaction score, each with a line on how much you're in touch.
  const contextScores = { scoreFor: createScoreLookup(options.store), contactOf: createContactLookup(options.store) }
  app.post('/context', async (c) => {
    if (!markdownStore) {
      return c.json(jsend.fail({ message: 'MarkdownStore not ready' }), 503)
    }

    try {
      const { query, depth = 1 } = await c.req.json<{ query: string; depth?: number }>()
      if (!query || typeof query !== 'string') {
        return c.json(jsend.fail({ message: 'Missing required field: query' }), 400)
      }

      const result = await resolveContext(query, depth, markdownStore, contextScores)
      return c.json(jsend.success(result))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return c.json(jsend.fail({ message }), 400)
    }
  })

  // Pages of a document's text for a model: HTML comments stripped, offsets in
  // that text, stamped with its digest. The one reader every model-facing
  // tool pages through (see service/docs/README.md).
  app.post('/context/document', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json(jsend.fail({ message: 'Body must be JSON' }), 400)
    }
    const requests = parseDocumentPageRequests(body)
    if (!requests) {
      return c.json(
        jsend.fail({ message: 'Expected { requests: [{ path, offset?, length?, find? }] }, 1 to 200' }),
        400,
      )
    }
    return c.json(jsend.success({ pages: await readDocumentPages(markdownBaseDir, requests) }))
  })

  // Custom routes (e.g., /site-html in production)
  if (customRoutes) {
    for (const [routePath, handler] of customRoutes) {
      app.all(routePath, async (c) => {
        return handler(c.req.raw)
      })
    }
  }

  // REST endpoints
  app.get('/people.json', (c) => {
    return c.json(
      jsend.success({
        people: Array.from(store.people).toSorted(),
      }),
    )
  })

  app.get('/orgs.json', (c) => {
    return c.json(
      jsend.success({
        organizations: Array.from(store.organizations).toSorted(),
      }),
    )
  })

  app.get('/tags.json', (c) => {
    return c.json(
      jsend.success({
        tags: Array.from(store.tags).toSorted(),
      }),
    )
  })

  app.get('/tag-words.json', (c) => {
    const tags = Array.from(store.tags).toSorted()
    const wordSet = new Set<string>()
    tags.forEach((tag) => {
      if (tag.includes('/')) {
        const tokens = tag.split('/')
        tokens.forEach((t) => wordSet.add(t.toLowerCase()))
      } else {
        wordSet.add(tag.toLowerCase())
      }
    })

    return c.json(
      jsend.success({
        words: Array.from(wordSet).toSorted(),
      }),
    )
  })

  app.get('/info.json', (c) => {
    return c.json(jsend.success({ message: 'Future home for info' }))
  })

  // The file's data API. The file pages themselves are the explorer's; see below.
  app.get('/docs/_api/content/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/content/')
    const previewRequest = resolveMarkdownPreviewRequest(fileParam, undefined, markdownBaseDir, markdownDirs)
    if (!previewRequest.ok) {
      return c.json({ message: previewRequest.message }, previewRequest.status)
    }

    try {
      const snapshot = await readMarkdownContent(previewRequest.value.filePath)
      if (c.req.query('meta') === '1') {
        return c.json({
          relativePath: previewRequest.value.relativePath,
          version: snapshot.version,
        })
      }

      return c.json({
        relativePath: previewRequest.value.relativePath,
        version: snapshot.version,
        content: snapshot.content,
      })
    } catch (err) {
      const error = err as NodeJS.ErrnoException
      if (error?.code === 'ENOENT') {
        return c.json({ message: 'Markdown file not found' }, 404)
      }

      const message = err instanceof Error ? err.message : String(err)
      return c.json({ message }, 500)
    }
  })

  app.route('/docs/_api/links', links.routes)

  // What the front matter panel completes from: people, orgs, projects, places and documents by
  // name, tags with counts, and — per top-level directory — the keys in use and a key's values.
  app.get('/docs/_api/complete', async (c) => {
    if (!markdownStore) return c.json({ items: [] })
    const kind = c.req.query('kind') ?? ''
    if (!COMPLETION_KINDS.has(kind)) return c.json({ message: 'Unknown completion kind' }, 400)
    const limit = Number.parseInt(c.req.query('limit') ?? '', 10)
    // A notebook with no started day yet (fresh install, a test's temp tree)
    // cannot compute notebook-now — complete without the recency anchor
    // rather than failing the whole panel.
    let today: string | undefined
    try {
      today = fetchNowSync().plainDateTime.plainDate.toString()
    } catch {
      today = undefined
    }
    const items = complete(
      await vocabularyOf(markdownStore, path.resolve(markdownBaseDir)),
      {
        kind: kind as CompletionKind,
        query: c.req.query('q') ?? '',
        key: c.req.query('key'),
        dir: c.req.query('dir'),
        limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : undefined,
      },
      scoresFrom(store.getPeopleWithScores(), store.getOrganizationsWithScores(), store.getTagsWithScores()),
      today,
    )
    return c.json({ items })
  })

  // What points at a document (rel, who, from, to, cc, org, where), newest first.
  app.get('/docs/_api/backlinks', (c) => {
    if (!markdownStore) return c.json({ items: [], total: 0 })
    const target = c.req.query('path') ?? ''
    if (!target || path.isAbsolute(target) || target.includes('..')) return c.json({ message: 'Missing path' }, 400)
    const items = backlinksOf(markdownStore, path.resolve(markdownBaseDir), path.normalize(target))
    const limit = Number.parseInt(c.req.query('limit') ?? '', 10)
    return c.json({ items: Number.isFinite(limit) && limit > 0 ? items.slice(0, limit) : items, total: items.length })
  })

  // Where the names in a document's front matter point — its chips become links.
  app.post('/docs/_api/resolve', async (c) => {
    if (!markdownStore) return c.json({ resolved: {} })
    const body = (await c.req.json().catch(() => null)) as { names?: unknown; path?: unknown } | null
    const names = Array.isArray(body?.names)
      ? body.names.filter((name): name is string => typeof name === 'string').slice(0, 500)
      : []
    const base = path.resolve(markdownBaseDir)
    const source =
      typeof body?.path === 'string' && !path.isAbsolute(body.path) ? path.resolve(base, body.path) : undefined
    return c.json({ resolved: await resolveNames(markdownStore, base, names, source) })
  })

  // Who a name on a chip may mean when the notebook has no one by it — the likeliest by score first.
  app.get('/docs/_api/suggest', async (c) => {
    if (!markdownStore) return c.json({ items: [] })
    const items = suggest(
      await vocabularyOf(markdownStore, path.resolve(markdownBaseDir)),
      c.req.query('name') ?? '',
      scoresFrom(store.getPeopleWithScores(), [], []),
    )
    return c.json({ items })
  })

  // A file beside a document — in the notebook, in the media mirror of the document's directory,
  // or, for a day document, in the day's attachments (IMG-1, CLP-16).
  app.get('/docs/_api/file/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/file/')
    if (!fileParam || path.isAbsolute(fileParam)) return c.json({ message: 'Missing file path' }, 400)
    const base = path.resolve(markdownBaseDir)
    const relativePath = path.normalize(fileParam)
    const filePath = path.resolve(base, relativePath)
    if (!isPathWithinRoot(filePath, base) || !isPathWithinRoots(filePath, markdownDirs)) {
      return c.json({ message: 'Requested file is outside the notebook' }, 403)
    }
    const media = path.resolve(userDataDir)
    const candidates = [
      filePath,
      ...attachmentCandidates(relativePath, media, c.req.query('document')).filter((candidate) =>
        isPathWithinRoot(candidate, media),
      ),
    ]
    for (const candidate of candidates) {
      try {
        const video = await serveVideo(c, candidate)
        if (video) return video
        const data = await readFile(candidate)
        return c.body(data, 200, { 'content-type': contentTypeOf(candidate), 'cache-control': 'no-cache' })
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') continue
        return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
      }
    }
    return c.json({ message: 'File not found' }, 404)
  })

  // A file kept beside a document (CLP-16) — pasted into the editor, or added from the rail: the
  // bytes as a copy, or the original moved in when this Mac has it.
  app.route('/', createAttachmentRoutes({ markdownBaseDir, markdownDirs, userDataDir, keep }))

  app.put('/docs/_api/content/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/content/')
    const previewRequest = resolveMarkdownPreviewRequest(fileParam, undefined, markdownBaseDir, markdownDirs)
    if (!previewRequest.ok) {
      return c.json({ message: previewRequest.message }, previewRequest.status)
    }

    try {
      const payload = await c.req.json<{
        content?: unknown
        version?: unknown
        force?: unknown
      }>()

      if (typeof payload.content !== 'string') {
        return c.json({ message: 'Missing required field: content' }, 400)
      }

      if (payload.version != null && typeof payload.version !== 'number') {
        return c.json({ message: 'Expected version to be a number' }, 400)
      }

      const snapshot = await saveMarkdownContent(
        previewRequest.value.filePath,
        payload.content,
        payload.version as number | undefined,
        payload.force === true,
      )
      markdownStore?.set(previewRequest.value.filePath, snapshot.content)

      return c.json({
        relativePath: previewRequest.value.relativePath,
        version: snapshot.version,
      })
    } catch (err) {
      if (err instanceof MarkdownSaveConflictError) {
        return c.json(
          {
            message: err.message,
            content: err.currentContent,
            version: err.currentVersion,
          },
          409,
        )
      }

      const error = err as NodeJS.ErrnoException
      if (error?.code === 'ENOENT') {
        return c.json({ message: 'Markdown file not found' }, 404)
      }

      const message = err instanceof Error ? err.message : String(err)
      return c.json({ message }, 500)
    }
  })

  app.route(
    '/search/_api',
    createSearchRoutes({
      store: markdownStore,
      base: markdownBaseDir,
      roots: markdownDirs,
      scoring: store.scoring,
      profiles,
    }),
  )
  app.get('/search', (c) => c.html(renderAppHtml('sky · search')))

  app.get('/docs/_api/search', (c) => {
    if (!markdownStore) {
      return c.json({ message: 'Search index not ready' }, 503)
    }

    const query = (c.req.query('q') ?? '').trim()
    const limitRaw = Number(c.req.query('limit') ?? '20')
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 50) : 20

    let today: PlainDate | undefined
    try {
      today = fetchNowSync().plainDateTime.plainDate
    } catch {
      today = undefined
    }

    return c.json({
      query,
      results: searchNotebook(markdownStore, markdownBaseDir, query, limit, today, {
        personScores: store.scoring.personScores,
        orgScores: store.scoring.orgScores,
      }),
    })
  })

  app.post('/docs/_api/export-pdf/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/export-pdf/')
    const previewRequest = resolveMarkdownPreviewRequest(fileParam, c.req.query('theme'), markdownBaseDir, markdownDirs)
    if (!previewRequest.ok) {
      return c.json({ message: previewRequest.message }, previewRequest.status)
    }

    try {
      const pdfPath = await exportMarkdownPreviewPdf(previewRequest.value.filePath, previewRequest.value.theme)
      return c.json({
        relativePath: previewRequest.value.relativePath,
        pdfPath,
      })
    } catch (err) {
      const error = err as NodeJS.ErrnoException
      if (error?.code === 'ENOENT') {
        return c.json({ message: 'Markdown file not found' }, 404)
      }

      const message = err instanceof Error ? err.message : String(err)
      return c.json({ message }, 500)
    }
  })

  // The file pages of old — /docs/<file>, and /markdown/view before it — live on in the explorer.
  app.get('/docs', (c) => {
    return c.redirect(explorerHref(c.req.query('file') ?? ''), 302)
  })

  app.get('/docs/*', (c) => {
    return c.redirect(explorerHref(decodeRoutePath(c.req.url, '/docs/') ?? ''), 302)
  })

  app.get('/markdown/view', (c) => {
    return c.redirect(explorerHref(c.req.query('file') ?? ''), 302)
  })

  app.get('/markdown/view/*', (c) => {
    return c.redirect(explorerHref(decodeRoutePath(c.req.url, '/markdown/view/') ?? ''), 302)
  })

  // The app shell (Mantine on the sky theme; client bundled by Bun at first request).
  app.get('/', async (c) => {
    if (c.req.header('x-sky-stage')) {
      const asset = await getThemeAsset(OFFLINE_WORKER.asset)
      if (asset) c.header(BUILD_HEADER, asset.build)
    }
    return c.html(renderAppHtml('sky · Today'))
  })

  app.get('/thread/*', (c) => {
    return c.html(renderAppHtml('sky'))
  })

  // One import's page: what it read, the work as it happens, the questions it asks.
  app.get('/import/:id{[0-9a-f-]+}', (c) => {
    return c.html(renderAppHtml('sky'))
  })

  app.get('/voice', (c) => {
    return c.html(renderAppHtml('sky'))
  })

  // The audition — every voice saying one passage, available directly at /voice/audition.
  app.get('/voice/audition', (c) => {
    return c.html(renderAppHtml('sky · audition'))
  })

  // Settings: the app's preferences, one section per page — /settings/voice, /settings/appearance, ….
  // Its data lives under /settings/_api/….
  app.get('/settings', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  app.get('/settings/*', (c) => {
    // A data path with no settings host stays a 404, not a page.
    if (c.req.path.startsWith('/settings/_api/')) return c.json(jsend.fail({ message: 'Not found.' }), 404)
    return c.html(renderAppHtml('sky'))
  })

  // /projects is every project; /projects/<id> opens one beside them.
  app.on('GET', ['/projects', '/projects/', '/projects/*'], (c) => c.html(renderAppHtml('sky · Projects')))
  app.on('GET', ['/agents', '/agents/:key'], (c) => c.html(renderAppHtml('sky · Agents')))
  app.get('/places', (c) => c.html(renderAppHtml('sky · Places')))
  app.get('/recurring', (c) => c.html(renderAppHtml('sky · Recurring')))
  app.get('/places/*', (c) =>
    c.req.path === '/places/_api' || c.req.path.startsWith('/places/_api/')
      ? c.json({ message: 'Not found.' }, 404)
      : c.html(renderAppHtml('sky · Places')),
  )

  for (const root of ['/people', '/orgs']) {
    const title = root === '/people' ? 'sky · People' : 'sky · Organizations'
    app.get(root, (c) => c.html(renderAppHtml(title)))
    app.get(`${root}/*`, async (c) => {
      if (c.req.path === `${root}/_api` || c.req.path.startsWith(`${root}/_api/`))
        return c.json({ message: 'Not found.' }, 404)
      const route = decodeRoutePath(c.req.url, `${root}/`)
      if (profiles && route && (route.includes('/') || route.endsWith('.md'))) {
        const profile = await profiles.resolveRoute(root === '/people' ? 'person' : 'org', route)
        if (profile) return c.redirect(profileHref(profile) + new URL(c.req.url).search, 308)
      }
      return c.html(renderAppHtml(title))
    })
  }

  // The clock: notebook time against the world's. Its data lives under /clock/_api/….
  app.get('/clock', (c) => c.html(renderAppHtml('sky · Clock')))
  app.get('/schedule', (c) =>
    c.html(renderAppHtml(c.req.query('tab') === 'find' ? 'sky · Find a time' : 'sky · Book a meeting')),
  )

  // The week: this week at /week, another by its id — /week/2026-W36. Its data lives under /week/_api/….
  app.get('/week', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  app.get('/week/*', (c) => {
    // A data path with no chat host stays a 404, not a page.
    if (c.req.path.startsWith('/week/_api')) return c.json(jsend.fail({ message: 'Not found.' }), 404)
    return c.html(renderAppHtml('sky'))
  })

  // Automations: the machine's own jobs — the overview, or one of them by name.
  // Its data lives under /automations/_api/….
  app.get('/automations', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  app.get('/outbox', (c) => c.html(renderAppHtml('sky')))
  app.get('/outbox/*', (c) =>
    c.req.path.startsWith('/outbox/_api/') ? c.json({ message: 'Not found.' }, 404) : c.html(renderAppHtml('sky')),
  )
  app.get('/streaks', (c) => c.html(renderAppHtml('sky · Streaks')))
  app.get('/responses', (c) => c.html(renderAppHtml('sky · Response score')))
  app.get('/streaks/*', (c) =>
    c.req.path === '/streaks/_api' || c.req.path.startsWith('/streaks/_api/')
      ? c.json({ message: 'Streaks is unavailable.' }, 404)
      : c.html(renderAppHtml('sky · Streaks')),
  )
  app.get('/made', (c) => c.html(renderAppHtml('sky · Sky Made')))
  app.get('/made/*', (c) =>
    c.req.path === '/made/_api' || c.req.path.startsWith('/made/_api/')
      ? c.json({ message: 'Sky Made is unavailable.' }, 404)
      : c.html(renderAppHtml('sky · Sky Made')),
  )
  app.get('/future', (c) => c.html(renderAppHtml('sky · Future')))
  app.get('/future/*', (c) =>
    c.req.path.startsWith('/future/_api/')
      ? c.json({ message: 'Future is unavailable.' }, 404)
      : c.html(renderAppHtml('sky · Future')),
  )
  app.get('/tracking', (c) => c.html(renderAppHtml('sky · tracking')))
  app.get('/tracking/*', (c) =>
    c.req.path.startsWith('/tracking/_api/')
      ? c.json({ message: 'Tracking is unavailable.' }, 404)
      : c.html(renderAppHtml('sky · tracking')),
  )
  // Links saved in day files before workstreams became projects still use this address.
  app.get('/workstreams', (c) => c.html(renderAppHtml('sky · Projects')))
  app.get('/workstreams/*', (c) =>
    c.req.path.startsWith('/workstreams/_api/')
      ? c.json({ message: 'Not found.' }, 404)
      : c.html(renderAppHtml('sky · Projects')),
  )
  app.get('/automations/*', (c) => {
    // A data path with no automations host stays a 404, not a page.
    if (c.req.path.startsWith('/automations/_api/')) return c.json(jsend.fail({ message: 'Not found.' }), 404)
    return c.html(renderAppHtml('sky'))
  })

  // The explorer: the notebook's files as a tree, any one of them open to read.
  // Its data lives under /explorer/_api/…; the page is /explorer, or /explorer/<file>.
  app.route(
    '/explorer/_api',
    createExplorerRoutes({
      markdownBaseDir,
      markdownDirs,
      // A meeting's page reads the notebook index and the people pages' routes
      meeting: {
        timeDir: chat?.timeDir ?? path.join(markdownBaseDir, 'time'),
        store: () => markdownStore,
        profiles: () => profiles,
      },
      // A conversation's page reads the same, and the owner's names to tell their messages from the rest
      conversation: {
        timeDir: chat?.timeDir ?? path.join(markdownBaseDir, 'time'),
        store: () => markdownStore,
        profiles: () => profiles,
        ownerNames: () => loadOwnerNames(chat?.aboutMePath),
        ownerAddresses: options.ownerAddresses,
        // Voice notes and HEIC/TIFF photos read from the day's attachments
        sound: { userDataDir },
        image: { userDataDir },
      },
      // Delete from the ⋯ menu: the Trash, and the day whose line pointed at the file
      remove: {
        userDataDir,
        timeDir: chat?.timeDir ?? path.join(markdownBaseDir, 'time'),
        trashDir,
        lockDir: options.workstreams?.store.stateDir,
      },
    }),
  )
  app.get('/whiteboard', (c) =>
    c.html(renderAppHtml(c.req.query('tab') === 'raw' ? 'sky · Whiteboard · Raw' : 'sky · Whiteboard')),
  )
  app.get('/whiteboard/*', (c) =>
    c.req.path.startsWith('/whiteboard/_api/')
      ? c.json({ message: 'Not found.' }, 404)
      : c.html(renderAppHtml('sky · Whiteboard')),
  )

  app.get('/explorer', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  app.get('/explorer/*', (c) => {
    return c.html(renderAppHtml('sky'))
  })

  // A day's page is its date — /2026-08-27. Its data lives under /day/….
  app.get('/:ymd{\\d{4}-\\d{2}-\\d{2}}', (c) => {
    return c.html(renderAppHtml(`sky · ${c.req.param('ymd')}`))
  })

  for (const route of ['/:ymd{\\d{4}-\\d{2}-\\d{2}}/journal', '/:ymd{\\d{4}-\\d{2}-\\d{2}}/journal/:topic']) {
    app.get(route, (c) => c.html(renderAppHtml(`sky · Journal · ${c.req.param('ymd')}`)))
  }

  // The day's files as a page — /2026-08-27/files, or a folder inside them. Its data lives under /day/:ymd/files.
  app.get('/:ymd{\\d{4}-\\d{2}-\\d{2}}/files', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  app.get('/:ymd{\\d{4}-\\d{2}-\\d{2}}/files/*', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  // A meeting's page — /2026-08-27/meetings/<slug>. Its data comes from /explorer/_api/meeting?day=&slug=.
  app.get('/:ymd{\\d{4}-\\d{2}-\\d{2}}/meetings/:slug', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  // A conversation's page — /2026-08-27/messages/<slug>. Its data comes from /explorer/_api/conversation?day=&slug=.
  app.get('/:ymd{\\d{4}-\\d{2}-\\d{2}}/messages/:slug', (c) => {
    return c.html(renderAppHtml('sky'))
  })
  // A note written on the day — /2026-08-27/notes/<name>, or /notes/new for a blank one. Its data
  // lives under /day/:ymd/notes and the document API.
  app.get('/:ymd{\\d{4}-\\d{2}-\\d{2}}/notes/:slug', (c) => {
    return c.html(renderAppHtml(c.req.param('slug') === 'new' ? 'sky · New note' : 'sky · Note'))
  })

  // The app's icons, at the addresses the shell and the manifest give browsers and phones.
  app.get('/manifest.webmanifest', (c) =>
    c.body(JSON.stringify(APP_MANIFEST), 200, {
      'content-type': 'application/manifest+json',
      'cache-control': 'max-age=3600',
    }),
  )
  for (const name of APP_ICONS) {
    app.get(`/${name}`, async (c) =>
      c.body(await readFile(path.join(APP_ICONS_DIR, name)), 200, {
        'content-type': contentTypeOf(name),
        'cache-control': 'max-age=3600',
      }),
    )
  }

  // The worker that keeps the app for when the Mac is out of reach is one of the bundle's files, served
  // from the root as well: a worker may answer only for pages at or below its own address.
  app.on('GET', ['/_assets/:name', OFFLINE_WORKER.path], async (c) => {
    try {
      // The worker's root address carries no file name of its own.
      const asset = await getThemeAsset(c.req.param('name') ?? OFFLINE_WORKER.asset)
      if (!asset) return c.json({ message: 'Not found.' }, 404)
      const { body, encoding } = assetBody(asset, c.req.header('Accept-Encoding'))
      return new Response(body, {
        headers: {
          'Content-Type': asset.type,
          [BUILD_HEADER]: asset.build,
          'Cache-Control': 'no-cache',
          Vary: 'Accept-Encoding',
          ...(encoding ? { 'Content-Encoding': encoding } : {}),
        },
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return c.json({ message }, 500)
    }
  })

  // 404 fallback
  app.notFound((c) => {
    return c.json(jsend.fail({ message: 'Not found.' }), 404)
  })

  return app
}

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

function contentTypeOf(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}
