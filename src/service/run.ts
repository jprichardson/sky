import * as path from 'node:path'
import process from 'node:process'
import { beeperSyncNotice } from '#commands/all/beeper/inbox/sync.ts'
import { sweepTotals, syncGmailFollowAccounts } from '#commands/all/google/email/lib/heartbeatSync.ts'
import { slackConnection } from '#commands/all/slack/lib/agentSlack.ts'
import { slackIssueMessage } from '#commands/all/slack/lib/connection.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { automationPassInput, createAutomationProcess } from '#lib/automations/process.ts'
import type { BeeperNotice } from '#lib/beeper/mod.ts'
import { runAutoClosePass, runAutoRefreshPass, type RecoveryAttempt } from '#lib/dayRecovery/mod.ts'
import { listOwnAddresses } from '#lib/google/ownAddresses.ts'
import { createLinkedInHost } from '#lib/linkedin/mod.ts'
import { ensureReminderExpungeAutomation } from '#lib/nbfs/reminderExpungeSetup.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { createSocialHost } from '#lib/social/mod.ts'
import { getDarwinIdleMs, openFdCount, readSystemTimezone } from '#lib/sys/mod.ts'
import { tailnetIdentity } from '#lib/tailscale/identity.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { startScheduler } from '#lib/upgrade/launch.ts'
import { interaction } from '#lib/upgrade/schedule.ts'
import { notice } from '#lib/upgrade/status.ts'
import { routeAISDKWarningsToLog } from '#shared/ai/errorLog.ts'
import * as config from '#shared/config.ts'
import { dayReviewConfig, loadSkyConfig, remindersConfig } from '#shared/config/loader.ts'
import { beginEvent, configureLogging, logger } from '#shared/log.ts'
import { env, exit } from '#shared/sys/mod.ts'
import { configureTiming } from '#shared/timing/log.ts'
import { Instant, instantNow, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { hold } from './activity.ts'
import { createAutomationsHost } from './handler/automations/createAutomationsHost.ts'
import { createChatHost } from './handler/chat/createSession.ts'
import { createClockHost } from './handler/clock/createClockHost.ts'
import { createServiceNeedsResponseHost } from './handler/day/needsResponse.ts'
import { keptOwnerAddresses } from './handler/day/ownerAddresses.ts'
import { createReviewRuntime } from './handler/day/review/createReviewHost.ts'
import { createExtensionsHost } from './handler/extensions/createExtensionsHost.ts'
import { createFutureHost } from './handler/future/createFutureHost.ts'
import { createImportHost } from './handler/import/createImportHost.ts'
import { createMadeHost } from './handler/made/createMadeHost.ts'
import { createMeetingsHost } from './handler/meetings/createMeetingsHost.ts'
import { createOutboxHost } from './handler/outbox/createOutboxHost.ts'
import { createMapsHost } from './handler/places/google.ts'
import { createSettingsHost } from './handler/settings/createSettingsHost.ts'
import siteHtmlHandler from './handler/siteHtml.ts'
import { createStreaksHost } from './handler/streaks/createStreaksHost.ts'
import { createTrackingHost } from './handler/tracking/createTrackingHost.ts'
import { createVoiceHost } from './handler/voice/createVoiceHost.ts'
import { createWeekHost } from './handler/week/createWeekHost.ts'
import { createWorkstreamsHost } from './handler/workstreams/createWorkstreamsHost.ts'
import * as jsend from './jsend.ts'
import MarkdownWatcher from './MarkdownWatcher/mod.ts'
import { createReloadGate } from './reload.ts'
import { createJsonResponse } from './response.ts'
import { processFileUpdate } from './scanner/walkDirs.ts'
import { createServer } from './server.ts'
import store from './store.ts'
import { confirmService, upgrading } from './upgrade.ts'

// First thing, before anything can log: route this process's records to the
// service stream. Under launchd stdout is not a TTY, so records go to the
// daily file only; interactive `bun run` development also mirrors them to the
// terminal.
configureLogging({ stream: 'service', console: process.stdout.isTTY === true })
configureTiming({ source: 'service' })

const logServer = logger('server')
const logTz = logger('timezone')
const logHeartbeat = logger('heartbeat')
const logAutomations = logger('automations')
const logWatcher = logger('watcher')

// A charter that cannot be read is just as unreadable on the next tick, so the
// same complaint would land 1440 times a day. Report each distinct problem once
// per process and let a restart re-surface anything still wrong.
const reportedAutomationProblems = new Set<string>()

function reportAutomationProblemOnce(key: string, report: () => void): void {
  if (reportedAutomationProblems.has(key)) return
  reportedAutomationProblems.add(key)
  report()
}

// AI SDK warnings from service handlers (e.g. siteHtml) go to the error log
// with a one-line stderr notice instead of stack traces in the service log.
routeAISDKWarningsToLog()

// Restarts wait for idle. The service watches its own source — the launcher
// no longer runs it under `--watch`, whose in-place re-exec leaked a set of
// watcher descriptors per save until the process had to recycle itself. A
// change marks a restart pending; the process leaves once nothing is held (a
// chat turn, an import, a voice conversation, a heartbeat tick), however long
// that takes, and the launcher starts it again on the reload code, a fresh
// process each time. The twelve-hour refresh, and a descriptor table past
// its limit, ask for a restart the same way.
const logReload = logger('reload')
const reload = createReloadGate({ root: path.resolve(import.meta.dirname, '..'), exit, log: logReload })
const openFds = openFdCount()
const FD_LIMIT = 4096
setInterval(
  () => {
    const count = openFdCount()
    if (count !== null && count > FD_LIMIT) reload.request(`${count} open descriptors exceed ${FD_LIMIT}`)
  },
  10 * 60 * 1000,
)
setInterval(() => reload.request('twelve hours up'), 12 * 60 * 60 * 1000)

// Track the system timezone and adopt changes in place. The JS engine
// resolves the host zone once per process, so a long-lived service goes
// stale when travel re-links /etc/localtime. Assigning process.env.TZ is
// the escape hatch: Bun (like Node) hooks that specific setter to drop the
// engine's timezone cache, so Date and Intl re-resolve immediately. That is
// runtime-specific behavior, not POSIX — a plain setenv would change
// nothing. This replaces the old exit(0)-and-respawn, which unbound the
// port for 50-70s at exactly the moments the user travels. Pinning TZ at boot
// also immunizes the process (and every child it spawns) against the
// post-wake wobble where Intl transiently reports UTC: an explicit TZ
// outranks the host default.
let trackedTimezone = config.TIMEZONE ?? (await readSystemTimezone())
if (trackedTimezone) {
  process.env.TZ = trackedTimezone
  logTz.info('Starting with system timezone {tz} (TZ pinned)', { tz: trackedTimezone })
} else {
  logTz.warn('Could not read system timezone; running with runtime default')
}

setInterval(async () => {
  if (config.TIMEZONE) return
  const currentTz = await readSystemTimezone()
  // null = transient read failure (relink window): keep the current zone
  // rather than restarting over a hiccup like the old comparison did.
  if (!currentTz || currentTz === trackedTimezone) return
  logTz.info('System timezone changed from {from} to {to} (updated in place)', {
    event: 'tz-change',
    from: trackedTimezone ?? 'unknown',
    to: currentTz,
  })
  process.env.TZ = currentTz
  trackedTimezone = currentTz
}, 30 * 1000)

// Production-specific routes
const customRoutes = new Map<string, (req: Request) => Promise<Response>>()
customRoutes.set('/service/interaction', async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  await interaction(currentInstallation())
  return new Response(null, { status: 204 })
})
customRoutes.set('/site-html', async (req: Request) => {
  if (req.method === 'POST') {
    try {
      const jsonData = await req.json()
      await siteHtmlHandler(jsonData)
      return createJsonResponse(jsend.success({}))
    } catch (error) {
      return createJsonResponse(jsend.error((error as Error).message, { code: 500 }))
    }
  } else {
    return new Response('Method not allowed', { status: 405 })
  }
})

