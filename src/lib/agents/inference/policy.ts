import { z } from 'zod'
import { IMAGE_MODELS } from '#commands/all/ai/image/lib/options.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { PROFILES } from '#shared/ai/defaultProfiles.ts'
import { findKey } from '#shared/ai/keychainAuthFetch.ts'
import { PROVIDER_KEYS, type ProviderKeyId } from '#shared/ai/llm/providerKeys.ts'
import { SUBQ_SNAP_MODEL } from '#shared/ai/llm/subqProvider.ts'
import { JEV_MODEL, TYPESAFE_SECRET } from '#shared/ai/typesafe/client.ts'

export type Provider = ProviderKeyId | 'typesafe'
export const callSchema = z.strictObject({
  id: z.number().int().positive(),
  url: z.string().max(512),
  type: z.string().max(256),
  beta: z.string().max(512),
  data: z.string().max(32 * 1024 * 1024),
})
export type Call = z.infer<typeof callSchema>

const routes = new Map<string, Provider>([
  ['https://api.anthropic.com/v1/messages', 'anthropic'],
  ['https://api.anthropic.com/v1/messages/count_tokens', 'anthropic'],
  ['https://api.openai.com/v1/responses', 'openai'],
  ['https://api.openai.com/v1/responses/input_tokens', 'openai'],
  ['https://api.openai.com/v1/chat/completions', 'openai'],
  ['https://api.openai.com/v1/images/generations', 'openai'],
  ['https://api.openai.com/v1/images/edits', 'openai'],
  ['https://api.openai.com/v1/audio/transcriptions', 'openai'],
  ['https://api.cerebras.ai/v1/chat/completions', 'cerebras'],
  ['https://api.subq.ai/v1/chat/completions', 'subq'],
  ['https://api.subq.ai/v1/systemone', 'subq'],
  ['https://api.typesafe.ai/v1/systemone', 'typesafe'],
])
const gemini =
  /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/([a-z0-9.-]+):(?:generateContent|streamGenerateContent\?alt=sse|countTokens)$/
const keys = new KeychainSecretsProvider()
async function credential(provider: Provider) {
  const secret = provider === 'typesafe' ? TYPESAFE_SECRET : PROVIDER_KEYS[provider].secret
  return (await findKey(keys, secret))?.key
}

// A shared provider project can contain the owner's files, prior responses and hosted tools.
// Limit references to inline content and function definitions executed by the caller in its own VM.
const externalFields = new Set([
  'previousresponseid',
  'conversation',
  'fileid',
  'fileurl',
  'fileuri',
  'filedatauri',
  'cachedcontent',
  'container',
  'containerid',
  'vectorstoreids',
  'mcpservers',
  'connectorid',
  'promptid',
  'websearchoptions',
  'attachments',
  'filesearch',
  'filesearchstorenames',
  'urlcontext',
  'googlesearch',
  'googlesearchretrieval',
  'retrieval',
  'externalapi',
  'datastore',
  'computeruse',
  'codeexecution',
  'googlemaps',
  'skills',
  'connector',
  'documentid',
  'audioid',
])
function isolated(value: unknown, depth = 0): boolean {
  if (depth > 64) return false
  if (!value || typeof value !== 'object') return true
  if (Array.isArray(value)) return value.every((v) => isolated(v, depth + 1))
  const record = value as Record<string, unknown>
  if (
    record.type === 'item_reference' ||
    record.type === 'container' ||
    (record.type === 'input_file' && !record.file_data)
  )
    return false
  for (const [name, child] of Object.entries(record)) {
    if (child == null) continue
    if (externalFields.has(name.replaceAll('_', '').toLowerCase()) || name === 'fileData') return false
    if (name === 'file_data' && (typeof child !== 'string' || !child.startsWith('data:'))) return false
    if (name === 'audio' && typeof child === 'object' && 'id' in child) return false
    if ((name === 'image_url' || name === 'url') && typeof child === 'string' && !child.startsWith('data:'))
      return false
    if (
      name === 'tools' &&
      (!Array.isArray(child) ||
        child.some(
          (tool) =>
            !tool || !(tool.type === 'function' || (!tool.type && (tool.input_schema || tool.functionDeclarations))),
        ))
    )
      return false
    if (!isolated(child, depth + 1)) return false
  }
  return true
}

