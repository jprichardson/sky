export type NeedsResponseMedium = 'Slack' | 'Email' | 'Beeper'

export type NeedsResponseKind = 'dm' | 'group' | 'mention' | 'thread' | 'inbox'

export type ResponseUrgency = 'low' | 'normal' | 'high'

export type NeedsResponseTarget =
  // Null requests a live link for the message named by the saved link.
  | { medium: 'Slack'; link: string; permalink?: string | null }
  | { medium: 'Email'; account: string; thread: string; link: string }
  | { medium: 'Beeper'; account: string; chat: string; network: string }

/** A source message for the card. Its links and identifiers stay local. */
export interface UnansweredMessage {
  version: string
  receivedAt: string
  receivedLocal: string
  senderName: string
  senderEmail?: string
  senderPhone?: string
  body: string
  summary: string
  target: NeedsResponseTarget | null
  savedPath?: string
}

/** A sent message in a conversation with several pending requests. */
export interface OwnerReply {
  afterVersion: string
  repliedAt: string
  body: string
}

/** Unscreened inbound conversation waiting on a reply from the owner. */
export interface NeedsResponseCandidate {
  /** Stable conversation key across scans (e.g. `Slack:...`, `Email:...`, `Beeper:...`). */
  id: string
  /** Fingerprint of the latest inbound message; changes whenever a new reply arrives. */
  version: string
  /** User-facing source label (`Slack`, `Gmail`, `iMessage`, `WhatsApp`, ...). */
  source: string
  medium: NeedsResponseMedium
  kind: NeedsResponseKind
  /** Raw sender display name as reported by the source. */
  senderName: string
  /** Optional sender email address for PeopleStore handle resolution. */
  senderEmail?: string
  /** Optional sender phone number/handle for PeopleStore handle resolution. */
  senderPhone?: string
  /** Optional channel/subject label for extra context (e.g. `#atlas` or email subject). */
  contextLabel?: string
  /** Short single-line summary shown in the Today section. */
  summary: string
  /** UTC ISO instant string of when the unanswered inbound message arrived. */
  receivedAt: string
  /** Wall-clock local timestamp (`YYYY-MM-DD HH:MM`) for display. */
  receivedLocal: string
  /** True when the owner already participated earlier in this thread (e.g. started it or replied). */
  ownerParticipated: boolean
  /** True when the capture links via `previous:` to an earlier saved conversation with this contact. */
  hasPriorHistory?: boolean
  /** True when a Beeper capture arrived with a resolved human name (past Beeper's holdUnknown gate). */
  resolvedBeeperName?: boolean
  /** Gmail may have a newer reply that answers only one of several requests. */
  latestMessageId?: string
  /** Context up to and including the owner's last reply. */
  transcript: string
  unanswered: UnansweredMessage[]
  /** When a reply may cover only part of the exchange, match it to the requests it answers. */
  replies?: OwnerReply[]
  /** Native app destination to open when clicked. */
  target: NeedsResponseTarget | null
  /** Saved notebook capture relative path, used as fallback when no native link exists. */
  savedPath?: string
}

/** A stretch of inbound messages the owner has already answered. */
export interface AnsweredExchange {
  /** Same conversation key as a candidate's `id`. */
  id: string
  /** UTC ISO instant of the last inbound message before the reply. */
  lastInboundAt: string
  /** UTC ISO instant of the owner's reply, read from the conversation itself. */
  repliedAt: string
  /** True when the message was addressed to the owner: a 1:1 chat, an email, or an @mention. */
  direct: boolean
}

/** A listed or missed request, including the local conversation context for its reply. */
export interface StoredNeedsResponseEntry {
  id: string
  /** The scanner's key when a conversation has more than one independently actionable row. */
  conversationId?: string
  version: string
  source: string
  medium: NeedsResponseMedium
  kind: NeedsResponseKind
  senderName: string
  senderEmail?: string
  senderPhone?: string
  contextLabel?: string
  summary: string
  receivedAt: string
  receivedLocal: string
  requestLocal?: string
  ownerParticipated: boolean
  hasPriorHistory?: boolean
  resolvedBeeperName?: boolean
  target: NeedsResponseTarget | null
  savedPath?: string
  /**
   * UTC ISO instant the wait began: when the message Sky first flagged arrived.
   * A follow-up from the sender moves `receivedAt` but not this. Absent in state written before the response score.
   */
  waitingSince?: string
  /** UTC ISO instant this wait first reached the list, so a message Sky found late is not held against the evening. */
  listedAt?: string
  screen?: NeedsResponseScreenVerdict
  /** Bounded, request-specific evidence. Only exposed on opening the reply. */
  context?: ReplyContext
}