/** The sidebar's word on Beeper: set by the heartbeat's Beeper step, read by /service/status. */
let beeperNoticeNow: BeeperNotice | null = null

// The service's own state for the shell: a restart waiting for idle and what
// it waits on, and syncs that stopped saving. A POST to restart is the person saying "now".
customRoutes.set('/service/status', async (req: Request) => {
  if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 })
  const issues = await slackConnection.issues().catch(() => [])
  const issue = issues.find((issue) => issue.reason !== 'network') ?? issues[0]
  const update = await notice(currentInstallation()).catch(() => null)
  return createJsonResponse(
    jsend.success({
      ...reload.status(),
      ...(update ? { update: { phase: update.phase, message: update.message } } : {}),
      ...(issue
        ? {
            slack: {
              message: slackIssueMessage(issue),
              count: issues.length,
              workspace: issue.workspace,
              reason: issue.reason,
            },
          }
        : {}),
      ...(beeperNoticeNow ? { beeper: beeperNoticeNow } : {}),
    }),
  )
})
customRoutes.set('/service/restart', (req: Request) => {
  if (req.method !== 'POST') return Promise.resolve(new Response('Method not allowed', { status: 405 }))
  // The answer leaves first; the process follows.
  setTimeout(() => reload.restartNow('asked from the page'), 100)
  return Promise.resolve(createJsonResponse(jsend.success({ restarting: true })))
})