type Payload = { model: string; body: BodyInit; image: boolean }
async function payload(call: Call, provider: Provider, googleModel?: string): Promise<Payload | null> {
  const raw = Buffer.from(call.data, 'base64')
  const image = call.url.includes('/images/')
  const audio = call.url.endsWith('/audio/transcriptions')
  if (audio || call.url.endsWith('/images/edits')) {
    if (!/^multipart\/form-data;\s*boundary=/i.test(call.type)) return null
    const data = await new Response(raw, { headers: { 'content-type': call.type } }).formData()
    const model = data.get('model')
    if (typeof model !== 'string' || data.getAll('model').length !== 1) return null
    if (audio ? model !== 'gpt-transcribe' : !Object.values<string>(IMAGE_MODELS).includes(model)) return null
    if (data.getAll('n').some((n) => n !== '1') || data.has('frame_count')) return null
    for (const [key, item] of data) {
      if (
        item instanceof Blob
          ? !/^(file|image|image\[\]|mask|markup)$/.test(key)
          : !/^(model|prompt|n|size|quality|background|output_format|response_format|language|temperature|stream|complexity|keywords\[\]|include\[\])$/.test(
              key,
            )
      )
        return null
    }
    return { body: data, model, image }
  }
  if (!/^application\/json\b/i.test(call.type)) return null
  const data = JSON.parse(raw.toString('utf8'))
  if (!data || Array.isArray(data) || typeof data !== 'object' || !isolated(data)) return null
  const model = googleModel ?? data.model
  if (typeof model !== 'string' || (data.n ?? 1) !== 1 || data.background === true || data.frame_count) return null
  if (image) {
    if (
      !Object.values<string>(IMAGE_MODELS).includes(model) ||
      typeof data.prompt !== 'string' ||
      Object.keys(data).some(
        (k) => !['model', 'prompt', 'n', 'quality', 'size', 'background', 'output_format', 'complexity'].includes(k),
      )
    )
      return null
  } else if (call.url.endsWith('/systemone')) {
    if (model !== (provider === 'typesafe' ? JEV_MODEL : SUBQ_SNAP_MODEL)) return null
  } else if (!Object.values(PROFILES).some((profile) => profile.provider === provider && profile.model === model))
    return null
  if (provider === 'openai' && !image) {
    if (data.prompt || data.service_tier === 'priority') return null
    if (!call.url.endsWith('/input_tokens')) data.store = false
  }
  if (
    googleModel &&
    ((data.generateContentRequest?.model && data.generateContentRequest.model !== 'models/' + model) ||
      data.generationConfig?.responseModalities?.includes('IMAGE'))
  )
    return null
  return { body: JSON.stringify(data), model, image }
}

export type Reserve = (provider: Provider, model: string, image: boolean) => Promise<boolean>
const problem = (status: number, message: string) => Response.json({ error: { message } }, { status })

/** The agent never supplies a credential, an arbitrary URL, request headers, or a redirect target. */
export async function forward(
  call: Call,
  signal: AbortSignal,
  reserve: Reserve,
  network: typeof fetch = fetch,
  keyFor = credential,
) {
  const match = gemini.exec(call.url)
  const provider = match ? 'gemini' : routes.get(call.url)
  const denied = () => problem(403, 'This operation is outside the agent’s shared model access.')
  if (!provider) return denied()
  const data = await payload(call, provider, match?.[1]).catch(() => null)
  if (!data) return denied()
  const key = await keyFor(provider)
  if (!key) return problem(401, 'Connect ' + provider + ' in the owner’s Sky under Settings → Connections.')
  const headers = new Headers(
    provider === 'typesafe' ? { authorization: 'Bearer ' + key } : PROVIDER_KEYS[provider].headers(key),
  )
  if (typeof data.body === 'string') headers.set('content-type', 'application/json')
  if (provider === 'anthropic' && /^[a-z0-9, -]+$/.test(call.beta)) headers.set('anthropic-beta', call.beta)
  signal.throwIfAborted()
  if (!(await reserve(provider, data.model, data.image)))
    return problem(403, 'Shared model access is off or the daily request limit was reached. Check the agent profile.')
  signal.throwIfAborted()
  const response = await network(call.url, {
    method: 'POST',
    signal,
    headers,
    body: data.body,
    redirect: 'error',
    timeout: false,
  })
  const safe = new Headers()
  for (const [name, value] of response.headers) {
    if (/^(content-type|retry-after(-ms)?|x-ratelimit-[a-z-]+|anthropic-ratelimit-[a-z-]+)$/.test(name))
      safe.set(name, value)
  }
  // Authentication errors can echo fragments of the account key. Do not pass provider error bodies through.
  if (!response.ok) {
    await response.body?.cancel()
    safe.set('content-type', 'application/json')
    const status = response.status
    return Response.json(
      {
        error: {
          message:
            provider +
            ' refused the model request (HTTP ' +
            status +
            '). Check the model, request and owner’s connection.',
        },
      },
      { status, headers: safe },
    )
  }
  return new Response(response.body, { status: response.status, headers: safe })
}
