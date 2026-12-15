import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { jsonSchema, simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { assert, test } from '#test'
import { createChatRoutes } from './mod.ts'
import { replyThreadTestHost } from './replyThreadsTestHelpers.ts'

function step(index: number, answer?: string, toolName = 'lookup') {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start' as const, warnings: [] },
        ...(answer
          ? [
              { type: 'text-start' as const, id: 'reply' },
              { type: 'text-delta' as const, id: 'reply', delta: answer },
              { type: 'text-end' as const, id: 'reply' },
            ]
          : [
              {
                type: 'tool-call' as const,
                toolCallId: `lookup-${index}`,
                toolName,
                input: JSON.stringify({ index }),
              },
            ]),
        {
          type: 'finish' as const,
          finishReason: { unified: answer ? ('stop' as const) : ('tool-calls' as const), raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ],
    }),
  }
}

const postJson = (app: ReturnType<typeof createChatRoutes>, url: string, body: unknown) =>
  app.request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

test('a tool limit keeps the latest answer through recovery and continuing research preserves all tool findings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-chat-limit-route-'))
  const question = 'Review the Atlas launch reports.'
  const answer = 'The reports support a pilot. The delivery date still needs confirmation.'
  const followUp = 'The delivery date is confirmed.'
  const model = new MockLanguageModelV3({
    doStream: [...Array.from({ length: 40 }, (_, i) => step(i)), step(40, answer), step(41, followUp)],
  })
  const makeApp = () =>
    createChatRoutes(
      replyThreadTestHost(root, {
        model: { model },
        tools: async () => ({
          tools: {
            lookup: {
              inputSchema: jsonSchema({ type: 'object', properties: { index: { type: 'number' } } }),
              execute: async ({ index }: { index: number }) => `Atlas finding ${index}`,
            },
          },
          toolApproval: {},
        }),
      }),
    )
  try {
    const app = makeApp()
    const settings = (await (await app.request('/atlas-reports/settings')).json()) as any
    const first = await postJson(app, '/atlas-reports/messages', {
      message: question,
      profile: settings.model.current,
      effort: settings.effort,
      contextTokens: settings.contextTokens,
      saves: true,
    })
    const firstStream = await first.text()
    const live = (await (await app.request('/atlas-reports')).json()) as any
    assert({
      given: 'a reply reaching the 40-round tool limit',
      should: 'keep the latest answer with its cutShort/stepLimit metadata and no error',
      actual: [
        first.status,
        firstStream.includes('event: error'),
        live.turns.at(-1)?.content,
        live.turns.at(-1)?.cutShort,
        live.turns.at(-1)?.stepLimit,
        live.turns.at(-1)?.error ?? null,
      ],
      expected: [200, false, answer, 'steps', 40, null],
    })

    const recoveredApp = makeApp()
    const recovered = (await (await recoveredApp.request('/atlas-reports')).json()) as any
    assert({
      given: 'a fresh host restored from the autosave snapshot after a tool limit',
      should: 'preserve the answer and tool-limit state',
      actual: [
        recovered.turns.at(-1)?.content,
        recovered.turns.at(-1)?.cutShort,
        recovered.turns.at(-1)?.stepLimit,
        recovered.turns.at(-1)?.error ?? null,
      ],
      expected: [answer, 'steps', 40, null],
    })

    const continued = await postJson(recoveredApp, '/atlas-reports/messages', {
      message: 'Continue the research from where you stopped and finish the answer.',
      profile: settings.model.current,
      effort: settings.effort,
      contextTokens: settings.contextTokens,
      saves: true,
      continuing: true,
    })
    await continued.text()
    const after = (await (await recoveredApp.request('/atlas-reports')).json()) as any
    const prompt = model.doStreamCalls.at(-1)!.prompt
    assert({
      given: 'a continuation sent after recovery',
      should: 'carry all 40 tool findings to the model and finish cleanly without a new tool limit',
      actual: {
        calls: model.doStreamCalls.length,
        findings: prompt.filter((message) => message.role === 'tool').length,
        answer: after.turns.at(-1)?.content,
        cutShort: after.turns.at(-1)?.cutShort ?? null,
      },
      expected: { calls: 42, findings: 40, answer: followUp, cutShort: null },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('live research rejects stale wrap-up requests and Wrap it up answers using completed work', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-chat-research-route-'))
  const question = 'Check the Atlas launch reports and recommend a date.'
  const answer = 'Launch after the pilot. All six reports agree.'
  const reachedSixth = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const model = new MockLanguageModelV3({
    doStream: [
      ...Array.from({ length: 6 }, (_, i) => step(i, undefined, 'web_search')),
      step(6, answer),
      step(7, 'Ready.'),
    ],
  })
  const app = createChatRoutes(
    replyThreadTestHost(root, {
      model: { model },
      tools: async () => ({
        tools: {
          web_search: {
            inputSchema: jsonSchema({ type: 'object', properties: { index: { type: 'number' } } }),
            execute: async ({ index }: { index: number }) => {
              if (index === 5) {
                reachedSixth.resolve()
                await release.promise
              }
              return [{ title: 'Atlas report', url: `https://example.com/report/${index}` }]
            },
          },
        },
        toolApproval: {},
      }),
    }),
  )
  let inFlight: Promise<string> | undefined
  try {
    const settings = (await (await app.request('/atlas-research/settings')).json()) as any
    const response = await postJson(app, '/atlas-research/messages', {
      message: question,
      profile: settings.model.current,
      effort: settings.effort,
      contextTokens: settings.contextTokens,
      saves: true,
    })
    if (!response.ok) throw new Error(await response.text())
    inFlight = response.text()
    await reachedSixth.promise
    const live = (await (await app.request('/atlas-research')).json()) as any
    const stale = await postJson(app, '/atlas-research/wrap-up', { researchId: 'older-reply' })
    assert({
      given: 'five searches completed and a sixth running',
      should: 'expose the live research progress and reject wrap-up requests with a stale researchId',
      actual: [live.busy, live.research?.completed, live.research?.estimated, live.research?.calls, stale.status],
      expected: [true, 5, 12, 6, 409],
    })

    const wrapped = await postJson(app, '/atlas-research/wrap-up', { researchId: live.research.id })
    const wrappedBody = (await wrapped.json()) as any
    release.resolve()
    await inFlight
    const settled = (await (await app.request('/atlas-research')).json()) as any
    const wrappedCall = model.doStreamCalls.at(-1)!
    assert({
      given: 'a valid wrap-up request while the sixth lookup finishes',
      should: 'finish the running lookup and answer with toolChoice none and no cutShort',
      actual: [
        wrapped.status,
        wrappedBody.progress?.phase,
        model.doStreamCalls.length,
        wrappedCall.toolChoice?.type,
        JSON.stringify(wrappedCall.prompt).includes('/report/5'),
        JSON.stringify(wrappedCall.prompt.at(-1)).includes('wrap up'),
        settled.turns.at(-1)?.content.startsWith(answer),
        settled.turns.at(-1)?.content.includes('https://example.com/report/5'),
        settled.turns.at(-1)?.cutShort ?? null,
      ],
      expected: [200, 'wrapping', 7, 'none', true, true, true, true, null],
    })

    const next = await postJson(app, '/atlas-research/messages', {
      message: 'Thank you',
      profile: settings.model.current,
      effort: settings.effort,
      contextTokens: settings.contextTokens,
      saves: true,
    })
    await next.text()
    const afterFollowUp = (await (await app.request('/atlas-research')).json()) as any
    assert({
      given: 'a short follow-up after wrapping up research',
      should: 'clear the research progress and restore normal tool availability',
      actual: [afterFollowUp.research ?? null, model.doStreamCalls.at(-1)?.toolChoice?.type === 'none'],
      expected: [null, false],
    })
  } finally {
    release.resolve()
    await inFlight?.catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})
