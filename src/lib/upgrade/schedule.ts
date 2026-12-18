import * as path from 'node:path'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { getDarwinIdleMs } from '#lib/sys/idle.ts'
import fetchNow from '#shared/nbfs/fetchNow.ts'
import readDay from '#shared/nbfs/readDay.ts'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { CIError, selectGate, type CIGate } from './ci.ts'
import { discover, pinned, recheck, type Range } from './discovery.ts'
import { Deferred, execute, green, production, WaitingForCI, type EngineTools } from './engine.ts'
import { Busy, participants, paused } from './gate.ts'
import { remoteHead, revision } from './git.ts'
import { fingerprint, NotebookChanged, scan } from './notebook.ts'
import { createPlan, readPlan, type UpgradePlan } from './plan.ts'
import { checkpoint, nowMs, policy, type Installation, type UpdatePolicy } from './state.ts'
import { exclusive, remoteCheckFailed, type Report } from './status.ts'

export const intervalMs = 60_000
const restMs = 3 * 3_600_000
const activityPath = (install: Installation) => path.join(install.state, 'activity.json')

export async function interaction(install: Installation, at = nowMs()) {
  await writeJson(activityPath(install), { at })
}

export function nightFor(now: ZonedDateTime) {
  const hour = Number(now.time.split(':')[0])
  const day = now.plainDateTime.plainDate
  return hour >= 22 ? day.addDays(1).ymd : hour < 4 ? day.ymd : null
}

interface Clock {
  now: () => ZonedDateTime
  idle: () => Promise<number | null>
  started: (now: ZonedDateTime, install: Installation) => Promise<PlainDate | null>
}
export const clock: Clock = {
  now: () => ZonedDateTime.now(),
  idle: getDarwinIdleMs,
  started: async (now, install) => {
    const timeDir = path.join(install.notebook, 'time')
    const date = now.plainDateTime.plainDate
    // fetchNow normally walks past unreadable days. A malformed current file
    // cannot establish that the person has yet to start today.
    const today = await readDay(date, timeDir).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
    if (today?.yamlError) return null
    if (today?.started) return date
    return (await fetchNow({ now, timeDir, headless: false })).plainDateTime.plainDate
  },
}

export async function eligibleNight(install: Installation, time: Clock = clock) {
  const now = time.now()
  const night = nightFor(now)
  if (!night) return null
  const idle = await time.idle()
  if (idle === null || !Number.isFinite(idle) || idle <= restMs) return null
  const last = await readJson<{ at: number }>(activityPath(install))
  if (last && (!Number.isSafeInteger(last.at) || now.epochMilliseconds - last.at <= restMs)) return null
  const started = await time.started(now, install).catch(() => null)
  return started && PlainDate.compare(started, now.plainDateTime.plainDate) < 0 ? night : null
}

interface Poll {
  minute?: number
  night?: string
}
interface Pending {
  target: string
  range?: Range
  plan?: string
  rehearsed?: boolean
  current?: boolean
  retryAt?: number
  waitingForCI?: number
  scope: 'app' | 'notebook'
  gate?: CIGate
}

function sameRange(saved: Range | undefined, range: Range) {
  return (
    saved?.target === range.target &&
    saved.buildHead === range.buildHead &&
    saved.lastMigratedHead === range.lastMigratedHead &&
    saved.reviewFrom === range.reviewFrom
  )
}

const pendingPath = (install: Installation) => path.join(install.state, 'pending.json')
const pollPath = (install: Installation) => path.join(install.state, 'poll.json')

/** The supervisor can skip spawning a new runtime for a sleeping or already
 * checked installation. Only the updater can claim this slot, under the lock. */
export async function nextPoll(
  install: Installation,
  settings: UpdatePolicy,
  time: Clock = clock,
): Promise<Poll | null> {
  if (settings.mode === 'off' || paused(install.root)) return null
  const now = time.now()
  const night = nightFor(now)
  if (settings.mode === 'personal' && !night) return null
  const previous = await readJson<Poll>(pollPath(install))
  if (settings.mode === 'personal') {
    if (!night || previous?.night === night || (await eligibleNight(install, time)) !== night) return null
    return { ...previous, night }
  }
  const minute = Math.floor(now.epochMilliseconds / intervalMs)
  return previous?.minute === minute ? null : { ...previous, minute }
}

