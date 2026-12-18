import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import type { AgentsHost } from '#lib/agents/host.ts'
import { pressRelations, agentKey, selfKey, type AgentSummary } from '#lib/agents/types.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import type { QueryModel } from './interpret.ts'
import { collections } from './mod.ts'

export const first = 'time/2031/W03/01-15/meetings/09-00_Atlas-Call.md'
export const second = 'time/2031/W03/01-16/meetings/09-00_Atlas-Call.md'
export const third = 'time/2031/W03/01-17/meetings/09-00_Atlas-Call.md'
export const handbook = 'library/Handbook.md'
export const transcript = 'WEBVTT\n\n00:01:15.000 --> 00:01:20.000\nJane Doe: Check the trail signs on Friday.\n'
export const meeting = (title: string, files = false) =>
  '---\nsummary: Atlas Call · ' +
  title +
  '\nseries: Atlas Call\ntags: Atlas/All Hands\nwho: Jane Doe\n' +
  (files ? 'attachments:\n  - file: Notes.vtt\n  - file: Source.mp4\n' : '') +
  '---\n\n## What we decided\n\nTest offline maps this summer.\n'
async function notebook(base: string) {
  const dirs = ['time', 'library', 'people', 'orgs', 'projects'].map((d) => path.join(base, d))
  for (const dir of dirs) await mkdir(dir, { recursive: true })
  const data = path.join(base, '.data')
  const store = await MarkdownStore.build({
    timeDirs: [dirs[0]],
    libraryDir: dirs[1],
    peopleDirs: [dirs[2]],
    orgDirs: [dirs[3]],
    projectsDir: dirs[4],
  })
  const put = async (id: string, text: string) => {
    const file = path.join(base, id)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
    store.set(file, text)
  }
  return { store, roots: dirs, base, put, data, trashDir: path.join(base, '.trash') }
}
export async function fixture(queryModel: QueryModel = async () => 'NONE') {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-collections-'))
  const owner = await notebook(path.join(root, 'owner'))
  const guest = await notebook(path.join(root, 'guest'))
  const dir = path.join(owner.data, 'attachments/2031/01/15')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'Notes.vtt'), transcript)
  await writeFile(path.join(dir, 'Source.mp4'), '0123456789')
  await owner.put(first, meeting('Summer roadmap', true))
  await owner.put(second, meeting('A new trail guide'))
  await owner.put(handbook, '---\ntitle: Employee handbook\n---\n\nJoin the atlas call on Friday.')
  await owner.put('library/Private.md', '# Private plans\n\nConfidential')
  const rows: AgentSummary[] = []
  const host: AgentsHost = {
    identity: () => undefined,
    assignmentPort: async () => port,
    portrait: async () => null,
    async list() {
      return { agents: rows, available: true, timezone: 'UTC' }
    },
    async create(brief) {
      const key = agentKey(brief.name)
      rows.push({ ...brief, key, port, timezone: 'UTC', status: 'running', message: 'Ready' })
      return { key }
    },
    async control() {},
  }
  const agent: AgentsHost = { ...host, identity: () => ({ ...pressRelations, key: selfKey }) }
  const remote = createTestHttpApp(guest.roots, {
    agents: agent,
    markdownStore: guest.store,
    userDataDir: guest.data,
    trashDir: guest.trashDir,
  })
  const server = serve({ fetch: remote.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No port')
  const port = address.port
  await host.create(pressRelations)
  const service = collections({
    ...owner,
    queryModel,
    host,
    tailnet: async () => ({ host: 'sky.example.com', login: 'owner@example.com' }),
  })
  const app = createTestHttpApp(owner.roots, {
    agents: host,
    markdownStore: owner.store,
    userDataDir: owner.data,
    trashDir: owner.trashDir,
    collectionsService: service,
    chat: {
      timeDir: owner.roots[0],
      createSession: async () => {
        throw new Error('No chat in this fixture')
      },
    },
  })
  const end = service.start()
  return {
    owner,
    guest,
    app,
    remote,
    port,
    host,
    async close() {
      end()
      if ('closeAllConnections' in server) server.closeAllConnections()
      server.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}
