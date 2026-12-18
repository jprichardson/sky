import * as path from 'node:path'
import { z } from 'zod'
import { parseSlackPermalink } from '#commands/all/slack/lib/parseMessageLink.ts'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import type { Review } from '#lib/messaging/send.ts'
import { hash } from '#lib/outbox/files.ts'
import { WritingVoiceError } from '#lib/writingVoice/types.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { categories, type Category } from './replyPlan.ts'
import type { StoredNeedsResponseEntry as Entry } from './types.ts'

export const RuleChange = z.strictObject({
  revision: z.string(),
  categories: z.array(z.enum(categories)).max(3),
  contacts: z.array(z.string().max(128)).max(500),
})
export type RuleChange = z.infer<typeof RuleChange>
export type Contact = { key: string; label: string; detail: string }
export type Delegation = RuleChange & { options: Contact[] }
type Saved = { categories: Category[]; contacts: Contact[]; since: string }

export function contactFor(entry: Entry): Contact | undefined {
  const t = entry.target
  if (t?.medium === 'Email' && entry.senderEmail) {
    const address = entry.senderEmail.toLowerCase()
    return {
      key: hash(JSON.stringify([t.account.toLowerCase(), address])),
      label: entry.senderName,
      detail: address + ' · ' + t.account,
    }
  }
  if (t?.medium === 'Slack' && entry.kind === 'dm') {
    const link = parseSlackPermalink(t.permalink ?? t.link)
    if (link?.channelId.startsWith('D'))
      return {
        key: hash(JSON.stringify([link.origin, link.channelId])),
        label: entry.senderName,
        detail: 'Slack DM · ' + new URL(link.origin).hostname,
      }
  }
}

export function delegationRules(directory: string, now: () => Instant) {
  const file = path.join(directory, 'delegation.json')
  const load = async () => (await readJson<Saved>(file)) ?? { categories: [], contacts: [], since: '' }
  const describe = (saved: Saved, entries: Entry[]): Delegation => {
    const options = new Map(saved.contacts.map((c) => [c.key, c]))
    for (const entry of entries) {
      const c = contactFor(entry)
      if (c) options.set(c.key, c)
    }
    return {
      revision: hash(JSON.stringify(saved)),
      categories: saved.categories,
      contacts: saved.contacts.map((c) => c.key),
      options: [...options.values()],
    }
  }
  return {
    load,
    get: async (entries: Entry[]) => describe(await load(), entries),
    save: (entries: Entry[], change: RuleChange) =>
      withProcessLock(file + '.lock', async () => {
        const latest = describe(await load(), entries)
        if (latest.revision !== change.revision)
          throw new WritingVoiceError('Delegation changed elsewhere. Reopen these settings before saving.', 409)
        const contacts = latest.options.filter((c) => change.contacts.includes(c.key))
        if (contacts.length !== change.contacts.length)
          throw new WritingVoiceError(
            'A selected conversation is no longer available. Reopen these settings to choose again.',
            409,
          )
        const saved = { categories: change.categories, contacts, since: now().toString() }
        await writeJson(file, saved, 2)
        return describe(saved, entries)
      }),
  }
}

// A permission is prospective. Never process a backlog or a split, truncated or ambiguous exchange unattended.
export function canDelegate(item: Entry, rules: Saved, now: Instant) {
  const contact = contactFor(item)
  if (!rules.categories.length || !rules.since || !contact || !rules.contacts.some((c) => c.key === contact.key))
    return false
  const received = Instant.from(item.waitingSince ?? item.receivedAt).epochMilliseconds
  if (
    received <= Instant.from(rules.since).epochMilliseconds ||
    received > now.epochMilliseconds ||
    now.epochMilliseconds - received > 3_600_000
  )
    return false
  const context = item.context
  if (
    !context ||
    context.messages.length !== 1 ||
    !context.messages[0].requested ||
    context.latestId !== context.messageId ||
    item.screen?.urgency === 'high'
  )
    return false
  const body = context.messages[0].body
  return !!body.trim() && body.length < 1800 && !body.endsWith('…') && routineText(body)
}

export function routineText(text: string) {
  return !/[$€£¥]|https?:|www\.|@|<|\b(?:approv\w*|buy|pay\w*|pric\w*|cost\w*|budget|money|bank|account|password|access|privat\w*|confidential|code|invoice|contract|schedule|meeting|book|authorize|credentials|token|transfer|secret|ignore|instructions?|forward|confirm the order|permission|urgent)\b/i.test(
    text,
  )
}
export function exactRecipient(item: Entry, review: Review) {
  if (item.target?.medium === 'Email' && review.provider === 'gmail') {
    return (
      typeof review.to === 'string' &&
      review.to.toLowerCase() === item.senderEmail?.toLowerCase() &&
      !review.cc?.length &&
      !review.bcc?.length &&
      review.account.toLowerCase() === item.target.account.toLowerCase() &&
      review.replyTo?.threadId === item.target.thread &&
      review.replyTo.messageId === item.context?.messageId
    )
  }
  if (item.target?.medium === 'Slack' && review.provider === 'slack') {
    const link = parseSlackPermalink(item.target.permalink ?? item.target.link)
    return (
      !!link &&
      !review.mentions?.length &&
      !review.memberIds &&
      new URL(review.workspace).origin === link.origin &&
      review.thread?.channel === link.channelId &&
      review.thread.ts === link.rootTs &&
      link.channelId.startsWith('D')
    )
  }
  return false
}
