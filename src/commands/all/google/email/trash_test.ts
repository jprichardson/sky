import { ApprovalBlocked, getAIChatToolOptions } from '#commands/lib/AIChatTool.ts'
import { commandDescriptionToSchema } from '#commands/lib/jsonSchema.ts'
import { BufferedOutput } from '#commands/lib/output/BufferedOutput.ts'
import { CommandPlatform } from '#commands/mod.ts'
import { prepareGmailTrash } from '#lib/google/trash.ts'
import { GmailTrashPermissions, SendPermissions } from '#lib/messaging/permissions.ts'
import { approvalCard } from '#service/handler/chat/approvalCard.ts'
import { assert, test } from '#test'
import { addGmailAccount, commandArgs, mailboxOf, withGmail } from './lib/testGmail.ts'
import Read from './read.ts'
import Search from './search.ts'
import Trash from './trash.ts'

const account = 'jane@example.com'
const other = 'bob@example.com'
const one = { account, thread: 'ff', message: 'a2', wholeThread: false }
const conversation = { ...one, message: undefined, wholeThread: true }
const message = (id: string, ...labelIds: string[]) => ({
  id,
  threadId: 'ff',
  internalDate: '1735689600000',
  labelIds,
  payload: {
    headers: [
      { name: 'Subject', value: `Atlas ${id}` },
      { name: 'From', value: other },
    ],
  },
})

test('a CLI search and read supply the exact IDs for a single-message move', async () => {
  await withGmail(
    (url) =>
      url.pathname.endsWith('/threads')
        ? { threads: [{ id: 'ff' }] }
        : { messages: [message('a1', 'INBOX'), message('a2', 'INBOX')] },
    async (context) => {
      const output = new BufferedOutput()
      const cli = context.fork({ output, platform: CommandPlatform.Console })
      await new Search().run(commandArgs(cli, { query: 'subject:Atlas', limit: 5, account }))
      await new Read().run(commandArgs(cli, { thread: 'ff', account, message: undefined, offset: undefined }))
      assert({
        given: 'a CLI user looking for one message in a conversation',
        should: 'print the mailbox, thread ID and individual message IDs',
        actual: [
          output.hasLog(account),
          output.hasLog('thread ff'),
          output.hasLog('message a1'),
          output.hasLog('message a2'),
        ],
        expected: [true, true, true, true],
      })
    },
  )
})

test('Gmail Trash is a gated chat tool even when sending is allowed', async () => {
  let requests = 0
  await withGmail(
    () => {
      requests++
      return {}
    },
    async (context) => {
      await new SendPermissions(context.config.DIR_STATE).set({ provider: 'gmail', email: account }, true)
      await new GmailTrashPermissions(context.config.DIR_STATE).set(other, true)
      const blocked = await approvalCard('google_email_trash', one, Trash.formatApproval, context).catch(
        (error) => error instanceof ApprovalBlocked && error.message.includes('Settings → Connections → Google'),
      )
      const result = await new Trash().run(commandArgs(context, one))
      assert({
        given: 'sending for this account and Trash for another mailbox',
        should: 'refuse both approval and direct execution before a Gmail request',
        actual: [
          getAIChatToolOptions(Trash)?.needsApproval,
          commandDescriptionToSchema(Trash.description).required,
          blocked,
          result.failed,
          result.message?.includes(account),
          requests,
        ],
        expected: [true, ['thread', 'account'], true, true, true, 0],
      })
    },
  )
})

