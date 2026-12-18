import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { AgentChat, AgentMessage, AssignmentCommand, AssignmentReport } from '#lib/agents/assignments.ts'
import { AgentError, agentBrief, type AgentsHost } from '#lib/agents/host.ts'
import { Access } from '#lib/agents/inference/manager.ts'
import { agentKey, selfKey } from '#lib/agents/types.ts'
import { Id, WorkstreamError } from '#lib/workstreams/types.ts'
import type { WorkstreamsRoutesOptions } from '../workstreams/mod.ts'
import { guestAssignments } from './assignments.ts'
import { agentRequest, chatRequest, chatImage } from './bridge.ts'
import { guestChat } from './chat.ts'

export function createAgentRoutes(host: AgentsHost, projects?: WorkstreamsRoutesOptions) {
  const app = new Hono()
  app.use(
    '*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ message: 'This request exceeds 64 KB. Shorten the text and retry.' }, 413),
    }),
  )
  app.onError((error, c) => {
    if (error instanceof AgentError || error instanceof WorkstreamError) return c.json({ message: error.message }, 409)
    return c.json({ message: 'Could not access the agent files. Check the local Sky directories and try again.' }, 500)
  })
  app.get('/', async (c) => c.json(await host.list(), 200, { 'Cache-Control': 'no-store' }))
  app.on(['GET', 'POST'], '/:key/inference', async (c) => {
    if (host.identity() || !host.inference) return c.notFound()
    const key = c.req.param('key')
    c.header('Cache-Control', 'no-store')
    if (c.req.method === 'GET') return c.json(await host.inference.settings(key))
    const grant = Access.safeParse(await c.req.json().catch(() => null))
    if (!grant.success) return c.json({ message: 'Choose daily limits of 1–10,000 requests and 0–100 images.' }, 400)
    return c.json(await host.inference.settings(key, grant.data))
  })
  app.on(['GET', 'POST'], '/:key/chat', async (c) => {
    c.header('Cache-Control', 'no-store')
    const key = c.req.param('key')
    const cursor = AgentMessage.shape.requestId.optional().safeParse(c.req.query('before'))
    if (!cursor.success) return c.json({ message: 'Choose a valid message.' }, 400)
    let input: AgentMessage | undefined
    if (c.req.method === 'POST') {
      const parsed = AgentMessage.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success)
        return c.json(
          { message: 'Send a message of up to 12,000 characters and check the work you’re replying to.' },
          400,
        )
      input = parsed.data
    }
    const identity = host.identity()
    if (key !== selfKey) {
      if (identity) return c.json({ message: 'Agents cannot message another notebook.' }, 403)
      return c.json(await chatRequest(host, key, input, cursor.data))
    }
    if (!identity || !projects) return c.notFound()
    const agent = agentKey(identity.name)
    if (!input && c.req.query('check') === '1') return c.json({ protocol: 1, agent, items: [], turns: [] })
    const chat = guestChat(projects)
    const report = input ? await chat.send(agent, input) : await chat.report(agent, cursor.data)
    return c.json(AgentChat.parse(report))
  })
  app.get('/:key/chat/:id/image', async (c) => {
    const { key, id } = c.req.param()
    if (!AgentMessage.shape.requestId.safeParse(id).success) return c.notFound()
    const identity = host.identity()
    if (identity && key !== selfKey) return c.notFound()
    const bytes =
      key === selfKey ? identity && projects && (await guestChat(projects).image(id)) : await chatImage(host, key, id)
    if (!bytes) return c.notFound()
    return c.body(bytes, 200, {
      'content-type': 'image/png',
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    })
  })
  app.on(['GET', 'POST'], '/:key/assignments', async (c) => {
    c.header('Cache-Control', 'no-store')
    const key = c.req.param('key')
    const selected = Id.optional().safeParse(c.req.query('id'))
    if (!selected.success) return c.json({ message: 'Choose a valid assignment.' }, 400)
    let command: AssignmentCommand | undefined
    if (c.req.method === 'POST') {
      const parsed = AssignmentCommand.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success)
        return c.json({ message: 'Check the title, brief, due date or review details and retry.' }, 400)
      command = parsed.data
    }
    const identity = host.identity()
    if (key !== selfKey) {
      if (identity) return c.json({ message: 'Agents cannot delegate to another notebook.' }, 403)
      return c.json(await agentRequest(host, key, command, selected.data))
    }
    if (!identity || !projects) return c.notFound()
    const agent = agentKey(identity.name)
    if (!command && c.req.query('check') === '1') return c.json({ protocol: 1, agent, items: [] })
    const guest = guestAssignments(projects)
    const report = command ? await guest.submit(agent, command) : await guest.report(agent, selected.data)
    return c.json(AssignmentReport.parse(report))
  })
  app.get('/:key/portrait', async (c) => {
    const bytes = await host.portrait(c.req.param('key'))
    if (!bytes) return c.notFound()
    return c.body(bytes, 200, {
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-cache',
    })
  })
  app.post('/', async (c) => {
    const parsed = agentBrief.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ message: 'Check the agent name and complete the role, success criteria and personality.' }, 400)
    return c.json(await host.create(parsed.data), 202)
  })
  app.post('/:key/:action', async (c) => {
    const { key, action } = c.req.param()
    if (action !== 'start' && action !== 'stop') return c.json({ message: 'Choose start or stop.' }, 400)
    await host.control(key, action)
    return c.json({ key }, 202)
  })
  return app
}
