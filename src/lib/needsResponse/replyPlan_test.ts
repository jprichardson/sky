import { spyOn } from 'bun:test'
import { MockLanguageModelV4 } from 'ai/test'
import { createReadChatTool } from '#commands/lib/chat/readChat.ts'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { hasReplyPlaceholder } from './replyPlaceholder.ts'
import { planReply, replyInput, verifyRoutine, type ReplyResearch } from './replyPlan.ts'
import { sampleRequest } from './replyTestHelpers.ts'

const generation = {
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
  warnings: [],
}
const answer = {
  take: 'I would call it a preview because signups are still limited.',
  reason: 'The launch brief and your earlier wording agree.',
  meaning: 'I’d call it a preview while signups are limited.',
  category: 'facts',
  waitingFor: '',
}
const output = (value: unknown) => ({
  ...generation,
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
})

test('Reasoning can consult an open conversation before handing a position to Ghostwriter, with no private research on automatic work', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: [
      {
        ...generation,
        content: [
          { type: 'tool-call', toolName: 'read_chat', toolCallId: 'prior', input: '{"path":"/thread/launch"}' },
        ],
        finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
      },
      output(answer),
      output(answer),
      output({ safe: false }),
    ],
  })
  const resolved = spyOn(models, 'aiModel').mockReturnValue({ model })
  const link = 'https://atlas.slack.com/archives/D0SAMPLE01/p1739447467000123'
  const item = {
    ...sampleRequest(),
    medium: 'Slack' as const,
    source: 'Slack',
    kind: 'dm' as const,
    senderEmail: undefined,
    target: { medium: 'Slack' as const, link },
  }
  item.context!.messages[0].body = 'Would you call this a launch or a preview?'
  let count = 0
  const research: ReplyResearch = async () => {
    count++
    return {
      background: 'Private launch brief',
      tools: createReadChatTool({
        notebookDir: '/sample',
        liveChats: () => [
          {
            id: 'launch',
            source: '/chat/source/launch',
            title: 'Word choice',
            busy: false,
            inherited: 0,
            turns: [{ role: 'user', content: 'My preferred wording is preview.' }],
          },
        ],
      }),
    }
  }
  try {
    const plan = await planReply(item, undefined, 'review', research)
    const input = replyInput(item, plan.meaning)
    const first = JSON.stringify(model.doGenerateCalls[0].prompt)
    const followUp = JSON.stringify(model.doGenerateCalls[1].prompt)
    assert({
      given: 'a subjective question in an existing Slack DM',
      should:
        'give the writer a direct proposed answer, preserve the thread, and keep private research in the review step',
      actual: [
        first.includes('Private launch brief'),
        first.includes('make your best call'),
        followUp.includes('My preferred wording'),
        plan.category,
        input.meaning,
        input.slackReplyTo,
        input.recipient,
        input.instruction?.includes('Slack DM'),
        input.instruction?.includes('No subject, greeting, sign-off'),
        JSON.stringify(input).includes('Private launch brief'),
      ],
      expected: [true, true, true, 'review', answer.meaning, link, item.senderName, true, true, false],
    })
    const auto = await planReply(item, undefined, 'automatic', research)
    const safe = await verifyRoutine(item, 'facts', auto.meaning)
    const calls = model.doGenerateCalls.slice(2)
    assert({
      given: 'an unattended proposal and a separate exact wording check',
      should: 'use the reasoning role, never consult or expose the private sources, and honor a negative verification',
      actual: [
        resolved.mock.calls.map(([role]) => role),
        count,
        safe,
        auto.category,
        calls.some((call) => call.tools?.length),
        calls.some((call) => JSON.stringify(call.prompt).includes('Private launch brief')),
      ],
      expected: [['reasoning', 'reasoning', 'reasoning'], 1, false, 'facts', false, false],
    })
  } finally {
    resolved.mockRestore()
  }
})

test('unresolved owner directions are distinguished from links and ordinary bracketed text', () => {
  assert({
    given: 'a named instruction, blanks, a markdown link and an ordinary aside',
    should: 'flag the unfinished replies only',
    actual: [
      '[Sam: state your preference\nand why.]',
      '[insert answer]',
      '{{amount}}',
      '[your name]',
      'Date TBD',
      '[Atlas: roadmap](https://example.com)',
      'Use [a, b] here.',
      'The date is still TBD.',
      'I’d call this a preview.',
    ].map(hasReplyPlaceholder),
    expected: [true, true, true, true, true, false, false, false, false],
  })
})