async function claim(install: Installation, settings: UpdatePolicy, time: Clock): Promise<Poll | null> {
  return withProcessLock(path.join(install.root, 'poll-lock'), async () => {
    const next = await nextPoll(install, settings, time)
    if (next) await writeJson(pollPath(install), next)
    return next
  })
}

export interface SchedulerTools extends EngineTools {
  time: Clock
  remote: typeof remoteHead
  check: typeof discover
}
export const schedulerTools: SchedulerTools = { ...production, time: clock, remote: remoteHead, check: discover }

async function pendingAttempt(
  install: Installation,
  settings: UpdatePolicy,
  gate: CIGate,
  tools: SchedulerTools,
  remote: string | null,
  authorize: () => Promise<void>,
  signal: AbortSignal,
  tell: Report,
) {
  const file = pendingPath(install)
  const tellCurrent = (target: string) =>
    tell('current', settings.migrate ? 'Sky and this notebook are up to date.' : 'Sky is up to date.', target)
  // Older schedulers could cache failed reviews even with migrate=false. Never
  // carry their plan, retry timer or review hold into an app-only update.
  const scope = settings.migrate ? 'notebook' : 'app'
  const previous = await readJson<Pending>(file)
  const saved = previous?.scope === scope ? previous : null
  let pending = saved && saved.target === remote ? saved : null
  if (pending && pending.gate !== gate) {
    pending = {
      ...pending,
      gate,
      retryAt: undefined,
      waitingForCI: undefined,
      rehearsed: undefined,
    }
  }
  const now = tools.time.now().epochMilliseconds
  // Discovery stays on its minute cadence. Do not repeatedly pay for an unavailable model,
  // rescan an ambiguous notebook, or exhaust the CI quota on a failing build.
  if (pending?.retryAt && pending.retryAt > now) return
  if (
    pending?.current &&
    (!settings.migrate || (await checkpoint(install)) === remote) &&
    (await revision(install.code, 'HEAD'))?.sha === remote
  ) {
    // This poll proved Git is reachable again. It cannot resolve an unrelated update failure.
    if (await remoteCheckFailed(install)) await tellCurrent(pending.target)
    return
  }
  const held = await readJson<{ target: string }>(path.join(install.state, 'restored.json'))
  if (remote && held?.target === remote) {
    await tell('blocked', 'This build was rolled back. Waiting for a new build or a manual upgrade.', remote)
    return
  }
  if (pending?.rehearsed && (await participants(install.root)).some((entry) => entry.kind !== 'service'))
    throw new Busy()
  let range = pending?.range
  if (range) {
    try {
      await recheck(install, range)
    } catch {
      range = undefined
    }
  }
  if (!range || range.target !== remote || range.reviewFrom !== undefined || !pending) {
    await authorize()
    await tell('checking', 'Checking origin/main.')
    const checked = await tools.check(install, signal)
    if (checked.blocked.length) {
      await tell('blocked', checked.blocked.join(' '), checked.target ?? undefined)
      return
    }
    range = pinned(checked)
    if (held?.target === range.target) {
      await tell('blocked', 'This build was rolled back. Waiting for a new build or a manual upgrade.', range.target)
      return
    }
    pending = {
      target: range.target,
      range,
      scope,
      gate,
      plan: settings.migrate && sameRange(saved?.range, range) ? saved?.plan : undefined,
    }
    if (range.buildHead === range.target && (!settings.migrate || !checked.needsReview)) {
      await writeJson(file, { ...pending, current: true })
      await tellCurrent(range.target)
      return
    }
    await writeJson(file, pending)
  }
  const { target } = range
  // A missing preview or a stale pointer must never redirect this attempt to
  // another valid plan. Rebuild from the pinned range and recheck CI instead.
  const cached = settings.migrate && pending.plan ? await readPlan(install, pending.plan).catch(() => null) : null
  let plan: UpgradePlan | null = cached && sameRange(cached.range, range) ? cached : null
  // Only ask the model again for a blocked decision if the notebook changed.
  if (
    plan?.assessment.decisions.length &&
    plan.before !== fingerprint(await scan(install.notebook, undefined, signal))
  ) {
    plan = null
    pending.plan = undefined
  }
  for (let attempt = 0; ; attempt++) {
    try {
      if (settings.migrate && !plan) {
        await authorize()
        // Never send an unverified branch to the configured model automatically.
        await tell('checking', `Checking CI gate ${gate} in GitHub Actions.`, target, undefined, {
          gate,
          runUrl: undefined,
        })
        const ci = await green(install, target, tools, gate, signal)
        await tell('planning', 'Inspecting changes since the last verified notebook build.', target, undefined, {
          gate,
          runUrl: ci.runUrl,
        })
        plan = await createPlan(install, range, tools.model, signal)
        pending.plan = plan.id
        await writeJson(file, pending)
      }
      if (plan?.assessment.decisions.length) {
        // Authorization changes invalidate this cache. Revisit unresolved owner decisions
        // periodically so that correcting a collision can unblock the same build.
        await writeJson(file, { ...pending, retryAt: now + 15 * intervalMs })
        await tell('blocked', plan.assessment.decisions.join(' '), target, plan.id)
        return
      }
      await execute(install, plan ?? { range }, { automatic: true, gate, authorize, signal }, tell, tools)
      await writeJson(file, { target, current: true, scope, gate })
      return
    } catch (error) {
      if (error instanceof NotebookChanged) {
        plan = null
        pending = { target, range, scope, gate }
        await writeJson(file, pending)
        if (!attempt) continue
        throw new Deferred('The notebook is still changing. Sky will review it again at the next check.', { gate })
      }
      if (error instanceof Busy) await writeJson(file, { ...pending, rehearsed: true })
      else if (error instanceof WaitingForCI) {
        const waitingForCI = (pending.waitingForCI ?? 0) + 1
        const minutes = waitingForCI < 5 ? 1 : 5
        await writeJson(file, { ...pending, waitingForCI, retryAt: now + minutes * intervalMs })
      } else if (!signal.aborted && !(error instanceof Deferred)) {
        const backoff =
          error instanceof CIError && error.retryAfterMs !== undefined
            ? Math.min(Math.max(error.retryAfterMs, intervalMs), 60 * intervalMs)
            : 15 * intervalMs
        await writeJson(file, { ...pending, retryAt: now + backoff })
      }
      throw error
    }
  }
}

