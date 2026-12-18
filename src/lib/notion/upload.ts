import { z } from 'zod'
import type { NotionClientOptions } from './client.ts'
import { NotionError } from './errors.ts'

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const ticketSchema = z.object({
  file_upload_id: z.string().min(1),
  upload_url: z.url(),
  upload_method: z.literal('POST'),
  upload_form_field: z.literal('file'),
  upload_headers: z.object({ authorization: z.string().min(1) }).strict(),
})

const receiptSchema = z.object({
  status: z.literal('uploaded'),
  file_upload_id: z.string(),
  content_length: z.number(),
  content_type: z.string(),
  markdown_source: z.string().regex(/^file-upload:\/\/[a-f0-9-]+$/i),
})

/** A ticket grants one upload to Notion. Never reuse the MCP bearer, follow a redirect or expose the ticket in errors. */
export async function sendImage(raw: string, file: File, options: NotionClientOptions): Promise<string> {
  const invalid = new NotionError('Notion returned an invalid upload destination. No image was sent.', 'request')
  let ticket: z.infer<typeof ticketSchema>
  try {
    ticket = ticketSchema.parse(JSON.parse(raw))
  } catch {
    throw invalid
  }
  const url = new URL(ticket.upload_url)
  if (url.origin !== 'https://api.notion.com' || url.username || url.password) throw invalid

  const form = new FormData()
  form.set(ticket.upload_form_field, file)
  const timeout = AbortSignal.timeout(60_000)
  const { signal } = options
  signal?.throwIfAborted()
  let response: Response
  try {
    response = await (options.fetchFn ?? fetch)(url, {
      method: 'POST',
      headers: ticket.upload_headers,
      body: form,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    signal?.throwIfAborted()
    throw new NotionError(
      'The image upload to Notion was interrupted. Check the connection and try again.',
      'unavailable',
    )
  }
  if (!response.ok) {
    await response.body?.cancel()
    const advice =
      response.status === 413 ? 'Try a smaller image.' : 'Check workspace permissions and file size limits.'
    throw new NotionError(`Notion refused the image upload (HTTP ${response.status}). ${advice}`, 'request')
  }
  const receipt = receiptSchema.safeParse(await response.json().catch(() => null)).data
  signal?.throwIfAborted()
  if (
    !receipt ||
    receipt.file_upload_id !== ticket.file_upload_id ||
    receipt.content_length !== file.size ||
    receipt.content_type !== file.type ||
    receipt.markdown_source !== `file-upload://${ticket.file_upload_id}`
  )
    throw new NotionError('Notion did not confirm the complete image upload. Check the file and try again.', 'request')
  return `<image source="${receipt.markdown_source}" />`
}
