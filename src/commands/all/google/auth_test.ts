import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { GmailTrashPermissions, SendPermissions } from '#lib/messaging/permissions.ts'
import { assert, test } from '#test'
import GoogleAuth from './auth.ts'
import { commandArgs, withGmail } from './email/lib/testGmail.ts'

test('removing a Google connection through the CLI clears its send and Trash permissions', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-google-remove-'))
  try {
    await withGmail(
      () => {
        throw new Error('Unexpected network access')
      },
      async (context) => {
        const scoped = context.fork({ config: { ...context.config, DIR_STATE: root } })
        const permissions = new SendPermissions(root)
        const trash = new GmailTrashPermissions(root)
        const gmail = { provider: 'gmail', email: 'jane@example.com' } as const
        await permissions.set(gmail, true)
        await trash.set(gmail.email, true)
        const result = await new GoogleAuth().run(
          commandArgs(scoped, { list: false, remove: gmail.email, setup: false, manual: false, print: false }),
        )
        assert({
          given: 'a Gmail account with sending and Trash enabled',
          should: 'remove it without carrying permission into a future connection',
          actual: [result.failed, await permissions.enabled(gmail), await trash.enabled(gmail.email)],
          expected: [false, false, false],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
