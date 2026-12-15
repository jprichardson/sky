import { assert, test } from '#test'
import { agentModelDetails } from './chatAgentModel.ts'

test('agentModelDetails reads modern agentModel records and legacy start-order timing metadata', () => {
  assert({
    given: 'a resolved google_agent run with explicit agentModel metadata',
    should: 'report model, profile, effort label, and service tier',
    actual: agentModelDetails({
      tool: 'google_agent',
      input: { mission: 'Create an Atlas overview.' },
      output: {
        success: true,
        report: 'Created the Atlas overview.',
        agentModel: {
          provider: 'openai',
          model: 'gpt-6.1-sol',
          profile: 'default-gpt-6.1-sol-ultrafast',
          effort: 'medium',
          serviceTier: 'ultrafast',
        },
      },
    }),
    expected: {
      model: 'gpt-6.1-sol',
      profile: 'default-gpt-6.1-sol-ultrafast',
      effort: 'Medium',
      'service tier': 'ultrafast',
    },
  })

  assert({
    given: 'a legacy google_agent run with nested critique calls in timing.models',
    should: 'pick the first started model rather than the most frequent critique model and fall back to input effort',
    actual: agentModelDetails({
      tool: 'google_agent',
      input: { mission: 'Create an Atlas summary.', effort: 'high' },
      output: {
        success: true,
        report: 'Created the Atlas summary.',
        timing: {
          profile: 'default-gpt-6.1-sol-ultrafast',
          models: {
            'openai.responses/gpt-6.1-sol': { count: 2 },
            'anthropic.messages/claude-sonnet-5-5': { count: 5 },
          },
        },
      },
    }),
    expected: {
      model: 'gpt-6.1-sol',
      profile: 'default-gpt-6.1-sol-ultrafast',
      effort: 'High',
    },
  })

  assert({
    given: 'non-google_agent runs, missing metadata, or missing effort',
    should: 'return null when unrecorded and mark absent effort as Not recorded',
    actual: [
      agentModelDetails({ tool: 'me_voice', input: {}, output: { agentModel: { model: 'gpt-6.1-sol' } } }),
      agentModelDetails({ tool: 'google_agent', input: {}, output: { success: true } }),
      agentModelDetails({ tool: 'google_agent', input: {}, output: { agentModel: { model: 'gpt-6.1-sol' } } }),
    ],
    expected: [null, null, { model: 'gpt-6.1-sol', profile: 'Not recorded', effort: 'Not recorded' }],
  })
})
