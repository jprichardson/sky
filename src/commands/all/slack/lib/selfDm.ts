import { SendError } from '#lib/messaging/permissions.ts'

type Conversation = { id?: string; user?: string; is_im?: boolean; is_mpim?: boolean; is_archived?: boolean }

/** Slack can return just a conversation ID from conversations.open. Verify the other end before posting. */
export async function verifySelfDm(senderId: string, opened: unknown, lookup: (id: string) => Promise<unknown>) {
  const dm = opened as Conversation | undefined
  const id = dm?.id
  const refused = new SendError('Slack could not verify your self DM. Check your Slack connection. Nothing was sent.')
  if (!dm || typeof id !== 'string' || !/^D[A-Z0-9]{6,}$/.test(id)) throw refused
  const channel = dm.user === undefined ? ((await lookup(id)) as Conversation | undefined) : dm
  if (
    channel?.id !== id ||
    channel.user !== senderId ||
    channel.is_im === false ||
    channel.is_mpim ||
    channel.is_archived
  )
    throw refused
  return id
}
