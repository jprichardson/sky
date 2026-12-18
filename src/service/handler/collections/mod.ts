import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import { agentKey } from '#lib/agents/types.ts'
import type { Tailnet } from '#lib/tailscale/identity.ts'
import { CollectionError, facets, matches } from './catalog.ts'
import { connectionPage } from './connection.ts'
import { interpret, type QueryModel } from './interpret.ts'
import { QueryError } from './query.ts'
import { mediaResponse, part, playback, player } from './recordings.ts'
import { digest, packet, replica } from './replica.ts'
import {
  CollectionStore,
  filterSchema,
  must,
  projected,
  review,
  saveSchema,
  selection,
  shareSchema,
  type Setup,
} from './store.ts'
import { agentSync } from './sync.ts'

const query = filterSchema.extend({
  q: z.string().trim().max(500),
  limit: z.number().int().min(1).max(50000),
  field: z.enum(facets).optional(),
  browse: z.boolean().optional(),
})
const searchText = z.strictObject({ q: z.string().trim().min(3).max(500) })
const action = z.strictObject({
  id: digest.or(z.string().regex(/^[a-f0-9]{48}$/)),
  action: z.enum(['change', 'allow', 'skip', 'revoke']),
  mode: selection.shape.mode.optional(),
  recordings: z.boolean().optional(),
  document: z.string().optional(),
})
export function collections(
  options: Setup & { host?: AgentsHost; queryModel?: QueryModel; tailnet?: () => Promise<Tailnet | null> },
) {
  const { host } = options
  const store = new CollectionStore(options)
  const sync = agentSync(store, host)
  const guest = () => host?.identity()
  const tailnet = async () => options.tailnet?.().catch(() => null)
  const routes = new Hono()
  const inbox = replica(options)
  const relay = player()
  routes.onError((err, c) => {
    if (err instanceof z.ZodError || err instanceof SyntaxError)
      return c.json({ message: 'Check the collection name, filters and sharing options, then retry.' }, 400)
    if (err instanceof AgentError || err instanceof CollectionError || err instanceof QueryError)
      return c.json({ message: err.message }, 409)
    return c.json(
      {
        message: 'Could not read or save Collections. Check the notebook folders and sharing settings, then try again.',
      },
      500,
    )
  })
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  routes.use(
    '*',
    bodyLimit({
      maxSize: 48 * 1024 * 1024,
      onError: (c) => c.json({ message: 'The collection request is too large. Choose fewer documents.' }, 413),
    }),
  )
  routes.get('/', async (c) => {
    const overview = await store.overview()
    if (overview.collections.some((c) => c.access.some((g) => g.email))) {
      const network = await tailnet()
      if (network)
        for (const c of overview.collections)
          for (const g of c.access) if (g.invite) g.link = 'https://' + network.host + '/shared/' + g.invite
    }
    return c.json({ ...overview, guest: !!guest() })
  })
  routes.get('/recipients', async (c) => {
    if (guest()) return c.notFound()
    const [network, report] = await Promise.all([tailnet(), host?.list()])
    return c.json({
      tailnet: network?.host,
      agents: report?.agents.map(({ key, name, role }) => ({ key, name, role })) ?? [],
    })
  })
  routes.post('/search', async (c) => {
    const { q, field, browse, limit, ...filter } = query.parse(await c.req.json())
    return c.json(await matches(await store.catalog(), filter, q, limit, field, browse))
  })
  routes.post('/interpret', async (c) => {
    const { q } = searchText.parse(await c.req.json())
    try {
      const plan = await interpret(q, c.req.raw.signal, options.queryModel)
      return c.json({ plan })
    } catch {
      return c.json({ message: 'Sky could not build a notebook query. Search as typed or retry.' }, 503)
    }
  })
  routes.post('/document', async (c) => {
    const { id } = z.object({ id: z.string() }).parse(await c.req.json())
    const row = must(
      (await store.catalog()).sources.find((s) => s.item.id === id),
      'This document moved or was removed. Refresh the list and try again.',
    )
    return c.json({
      item: row.item,
      body: row.entry.doc.markdown,
      files: row.files.map(({ name, text }) => ({ name, text })),
    })
  })
  routes.post('/save', async (c) => {
    const result = await store.save(saveSchema.parse(await c.req.json()))
    sync.schedule()
    return c.json(result)
  })
  routes.post('/remove', async (c) => {
    const input = z.strictObject({ id: z.string(), revision: z.string() }).parse(await c.req.json())
    await store.remove(input.id, input.revision)
    sync.schedule()
    return c.json({ ok: true })
  })
  routes.post('/review', async (c) => {
    const input = selection.parse(await c.req.json())
    return c.json(await review(await store.read(), await store.catalog(), input))
  })
  routes.post('/share', async (c) => {
    if (guest()) return c.notFound()
    const input = shareSchema.parse(await c.req.json())
    const who = input.recipient
    let name: string, network: string | undefined
    if ('agent' in who) {
      name = must(
        (await host?.list())?.agents.find((a) => a.key === who.agent),
        'Choose a registered agent.',
      ).name
    } else {
      name = who.name
      network = must(
        (await tailnet())?.host,
        'Connect this Sky to Tailscale and enable Tailscale Serve for Sky, then retry. Nothing was shared.',
      )
    }
    const result = await store.share(input, who, name)
    sync.schedule()
    const grant = (await store.read()).grants.find((g) => g.id === result.ids[0])
    return c.json({ link: network && grant?.invite ? 'https://' + network + '/shared/' + grant.invite : undefined })
  })
  routes.post('/shared-documents', async (c) => {
    if (guest()) return c.notFound()
    const { id } = z.strictObject({ id: action.shape.id }).parse(await c.req.json())
    const state = await store.read()
    return c.json((await projected(state, await store.catalog(), (g) => g.id === id)).map(({ source }) => source.item))
  })
  routes.post('/access', async (c) => {
    if (guest()) return c.notFound()
    await store.access(action.parse(await c.req.json()))
    sync.schedule()
    return c.json({ ok: true })
  })
  routes.post('/sync', async (c) => {
    await sync.refresh()
    return c.json({ ok: true })
  })
  routes.post('/receive/:action', async (c) => {
    const identity = guest()
    if (!identity) return c.notFound()
    const agent = agentKey(identity.name)
    const { body } = z.object({ agent: z.literal(agent), body: z.unknown() }).parse(await c.req.json())
    const header = { agent, protocol: 1 }
    switch (c.req.param('action')) {
      case 'hello':
        return c.json({ ...header, inventory: (await inbox.load()).map(({ id, revision }) => ({ id, revision })) })
      case 'prune':
        await inbox.prune(z.array(digest).parse(body))
        break
      case 'put':
        await inbox.put(packet.parse(body))
        break
      case 'poll':
        return c.json({ ...header, request: await relay.wait() })
      case 'answer': {
        const { id, value } = z.object({ id: z.uuid(), value: part.nullable() }).parse(body)
        relay.deliver(id, value)
        break
      }
      default:
        return c.notFound()
    }
    return c.json(header)
  })
  routes.get('/play/:key', async (c) => {
    if (!guest()) return c.notFound()
    const request = playback(c.req.param('key'), c.req.header('range'))
    if (!(await inbox.load()).some((r) => r.playback.includes(request.key)))
      return c.text('Playback is unavailable for this recording.', 403)
    return mediaResponse(request, relay.ask)
  })
  return { routes, connections: connectionPage(store, async () => (await tailnet()) ?? null), start: sync.start }
}
