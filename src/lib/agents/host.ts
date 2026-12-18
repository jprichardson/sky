import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import * as path from 'node:path'
import { z } from 'zod'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { readSystemTimezone } from '#lib/sys/systemTimezone.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { AGENTS_FOLDER } from '#shared/config/roots.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { AgentInference } from './inference/manager.ts'
import { portraitVersion, readPortrait } from './portrait.ts'
import {
  checkFolder,
  findSmolvm,
  checkMachine,
  health,
  machine,
  mountPaths,
  stageFile,
  type Operation,
  type Roots,
} from './runtime.ts'
import {
  agentKey,
  agentName,
  selfKey,
  type AgentAction,
  type AgentBrief,
  type AgentsReport,
  type AgentSummary,
  type NotebookAgent,
} from './types.ts'

export const agentBrief = z.strictObject({
  name: z.string().trim().min(1).max(40).regex(agentName),
  role: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\r\n]+$/),
  responsibilities: z.string().trim().min(1).max(5000),
  success: z.string().trim().min(1).max(4000),
  personality: z.string().trim().min(1).max(4000),
})
const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const recordSchema = agentBrief.extend({
  key: z.string().regex(keyPattern),
  port: z.number().int().min(1024).max(65535),
  timezone: z.string(),
})
type RecordData = z.infer<typeof recordSchema>
interface HostConfig {
  DIR_SKY_LOCAL: string
  TIMEZONE?: string
  agentRoots(key: string): Roots
}
export class AgentError extends Error {}

function choosePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (!address || typeof address === 'string') reject(new AgentError('No local port available. Try again.'))
        else resolve(address.port)
      })
    })
  })
}

export function profile(brief: AgentBrief) {
  const today = PlainDate.today().ymd
  return [
    '---',
    'name: ' + JSON.stringify(brief.name),
    'created: ' + today,
    'updated: ' + today,
    '---',
    '',
    '## Role',
    '',
    brief.name + ' · ' + brief.role,
    '',
    brief.responsibilities,
    '',
    '## Success criteria',
    '',
    brief.success,
    '',
    '## Personality',
    '',
    brief.personality,
    '',
  ].join('\n')
}

const lifecycle = (roots: Roots) =>
  createProcessJob<Operation, void>({
    dir: path.join(roots.DIR_SKY_LOCAL, 'lifecycle'),
    module: new URL('./provision.ts', import.meta.url),
  })

