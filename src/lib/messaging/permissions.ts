import { createHash } from 'node:crypto'
import * as path from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'

export type Sender =
  | { provider: 'gmail'; email: string }
  | { provider: 'slack'; workspace: string; userId: string }
  | { provider: 'beeper'; accountID: string; userId?: string }

export class SendError extends Error {
  constructor(
    message: string,
    readonly uncertain = false,
  ) {
    super(message)
  }
}

/** Separate files keep independent switches from overwriting one another during concurrent saves. */
class AccountPermission<T> {
  constructor(
    private readonly directory: string,
    private readonly key: (account: T) => string[],
  ) {}

  private file(account: T) {
    const id = createHash('sha256')
      .update(JSON.stringify(this.key(account)))
      .digest('hex')
    return path.join(this.directory, `${id}.json`)
  }

  async enabled(account: T): Promise<boolean> {
    try {
      return (await readJson<{ enabled: boolean }>(this.file(account)))?.enabled === true
    } catch {
      return false
    }
  }

  async set(account: T, enabled: boolean): Promise<void> {
    await writeJson(this.file(account), { enabled })
  }
}

export class GmailTrashPermissions extends AccountPermission<string> {
  constructor(stateDir: string) {
    super(path.join(stateDir, 'gmail-trash'), (email) => ['gmail', email.toLowerCase()])
  }
}

/** Machine-local permission, separate from OAuth scopes, draft access and individual approvals. */
export class SendPermissions extends AccountPermission<Sender> {
  constructor(stateDir: string) {
    super(path.join(stateDir, 'sending'), (sender) =>
      sender.provider === 'gmail'
        ? ['gmail', sender.email.toLowerCase()]
        : sender.provider === 'beeper'
          ? // A bridge can reuse its account ID after a different user signs in.
            ['beeper', sender.accountID, sender.userId ?? '']
          : ['slack', new URL(sender.workspace).origin, sender.userId],
    )
  }

  async require(sender: Sender): Promise<void> {
    if (await this.enabled(sender)) return
    if (sender.provider === 'beeper')
      throw new SendError(
        'Sending is off for this account. Nothing was sent. Turn on sending in Settings → Connections → Beeper.',
      )
    const gmail = sender.provider === 'gmail'
    const who = gmail ? sender.email : new URL(sender.workspace).hostname
    const page = gmail ? 'Google' : 'Slack'
    const what = gmail ? 'Sending' : 'Sending to others'
    throw new SendError(
      `${what} is off for ${who}. Nothing was sent. Turn on sending in Settings → Connections → ${page}.`,
    )
  }
}
