import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { AgentError, agentBrief, type AgentsHost } from '#lib/agents/host.ts'

export function createAgentRoutes(host: AgentsHost) {
  const app = new Hono()
  app.use(
    '*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ message: 'Shorten the role, success criteria or personality before saving.' }, 413),
    }),
  )
  app.onError((error, c) => {
    if (error instanceof AgentError) return c.json({ message: error.message }, 409)
    return c.json({ message: 'Could not access the agent files. Check the local Sky directories and try again.' }, 500)
  })
  app.get('/', async (c) => c.json(await host.list(), 200, { 'Cache-Control': 'no-store' }))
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
