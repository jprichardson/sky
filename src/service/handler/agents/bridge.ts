import type { z } from 'zod'
import { AgentChat, AssignmentReport, type AgentMessage, type AssignmentCommand } from '#lib/agents/assignments.ts'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import { isChatPng, maxImageBytes } from '#lib/agents/image.ts'
import { selfKey } from '#lib/agents/types.ts'

async function readReport<T extends AssignmentReport>(response: Response, key: string, schema: z.ZodType<T>) {
  if (!response.body || !response.headers.get('content-type')?.startsWith('application/json')) {
    throw new AgentError('The agent does not support this request yet. Update Sky in its notebook and retry.')
  }
  // The VM is isolated and its responses are untrusted, including error text and size headers.
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    text += decoder.decode(chunk.value, { stream: true })
    if (text.length > 1_000_000) {
      await reader.cancel()
      throw new AgentError('The agent’s response is too large. Open its notebook to review the work.')
    }
  }
  const value = JSON.parse(text + decoder.decode())
  if (!response.ok) {
    if (response.status === 409 && typeof value?.message === 'string') throw new AgentError(value.message.slice(0, 400))
    throw new AgentError('Could not reach the agent. Check its Sky version and project settings.')
  }
  const result = schema.safeParse(value)
  if (!result.success || result.data.agent !== key)
    throw new AgentError('The VM did not confirm the expected agent identity. Check the agent setup before retrying.')
  return result.data
}

export async function agentRequest(host: AgentsHost, key: string, input?: AssignmentCommand, id?: string) {
  return exchange(host, key, 'assignments', AssignmentReport, input, id ? '?id=' + encodeURIComponent(id) : '')
}

export async function chatRequest(host: AgentsHost, key: string, input?: AgentMessage, before?: string) {
  return exchange(host, key, 'chat', AgentChat, input, before ? '?before=' + encodeURIComponent(before) : '')
}

/** Only the owner initiates requests. Neither caller can provide a URL, headers or a callback. */
async function exchange<T extends AssignmentReport>(
  host: AgentsHost,
  key: string,
  channel: 'assignments' | 'chat',
  schema: z.ZodType<T>,
  input: AssignmentCommand | AgentMessage | undefined,
  query: string,
) {
  const port = await host.assignmentPort(key)
  const url = 'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/' + channel
  const options = { redirect: 'error', signal: AbortSignal.timeout(15000) } as const
  try {
    const get = (suffix: string) => fetch(url + suffix, options).then((response) => readReport(response, key, schema))
    if (!input) return await get(query)
    // Verify the protocol and recipient before handing any owner text to a running guest.
    await get('?check=1')
    const response = await fetch(url, {
      ...options,
      signal: channel === 'chat' ? AbortSignal.timeout(75_000) : options.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    return await readReport(response, key, schema)
  } catch (error) {
    if (error instanceof AgentError) throw error
    throw new AgentError('The agent did not confirm the request. Refresh to check its progress before retrying.')
  }
}

/** Fetch only a turn's PNG on the registered guest. Never let VM content choose an origin or file path. */
export async function chatImage(host: AgentsHost, key: string, requestId: string) {
  const port = await host.assignmentPort(key)
  const url =
    'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/chat/' + encodeURIComponent(requestId) + '/image'
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (!response.ok || !response.body || response.headers.get('content-type') !== 'image/png') {
    await response.body?.cancel()
    return null
  }
  let length = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    length += chunk.byteLength
    if (length > maxImageBytes) return null
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  return isChatPng(data) ? data : null
}