// Create server using factory
// Tracking and Future read the same trackers through one store.
const tracking = createTrackingHost(config)
const dayReview = createReviewRuntime(config, env.toObject())
const ownerAddresses = keptOwnerAddresses(() => listOwnAddresses(new KeychainSecretsProvider()))
const needsResponse = createServiceNeedsResponseHost({
  config,
  store,
  markdownStore: () => server.markdownStore,
  ownerAddresses,
})
const server = createServer({
  upgrading,
  port: config.PORT_SERVER as number,
  markdownDirs: config.DIRS_MARKDOWN,
  paths: {
    people: config.DIR_PEOPLE,
    peopleOld: config.DIR_PEOPLE_OLD,
    orgs: config.DIR_ORGS,
    projects: config.DIR_PROJECTS,
    places: config.DIR_PLACES,
    time: config.DIR_TIME,
  },
  store,
  customRoutes,
  tailnet: tailnetIdentity(),
  chat: createChatHost(config, env.toObject()),
  voice: createVoiceHost(config, env.toObject(), { needsResponse }),
  settings: createSettingsHost(),
  places: {
    placesDir: config.DIR_PLACES,
    stateDir: config.DIR_STATE,
    maps: createMapsHost(env.toObject(), new KeychainSecretsProvider()),
  },
  people: (() => {
    const hostEnv = env.toObject()
    const linkedIn = createLinkedInHost(config, hostEnv)
    return {
      peopleDir: config.DIR_PEOPLE,
      orgsDir: config.DIR_ORGS,
      stateDir: config.DIR_STATE,
      filesRoot: config.DIR_FILES,
      linkedIn,
      social: createSocialHost(config, hostEnv, linkedIn),
    }
  })(),
  clock: createClockHost(config, env.toObject()),
  meetings: createMeetingsHost(config, () => server.markdownStore, store),
  automations: createAutomationsHost(config, env.toObject()),
  outbox: createOutboxHost(config, env.toObject()),
  extensions: createExtensionsHost(config, env.toObject(), () => reload.request('extensions reloaded')),
  workstreams: createWorkstreamsHost(config),
  dayReview,
  needsResponse,
  tracking,
  streaks: createStreaksHost(config),
  made: createMadeHost(config, () => server.markdownStore),
  future: createFutureHost(config, env.toObject(), () => server.markdownStore, tracking.store),
  week: createWeekHost(config, env.toObject()),
  imports: createImportHost(config, env.toObject()),
  // The day page knows the owner's mail by every address it uses, Gmail aliases included
  ownerAddresses,
  userDataDir: config.DIR_USER_DATA,
  // undefined → uses MarkdownStore.buildFromAll(); tests pass explicit config for fixture dirs
  markdownStoreConfig: undefined,
})

