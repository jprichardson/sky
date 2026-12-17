import { generateText, Output } from 'ai'
import { z } from 'zod'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import { reportWriterModel, writerModel, writingVoiceModel } from './model.ts'
import {
  CompactionSchema,
  LessonSchema,
  MAX_WRITING_CHARS,
  QuestionSchema,
  type VoiceCompaction,
  type VoiceDraftInput,
  type VoiceEdit,
  type VoiceLesson,
  type VoiceQuestion,
  type WrittenText,
} from './types.ts'

export interface VoiceIntelligence {
  draft: (
    input: VoiceDraftInput & {
      recipientPriorities?: string
      rules: string
      lessons: VoiceLesson[]
      examples: VoiceEdit[]
    },
    signal?: AbortSignal,
  ) => Promise<WrittenText>
  question: (edit: VoiceEdit) => Promise<VoiceQuestion>
  learn: (edit: VoiceEdit) => Promise<VoiceLesson>
  compact: (rules: string, edits: VoiceEdit[]) => Promise<VoiceCompaction>
}

const PROMPTS = {
  draft: new URL('./prompts/draft.prompt.md', import.meta.url).pathname,
  question: new URL('./prompts/question.prompt.md', import.meta.url).pathname,
  learn: new URL('./prompts/learn.prompt.md', import.meta.url).pathname,
  compact: new URL('./prompts/compact.prompt.md', import.meta.url).pathname,
}

export function createVoiceIntelligence(model: () => ResolvedModel = writingVoiceModel): VoiceIntelligence {
  async function ask<T>(
    kind: keyof typeof PROMPTS,
    schema: z.ZodType<T>,
    input: unknown,
    signal?: AbortSignal,
    selected = model(),
  ): Promise<T> {
    const file = PROMPTS[kind]
    const deadline = AbortSignal.timeout(kind === 'draft' ? 240_000 : 120_000)
    const abortSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
    const result = await generateText({
      ...selected,
      output: Output.object({ schema }),
      instructions: `You are ${toolDisplayName('me_voice')}, the notebook owner's drafting agent.\n\n${renderPromptFile(await readPromptFile(file), file, {}).output}`,
      prompt: JSON.stringify(input),
      abortSignal,
    }).catch((error: unknown) => {
      if (kind === 'draft' && deadline.aborted && abortSignal.reason === deadline.reason)
        throw new Error('Ghostwriter timed out after four minutes.')
      throw error
    })
    return result.output
  }
  return {
    draft: async (input, signal) => {
      const selected = model()
      const agentModel = writerModel(selected)
      reportWriterModel(agentModel)
      const schema = z.object({ draft: z.string().min(1).max(MAX_WRITING_CHARS) })
      const { draft } = await ask('draft', schema, input, signal, selected)
      return { draft, agentModel }
    },
    question: (edit) => ask('question', QuestionSchema, edit),
    learn: (edit) => ask('learn', LessonSchema, edit),
    compact: (rules, examples) => ask('compact', CompactionSchema, { rules, examples }),
  }
}
