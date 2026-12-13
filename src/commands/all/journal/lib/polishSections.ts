import { generateText } from 'ai'
import { aiModel } from '#shared/ai/models.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import type { BodySection } from './splitSections.ts'

const PROMPT_FILE = new URL('../prompts/recorded-polish.prompt.md', import.meta.url).pathname
const POLISH_TIMEOUT_MS = 60_000
const DEFAULT_CONCURRENCY = 4
const MIN_GUARD_WORDS = 40
const MIN_WORD_RATIO = 0.35
const MAX_WORD_RATIO = 1.5

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

/**
 * Strip stray wrappers (code fences or echoed headings) and reject outputs that
 * dropped most of the section or hallucinated far beyond what was spoken.
 */
export function sanitizePolishedBody(raw: string, original: string): { body: string } | { reason: string } {
  let body = raw.trim()
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(body)
  if (fenced) body = fenced[1].trim()
  // Drop accidental leading markdown heading lines if the model echoed one.
  body = body.replace(/^(?:#{1,6}\s+[^\n]+\n+)+/, '').trim()
  body = body.replace(/\n{3,}/g, '\n\n')
  if (!body) return { reason: 'empty output' }

  const originalWords = wordCount(original)
  const polishedWords = wordCount(body)
  if (originalWords >= MIN_GUARD_WORDS) {
    if (polishedWords < originalWords * MIN_WORD_RATIO) return { reason: 'output was overly compressed' }
    if (polishedWords > originalWords * MAX_WORD_RATIO) return { reason: 'output expanded beyond the recording' }
  }
  return { body }
}

async function editSectionWithModel(body: string, signal: AbortSignal): Promise<string> {
  const { output: prompt } = renderPromptFile(await readPromptFile(PROMPT_FILE), 'recorded-polish.prompt.md', {
    journal: { transcript: body },
  })
  const { text } = await generateText({
    ...aiModel('balanced'),
    abortSignal: signal,
    prompt,
  })
  return text
}

export interface PolishOptions {
  concurrency?: number
  edit?: (body: string, signal: AbortSignal) => Promise<string>
}

export interface PolishOutcome {
  sections: BodySection[]
  fallbackCount: number
}

/**
 * Lightly copy-edit each section of a spoken journal into clean, natural prose
 * using the balanced model. Runs sections in parallel with bounded concurrency
 * and falls back to the original cleaned body per section on any non-abort error.
 */
export async function polishSections(
  sections: BodySection[],
  signal?: AbortSignal,
  options: PolishOptions = {},
): Promise<PolishOutcome> {
  const edit = options.edit ?? editSectionWithModel
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY)
  const results: BodySection[] = new Array(sections.length)
  let fallbackCount = 0
  let nextIndex = 0

  const worker = async () => {
    while (true) {
      const index = nextIndex++
      if (index >= sections.length) return
      signal?.throwIfAborted()
      const section = sections[index]
      if (!section.body.trim()) {
        results[index] = section
        continue
      }
      const timeout = AbortSignal.timeout(POLISH_TIMEOUT_MS)
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
      try {
        const raw = await edit(section.body, combined)
        signal?.throwIfAborted()
        const checked = sanitizePolishedBody(raw, section.body)
        if ('body' in checked) {
          results[index] = { ...section, body: checked.body, words: wordCount(checked.body) }
        } else {
          fallbackCount++
          results[index] = section
        }
      } catch (error) {
        if (signal?.aborted) throw error
        fallbackCount++
        results[index] = section
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, sections.length) }, () => worker()))
  return { sections: results, fallbackCount }
}
