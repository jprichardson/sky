import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { NOTION_NOT_CONNECTED, openNotion } from '#lib/notion/mod.ts'
import { editNotionPage, editProblem, localImage } from './lib/edit.ts'
import { editPageId } from './lib/page.ts'

const params = {
  target: Arg.string('Existing Notion page link or ID from notion_read or notion_new'),
  content: Flag.string('New content in Notion Markdown. For a local image, use image instead.'),
  image: Flag.string(
    'Local PNG, JPEG, GIF or WebP to upload and insert, up to 20 MiB. Pass its path or /chat/files/… link.',
  ),
  start: Flag.bool('Insert at the start of the page'),
  before: Flag.string('Insert before a block. Copy a unique line prefix from notion_read including Markdown markers.'),
  after: Flag.string('Insert after a block and its children. Copy a unique line prefix including Markdown markers.'),
  replace: Flag.string('Replace one exact, unique passage from notion_read. Use only for a requested replacement.'),
}

type Params = InferParams<typeof params>
type Result = Awaited<ReturnType<typeof editNotionPage>>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'notion:edit': { params: Params; result: Result }
  }
}

@AIChatTool({ needsApproval: true })
export default class NotionEditTask extends Command {
  static override description: CommandDescription = {
    name: 'notion:edit',
    description:
      'Edit an existing Notion page, including uploading and inserting a local image or chat attachment. ' +
      'Use this instead of browser_task. Pass either content or image. Append by default or choose exactly one ' +
      'of start, before, after or replace. Preserve other blocks. Read the page before a targeted change. ' +
      'The tool checks the saved image. Inspect uncertain edits with notion_read before retrying.',
    usage: [
      'sky notion:edit <page-link> --content "Next steps"',
      'sky notion:edit <page-link> --image ~/Pictures/chart.png --after "## Results"',
      'sky notion:edit <page-link> --replace "Draft plan" --content "Launch plan"',
    ],
    params,
  }

  // Permission to edit a page does not grant permission to share arbitrary local files.
  static approvalSessionKey(input: Record<string, unknown>): string | undefined {
    if (input.image || typeof input.target !== 'string') return
    const id = editPageId(input.target)
    return id ? `notion:${id}` : undefined
  }

  static formatApproval(input: Record<string, unknown>, output: OutputHandler): void {
    output.log(`Notion page: ${input.target}`)
    if (input.replace) output.log(`Replace: ${input.replace}`)
    else if (input.before) output.log(`Insert before: ${input.before}`)
    else if (input.after) output.log(`Insert after: ${input.after}`)
    else output.log(input.start ? 'Insert at the start of the page' : 'Append to the page')
    output.log(input.image ? `Upload image: ${input.image}` : String(input.content ?? ''))
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const id = editPageId(args.target ?? '')
    if (!id) return CommandResult.fail('Give the Notion page ID or its direct link from notion:read.')
    const problem = editProblem(args)
    if (problem) return CommandResult.fail(problem)
    const { signal, config, env, secrets, output } = context
    const notion = await openNotion(secrets, { signal })
    if (!notion) return CommandResult.fail(NOTION_NOT_CONNECTED)
    try {
      const result = await editNotionPage(
        notion,
        id,
        args,
        (source) => localImage(source, config.DIR_DAY_ATTACHMENTS, env.SKY_USER_CWD || config.DIR_HOME, signal),
        signal,
      )
      output.log(`${result.report} ${result.url}`)
      return CommandResult.success(result)
    } catch (error) {
      signal?.throwIfAborted()
      const item = args.image ? `image “${args.image}” on ` : ''
      return CommandResult.fail(`Could not confirm the edit to ${item}${args.target}. ${(error as Error).message}`)
    }
  }
}
