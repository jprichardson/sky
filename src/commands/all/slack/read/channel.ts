import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import {
  DEFAULT_CONVERSATION_LIMIT,
  formatConversationOutput,
  formatSlackReadError,
  MAX_CONVERSATION_LIMIT,
  slackReadTimestamp,
  type SlackConversationResult,
  validateConversationLimit,
} from './lib/common.ts'
import { readSlackConversation } from './lib/readConversation.ts'
import { resolveChannelTarget } from './lib/targets.ts'

const params = {
  channel: Arg.string('Slack channel name (with or without #), channel URL, or channel ID (C…/G…)'),
  limit: Flag.number(
    `Number of most recent top-level messages to fetch (default ${DEFAULT_CONVERSATION_LIMIT}, max ${MAX_CONVERSATION_LIMIT})`,
    {
      short: 'n',
      default: DEFAULT_CONVERSATION_LIMIT,
    },
  ),
  threads: Flag.bool('Include thread replies inline for messages that have threads (default true)', { default: true }),
  before: Flag.string('Read older messages posted before this Slack timestamp (use next.before to page back)'),
  after: Flag.string('Only include messages posted after this Slack timestamp'),
  workspace: Flag.string('Saved Slack workspace URL or name to use for the read', { short: 'w' }),
}

type Params = InferParams<typeof params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'slack:read:channel': { params: Params; result: SlackConversationResult }
  }
}

@AIChatTool({ needsApproval: false })
export default class SlackReadChannel extends Command {
  static override description: CommandDescription = {
    name: 'slack:read:channel',
    description:
      `Read recent messages live from a specific Slack channel, including already-read messages and your own posts. ` +
      `Accepts a channel name (with or without #), a Slack channel URL, or a channel ID (C…/G…). Returns the ${DEFAULT_CONVERSATION_LIMIT} ` +
      `most recent top-level messages by default (pass limit up to ${MAX_CONVERSATION_LIMIT}), with each message's ` +
      `thread replies included inline unless threads=false. When complete is false, call again with next.before to ` +
      `page further back; if an individual thread has repliesComplete=false, call slack:read:thread with its ` +
      `threadNext arguments. Image attachments (uploads, image blocks, and shared attachments) include read_image ` +
      `inputs (slackFile and workspace) so you can inspect them directly with read_image. Read-only; uses the ` +
      `connected Slack account and never marks anything read.`,
    usage: [
      'sky slack:read:channel atlas',
      'sky slack:read:channel "#atlas" --limit 10',
      'sky slack:read:channel "https://atlas.slack.com/archives/C0ATLAS0001" --threads=false',
      'sky slack:read:channel C0ATLAS0001 --before 1739447467.000123',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<SlackConversationResult>> {
    const limitError = validateConversationLimit(args.limit)
    if (limitError) return CommandResult.fail(limitError)

    const before = args.before ? slackReadTimestamp(args.before) : undefined
    if (args.before && !before)
      return CommandResult.fail('Use a valid Slack timestamp (e.g. 1739447467.000123) for before.')
    const after = args.after ? slackReadTimestamp(args.after) : undefined
    if (args.after && !after)
      return CommandResult.fail('Use a valid Slack timestamp (e.g. 1739447467.000123) for after.')

    const { config, output, signal, systemNow } = context
    try {
      const resolved = await resolveChannelTarget(args.channel, {
        workspace: args.workspace?.trim() || undefined,
        configuredWorkspace: config.SLACK_WORKSPACE,
        rosterPath: config.FILE_STATE_SLACK_CHANNELS,
        signal,
      })
      const result = await readSlackConversation({
        ...resolved,
        limit: args.limit,
        includeThreads: args.threads,
        before,
        after,
        timezone: systemNow.timezone,
        nextKey: 'channel',
        signal,
      })
      formatConversationOutput(result, {
        commandName: 'slack:read:channel',
        log: (line) => output.log(line),
      })
      return CommandResult.success(result)
    } catch (error) {
      if (signal?.aborted) return CommandResult.fail('Slack read stopped.')
      return CommandResult.fail(`Could not read Slack channel ${args.channel}. ${formatSlackReadError(error)}`)
    }
  }
}
