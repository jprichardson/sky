import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { env } from '#shared/sys/mod.ts'
import { stateDir, vmName, type Roots } from '../runtime.ts'
import { callSchema, forward, type Call, type Reserve } from './policy.ts'

/** One bounded channel per VM. A guest cannot choose the principal charged for a request. */
export async function connect(
  binary: string,
  roots: Roots,
  reserve: Reserve,
  closed: () => void,
  hold: () => () => void,
) {
  const script = await readFile(new URL('./guestRelay.ts', import.meta.url), 'utf8')
  const child = spawn(
    binary,
    [
      '--state-dir',
      stateDir(roots),
      'machine',
      'exec',
      '--name',
      vmName,
      '-i',
      '--stream',
      '--user',
      'sky',
      '--env',
      'HOME=/home/sky',
      '--',
      '/home/sky/.bun/bin/bun',
      '--no-env-file',
      '-e',
      script,
    ],
    { env: { HOME: env.get('HOME'), PATH: env.get('PATH'), TMPDIR: env.get('TMPDIR') } },
  )
  return serveChannel(child, reserve, closed, forward, hold)
}

export function serveChannel(
  child: ChildProcessWithoutNullStreams,
  reserve: Reserve,
  closed: () => void,
  request = forward,
  hold: () => () => void = () => () => {},
) {
  const active = new Map<number, AbortController>()
  let stopped = false
  let ready = false
  const timer = setTimeout(() => stop(), 20_000)
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    for (const controller of active.values()) controller.abort()
    child.stdin.end()
    if (child.exitCode === null)
      setTimeout(() => {
        if (child.exitCode === null) child.kill()
      }, 2000).unref()
    closed()
  }
  child.once('exit', stop)
  child.on('error', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stderr.resume()

  function send(message: object) {
    if (stopped) return true
    return child.stdin.write(JSON.stringify(message) + '\n')
  }
  async function respond(call: Call) {
    const release = hold()
    const { id } = call
    const controller = new AbortController()
    active.set(id, controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60_000)])
    let started = false
    try {
      const response = await request(call, signal, reserve)
      send({ id, status: response.status, headers: Object.fromEntries(response.headers) })
      started = true
      if (response.body) {
        let received = 0
        for await (const chunk of response.body) {
          signal.throwIfAborted()
          received += chunk.length
          if (received > 48 * 1024 * 1024) throw new Error('Response exceeds the relay limit.')
          for (let offset = 0; offset < chunk.length; offset += 48 * 1024) {
            if (!send({ id, data: Buffer.from(chunk.subarray(offset, offset + 48 * 1024)).toString('base64') })) {
              await once(child.stdin, 'drain', { signal })
            }
          }
        }
      }
      send({ id, end: true })
    } catch {
      if (!started) send({ id, status: 502, end: true })
      else send({ id, error: true })
    } finally {
      controller.abort()
      active.delete(id)
      release()
    }
  }
  // Avoid readline's unbounded allocation on untrusted guest output.
  let pieces: Buffer[] = []
  let length = 0
  child.stdout.on('data', (chunk: Buffer) => {
    if (stopped) return
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end === -1 ? undefined : end)
      length += part.length
      if (length > 34 * 1024 * 1024) return stop()
      pieces.push(part)
      if (end === -1) return
      start = end + 1
      try {
        const frame = JSON.parse(Buffer.concat(pieces, length).toString('utf8'))
        pieces = []
        length = 0
        if (frame.ready === true) {
          ready = true
          clearTimeout(timer)
        } else if (frame.cancel === true) {
          active.get(frame.id)?.abort()
        } else {
          const call = callSchema.parse(frame)
          if (!ready || active.has(call.id) || active.size >= 6) return stop()
          void respond(call)
        }
      } catch {
        return stop()
      }
    }
  })
  return { stop, ready: () => ready && !stopped }
}