export default async function run() {
  // One wide boot event carries the phase timings (or boot failure); the
  // rethrown error also lands in the /tmp stderr crash-catcher so the launcher
  // exits non-zero and launchd retries instead of wedging on a held 'boot'.
  const boot = beginEvent(logServer, 'boot')
  boot.set({ openFds })
  const booting = hold('boot')
  try {
    logServer.info('Notebook server is starting')

    const scanStarted = performance.now()
    await server.scan()
    boot.set({ scanMs: Math.round(performance.now() - scanStarted) })

    // Heartbeat: periodic cadence runner (follow checks, inbox scans, etc.)
    // See docs/ideas/heartbeat-system.md for design
    const HEARTBEAT_INTERVAL_MS = 60_000 // 1 minute
    // 15 minutes: a steady-state email sync with nothing new is ~45 Gmail
    // metadata calls and no AI calls, so cadence is purely capture freshness —
    // and the tick counter resets with every service restart, so a shorter fuse
    // actually fires on edit-heavy days.
    const EMAIL_SYNC_TICKS = 15
    // Every minute: a steady-state Beeper sync with nothing new is one local
    // chat search and a page per chat that moved, no AI calls; the desktop app
    // answers from its own database. A message the person sends is in the
    // notebook within the minute — and the tick counter restarts with the
    // service, so a longer fuse rarely burned down on edit-heavy days.
    const BEEPER_SYNC_TICKS = 1
    // 5 minutes: a steady-state Slack pull is one call to find the channels
    // with anything new, then reads of those alone.
    const SLACK_PULL_TICKS = 5
    // 5 minutes: scans Gmail Inbox (read-only via historyId cache) + recent Slack/Beeper captures.
    const NEEDS_RESPONSE_TICKS = 5
    // 15 minutes: checks opt-in Refreshable closed days & Auto-close untouched days (no-ops when disabled).
    const DAY_RECOVERY_TICKS = 15
    const autoRefreshState = new Map<string, RecoveryAttempt>()
    const autoCloseState = new Map<string, RecoveryAttempt>()
    const SLEEP_IDLE_MS = 3 * 3_600_000 // 3 hours
    let heartbeatRunning = false
    let heartbeatTick = 0
    let heartbeatSleeping = false
    const automationProcess = createAutomationProcess(config, env.toObject())

    function isQuietHours(): boolean {
      const hour = new Date().getHours()
      return hour >= 22 || hour < 4
    }

    // Wake endpoint: POST /heartbeat/wake
    customRoutes.set('/heartbeat/wake', async (req: Request) => {
      if (req.method === 'POST') {
        heartbeatSleeping = false
        logHeartbeat.info('wake', { event: 'wake', reason: 'endpoint' })
        return createJsonResponse(jsend.success({ sleeping: false }))
      }
      return new Response('Method not allowed', { status: 405 })
    })

    const startStarted = performance.now()
    await server.start()
    await confirmService()
    startScheduler(currentInstallation(), (error) =>
      logServer.warn('Automatic update deferred. {message}', { message: String(error) }),
    )
    dayReview.monitor()
    const reminderSettings = remindersConfig(loadSkyConfig())
    if (reminderSettings.autoRollover && reminderSettings.expireDays > 0) {
      ensureReminderExpungeAutomation(config.DIR_AUTOMATIONS, config.DIR_STATE, PlainDate.today().ymd).catch((err) =>
        logAutomations.warn('Could not install reminder-expunge automation: {message}', {
          message: err instanceof Error ? err.message : String(err),
        }),
      )
    }
    boot.emit('ok', {
      startMs: Math.round(performance.now() - startStarted),
      port: server.port,
      tz: trackedTimezone,
    })

    let intervalCount = 0

    // Start heartbeat and file watcher AFTER server is listening —
    // chokidar's initial directory scan competes for I/O with buildMarkdownStore(),
    // and a failed boot must not leave background ticks running.
    setInterval(async () => {
      if (heartbeatRunning || upgrading()) return
      heartbeatRunning = true
      const release = hold('background activity check')
      // One wide event per tick, at debug so steady-state stays quiet; anything
      // that actually happens gets its own info/error record below.
      const tick = beginEvent(logHeartbeat, 'tick', { level: 'debug' })
      try {
        const idleMs = config.HEADLESS ? null : await getDarwinIdleMs()
        tick.set({ idleMs, tz: trackedTimezone })

        // Hourly pulse at info (and on the first tick after boot): the always-on
        // trail of tz and idle state — the tripwire for the recurring
        // Intl-flips-to-UTC bug, bounded to 60-minute resolution.
        intervalCount++
        if (intervalCount % 60 === 1) {
          logHeartbeat.info('heartbeat', {
            event: 'heartbeat',
            tz: trackedTimezone,
            idleMs,
            sleeping: heartbeatSleeping,
          })
        }

        // Sleep: quiet hours (10pm–4am) + idle > 3hrs
        if (!heartbeatSleeping && isQuietHours() && idleMs != null && idleMs >= SLEEP_IDLE_MS) {
          heartbeatSleeping = true
          logHeartbeat.info('sleep', { event: 'sleep', reason: 'quiet hours + idle > 3h', idleMs })
        }

        // Auto-wake when quiet hours end
        if (heartbeatSleeping && !isQuietHours()) {
          heartbeatSleeping = false
          logHeartbeat.info('wake', { event: 'wake', reason: 'quiet hours ended' })
        }

        if (heartbeatSleeping) {
          tick.emit('sleeping')
          return
        }

        heartbeatTick++
        const ctx = CommandContext.server(config, env.toObject())
        const commandService = new CommandService(ctx)

        // Slack follow check (every tick — has its own per-follow backoff)
        release.update('Slack follow check')
        const result = await commandService.run('slack:follow:check', {})

        if (result.status === 'success') {
          const data = result.data as
            | {
                checked: number
                polled: number
                exportFailures: number
                exportFailure: string | null
                expired: string[]
                skipped: string[]
                errors: string[]
                withActivity: { fileName: string }[]
              }
            | undefined
          tick.set({
            checked: data?.checked ?? 0,
            withActivity: data?.withActivity.length ?? 0,
            expired: data?.expired?.length ?? 0,
            skipped: data?.skipped?.length ?? 0,
          })
          if (data && data.checked > 0) {
            logHeartbeat.info('Checked {checked} follow(s), {withActivity} with activity', {
              event: 'follows-checked',
              checked: data.checked,
              withActivity: data.withActivity.length,
            })
          }
          if (data && data.expired && data.expired.length > 0) {
            logHeartbeat.info('Expired {count} follow(s)', {
              event: 'follows-expired',
              count: data.expired.length,
              expired: data.expired,
            })
          }
          if (data && data.skipped && data.skipped.length > 0) {
            logHeartbeat.info('Skipped {count} follow(s)', {
              event: 'follows-skipped',
              count: data.skipped.length,
              skipped: data.skipped,
            })
          }
          // Every polled follow failing to export is not follow trouble, it is a
          // dead spawn path (expired Slack auth, EBADF past the fd cliff) — and
          // it stays that way until someone acts, so it must not hide at INFO
          // among the per-follow skips.
          if (data && data.polled > 0 && data.exportFailures === data.polled) {
            logHeartbeat.error('Every follow export failed ({count}): {reason}', {
              event: 'follows-export-failed',
              count: data.exportFailures,
              reason: data.exportFailure,
            })
          }
          if (data && data.errors && data.errors.length > 0) {
            logHeartbeat.error('{count} follow error(s)', { count: data.errors.length, errors: data.errors })
          }
        } else {
          logHeartbeat.error('follow check failed: {message}', { message: result.message })
        }

        // Email follow sync: capture new mail in the Sky/Follow bucket across
        // every Gmail-scoped account and retire quiet follows. Bounded per run
        // (25 unsaved threads/account) so a backlog drains across ticks instead
        // of holding this one — the slack check above shares the
        // heartbeatRunning guard.
        if (heartbeatTick % EMAIL_SYNC_TICKS === 0) {
          release.update('email follow sync')
          const sweep = await syncGmailFollowAccounts({ secrets: ctx.secrets, tasks: commandService })
          const totals = sweepTotals(sweep)
          tick.set({
            emailAccounts: sweep.ran.length,
            emailNew: totals.newFollows,
            emailUpdated: totals.updatedFollows,
            emailBornExpired: totals.bornExpired,
            emailExpired: totals.expired,
            emailMessages: totals.fetchedMessages,
          })
          if (sweep.unavailable) {
            tick.set({ emailSync: sweep.unavailable })
          } else if (totals.fetchedMessages > 0 || totals.newFollows > 0 || totals.expired > 0) {
            logHeartbeat.info(
              'Email sync: {emailNew} new, {emailUpdated} updated, {emailBornExpired} captured+closed, {emailMessages} message(s), {emailExpired} expired',
              {
                event: 'email-synced',
                emailNew: totals.newFollows,
                emailUpdated: totals.updatedFollows,
                emailBornExpired: totals.bornExpired,
                emailMessages: totals.fetchedMessages,
                emailExpired: totals.expired,
                accounts: sweep.ran.map((a) => a.account),
              },
            )
          }
          for (const skipped of sweep.skipped) {
            logHeartbeat.info('Email sync skipped {account}: {reason}', {
              event: 'email-sync-skipped',
              account: skipped.account,
              reason: skipped.reason,
            })
          }
          for (const failed of sweep.ran.filter((a) => a.error)) {
            logHeartbeat.error('Email sync failed for {account}: {message}', {
              account: failed.account,
              message: failed.error,
            })
          }
        }

        // Beeper: the chats on this Mac. Nothing to do reads as a note, not an
        // error: no grant stored, or the desktop app closed.
        if (heartbeatTick % BEEPER_SYNC_TICKS === 0) {
          release.update('Beeper inbox sync')
          const synced = await commandService.run('beeper:inbox:sync', {})
          if (synced.status !== 'success') {
            logHeartbeat.error('Beeper sync failed: {message}', {
              event: 'beeper-sync-failed',
              message: synced.message,
            })
          } else if (synced.data && 'unavailable' in synced.data) {
            tick.set({ beeperSync: synced.data.unavailable })
          } else if (synced.data) {
            tick.set({ beeperChats: synced.data.chats, beeperMessages: synced.data.messages })
            if (synced.data.messages > 0) {
              logHeartbeat.info('Beeper sync: {messages} message(s) in {chats} chat(s)', {
                event: 'beeper-synced',
                messages: synced.data.messages,
                chats: synced.data.chats,
                files: synced.data.files,
              })
            }
            for (const note of synced.data.notes) {
              logHeartbeat.info('Beeper sync: {note}', { event: 'beeper-sync-note', note })
            }
          }
          beeperNoticeNow = await beeperSyncNotice(synced, Instant.from(instantNow()).epochMilliseconds).catch(
            () => null,
          )
        }

        // Slack channel cache: every channel the owner is in, into the state
        // area. Skipped without a workspace; the command's own lock keeps a
        // pull started by hand and this one apart.
        if (heartbeatTick % SLACK_PULL_TICKS === 0 && config.SLACK_WORKSPACE) {
          release.update('Slack channel pull')
          const pulled = await commandService.run('slack:pull', {})
          if (pulled.status !== 'success') {
            logHeartbeat.error('Slack pull failed: {message}', { event: 'slack-pull-failed', message: pulled.message })
          } else if (pulled.data) {
            const added = pulled.data.pulled.reduce((sum, channel) => sum + channel.added, 0)
            const threads = pulled.data.pulled.reduce((sum, channel) => sum + channel.threads, 0)
            tick.set({ slackChannelsRead: pulled.data.pulled.length, slackMessages: added })
            if (added > 0) {
              logHeartbeat.info('Slack pull: {messages} message(s) in {channels} channel(s), {threads} thread(s)', {
                event: 'slack-pulled',
                messages: added,
                channels: pulled.data.pulled.filter((channel) => channel.added > 0).length,
                threads,
              })
            }
            if (pulled.data.errors.length > 0) {
              logHeartbeat.error('Slack pull: {count} channel(s) failed: {message}', {
                event: 'slack-pull-errors',
                count: pulled.data.errors.length,
                message: pulled.data.errors[0].message,
              })
            }
          }
          // What Slack addressed to the owner lands in the day: one feed call, then the
          // conversations it names. Its own lock keeps a pass started by hand apart.
          release.update('Slack landing')
          const landed = await commandService.run('slack:land', {})
          if (landed.status !== 'success') {
            logHeartbeat.error('Slack landing failed: {message}', {
              event: 'slack-land-failed',
              message: landed.message,
            })
          } else if (landed.data) {
            tick.set({ slackLanded: landed.data.docs, slackLandErrors: landed.data.errors.length })
            if (landed.data.docs > 0) {
              logHeartbeat.info(
                'Slack landing: {docs} document(s) from {threads} thread(s), {conversations} conversation(s)',
                {
                  event: 'slack-landed',
                  docs: landed.data.docs,
                  threads: landed.data.threads.filter((thread) => thread.outcome.status === 'landed').length,
                  conversations: landed.data.conversations.filter((c) => c.outcome.status === 'landed').length,
                },
              )
            }
            if (landed.data.errors.length > 0) {
              logHeartbeat.error('Slack landing: {count} failed: {message}', {
                event: 'slack-land-errors',
                count: landed.data.errors.length,
                message: landed.data.errors[0],
              })
            }
          }
          // Yesterday's Slack recap, once today has started: the channel digest
          // the day summary reads. The command answers 'nothing' until a day is due.
          release.update('Slack recap')
          const recapped = await commandService.run('recap:slack', { whenDue: true, noEditor: true })
          if (recapped.status !== 'success') {
            logHeartbeat.error('Slack recap failed: {message}', {
              event: 'slack-recap-failed',
              message: recapped.message,
            })
          } else if (recapped.data?.outcome === 'recapped') {
            logHeartbeat.info('Slack recap: {day} from {channels} channel(s), {messages} message(s)', {
              event: 'slack-recapped',
              day: recapped.data.day,
              channels: recapped.data.channels,
              messages: recapped.data.messages,
            })
          }
        }

        // Needs Response: scan recent Slack/Beeper captures and Gmail Inbox (read-only)
        // on tick 1 after boot and every 5 minutes thereafter.
        if (heartbeatTick === 1 || heartbeatTick % NEEDS_RESPONSE_TICKS === 0) {
          release.update('Needs response scan')
          try {
            const scanned = await needsResponse.scan()
            tick.set({
              needsResponseActive: scanned.active,
              needsResponseGmailChecked: scanned.gmailThreadsChecked,
              needsResponseScreened: scanned.screened,
            })
            if (scanned.errors.length > 0) {
              logHeartbeat.error('Needs response scan: {count} error(s): {message}', {
                event: 'needs-response-errors',
                count: scanned.errors.length,
                message: scanned.errors[0],
              })
            }
          } catch (err) {
            logHeartbeat.error('Needs response scan failed: {message}', {
              event: 'needs-response-failed',
              message: err instanceof Error ? err.message : String(err),
            })
          }
        }

        // Day recovery (opt-in in Settings, all off by default):
        // quietly refresh stale summaries and/or auto-close untouched past days.
        if (heartbeatTick % DAY_RECOVERY_TICKS === 0) {
          const reviewSettings = dayReviewConfig(loadSkyConfig())
          if (reviewSettings.autoRefreshSummaries || reviewSettings.autoCloseDays) {
            const today = PlainDate.today()
            const nowMs = Instant.from(instantNow()).epochMilliseconds
            if (reviewSettings.autoRefreshSummaries) {
              release.update('Refreshing stale day summary')
              const refreshed = await runAutoRefreshPass({
                timeDir: config.DIR_TIME,
                today,
                nowMs,
                enabled: true,
                refresh: (ymd) => dayReview.summarize(ymd, new AbortController().signal, { force: true }),
                state: autoRefreshState,
              })
              if (refreshed.refreshed.length > 0) {
                logHeartbeat.info('Auto-refreshed stale summary for {day}', {
                  event: 'day-summary-auto-refreshed',
                  day: refreshed.refreshed[0],
                })
              }
              for (const err of refreshed.errors) {
                logHeartbeat.error('Auto-refresh summary failed for {day}: {message}', {
                  event: 'day-summary-auto-refresh-failed',
                  day: err.day,
                  message: err.message,
                })
              }
            }
            if (reviewSettings.autoCloseDays) {
              release.update('Auto-closing untouched past day')
              const closed = await runAutoClosePass({
                timeDir: config.DIR_TIME,
                today,
                nowMs,
                enabled: true,
                afterDays: reviewSettings.autoCloseAfterDays,
                close: async (ymd) => {
                  const recaps = await dayReview.recaps(ymd)
                  for (const recap of recaps) {
                    if (recap.saved) continue
                    try {
                      await dayReview.recap(recap.id, ymd)
                    } catch {
                      // Don't block auto-close if one optional recap fails.
                    }
                  }
                  await dayReview.summarize(ymd, new AbortController().signal)
                },
                state: autoCloseState,
              })
              if (closed.closed.length > 0) {
                logHeartbeat.info('Auto-closed untouched past day {day}', {
                  event: 'day-auto-closed',
                  day: closed.closed[0],
                })
              }
              for (const err of closed.errors) {
                logHeartbeat.error('Auto-close failed for {day}: {message}', {
                  event: 'day-auto-close-failed',
                  day: err.day,
                  message: err.message,
                })
              }
            }
          }
        }

        // Only follow capture holds the service. The scheduled pass owns its
        // command calls and ledger in another process; a later tick, including
        // after a restart, reads its result before launching the next pass.
        release.update('scheduled automation status check')
        const automationJob = await automationProcess.status()
        const pass = automationJob?.status === 'complete' ? automationJob.result : undefined
        tick.set({ automationsRunning: automationJob?.status === 'running' })
        if (automationJob?.status === 'failed') {
          logAutomations.error('Scheduled pass stopped: {message}', {
            event: 'automation-pass-failed',
            message: automationJob.error ?? 'worker stopped without a result',
          })
        }
        if (automationJob?.status !== 'running') {
          release.update('scheduled automation startup')
          const started = await automationProcess.start(automationPassInput(new ZonedDateTime()))
          if (started.status === 'failed') throw new Error(started.error ?? 'Scheduled worker could not start.')
          tick.set({ automationsRunning: true })
        }

        if (pass) {
          tick.set({ automationsConsidered: pass.considered, automationsRan: pass.ran.length })

          for (const ran of pass.ran) {
            if (ran.outcome === 'failed') {
              logAutomations.error('{name} failed: {message}', {
                event: 'automation-failed',
                name: ran.name,
                run: ran.run,
                lateMinutes: ran.lateMinutes,
                message: ran.message ?? 'no detail given',
              })
            } else {
              logAutomations.info('ran {name} → {outcome}', {
                event: 'automation-ran',
                name: ran.name,
                run: ran.run,
                outcome: ran.outcome,
                lateMinutes: ran.lateMinutes,
              })
            }
          }

          for (const problem of pass.charterErrors) {
            reportAutomationProblemOnce(`charter:${problem.path}:${problem.error}`, () =>
              logAutomations.error('unreadable charter {path}: {error}', {
                event: 'automation-charter-error',
                path: problem.path,
                error: problem.error,
              }),
            )
          }

          for (const warning of pass.unknownKeys) {
            reportAutomationProblemOnce(`keys:${warning.name}:${warning.keys.join(',')}`, () =>
              logAutomations.warn('{name} carries frontmatter nothing reads: {keys}', {
                event: 'automation-unknown-keys',
                name: warning.name,
                keys: warning.keys,
              }),
            )
          }

          if (pass.stateError) {
            const stateError = pass.stateError
            reportAutomationProblemOnce(`state:${stateError}`, () =>
              logAutomations.error('run-state unusable, every charter reads as never run: {error}', {
                event: 'automation-state-error',
                error: stateError,
              }),
            )
          }
        }
      } catch (err) {
        tick.fail(err)
        return
      } finally {
        heartbeatRunning = false
        release()
      }
      tick.emit()
    }, HEARTBEAT_INTERVAL_MS)
    logHeartbeat.info('Started (every {intervalSecs}s)', { intervalSecs: HEARTBEAT_INTERVAL_MS / 1000 })

    watchFiles()
  } catch (err) {
    boot.fail(err)
    throw err
  } finally {
    booting()
  }
}

