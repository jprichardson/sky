import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { formatSlackAttachmentLine, formatSlackReadError, slackReadTimestamp } from './lib/common.ts'
import { readSlackThread, type SlackThreadResult } from './lib/readThread.ts'
import { parseThreadTarget } from './lib/targets.ts'

const params = {
  thread: Arg.string('Slack message link, Sky Slack message ID, or Slack thread timestamp with channel'),
  channel: Flag.string('Slack channel or DM ID for a bare thread timestamp'),
  workspace: Flag.string('Saved Slack workspace URL or name to use for the read', { short: 'w' }),
  after: Flag.string('Continue a long thread using the after value returned in next'),
}

type Params = InferParams<typeof params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'slack:read:thread': { params: Params; result: SlackThreadResult }
  }
}

@AIChatTool({ needsApproval: false })
export default class SlackReadThread extends Command {
  static override description: CommandDescription = {
    name: 'slack:read:thread',
    description:
      'Read one specific thread live from Slack, including already-read messages and new replies. Accepts a Slack ' +
      'message link, a Sky Slack message ID, or a thread timestamp with its channel or DM ID. Returns the opening ' +
      'message and replies in time order with authors and Slack source links. When complete is false, call again ' +
      'with the arguments in next before claiming a full read. Image attachments (uploads, image blocks, and shared ' +
      'attachments) include read_image inputs (slackFile and workspace) to inspect them directly with read_image. ' +
      'To browse recent messages in a channel or DM without a message link, use slack:read:channel or slack:read:dm ' +
      'instead. Read-only; uses the connected Slack account and never marks anything read.',
    usage: [
      'sky slack:read:thread "https://atlas.slack.com/archives/C0ATLAS0001/p1739447467000123"',
      'sky slack:read:thread message-slack-C0ATLAS0001-1739447467-000123',
      'sky slack:read:thread 1739447467.000123 --channel C0ATLAS0001',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<SlackThreadResult>> {
    const target = parseThreadTarget(args.thread, args.channel)
    if (!target) {
      return CommandResult.fail(
        'Provide a Slack message link, a Sky Slack message ID, or the thread timestamp and its Slack channel or DM ID.',
      )
    }
    const after = args.after ? slackReadTimestamp(args.after) : undefined
    if (args.after && !after) return CommandResult.fail('Use the after timestamp from the previous Slack read.')

    const { output, signal, systemNow } = context
    try {
      const result = await readSlackThread({
        target,
        workspace: args.workspace?.trim() || undefined,
        after,
        timezone: systemNow.timezone,
        signal,
      })
      output.log(result.link)
      for (const message of result.messages) {
        output.log(`\n${message.time}  ${message.author}\n${message.text}`)
        for (const attachment of message.attachments ?? [])
          output.log(`  Attached: ${formatSlackAttachmentLine(attachment)}`)
      }
      if (result.next) {
        const { thread, workspace, after: nextAfter } = result.next
        output.log(`\nMore messages. Run sky slack:read:thread ${thread} --workspace ${workspace} --after ${nextAfter}`)
      }
      return CommandResult.success(result)
    } catch (error) {
      if (signal?.aborted) return CommandResult.fail('Slack read stopped.')
      return CommandResult.fail(
        `Could not read Slack thread ${target.channelId} at ${target.ts}. ${formatSlackReadError(error)}`,
      )
    }
  }
}
