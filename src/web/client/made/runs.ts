/** A chat's tool run, as far as telling whether it made something needs. */
interface MakerRun {
  tool: string
  status: 'success' | 'fail' | 'error' | null
  callId?: string
  input?: unknown
  output?: unknown
}

const fields = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

/**
 * Whether a finished run made something Sky Made lists, so the chat can point there. It mirrors
 * what the service records: a PDF that is not a draft, an image run, a recorded podcast, a Notion
 * page, and a Google mission only when it created or changed a file.
 */
export function madeByRun(run: MakerRun): boolean {
  if (run.status !== 'success' || !run.callId) return false
  const input = fields(run.input)
  const output = fields(run.output)
  if (output.success === false) return false
  if (run.tool === 'markdown_pdf')
    return input.draft !== true && output.draft !== true && typeof output.pdfPath === 'string'
  if (run.tool === 'ai_image') return Array.isArray(output.images) || Array.isArray(output.imageArtifacts)
  if (run.tool === 'ai_podcast') return typeof output.path === 'string'
  if (run.tool === 'notion_new' || run.tool === 'notion_table_new' || run.tool === 'notion_edit')
    return typeof output.url === 'string'
  if (run.tool === 'google_agent')
    return (
      Array.isArray(output.files) &&
      output.files.some((file) => ['created', 'updated'].includes(String(fields(file).action)))
    )
  return false
}
