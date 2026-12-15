import { WebClient } from '@slack/web-api'
import colors from 'picocolors'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { renderSlackForTerminal } from '#lib/terminal/renderSlack.ts'
import { verifySelfDm } from '../../lib/selfDm.ts'

const params = {
  message: Arg.string('Message to post', { required: true }),
  token: Flag.string('Slack user token (or set SLACK_USER_TOKEN env var)', { short: 't', hidden: true }),
  channel: Flag.string('Channel ID or name (default: your own DM)', { short: 'c' }),
}

type Params = InferParams<typeof params>

export default class SlackPostTask extends Command {
  static formatApproval(input: Record<string, unknown>, output: OutputHandler): void {
    const { message, channel } = input as { message: string; channel?: string }
    const dest = channel ? ` to ${channel}` : ' to yourself'
    const indented = renderSlackForTerminal(message).replace(/^/gm, '  ')
    output.log('')
    output.log(colors.bold(`Send this Slack message${dest}?`))
    output.log('')
    output.log(colors.dim('---'))
    output.log(indented)
    output.log(colors.dim('---'))
    output.log('')
  }

  static override description: CommandDescription = {
    name: 'slack:api:post',
    description: 'Post a message to Slack channel or DM.',
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult> {
    const { output, env } = context
    const { message, channel } = args
    const token = args.token || env.SLACK_USER_TOKEN

    if (!token) {
      return CommandResult.fail(
        'No Slack token provided. Use --token flag or set SLACK_USER_TOKEN environment variable.',
      )
    }

    try {
      if (/^(1|true|yes|on)$/i.test(env.AGENT_SLACK_SAFE_MODE ?? ''))
        return CommandResult.fail('Slack safe mode is on. Nothing was sent.')
      const client = new WebClient(token, { retryConfig: { retries: 0 }, rejectRateLimitedCalls: true })
      const authResult = await client.auth.test()
      if (!authResult.url || !authResult.user_id)
        return CommandResult.fail('Could not verify the Slack account. Nothing was sent.')
      const permissions = new SendPermissions(context.config.DIR_STATE)
      const sender = { provider: 'slack' as const, workspace: authResult.url, userId: authResult.user_id }

      // If no channel specified, get the user's own DM
      let targetChannel = channel

      if (!targetChannel) {
        const userId = authResult.user_id
        if (authResult.bot_id || !/^[UW][A-Z0-9]{6,}$/.test(userId))
          return CommandResult.fail('Use your own Slack account to send to yourself. Nothing was sent.')
        output.log(`Authenticated as: ${authResult.user} (${userId})`)

        // Open a DM with yourself
        output.log('Opening DM conversation...')
        const dmResult = await client.conversations.open({ users: userId, return_im: true })
        targetChannel = await verifySelfDm(
          userId,
          dmResult.channel,
          async (id) => (await client.conversations.info({ channel: id })).channel,
        )
        output.log(`DM channel: ${targetChannel}`)
      } else {
        await permissions.require(sender)
      }

      // Post the message
      output.log(`Posting message to ${targetChannel}...`)
      const result = await client.chat.postMessage({
        channel: targetChannel,
        text: message,
      })

      output.log(`✓ Message posted successfully!`)
      output.log(`  Channel: ${targetChannel}`)
      output.log(`  Timestamp: ${result.ts}`)

      return CommandResult.success({
        channel: targetChannel,
        timestamp: result.ts,
        message,
      })
    } catch (error) {
      return CommandResult.error(error as Error, 'Failed to post to Slack')
    }
  }
}
