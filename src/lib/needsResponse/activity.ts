import { hash } from '#lib/outbox/files.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { EarnedEntry } from './earned.ts'
import type { NeedsResponseItem, StoredNeedsResponseEntry } from './types.ts'

export interface ReplyReceipt {
  by: 'sky' | 'reviewed'
  draftId: string
  revision: number
  reason: string
  waitingFor?: string
}

export interface ReplyActivity {
  key: string
  sender: string
  source: string
  summary: string
  status: 'pending' | 'sky' | 'reviewed' | 'other'
  time: string
  itemId?: string
  waitingFor?: string
  reason?: string
  reply?: string
  original?: string
  beeperChat?: string
  url?: string
}

export interface ReplyStats {
  total: number
  sky: number
  reviewed: number
  other: number
  pending: number
  waiting: number
  delegating?: boolean
}

export type ReplyRecord = ReplyActivity & { receipt?: ReplyReceipt }

export function replyInfo(entry: StoredNeedsResponseEntry) {
  return { sender: entry.senderName, source: entry.source, summary: entry.summary }
}

// One counted wait can appear first as a tick, then in the provider's own history.
export function responseActivity(earned: readonly EarnedEntry[], items: NeedsResponseItem[], from: number) {
  const closed = earned.filter((e) => e.how !== 'expired' && Instant.from(e.waitingSince).epochMilliseconds > from)
  const answered = new Set(closed.map((e) => JSON.stringify([e.id, e.waitingSince])))
  const records: ReplyRecord[] = closed.map((e) => {
    const service = e.id.split(':')[0]
    const source =
      service === 'Email' ? 'Gmail' : service === 'Slack' || service === 'Beeper' ? service : 'Conversation'
    const receipt = e.receipt
    return {
      key: hash(JSON.stringify([e.id, e.waitingSince])),
      ...(e.info ?? {
        sender: source,
        source,
        summary: e.how === 'checked' ? 'Marked answered' : 'Reply seen in the conversation',
      }),
      status: receipt?.by ?? 'other',
      time: e.closedAt,
      receipt,
      reason: receipt?.reason,
      waitingFor: receipt?.waitingFor,
    }
  })
  for (const item of items) {
    if (!item.today || answered.has(JSON.stringify([item.id, item.waitingSince ?? item.receivedAt]))) continue
    records.push({
      key: hash(JSON.stringify([item.id, item.version])),
      sender: item.sender,
      source: item.source,
      summary: item.summary,
      status: 'pending',
      time: item.receivedAt,
      itemId: item.id,
    })
  }
  const stats: ReplyStats = { total: records.length, sky: 0, reviewed: 0, other: 0, pending: 0, waiting: 0 }
  for (const record of records) {
    stats[record.status]++
    if (record.waitingFor) stats.waiting++
  }
  return { stats, records }
}
