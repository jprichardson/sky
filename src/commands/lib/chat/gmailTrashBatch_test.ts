import { addGmailAccount, mailboxOf, withGmail } from '#commands/all/google/email/lib/testGmail.ts'
import { ApprovalBlocked } from '#commands/lib/AIChatTool.ts'
import { GmailTrashPermissions } from '#lib/messaging/permissions.ts'
import { assert, test } from '#test'
import { createGmailTrashBatchTool } from './gmailTrashBatch.ts'

const account = 'jane@example.com'
const other = 'alex@example.com'
const target = (message: string, mailbox = account) => ({ account: mailbox, thread: 'ff', message })
const mail = (id: string, label = 'INBOX') => ({
  id,
  threadId: 'ff',
  labelIds: [label],
  internalDate: '1735689600000',
  payload: {
    headers: [
      { name: 'Subject', value: `Atlas offer\n${id}` },
      { name: 'From', value: 'offers@example.com' },
    ],
  },
})
const call = { toolCallId: 'test', messages: [], context: {} }
const refused = (request: Promise<unknown>) =>
  request.then(
    () => false,
    (error) => error instanceof ApprovalBlocked,
  )

test('one Gmail review covers 20 messages and moves only the approved IDs once', async () => {
  const messages = Array.from({ length: 20 }, (_, index) => target(`a${index}`))
  const input = { messages: [...messages, messages[1]!] }
  const writes: string[] = []
  let profiles = 0
  let reads = 0
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/profile')) {
        profiles++
        return { emailAddress: account }
      }
      if (init?.method === 'POST') {
        writes.push(url.pathname)
        return mail(url.pathname.split('/').at(-2)!, 'TRASH')
      }
      reads++
      return {
        messages: [
          ...messages.map(({ message }) => mail(message)),
          mail('draft', 'DRAFT'),
          ...(reads > 1 ? [mail('new-reply')] : []),
        ],
      }
    },
    async (context) => {
      const batch = createGmailTrashBatchTool(context)
      const execute = (args = input) => batch.tool.execute!(args, call)
      const off = await refused(batch.prepare(input))
      await new GmailTrashPermissions(context.config.DIR_STATE).set(account, true)
      const unsafe = await refused(batch.prepare({ messages: [{ ...target('a1'), wholeThread: true }] }))
      const conflicting = await refused(batch.prepare({ messages: [target('a1'), { ...target('a1'), thread: 'ee' }] }))
      const review = await batch.prepare(input)
      await execute()
      assert({
        given: 'a disabled account, invalid inputs and a review with a repeated message',
        should: 'refuse unsafe selections, read the mailbox and thread once and do nothing before approval',
        actual: [
          off,
          unsafe,
          conflicting,
          profiles,
          reads,
          review.rows.length,
          review.rows[0]?.subject,
          review.rows[0]?.from,
          writes,
        ],
        expected: [true, true, true, 1, 1, 20, 'Atlas offer a0', 'offers@example.com', []],
      })
      const invalid = await Promise.all(
        [undefined, [], [-1], [20], [1, 1], [1.5]].map((indices) => refused(review.approve(indices))),
      )
      await review.approve([1, 14])
      await execute({ messages: [target('a2')] })
      const receipt = await execute()
      const replay = await execute()
      assert({
        given: 'two checked items, a changed call, a new reply and a repeated confirmation',
        should: 'recheck only the chosen messages and consume the exact grant once',
        actual: [
          invalid,
          profiles,
          reads,
          writes.sort(),
          receipt && 'moved' in receipt && receipt.moved,
          receipt && 'results' in receipt && receipt.results?.[0]?.status,
          replay && 'success' in replay && replay.success,
          await refused(review.approve([0])),
        ],
        expected: [
          Array(6).fill(true),
          2,
          2,
          ['/gmail/v1/users/me/messages/a1/trash', '/gmail/v1/users/me/messages/a14/trash'],
          2,
          'kept',
          false,
          true,
        ],
      })
    },
  )
})

test('Gmail batch isolates unavailable mail, revoked permissions and uncertain outcomes', async () => {
  const writes: string[] = []
  const blocked = 'disabled@example.com'
  const input = {
    messages: [
      target('a'),
      target('b'),
      target('c'),
      target('d'),
      target('e'),
      target('a', other),
      target('a', blocked),
    ],
  }
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/profile')) return { emailAddress: mailboxOf(init) }
      if (init?.method === 'POST') {
        const id = url.pathname.split('/').at(-2)!
        writes.push(`${mailboxOf(init)}/${id}`)
        if (id === 'b') return new Response('{}', { status: 503 })
        if (id === 'c') return new Response('{}', { status: 403 })
        return mail(id, 'TRASH')
      }
      return { messages: [mail('a'), mail('b'), mail('c'), mail('d', 'DRAFT'), mail('e', 'TRASH')] }
    },
    async (context) => {
      await addGmailAccount(context, other)
      await addGmailAccount(context, blocked)
      const permissions = new GmailTrashPermissions(context.config.DIR_STATE)
      await permissions.set(account, true)
      await permissions.set(other, true)
      const batch = createGmailTrashBatchTool(context)
      const review = await batch.prepare(input)
      await permissions.set(blocked, true)
      await permissions.set(other, false)
      const skipped = await refused(review.approve([0, 3, 4, 6]))
      await review.approve(review.available)
      const receipt = await batch.tool.execute!(input, call)
      assert({
        given: 'a draft, an already trashed message, two account switches changing and partial Gmail failures',
        should: 'skip unavailable rows, honor revocation, keep successes and never replay an uncertain request',
        actual: [
          review.available,
          skipped,
          writes.sort(),
          receipt && 'results' in receipt && receipt.results?.map((r) => r.status),
        ],
        expected: [
          [0, 1, 2, 5],
          true,
          [account + '/a', account + '/b', account + '/c'],
          ['moved', 'uncertain', 'failed', 'skipped', 'skipped', 'failed', 'skipped'],
        ],
      })
    },
  )
})
