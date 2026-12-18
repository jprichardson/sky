import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import { CollectionError, hash } from './catalog.ts'
import { readPart, requested } from './recordings.ts'
import { digest, pack, revisionOf } from './replica.ts'
import { type CollectionStore, must, projected } from './store.ts'

const reply = z.object({
  agent: z.string(),
  protocol: z.literal(1),
  inventory: z.array(z.object({ id: digest, revision: digest })).optional(),
  request: requested.nullable().optional(),
})
async function exchange(port: number, agent: string, action: string, body: unknown, signal: AbortSignal) {
  const response = await fetch('http://127.0.0.1:' + port + '/collections/_api/receive/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent, body }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]),
  })
  const failure = 'Could not sync. Check the agent’s Sky version and its Shared folder, then retry.'
  const reader = must(
    response.ok && response.headers.get('content-type')?.includes('application/json') && response.body?.getReader(),
    failure,
  )
  const decoder = new TextDecoder()
  let raw = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    raw += decoder.decode(value, { stream: true })
    if (raw.length > 4 * 1024 * 1024) {
      await reader.cancel()
      throw new CollectionError(failure)
    }
  }
  const result = reply.parse(JSON.parse(raw + decoder.decode()))
  must(result.agent === agent, failure)
  return result
}

export function agentSync(store: CollectionStore, host?: AgentsHost) {
  const stop = new AbortController()
  const players = new Map<string, AbortController>()
  let active: Promise<void> | undefined,
    again = false
  async function service(key: string, port: number, controller: AbortController) {
    const signal = controller.signal
    while (!signal.aborted) {
      const start = performance.now()
      const { request } = await exchange(port, key, 'poll', null, signal)
      if (!request) {
        if (performance.now() - start < 500) await delay(500, undefined, { signal })
        continue
      }
      const state = await store.read()
      const rows = await projected(state, await store.catalog(), (g) => g.agent === key)
      const value = await readPart(store.options.data, rows, request).catch(() => null)
      await exchange(port, key, 'answer', { id: request.id, value }, signal)
    }
  }
  async function sync(key: string) {
    if (!host) return
    const port = await host.assignmentPort(key)
    const send = (action: string, body: unknown) => exchange(port, key, action, body, stop.signal)
    const { inventory } = await send('hello', null)
    const known = new Map(must(inventory).map((r) => [r.id, r.revision]))
    const state = await store.read()
    const rows = await projected(state, await store.catalog(), (g) => g.agent === key)
    const ids = new Set(rows.map((r) => hash(r.source.item.id)))
    if ([...known.keys()].some((k) => !ids.has(k))) await send('prune', [...ids])
    const failures: string[] = []
    const scope = (s: typeof state) =>
      JSON.stringify([s.grants.filter((g) => g.agent === key), s.collections.map((c) => [c.id, c.revision])])
    const initial = scope(state)
    for (const { source, play } of rows) {
      if (known.get(hash(source.item.id)) === revisionOf(source, play)) continue
      // A revoke during a large transfer must take effect before the next document.
      const latest = await store.read()
      if (scope(latest) !== initial) {
        again = true
        return
      }
      try {
        await send('put', pack(source, play))
      } catch (e) {
        if (!(e instanceof CollectionError)) throw e
        failures.push(source.item.title)
      }
    }
    if (rows.some((r) => r.play && r.source.item.recordings.length)) {
      if (!players.has(key)) {
        const controller = new AbortController()
        players.set(key, controller)
        void service(key, port, controller)
          .catch(() => {})
          .finally(() => {
            if (players.get(key) === controller) players.delete(key)
          })
      }
    } else {
      players.get(key)?.abort()
      players.delete(key)
    }
    if (!state.grants.some((g) => g.agent === key)) await store.retired(key)
    store.status.set(
      key,
      failures.length
        ? 'Could not sync “' +
            failures[0] +
            '”' +
            (failures.length > 1 ? ' and ' + (failures.length - 1) + ' more' : '') +
            '. Check for edits in the agent’s Shared folder and check file sizes. Sky will retry.'
        : 'Synced',
    )
  }
  async function run() {
    if (!host || host.identity()) return
    do {
      again = false
      const state = await store.read()
      await Promise.all(
        state.agents.map(async (key) => {
          try {
            await sync(key)
          } catch (e) {
            store.status.set(
              key,
              (e instanceof AgentError || e instanceof CollectionError
                ? e.message
                : 'Check the agent’s Sky version and Shared folder.') + ' Sync will retry.',
            )
          }
        }),
      )
    } while (again && !stop.signal.aborted)
  }
  function refresh() {
    if (active) {
      again = true
      return active
    }
    active = run().finally(() => {
      active = undefined
    })
    return active
  }
  function schedule() {
    void refresh().catch(() => {
      /* The next access read reports an unreadable state file. */
    })
  }
  return {
    refresh,
    schedule,
    start() {
      schedule()
      const timer = setInterval(schedule, 30000)
      return () => {
        clearInterval(timer)
        stop.abort()
        for (const c of players.values()) c.abort()
      }
    },
  }
}