export function createAgentsHost(config: HostConfig, runtime = { findSmolvm, lifecycle, machine, health }) {
  const directory = path.join(config.DIR_SKY_LOCAL, AGENTS_FOLDER)
  // An existing VM may already be serving pages when the host provisions its identity.
  const identity = (): NotebookAgent | undefined => {
    try {
      const file = readSkyConfigFile(path.join(config.DIR_SKY_LOCAL, 'config.jsonc'))
      const agent = agentIdentity(file?.parsed?.agent)
      if (agent) return { ...agent, key: selfKey, portraitVersion: portraitVersion(config.DIR_SKY_LOCAL) }
    } catch {
      // Keep serving the notebook if the local settings are temporarily unreadable.
      return undefined
    }
  }
  const timezone = async () => config.TIMEZONE || (await readSystemTimezone()) || 'UTC'
  const file = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'agent.json')
  const read = async (key: string) => {
    if (!keyPattern.test(key)) throw new AgentError('Invalid agent name.')
    const roots = config.agentRoots(key)
    await checkFolder(directory)
    await checkFolder(roots.DIR_SKY_LOCAL)
    const raw = await readJson<unknown>(file(roots))
    if (!raw) return null
    const record = recordSchema.parse(raw)
    if (record.key !== key) throw new AgentError('The saved agent does not match its folder.')
    return record
  }
  const start = async (record: RecordData, action: AgentAction) => {
    const roots = config.agentRoots(record.key)
    const job = runtime.lifecycle(roots)
    const agent = { name: record.name, role: record.role }
    const active = await job.start({ roots, port: record.port, timezone: record.timezone, action, agent })
    if (active.input.action !== action)
      throw new AgentError('An operation is already in progress. Wait for it to finish.')
  }
  async function summary(record: RecordData, binary: string | null): Promise<AgentSummary> {
    const roots = config.agentRoots(record.key)
    const version = portraitVersion(roots.DIR_SKY_LOCAL)
    let hasCredentialBindings = false
    const result = (status: AgentSummary['status'], message: string) => ({
      ...record,
      ...(hasCredentialBindings && { hasCredentialBindings }),
      portraitVersion: version,
      status,
      message,
    })
    if (!binary) return result('failed', 'Install SmolVM on this machine to manage this agent.')
    const job = await runtime.lifecycle(roots).status()
    if (job?.status === 'running') {
      return job.input.action === 'stop'
        ? result('stopping', 'Stopping the virtual machine')
        : result('starting', (await readJson<string>(stageFile(roots))) || 'Preparing the virtual machine')
    }
    const vm = await runtime
      .machine(binary, roots)
      .inspect()
      .catch(() => null)
    hasCredentialBindings = !!vm?.credentials?.length
    if (vm?.state === 'running') {
      try {
        checkMachine(vm, record.port, await mountPaths(roots))
      } catch {
        return result(
          'failed',
          'The VM folders or port no longer match this agent. Stop it and restore the original configuration.',
        )
      }
      const state = await runtime.health(record.port)
      if (state)
        return result(
          state,
          state === 'running' ? 'Sky is running' : 'Sky needs attention. Open the notebook to review the issue.',
        )
    }
    if (job?.status === 'failed')
      return result('failed', ((await readJson<string>(stageFile(roots))) || 'Setup') + ' failed. ' + job.error)
    if (vm === null) return result('failed', 'Could not read the VM state. Check SmolVM and retry.')
    if (vm?.state === 'running')
      return result('failed', 'The VM is running but Sky did not answer. Stop and start the agent again.')
    return result('stopped', 'The notebook is saved. Start this agent to reopen it.')
  }
  return {
    identity,
    async assignmentPort(key: string) {
      if (identity()) throw new AgentError('Assignments can only be delegated from the owner’s Sky.')
      const record = await read(key)
      if (!record) throw new AgentError('Agent not found. Refresh your list of agents.')
      const agent = await summary(record, await runtime.findSmolvm())
      if (agent.status !== 'running' && agent.status !== 'degraded') throw new AgentError(agent.message)
      return record.port
    },
    async portrait(key: string) {
      if (key === selfKey) return identity() ? readPortrait(config.DIR_SKY_LOCAL) : null
      if (!(await read(key).catch(() => null))) return null
      return readPortrait(config.agentRoots(key).DIR_SKY_LOCAL)
    },
    async list(): Promise<AgentsReport> {
      const binary = await runtime.findSmolvm()
      const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
        if (missing(error)) return []
        throw error
      })
      const problems: string[] = []
      const rows = await Promise.all(
        entries
          .filter((e) => e.isDirectory() && keyPattern.test(e.name))
          .map(async ({ name }) => {
            try {
              const record = await read(name)
              return record && (await summary(record, binary))
            } catch {
              problems.push('Could not load ' + name + '. Check its local agent.json and folder permissions.')
              return null
            }
          }),
      )
      const agents = rows.filter((a): a is AgentSummary => a !== null)
      return { agents, problems, available: !!binary, timezone: await timezone() }
    },
    async create(input: AgentBrief) {
      const brief = agentBrief.parse(input)
      const key = agentKey(brief.name)
      if (key === 'new') throw new AgentError('Choose a name other than New.')
      if (!(await runtime.findSmolvm()))
        throw new AgentError('Install SmolVM on the Sky host before creating an agent.')
      const roots = config.agentRoots(key)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await checkFolder(directory)
      return withProcessLock(path.join(directory, '.create'), async () => {
        if (new Set(Object.values(roots)).size !== 3)
          throw new AgentError('Set separate notebook, data and runtime directories before creating an agent.')
        for (const dir of Object.values(roots)) {
          if (dir.includes(':')) throw new AgentError('Choose Sky directories without colons for SmolVM.')
          await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 })
          await checkFolder(path.dirname(dir))
          const occupied = await readdir(path.dirname(dir))
          if (occupied.some((name) => name.toLowerCase() === key))
            throw new AgentError('An agent or folder named ' + brief.name + ' already exists. Choose another name.')
        }
        const record = { ...brief, key, port: await choosePort(), timezone: await timezone() }
        for (const dir of Object.values(roots)) await mkdir(dir, { mode: 0o700 })
        await mountPaths(roots)
        await mkdir(path.join(roots.DIR_BASE, 'me'), { mode: 0o700 })
        await writeFile(path.join(roots.DIR_BASE, 'me', 'about.md'), profile(brief), { flag: 'wx', mode: 0o600 })
        await writeJson(file(roots), record, 2)
        await start(record, 'start')
        return { key }
      })
    },
    async control(key: string, action: AgentAction) {
      const record = await read(key).catch((error) => {
        if (missing(error)) return null
        throw error
      })
      if (!record) throw new AgentError('Agent not found. Refresh your list of agents.')
      await start(record, action)
    },
  }
}
export type AgentsHost = ReturnType<typeof createAgentsHost> & { inference?: AgentInference }
