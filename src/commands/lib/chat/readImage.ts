import { tool } from 'ai'
import { z } from 'zod'
import mapLimit from '#commands/all/slack/lib/mapLimit.ts'
import {
  type FileToolsOptions,
  MAX_FILE_BYTES,
  readFile,
  type ReadFileOutput,
  type ReadFileSuccess,
  toModelContent,
  type ToolResultOutput,
} from './fileTools.ts'
import type { ImageDocument, ImageReader, ImageReading } from './imageReader.ts'

const inputSchema = z.object({
  images: z
    .array(
      z.object({
        path: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('A local image path, conversation clip, path from a read_file input, or a Slack file URL.'),
        document: z.string().optional().describe('Source note from that read_file input, when present.'),
        slackFile: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Slack file ID (F…), Slack file link, or files.slack.com URL returned by slack_read_*.'),
        workspace: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Optional Slack workspace URL or name returned alongside slackFile.'),
      }),
    )
    .min(1)
    .max(10)
    .describe('Related images in order. For conversations, put the earliest messages first.'),
  question: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe('Optional specific detail to check in each image. Omit for a complete general reading.'),
  originals: z
    .boolean()
    .optional()
    .describe(
      'Return the original pixels together instead of extracting text. Use to verify a doubtful reading, compare visual details or recover from a vision error.',
    ),
})

type Message = ImageReading['messages'][number]
type Line = Pick<Message, 'sender' | 'text'> & { sources: { image: number; time: string | null; text?: string }[] }

// A wider screenshot can wrap the same words at different places. Preserve
// the source spelling below, and never fold punctuation, case or digits.
const unwrapped = (text: string) => text.trim().replace(/\s+/g, ' ')

// Only stitch a contiguous boundary. A short reply repeated in different
// places can be genuine, and relative time labels change between captures.
function overlap(previous: Message[], next: Message[]): number {
  for (let size = Math.min(previous.length, next.length); size > 0; size--) {
    const tail = previous.slice(-size)
    if (size === 1 && !(tail[0]!.time && tail[0]!.time === next[0]!.time)) continue
    if (
      tail.every((line, i) => {
        const other = next[i]!
        if (!line.sender || line.sender !== other.sender || unwrapped(line.text) !== unwrapped(other.text)) return false
        return (
          line.time === other.time ||
          (!!line.time && !!other.time && /ago$/i.test(line.time) && /ago$/i.test(other.time))
        )
      })
    )
      return size
  }
  return 0
}

/** Keep the literal timestamp on each source, including the two views of a shared line. */
function combine(images: ReadFileOutput[]) {
  const dialogue: Line[] = []
  let previous: Message[] = []
  const sources = images.map((result, index) => {
    const image = index + 1
    if (!result.success || !result.reading) {
      previous = []
      return { image, ...result }
    }
    const { reading, ...source } = result
    const { messages, ...details } = reading
    const shared = previous === messages ? messages.length : overlap(previous, messages)
    const start = dialogue.length - shared
    for (const [i, line] of messages.entries()) {
      const ref = { image, time: line.time }
      if (i < shared) {
        const sharedLine = dialogue[start + i]!
        sharedLine.sources.push(sharedLine.text === line.text ? ref : { ...ref, text: line.text })
      } else dialogue.push({ sender: line.sender, text: line.text, sources: [ref] })
    }
    previous = messages
    return { image, ...source, reading: details }
  })
  return { success: images.every((item) => item.success), images: sources, dialogue }
}

export function createReadImageTool(options: FileToolsOptions, reader: ImageReader) {
  // Never put binary data in inspection records or the repetition guard.
  const originals = new WeakMap<ReadFileSuccess, ImageDocument>()
  return tool({
    description:
      'Read one or more local or Slack images together. Accepts local paths, notebook attachment inputs, or Slack image references (slackFile + workspace from slack_read_channel/slack_read_dm/slack_read_thread, or a Slack file URL). Returns verbatim text, chart values, visible senders and timestamps, descriptions, uncertainties and dialogue with numbered sources. Pass related screenshots or charts in one call to identify overlap. An image that fails is identified individually. Only use originals=true when you need the pixels.',
    inputSchema,
    execute: async ({ images, question, originals: raw }: z.infer<typeof inputSchema>, execution) => {
      const { abortSignal } = execution
      let bytes = 0
      const results = await mapLimit(images, raw ? 1 : 3, async (input): Promise<ReadFileOutput> => {
        abortSignal?.throwIfAborted()
        const label = input.path ?? input.slackFile ?? 'image'
        try {
          const { output, document } = await readFile(input, options, {
            reader: raw ? undefined : reader,
            question: question || undefined,
            only: true,
            signal: abortSignal,
          })
          if (raw && document?.kind === 'image' && output.success) {
            if (bytes + document.data.byteLength > MAX_FILE_BYTES) {
              return {
                success: false,
                error: `"${label}" exceeds the remaining 20 MB batch allowance. Request its original separately.`,
              }
            }
            bytes += document.data.byteLength
            originals.set(output, document)
          }
          return output
        } catch (error) {
          abortSignal?.throwIfAborted()
          return { success: false, error: `Could not open "${label}". ${(error as Error).message}` }
        }
      })
      return raw ? { success: results.every((item) => item.success), images: results } : combine(results)
    },
    toModelOutput: ({ output }): ToolResultOutput => {
      if ('dialogue' in output || !('images' in output)) return { type: 'json', value: output }
      const parts: Extract<ToolResultOutput, { type: 'content' }>['value'] = []
      for (const [index, result] of output.images.entries()) {
        parts.push({ type: 'text', text: `Image ${index + 1}` })
        if (!result.success) {
          parts.push({ type: 'text', text: JSON.stringify(result) })
          continue
        }
        const document = originals.get(result)
        if (!document) {
          parts.push({ type: 'text', text: `Could not attach "${result.path}". Request the original again.` })
          continue
        }
        const content = toModelContent(result, document)
        if (content.type === 'content') parts.push(...content.value)
      }
      return { type: 'content', value: parts }
    },
  })
}
