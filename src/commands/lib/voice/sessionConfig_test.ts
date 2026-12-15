import { assert, test } from '#test'
import {
  auditionSessionConfig,
  DEFAULT_VOICE,
  openingInstructions,
  preferredVoice,
  renderVoicePrompts,
  VOICE_GROUPS,
  VOICES,
  voiceSessionConfig,
} from './sessionConfig.ts'

const CLOCK = {
  notebookDate: '2026-01-27',
  notebookTime: '09:30',
  notebookTimezone: 'Europe/London',
  systemDate: '2026-01-27',
  systemTime: '09:30',
  systemTimezone: 'Europe/London',
}

test('voice config wires Live delegation, tool schemas, voice preferences, and tool-free audition', () => {
  const session = voiceSessionConfig({
    voice: 'marin',
    instructions: 'Be Sky.',
    backendInstructions: 'Use verified records.',
    tools: [
      {
        type: 'function',
        name: 'query_notebook',
        parameters: { type: 'object', properties: { type: { type: 'string' } } },
      },
    ],
  })
  const preview = auditionSessionConfig('ash')

  const delegation = session.delegation?.type === 'responses' ? session.delegation : undefined
  const firstTool = delegation?.responses.tools?.[0]
  assert({
    given: 'browser voice config, voice preferences, voice groups, and an audition',
    should:
      'configure non-stored responses delegation, tool schemas, fallback voice, complete groups, and client audition',
    actual: {
      modelsSet: Boolean(session.model && delegation?.responses.model && preview.model),
      voice: [session.audio?.output?.voice, DEFAULT_VOICE, preferredVoice('ash'), preferredVoice('unknown')],
      store: [session.store, preview.store],
      delegation: [
        delegation?.type,
        delegation?.acknowledgement_delay_ms,
        delegation?.responses.parallel_tool_calls,
        delegation?.responses.tool_choice,
        firstTool?.type === 'function' ? firstTool.strict : undefined,
        preview.delegation,
      ],
      groups: [...VOICE_GROUPS.male, ...VOICE_GROUPS.female].toSorted(),
    },
    expected: {
      modelsSet: true,
      voice: ['marin', 'marin', 'ash', 'marin'],
      store: [false, false],
      delegation: ['responses', 0, true, 'auto', false, { type: 'client' }],
      groups: [...VOICES].toSorted(),
    },
  })
})

test('voice prompts isolate backend evidence from Live instructions, render cleanly, and include optional page/heads-up', async () => {
  const evidence = 'Jane Doe prefers a short explanation. Atlas <beta> is awaiting review; current status is unknown.'
  const calendar = 'Synthetic appointment at 10:00.'
  const page = 'Now:\nIt is Tuesday, January 27, 2026, 9:30 AM (Europe/London), when this call started.'
  const withContext = await renderVoicePrompts({ ...CLOCK, notebookContext: evidence, calendar, page })
  const bare = await renderVoicePrompts(CLOCK)
  const headsUp = 'Jane Doe has been waiting 2 days for your reply on Gmail.'

  assert({
    given: 'rendered voice prompts with/without context and opening cues with/without a heads-up',
    should: 'keep evidence in backend, keep page in Live instructions, leave no unfilled {{ templates, and embed cues',
    actual: {
      backendHasEvidence: withContext.askPrompt.includes(evidence) && withContext.askPrompt.includes(calendar),
      backendHasClock: withContext.askPrompt.includes('2026-01-27 09:30 (Europe/London)'),
      liveExcludesEvidence:
        !withContext.instructions.includes(evidence) && !withContext.instructions.includes(calendar),
      pagePlacement: [
        withContext.instructions.includes(page),
        !withContext.askPrompt.includes(page),
        !bare.instructions.includes(page),
      ],
      unfilledTemplates: /{{/.test(
        withContext.askPrompt + withContext.instructions + bare.askPrompt + bare.instructions,
      ),
      legacyRefs: /Sonny|Sunny|invite_sonny|research_together/.test(withContext.askPrompt + withContext.instructions),
      opening: [
        openingInstructions('Hey Jane.').includes('"Hey Jane."'),
        openingInstructions('Hey Jane.', false, headsUp).includes(headsUp),
        openingInstructions('Hey Jane.', true, headsUp).includes(headsUp),
      ],
    },
    expected: {
      backendHasEvidence: true,
      backendHasClock: true,
      liveExcludesEvidence: true,
      pagePlacement: [true, true, true],
      unfilledTemplates: false,
      legacyRefs: false,
      opening: [true, true, true],
    },
  })
})
