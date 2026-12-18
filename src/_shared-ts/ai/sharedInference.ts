import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'

const socket = join(DIR_SKY_LOCAL, 'inference.sock')
const categories = new Set(['openai', 'anthropic', 'gemini', 'cerebras', 'subq', 'typesafe'])

/** Only the host-initiated relay creates this socket, inside the guest's private home. */
export function sharingModels(category?: string) {
  return (
    'bun' in process.versions &&
    (!category || categories.has(category)) &&
    !!lstatSync(socket, { throwIfNoEntry: false })?.isSocket()
  )
}

/** Below the SDK's cache, streaming and token-count wrappers. Never send the guest's credentials. */
export function sharedFetch(unix: string): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!('bun' in process.versions)) throw new Error('The guest relay requires Bun Unix sockets.')
    if (input === 'data:,') return new Response('')
    const request = new Request(input, init)
    if (request.method !== 'POST') throw new Error('Shared models only accept inference requests.')
    const body = await request.arrayBuffer()
    const options: RequestInit & { unix: string; timeout: false } = {
      unix,
      method: 'POST',
      redirect: 'error',
      timeout: false,
      signal: request.signal,
      headers: {
        'x-sky-endpoint': request.url,
        'content-type': request.headers.get('content-type') ?? '',
        'anthropic-beta': request.headers.get('anthropic-beta') ?? '',
      },
      body,
    }
    return fetch('http://localhost/', options)
  }) as typeof fetch
}
const relay = sharedFetch(socket)
export function modelTransport(): typeof fetch {
  return sharingModels() ? relay : fetch
}