// Entity/score stores are add-only during incremental updates, so removals
// need a full rebuild (see server.rebuildEntityStores). Debounced: a burst of
// deletions (dir removal, sync sweep) triggers one rebuild, and a rebuild
// requested mid-run schedules exactly one follow-up.
let entityRebuildTimer: ReturnType<typeof setTimeout> | null = null
let entityRebuildRunning = false
let entityRebuildQueued = false

function scheduleEntityRebuild() {
  if (entityRebuildTimer) clearTimeout(entityRebuildTimer)
  entityRebuildTimer = setTimeout(async () => {
    entityRebuildTimer = null
    if (entityRebuildRunning) {
      entityRebuildQueued = true
      return
    }
    entityRebuildRunning = true
    try {
      await server.rebuildEntityStores()
    } catch (err) {
      logWatcher.error('Entity store rebuild failed', err as Error)
    } finally {
      entityRebuildRunning = false
      if (entityRebuildQueued) {
        entityRebuildQueued = false
        scheduleEntityRebuild()
      }
    }
  }, 2_000)
}

async function watchFiles() {
  logWatcher.info('Starting file watcher')
  const watcher = MarkdownWatcher.getInstance()
  for await (const ret of watcher.run()) {
    if (ret.error) {
      logWatcher.error('watcher error: {error}', { error: ret.error })
      continue
    }

    if (!ret.file) continue
    // Log lifecycle events (create/remove) for diagnosability; modify events
    // fire on every save and sync touch, far too noisy to log.
    if (ret.event === 'create' || ret.event === 'remove') {
      logWatcher.info('{event}: {file}', { event: ret.event, file: ret.file })
    }

    // Update MarkdownStore for live queries and link resolution. set/delete
    // bump the store version, which the DomainCollection resolver caches
    // (yoga delegates and executeQuery) compare on their next query — no
    // invalidation call belongs here. One used to live here and silently
    // targeted a cache the served yoga resolvers never read, so deleted
    // files kept resolving until the next restart.
    const mdStore = server.markdownStore
    if (mdStore) {
      if (ret.event === 'remove') {
        mdStore.delete(ret.file)
      } else if (ret.contents !== undefined) {
        mdStore.set(ret.file, ret.contents)
      }
    }

    // Removed files never reach processFileUpdate (no contents): their share
    // of the scores goes now; the rosters, which only ever grow, follow with
    // a rebuild from disk.
    if (ret.event === 'remove') {
      if (store.forgetFile(ret.file)) {
        store.emitPersonScoresUpdated()
        store.emitOrgScoresUpdated()
        store.emitTagScoresUpdated()
      }
      scheduleEntityRebuild()
    }

    if (ret.contents !== undefined) {
      const { personScoresUpdated, orgScoresUpdated, tagScoresUpdated } = processFileUpdate(
        ret.contents,
        ret.file,
        server.entityDetector,
        server.scanners,
      )
      if (personScoresUpdated) store.emitPersonScoresUpdated()
      if (orgScoresUpdated) store.emitOrgScoresUpdated()
      if (tagScoresUpdated) store.emitTagScoresUpdated()
    }
    // Include empty files and deletions, after the stores have seen the change.
    server.notebookChanges.changed(ret.file)
  }
}
