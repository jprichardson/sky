import { AIChatTool, ApprovalBlocked } from '#commands/lib/AIChatTool.ts'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { GmailTrashError, gmailTrashDetails, prepareGmailTrash } from '#lib/google/trash.ts'
import { GmailTrashPermissions } from '#lib/messaging/permissions.ts'

const params = {
  thread: Arg.string('Gmail threadId from google:email:read'),
  account: Flag.string('Exact mailbox address returned by google:email:read', { short: 'a', required: true }),
  message: Flag.string('Move only this message using its id from google:email:read'),
  wholeThread: Flag.bool('Move the entire conversation, only when explicitly requested', { default: false }),
}
type Params = InferParams<typeof params>
type Result = { account: string; threadId: string; messageId?: string; alreadyInTrash: boolean; report: string }

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'google:email:trash': { params: Params; result: Result }
  }
}

function prepare(context: CommandContext, input: Record<string, unknown>) {
  context.signal?.throwIfAborted()
  return prepareGmailTrash(context.secrets, new GmailTrashPermissions(context.config.DIR_STATE), input)
}

@AIChatTool({ needsApproval: true })
export default class GoogleEmailTrash extends Command {
  static override description: CommandDescription = {
    name: 'google:email:trash',
    description:
      'Move mail to Gmail Trash. “Delete this email” means move just that message to Trash. ' +
      'For multiple individual emails use google_email_trash_batch once so the user can review them together. ' +
      'Use account, thread and message from google:email:read. Only set wholeThread instead of message for an ' +
      'explicit request to delete the entire conversation. Never use for archiving, discarding drafts or permanent deletion. ' +
      'Requires the mailbox’s Trash switch in Settings → Connections → Google and approval in chat or voice.',
    usage: [
      'sky google:email:trash <threadId> --account jane@example.com --message <messageId>',
      'sky google:email:trash <threadId> --account jane@example.com --whole-thread',
    ],
    params,
  }

  static async formatApproval(input: Record<string, unknown>, output: OutputHandler, context?: CommandContext) {
    if (!context) throw new ApprovalBlocked('Could not verify the Gmail account. Nothing moved.')
    try {
      const { selected, alreadyInTrash, report } = await prepare(context, input)
      if (alreadyInTrash) throw new ApprovalBlocked(report)
      const { subject, from, received } = gmailTrashDetails(selected[0]!, context.systemNow.timezone)
      output.log(
        input.wholeThread ? 'Move the entire conversation to Gmail Trash?' : 'Move this message to Gmail Trash?',
      )
      output.log(`Account: ${input.account}`)
      output.log(`Subject: ${subject}`)
      if (input.wholeThread) {
        output.log(`Started by ${from} · ${selected.length} ${selected.length === 1 ? 'message' : 'messages'}`)
      } else {
        output.log(`From: ${from}`)
        if (received) output.log(`Received: ${received}`)
        output.log('Other messages in this conversation will stay where they are.')
      }
      output.log('Gmail permanently deletes messages after 30 days in Trash.')
    } catch (error) {
      if (error instanceof GmailTrashError) throw new ApprovalBlocked(error.message)
      throw error
    }
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    try {
      const { alreadyInTrash, report, move } = await prepare(context, args)
      await move(context.signal)
      context.output.log(report)
      return CommandResult.success({
        account: args.account,
        threadId: args.thread,
        ...(args.message ? { messageId: args.message } : {}),
        alreadyInTrash,
        report,
      })
    } catch (error) {
      if (error instanceof GmailTrashError) return CommandResult.fail(error.message)
      throw error
    }
  }
}
