import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { AGENTS_FOLDER } from '#shared/config/roots.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { AgentError, type AgentsHost } from '../host.ts'
import { checkFolder, findSmolvm, type Roots } from '../runtime.ts'
import type { connect } from './channel.ts'
import type { Reserve } from './policy.ts'

export const Access = z.strictObject({
  enabled: z.boolean(),
  dailyRequests: z.number().int().min(1).max(10000),
  dailyImages: z.number().int().min(0).max(100),
})
const defaults = { enabled: false, dailyRequests: 100, dailyImages: 4 }
const usage = z.strictObject({
  day: z.string(),
  requests: z.number().int().nonnegative(),
  images: z.number().int().nonnegative(),
  models: z.record(z.string(), z.number().int().nonnegative()),
})

/** Charge before dispatch. Concurrent calls, retries and service restarts all see the same limits. */
export function ledger(dir: string, today = () => PlainDate.today().ymd) {
  const file = join(dir, 'inference.json')
  const totals = join(dir, 'inference-usage.json')
  const access = async () => Access.parse((await readJson(file)) ?? defaults)
  async function counts() {
    const current = await readJson(totals)
    const day = today()
    const saved = current ? usage.parse(current) : null
    return saved?.day === day ? saved : usage.parse({ day, requests: 0, images: 0, models: {} })
  }
  const reserve: Reserve = (provider, model, image) =>
    withProcessLock(file + '.lock', async () => {
      const settings = await access()
      const entry = await counts()
      if (
        !settings.enabled ||
        entry.requests >= settings.dailyRequests ||
        (image && entry.images >= settings.dailyImages)
      )
        return false
      entry.requests++
      if (image) entry.images++
      const name = provider + '/' + model
      entry.models[name] = (entry.models[name] ?? 0) + 1
      await writeJson(totals, entry)
      return true
    })
  const save = (settings: z.infer<typeof Access>) =>
    withProcessLock(file + '.lock', () => writeJson(file, Access.parse(settings)))
  return { reserve, access, counts, save }
}

type Config = { DIR_SKY_LOCAL: string; agentRoots: (key: string) => Roots }
export function createAgentInference(host: AgentsHost, config: Config, hold: () => () => void) {
  const directory = join(config.DIR_SKY_LOCAL, AGENTS_FOLDER)
  const channels = new Map<string, Awaited<ReturnType<typeof connect>>>()
  const connecting = new Set<string>()
  let stopped = false
  async function account(key: string) {
    if (host.identity() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key))
      throw new AgentError('Only the owner can share models with a registered agent.')
    const roots = config.agentRoots(key)
    await checkFolder(directory)
    await checkFolder(roots.DIR_SKY_LOCAL)
    const record = await readJson<{ key: string }>(join(roots.DIR_SKY_LOCAL, 'agent.json'))
    if (record?.key !== key) throw new AgentError('Unknown agent. Refresh your list of agents.')
    return ledger(roots.DIR_SKY_LOCAL)
  }
  async function reconcile(key: string) {
    if (stopped || connecting.has(key)) return
    connecting.add(key)
    try {
      const usage = await account(key)
      if (!(await usage.access()).enabled) {
        channels.get(key)?.stop()
        return
      }
      if (channels.has(key)) return
      // Recheck the registered SmolVM, including the two permitted folders, on every connection.
      await host.assignmentPort(key)
      const binary = await findSmolvm()
      if (!binary || stopped) return
      const { connect } = await import('./channel.ts')
      const channel = await connect(binary, config.agentRoots(key), usage.reserve, () => channels.delete(key), hold)
      channels.set(key, channel)
      if (stopped || !(await usage.access()).enabled) channel.stop()
    } catch {
      // The VM may be stopped, starting or mid-upgrade. Retry when it is ready.
      channels.get(key)?.stop()
    } finally {
      connecting.delete(key)
    }
  }
  async function scan() {
    if (stopped) return
    if (host.identity()) {
      for (const channel of channels.values()) channel.stop()
      return
    }
    const registered = (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter((entry) =>
      entry.isDirectory(),
    )
    for (const [key, channel] of channels) if (!registered.some((e) => e.name === key)) channel.stop()
    for (const entry of registered) void reconcile(entry.name)
  }
  return {
    async settings(key: string, update?: z.infer<typeof Access>) {
      const usage = await account(key)
      if (update) {
        await usage.save(update)
        if (!update.enabled) channels.get(key)?.stop()
        else await reconcile(key)
      }
      return { ...(await usage.access()), usage: await usage.counts(), connected: channels.get(key)?.ready() ?? false }
    },
    start() {
      void scan()
      const interval = setInterval(() => void scan(), 10000)
      interval.unref()
      return () => {
        stopped = true
        clearInterval(interval)
        for (const channel of channels.values()) channel.stop()
      }
    },
  }
}
export type AgentInference = ReturnType<typeof createAgentInference>
export type InferenceSettings = Awaited<ReturnType<AgentInference['settings']>>