test('delete this email moves exactly the selected message in the reviewed account', async () => {
  const writes: unknown[] = []
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/profile')) return { emailAddress: mailboxOf(init) }
      if (init?.method === 'POST') {
        writes.push([mailboxOf(init), url.pathname, init.body])
        return message('a2', 'TRASH')
      }
      return { messages: [message('a1', 'DRAFT'), message('a2', 'INBOX')] }
    },
    async (context) => {
      await addGmailAccount(context, other)
      const permissions = new GmailTrashPermissions(context.config.DIR_STATE)
      await permissions.set(other, true)
      const input = { ...one, account: other }
      const preview = (await approvalCard('google_email_trash', input, Trash.formatApproval, context)).join('\n')
      const prepared = await prepareGmailTrash(context.secrets, permissions, input)
      await permissions.set(other, false)
      const blocked = await prepared.move().then(
        () => false,
        () => true,
      )
      const run = () => new Trash().run(commandArgs(context, input))
      const revoked = await run()
      assert({
        given: 'a pending approval for one message and permission revoked after the preview',
        should: 'name the mailbox and selected message, leave the draft alone and check again at dispatch',
        actual: [
          preview.includes(other),
          preview.includes('Atlas a2'),
          preview.includes('Other messages in this conversation will stay where they are.'),
          blocked,
          revoked.failed,
          writes,
        ],
        expected: [true, true, true, true, true, []],
      })
      await permissions.set(other, true)
      const result = await run()
      assert({
        given: 'the selected mailbox has Trash enabled and sending off',
        should: 'POST only to messages.trash with an empty request body',
        actual: [result.ok, result.data?.account, result.data?.messageId, writes],
        expected: [true, other, 'a2', [[other, '/gmail/v1/users/me/messages/a2/trash', undefined]]],
      })
    },
  )
})

test('whole conversation is explicit and a draft or missing message never broadens the selection', async () => {
  const writes: string[] = []
  let messages = [message('a1', 'INBOX'), message('a2', 'DRAFT')]
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/profile')) return { emailAddress: account }
      if (init?.method === 'POST') {
        writes.push(url.pathname)
        messages = [message('a1', 'TRASH'), message('a2', 'TRASH')]
        return { id: 'ff', messages }
      }
      return { messages }
    },
    async (context) => {
      await new GmailTrashPermissions(context.config.DIR_STATE).set(account, true)
      const run = (args: typeof one | typeof conversation) => new Trash().run(commandArgs(context, args))
      assert({
        given: 'neither or both selectors, an unrelated message, a draft and a thread containing a draft',
        should: 'leave every message alone',
        actual: [
          (await run({ ...conversation, wholeThread: false })).failed,
          (await run({ ...one, wholeThread: true })).failed,
          (await run({ ...one, message: 'a3' })).failed,
          (await run(one)).message?.includes('draft'),
          (await run(conversation)).message?.includes('draft'),
          writes,
        ],
        expected: [true, true, true, true, true, []],
      })
      messages = [message('a1', 'INBOX'), message('a2', 'SENT')]
      const preview = await approvalCard('google_email_trash', conversation, Trash.formatApproval, context)
      const first = await run(conversation)
      const repeat = await run(conversation)
      assert({
        given: 'an explicit whole conversation and a subsequent request after it reached Trash',
        should: 'preview the full scope, use threads.trash once, and identify the second request as a no-op',
        actual: [preview[0], first.ok, repeat.data?.alreadyInTrash, writes],
        expected: ['Move the entire conversation to Gmail Trash?', true, true, ['/gmail/v1/users/me/threads/ff/trash']],
      })
    },
  )
})

test('Gmail Trash never switches accounts, retries an uncertain move or reports it as successful', async () => {
  const writes: string[] = []
  let profile = other
  let missing = true
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/profile')) return { emailAddress: profile }
      if (init?.method === 'POST') {
        writes.push(mailboxOf(init))
        return new Response('{}', { status: 503 })
      }
      if (missing && mailboxOf(init) === account) return new Response('{}', { status: 404 })
      return { messages: [message('a2', 'INBOX')] }
    },
    async (context) => {
      await addGmailAccount(context, other)
      const permissions = new GmailTrashPermissions(context.config.DIR_STATE)
      await permissions.set(account, true)
      await permissions.set(other, true)
      const run = () => new Trash().run(commandArgs(context, one))
      const mismatch = await run()
      profile = account
      const absent = await run()
      missing = false
      const uncertain = await run()
      assert({
        given: 'a wrong account token, a missing thread, then a server error on the move',
        should: 'fail closed, only try the intended mailbox and ask the owner to check Trash',
        actual: [
          mismatch.failed,
          absent.failed,
          uncertain.failed,
          uncertain.message?.includes('Check Gmail Trash'),
          writes,
        ],
        expected: [true, true, true, true, [account]],
      })
    },
  )
})
