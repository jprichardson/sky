import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SUBQ_SNAP_MODEL } from '#shared/ai/llm/subqProvider.ts'
import { JEV_MODEL } from '#shared/ai/typesafe/client.ts'
import { assert, test } from '#test'
import { ledger } from './manager.ts'
import { callSchema, forward, type Call } from './policy.ts'

const responses = 'https://api.openai.com/v1/responses'
const messages = 'https://api.anthropic.com/v1/messages'
const model = 'gpt-6.3-astra'
const call = (url: string, body: unknown): Call => ({
  id: 1,
  url,
  type: 'application/json',
  beta: '',
  data: Buffer.from(JSON.stringify(body)).toString('base64'),
})

test('Shared providers use the exact operation and authentication for each SDK', async () => {
  const seen: string[] = []
  const network = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    const auth = headers.get('authorization') || headers.get('x-api-key') || headers.get('x-goog-api-key')
    const body = JSON.parse(String(init.body))
    seen.push([auth, init.redirect, body.store, body.stream].join('/'))
    return new Response('data: done\n\n', {
      headers: { 'content-type': 'text/event-stream', 'x-ratelimit-remaining-requests': '8', 'set-cookie': 'secret' },
    })
  }) as unknown as typeof fetch
  const calls = [
    call(responses, { model, store: true, stream: true, input: 'hello' }),
    call(messages, { model: 'claude-sonnet-5-5', stream: true }),
    call('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse', {
      contents: [],
    }),
    call('https://api.cerebras.ai/v1/chat/completions', { model: 'inkling-2-small' }),
    call('https://api.typesafe.ai/v1/systemone', { model: JEV_MODEL }),
    call('https://api.subq.ai/v1/systemone', { model: SUBQ_SNAP_MODEL }),
    call('https://api.subq.ai/v1/chat/completions', { model: 'subq-savant-1.4' }),
  ]
  for (const input of calls) {
    const result = await forward(
      input,
      new AbortController().signal,
      async () => true,
      network,
      async (id) => 'mock-' + id,
    )
    assert({
      given: 'a supported provider request',
      should: 'return native streaming and rate headers without cookies',
      actual: [
        result.status,
        await result.text(),
        result.headers.get('x-ratelimit-remaining-requests'),
        result.headers.has('set-cookie'),
      ],
      expected: [200, 'data: done\n\n', '8', false],
    })
  }
  assert({
    given: 'a mixture of model and decision SDKs',
    should: 'sign on the owner, refuse redirects and disable stored responses',
    actual: seen,
    expected: [
      'Bearer mock-openai/error/false/true',
      'mock-anthropic/error//true',
      'mock-gemini/error//',
      'Bearer mock-cerebras/error//',
      'Bearer mock-typesafe/error//',
      'Bearer mock-subq/error//',
      'Bearer mock-subq/error//',
    ],
  })
})

test('No arbitrary forwarding or retrieval of owner account resources', async () => {
  let secrets = 0
  const examples = [
    call('http://127.0.0.1/health', { model }),
    call(responses + '?key=abc', { model }),
    call(responses + '/private', { model }),
    call('https://api.openai.com/v1/files', { model }),
    call('https://api.openai.com/v1/realtime/client_secrets', { model }),
    call(responses, { model: 'unknown' }),
    call(responses, { model, previous_response_id: 'response' }),
    call(responses, { model, conversation: 'id' }),
    call(responses, { model, tools: [{ type: 'file_search' }] }),
    call(responses, { model, input: [{ type: 'item_reference', id: 'item' }] }),
    call(responses, { model, input: [{ type: 'input_image', file_id: 'file' }] }),
    call(messages, { model: 'claude-sonnet-5-5', mcp_servers: [{ url: 'https://example.org' }] }),
    call('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent', {
      cachedContent: 'cachedContents/atlas',
    }),
    call('https://api.openai.com/v1/images/generations', { model: 'gpt-image-2.6-flare', prompt: 'tile', n: 8 }),
  ]
  for (const input of examples) {
    const response = await forward(
      input,
      new AbortController().signal,
      async () => false,
      fetch,
      async () => {
        secrets++
        return undefined
      },
    )
    assert({
      given: 'an unauthorized operation or account reference',
      should: 'deny before even reading a key',
      actual: [response.status, secrets],
      expected: [403, 0],
    })
  }
  const denied = await forward(
    call(responses, { model }),
    new AbortController().signal,
    async () => true,
    (async () => new Response('leaked credential', { status: 401 })) as unknown as typeof fetch,
    async () => 'mock',
  )
  assert({
    given: 'a hostile frame and a provider authentication error',
    should: 'refuse extra fields and never relay the raw error',
    actual: [
      callSchema.safeParse({ ...examples[0], headers: {} }).success,
      denied.status,
      (await denied.text()).includes('leaked'),
    ],
    expected: [false, 401, false],
  })
})

test('Model use is reserved atomically, persists across restarts and resets with the host day', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-ledger-'))
  try {
    let day = '2026-01-03'
    const settings = { enabled: true, dailyImages: 1, dailyRequests: 2 }
    const account = ledger(dir, () => day)
    const image = () => account.reserve('openai', 'illustration', true)
    const chat = () => account.reserve('anthropic', 'writer', false)
    const off = await chat()
    await account.save(settings)
    const simultaneous = await Promise.all([image(), image()])
    const allowed = await chat()
    const exhausted = await chat()
    const next = ledger(dir, () => day)
    const saved = await next.counts()
    day = '2026-01-04'
    const fresh = await image()
    await next.save({ ...settings, enabled: false })
    assert({
      given: 'a new guest, racing images, a full day and revocation',
      should: 'grant only explicit use and apply both limits',
      actual: [
        off,
        simultaneous.filter(Boolean).length,
        allowed,
        exhausted,
        saved.requests,
        saved.images,
        fresh,
        await chat(),
      ],
      expected: [false, 1, true, false, 2, 1, true, false],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