/** The service and a standalone watcher may both be running. Only one claims a minute
 * or a night, and every switch uses the same serialized runner as the manual command. */
export async function tick(install: Installation, tools = schedulerTools) {
  const settings = await policy(install)
  if (settings.mode === 'off' || paused(install.root)) return
  const slot = await claim(install, settings, tools.time)
  if (!slot) return
  const gate = selectGate({ automatic: true, mode: settings.mode, headless: install.headless })
  const controller = new AbortController()
  const { signal } = controller
  const authorize = async () => {
    signal.throwIfAborted()
    const current = await policy(install)
    if (
      current.mode !== settings.mode ||
      current.migrate !== settings.migrate ||
      selectGate({ automatic: true, mode: current.mode, headless: install.headless }) !== gate
    )
      throw new Deferred('Automatic update settings changed.', { gate })
    if (settings.mode === 'personal' && (await eligibleNight(install, tools.time)) !== slot.night) {
      throw new Deferred('Overnight update deferred until the next quiet night.', { gate })
    }
  }
  const monitor = setInterval(() => void authorize().catch((error) => controller.abort(error)), 5000)
  try {
    await exclusive(install, async (tell) => {
      try {
        await authorize()
        const remote = settings.mode === 'autonomous' ? await tools.remote(install.code, signal) : null
        await pendingAttempt(install, settings, gate, tools, remote, authorize, signal, tell)
      } catch (error) {
        const reason = signal.aborted ? signal.reason : error
        if (reason instanceof Deferred || reason instanceof Busy) {
          const target = reason instanceof WaitingForCI ? reason.result.target : undefined
          const meta =
            reason instanceof WaitingForCI
              ? { gate: reason.result.gate, runUrl: reason.result.runUrl }
              : reason instanceof Deferred
                ? { gate: reason.gate ?? gate, runUrl: reason.runUrl }
                : { gate }
          await tell('deferred', reason.message, target, undefined, meta)
        } else throw error
      }
    })
  } finally {
    clearInterval(monitor)
  }
}