export interface ReplyContext {
  prior: string
  messages: { from: string; time: string; body: string; requested?: boolean }[]
  messageId: string
  latestId: string
}

/** A request awaiting a reply, with current scores for the Today view. */
export interface NeedsResponseItem {
  id: string
  version: string
  source: string
  kind: NeedsResponseKind
  sender: string
  contextLabel?: string
  summary: string
  urgency?: ResponseUrgency
  receivedAt: string
  receivedLocal: string
  /** Time of the quoted request when a later follow-up determines the conversation time. */
  requestLocal?: string
  /** True when it came in today, so tonight's moon waits on it. Older messages never do. */
  today?: boolean
  waitingSince?: string
  /** Hours the sender has waited since the message Sky first flagged; a follow-up does not restart it. */
  ageHours: number
  /** What a reply earns right now: 100, 80, 60, 40, 20 or 0. */
  points: number
  /** Minutes until the next drop in points, or null once the message is worth nothing. */
  dropsInMinutes: number | null
  personScore: number
  /** True when the sender matched a card in Mac Contacts. */
  inMacContacts?: boolean
  /** Alias for the primary sort value, `points`, for existing API clients. */
  priority: number
  /** Direct external URL for Slack / Gmail, or null when opened via native Beeper action or saved capture. */
  href: string | null
  /** Present when clicking should trigger the service's Beeper Desktop focus action. */
  openInApp?: 'beeper'
  /** Notebook-relative path to the saved capture, if any. */
  savedPath?: string
}

export interface NeedsResponseScreenVerdict {
  needsResponse: number
  ownerAddressed: number
  urgency?: ResponseUrgency
  /** Which message contains the request. Its last follow-up determines the version. */
  requestVersion?: string
}

/** Each incoming message starts a request or continues an earlier one, by index in the bounded exchange. */
export interface RequestGrouping {
  parents: number[]
  /** Index of the first reply answering each message, or null if it remains open. */
  answers: (number | null)[]
}

/** No message bodies, provider URLs or reply text are needed to remember a grouping. */
export interface CachedGrouping {
  key: string
  versions: string[]
  ids: string[]
  answers: RequestGrouping['answers']
}

export interface NeedsResponseScreen {
  group?: (candidate: NeedsResponseCandidate, ownerName: string) => Promise<RequestGrouping | null>
  /**
   * Names the questions asked about a candidate. A saved verdict is reused only while this stays the same,
   * so changing the questions for one kind of conversation re-asks only that kind.
   */
  version: (candidate: NeedsResponseCandidate) => string
  assess: (input: {
    candidate: NeedsResponseCandidate
    ownerName: string
    today: string
    examples?: string[]
  }) => Promise<NeedsResponseScreenVerdict | null>
}

export interface CachedGmailThread {
  historyId: string
  status: 'active' | 'replied' | 'ignored' | 'unregistered'
  checkedAt: string
  cacheVersion?: number
  candidate?: NeedsResponseCandidate
}

export interface CachedScreenReceipt extends NeedsResponseScreenVerdict {
  checkedAt: string
}

export interface DismissedEntry {
  sent?: boolean
  how?: 'responded' | 'dismissed'
  /** Older Gmail versions were hashes of the message ID and thread history. */
  through?: string
  version: string
  dismissedAt: string
}

export interface ResponseCorrection {
  id: string
  version: string
  kind: NeedsResponseKind
  summary: string
  addedAt: string
}

export interface NeedsResponseStateFile {
  version: 1
  lastScanAt: string | null
  items: Record<string, StoredNeedsResponseEntry>
  skipped: Record<string, StoredNeedsResponseEntry>
  corrections: ResponseCorrection[]
  dismissed: Record<string, DismissedEntry>
  screens: Record<string, CachedScreenReceipt>
  groupings?: Record<string, CachedGrouping>
  gmailThreads: Record<string, CachedGmailThread>
}

export interface NeedsResponseScanReport {
  scannedAt: string
  capturesFound: number
  gmailThreadsChecked: number
  screened: number
  active: number
  errors: string[]
}
