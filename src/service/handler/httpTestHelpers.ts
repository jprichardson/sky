import * as path from 'node:path'
import type { YogaServerInstance } from 'graphql-yoga'
import type { CalendarSchedulerHost } from '#lib/calendarScheduler/types.ts'
import type { DictationNames } from '#lib/dictation/names.ts'
import type { MostImportantAI } from '#lib/mostImportant/types.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { Store } from '../store.ts'
import type { KeepOptions } from './attachments/keep.ts'
import type { AutomationsRoutesOptions } from './automations/mod.ts'
import type { ChatRoutesOptions } from './chat/mod.ts'
import type { ClockRoutesOptions } from './clock/mod.ts'
import { createHttpApp } from './http.ts'
import type { ImportRoutesOptions } from './import/mod.ts'
import type { MadeRoutesOptions } from './made/mod.ts'
import type { OutboxRoutesOptions } from './outbox/mod.ts'
import type { PeopleOptions } from './people/types.ts'
import type { ProofreadRoutesOptions } from './proofread/mod.ts'
import type { SettingsRoutesOptions } from './settings/mod.ts'
import type { StreaksRoutesOptions } from './streaks/mod.ts'
import type { TrackingRoutesOptions } from './tracking/mod.ts'
import type { VoiceRoutesOptions } from './voice/mod.ts'
import type { WeekCommands } from './week/mod.ts'
import type { WorkstreamsRoutesOptions } from './workstreams/mod.ts'

function createTestYoga(): YogaServerInstance<object, object> {
  return {
    handleRequest: async () =>
      new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  } as unknown as YogaServerInstance<object, object>
}

export function createTestHttpApp(
  markdownDirs: string[],
  options: {
    store?: Store
    yoga?: YogaServerInstance<object, object>
    markdownStore?: MarkdownStore | null
    now?: () => ZonedDateTime
    chat?: ChatRoutesOptions
    dayReview?: import('./day/review/types.ts').ReviewRuntime
    dayReviewSettings?: () => import('#shared/config/types.ts').DayReviewConfig
    remindersSettings?: () => import('#shared/config/types.ts').RemindersConfig
    voice?: VoiceRoutesOptions
    settings?: SettingsRoutesOptions
    clock?: ClockRoutesOptions
    meetings?: CalendarSchedulerHost
    mostImportant?: MostImportantAI
    dictation?: DictationNames
    proofread?: ProofreadRoutesOptions
    needsResponse?: import('#lib/needsResponse/mod.ts').NeedsResponseHost
    todoPriority?: import('./day/mod.ts').DayRoutesOptions['todoPriority']
    reminderPriority?: import('./day/mod.ts').DayRoutesOptions['reminderPriority']
    journal?: import('./journal/mod.ts').JournalOptions
    collectionsService?: import('./http.ts').HttpHandlerOptions['collectionsService']
    agents?: import('#lib/agents/host.ts').AgentsHost
    automations?: AutomationsRoutesOptions
    workstreams?: WorkstreamsRoutesOptions
    tracking?: TrackingRoutesOptions
    streaks?: StreaksRoutesOptions
    made?: MadeRoutesOptions
    future?: import('./future/mod.ts').FutureRoutesOptions
    outbox?: OutboxRoutesOptions
    people?: PeopleOptions
    places?: import('./places/types.ts').PlacesOptions
    imports?: ImportRoutesOptions
    /** Day start and end as the pages run them; a test scripts them over its temp notebook */
    week?: WeekCommands
    userDataDir?: string
    /** Where a dropped file's original is looked for; a test points this at its own folders, Spotlight off */
    keep?: KeepOptions
    /** Where a deleted file goes; a test's own folder */
    trashDir?: string
  } = {},
) {
  const markdownBaseDir = path.join(markdownDirs[0]!, '..')
  return createHttpApp({
    store: options.store ?? new Store(),
    yoga: options.yoga ?? createTestYoga(),
    markdownStore: options.markdownStore ?? null,
    markdownBaseDir,
    markdownDirs,
    chat: options.chat,
    dayReview: options.dayReview,
    dayReviewSettings: options.dayReviewSettings,
    remindersSettings: options.remindersSettings,
    now: options.now,
    voice: options.voice,
    settings: options.settings,
    clock: options.clock,
    meetings: options.meetings,
    mostImportant: options.mostImportant,
    // Never the real model or the owner's saved corrections: a test that dictates scripts its own names.
    dictation: options.dictation ?? { keywords: async () => [], correct: async (text) => text },
    // Never the real spelling engine, the owner's added words or a model: a test that proofreads scripts its findings.
    proofread: options.proofread ?? {
      spelling: { check: async (texts) => texts.map(() => []), addWord: async () => {} },
      grammar: { check: async () => [] },
    },
    needsResponse: options.needsResponse,
    todoPriority: options.todoPriority ?? { rank: async ({ tasks }) => tasks.map(() => 0), context: async () => [] },
    reminderPriority: options.reminderPriority ?? {
      rank: async ({ tasks }) => tasks.map(() => 0),
      context: async () => [],
    },
    journal: options.journal,
    agents: options.agents,
    collectionsService: options.collectionsService,
    automations: options.automations,
    workstreams: options.workstreams,
    tracking: options.tracking,
    streaks: options.streaks,
    made: options.made,
    future: options.future,
    outbox: options.outbox,
    people: options.people,
    places: options.places,
    imports: options.imports,
    week: options.week,
    // Never the real user-data directory: what a test stores stays in its temp notebook.
    userDataDir: options.userDataDir ?? path.join(markdownBaseDir, '.user-data'),
    // Never the real Desktop, Downloads, or Spotlight unless the test supplies its own folders.
    keep: options.keep ?? { searchDirs: [], spotlight: false },
    // Never the Mac's Trash: what a test deletes stays in its temp notebook.
    trashDir: options.trashDir ?? path.join(markdownBaseDir, '.trash'),
  })
}
