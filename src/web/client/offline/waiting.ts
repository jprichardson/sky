/**
 * Changes made while the Mac is out of reach, kept on this device until it answers.
 *
 * The Mac stays the only writer of the notebook. A tick or a new to-do made with no connection is
 * kept here as what the person did, shown on the day at once (day/waitingDay.ts), and sent through
 * the day's own routes once the Mac answers (replay.ts). The list is one file in the browser's
 * private file system for this site, so it is still there when the app is opened again.
 */

import type { DayPlanInput } from '../../../service/handler/day/planningTypes.ts'
import { API_VERSION, QUEUE_VERSION, SUPPORTED_QUEUES, SYNC_TAG, clientBuild } from '../../protocol.ts'

/** A row as the Mac addresses it, with its words for a message about it. */
export interface WaitingRow {
  list: string
  raw: string
  occurrence?: number
  revision?: string
  text: string
}

/** Why the Mac refused a change. A refused change is no longer shown as made. */
export interface WaitingProblem {
  why: 'changed' | 'summarized' | 'refused'
  /** The Mac's own words, when it gave any */
  message?: string
}

interface Kept {
  version?: number
  api?: number
  build?: string
  id: string
  /** The day the change was made on; it is sent to that day */
  ymd: string
  problem?: WaitingProblem
}

export type WaitingChange =
  /** A box ticked, or unticked */
  | (Kept & { op: 'tick'; row: WaitingRow; done: boolean })
  /** A reminder ticked, which clears it from the day */
  | (Kept & { op: 'clear'; row: WaitingRow })
  /** A new row, its id the request id the Mac knows a repeat by; `done` when it was ticked before it could be sent */
  | (Kept & { op: 'add'; input: DayPlanInput; done?: boolean })

/** Where the list is kept. A test keeps it in memory. */
export interface WaitingFile {
  /** The saved text; null when nothing was ever saved */
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

export interface Waiting {
  subscribe(listener: () => void): () => void
  /** The list as last read or changed here; the same array until it changes */
  snapshot(): readonly WaitingChange[]
  /** Read the saved list afresh: at start, and when another tab says it changed */
  load(): Promise<void>
  issue(): string | null
  saved(): Promise<string | null>
  /** Add a change at the end of the list */
  put(change: WaitingChange): Promise<void>
  /** Change one that is still waiting, where it stands. One already sent or taken back stays gone. */
  amend(id: string, edit: (change: WaitingChange) => WaitingChange): Promise<void>
  drop(id: string): Promise<void>
  /**
   * For a change the Mac has just answered: it leaves the list, or becomes `next`, a change that
   * follows from it. The page sees this at once, in the same moment as the Mac's answer, and the
   * device's copy follows. Everything else is written first, so what the page shows as kept is kept.
   */
  settle(id: string, next?: WaitingChange, sent?: WaitingChange): Promise<void>
}

const damaged =
  'This device’s saved changes could not be read. Keep a copy for review before making more offline edits.'
const incompatible =
  'Some saved changes need another version of Sky. They are still on this device and have not been sent.'

/** The original unversioned queue is v1. Keep unsupported entries intact and out of all write paths. */
export function supported(item: unknown): item is WaitingChange {
  if (!item || typeof item !== 'object') return false
  const change = item as WaitingChange
  if (
    !SUPPORTED_QUEUES.includes(change.version === undefined ? 1 : change.version) ||
    (change.api !== undefined && change.api !== API_VERSION) ||
    (change.build !== undefined && typeof change.build !== 'string') ||
    (change.problem !== undefined &&
      (!change.problem ||
        !['changed', 'summarized', 'refused'].includes(change.problem.why) ||
        (change.problem.message !== undefined && typeof change.problem.message !== 'string'))) ||
    typeof change.id !== 'string' ||
    !change.id ||
    typeof change.ymd !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(change.ymd)
  )
    return false
  if (change.op === 'add') {
    const input = change.input
    return (
      !!input &&
      ['todos', 'commitments', 'reminders', 'complete'].includes(input.kind) &&
      typeof input.text === 'string' &&
      typeof input.category === 'string' &&
      (input.time === undefined || typeof input.time === 'string') &&
      (input.length === undefined || typeof input.length === 'string') &&
      (change.done === undefined || typeof change.done === 'boolean')
    )
  }
  return (
    (change.op === 'clear' || (change.op === 'tick' && typeof change.done === 'boolean')) &&
    !!change.row &&
    (change.row.occurrence === undefined ||
      (Number.isSafeInteger(change.row.occurrence) && change.row.occurrence >= 0)) &&
    (change.row.revision === undefined || typeof change.row.revision === 'string') &&
    typeof change.row.text === 'string' &&
    typeof change.row.list === 'string' &&
    typeof change.row.raw === 'string'
  )
}

function parse(text: string | null): unknown[] {
  if (text === null) return []
  const values: unknown = JSON.parse(text)
  if (!Array.isArray(values)) throw new Error(damaged)
  return values
}

export function createWaiting(
  file: WaitingFile,
  options: {
    lock?: <T>(work: () => Promise<T>) => Promise<T>
    announce?: () => void
    stamp?: boolean
  } = {},
): Waiting {
  let list: readonly WaitingChange[] = []
  let issue: string | null = null
  const listeners = new Set<() => void>()
  const lock = options.lock ?? (<T>(work: () => Promise<T>) => work())
  const show = (next: readonly WaitingChange[], problem = issue): void => {
    if (issue === problem && JSON.stringify(list) === JSON.stringify(next)) return
    issue = problem
    list = next
    for (const listener of listeners) listener()
  }
  const display = (all: unknown[]) => {
    const valid = all.filter(supported)
    show(valid, valid.length === all.length ? null : incompatible)
  }
  const read = async () => {
    try {
      return parse(await file.read())
    } catch {
      show([], damaged)
      throw new Error(damaged)
    }
  }
  const load = () =>
    lock(async () => {
      const all = await read().catch(() => null)
      if (all) display(all)
    })
  const change = (edit: (all: unknown[]) => unknown[]) =>
    lock(async () => {
      const all = await read()
      const next = edit(all)
      try {
        await file.write(JSON.stringify(next))
      } catch (error) {
        display(all)
        throw error
      }
      display(next)
      options.announce?.()
    })
  const stamp = (item: WaitingChange) =>
    options.stamp && item.version === undefined
      ? { ...item, version: QUEUE_VERSION, api: API_VERSION, build: clientBuild() }
      : item
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => list,
    issue: () => issue,
    saved: () => file.read(),
    load,
    put: (kept) => change((all) => [...all.filter((other) => !supported(other) || other.id !== kept.id), stamp(kept)]),
    amend: (id, edit) =>
      change((all) =>
        all.map((other) => {
          if (!supported(other) || other.id !== id) return other
          const next = edit(other)
          return next.id === id ? next : stamp(next)
        }),
      ),
    drop: (id) => change((all) => all.filter((other) => !supported(other) || other.id !== id)),
    settle: (id, next, sent) => {
      const matches = (other: unknown) =>
        supported(other) && other.id === id && (!sent || JSON.stringify(other) === JSON.stringify(sent))
      const replacement = next ? [stamp(next)] : []
      show(list.flatMap((other) => (matches(other) ? replacement : [other])))
      return change((all) => all.flatMap((other) => (matches(other) ? replacement : [other])))
    },
  }
}

const FOLDER = 'changes'
const FILE = 'waiting.json'
const NAME = 'sky-waiting-changes'

/**
 * Whether this browser can keep the list: writing a file from a page needs Safari 26 or later on an
 * iPhone. Without it the day stays read-only while the Mac is out of reach.
 */
export function canKeepChanges(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    'createWritable' in FileSystemFileHandle.prototype
  )
}

const handle = async (create: boolean): Promise<FileSystemFileHandle> => {
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create })
  return folder.getFileHandle(FILE, { create })
}

let channel: BroadcastChannel | null = null

/** The list on this device: `changes/waiting.json` in the browser's private file system for this site. */
export const waiting = createWaiting(
  {
    read: async () => {
      try {
        return await (await (await handle(false)).getFile()).text()
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotFoundError') return null
        throw error
      }
    },
    write: async (text) => {
      const writable = await (await handle(true)).createWritable()
      await writable.write(text)
      await writable.close()
    },
  },
  {
    lock: (work) =>
      typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(NAME, work) : work(),
    stamp: true,
    announce: () => {
      channel?.postMessage('changed')
      if (
        typeof window !== 'undefined' &&
        navigator.serviceWorker &&
        waiting.snapshot().some((item) => !item.problem)
      ) {
        void navigator.serviceWorker
          .getRegistration()
          .then((registration) => {
            const sync = (registration as { sync?: { register(tag: string): Promise<void> } } | undefined)?.sync
            return sync?.register(SYNC_TAG)
          })
          .catch(() => {})
      }
    },
  },
)

let started = false

/** Reads the saved list and follows this site's other tabs. A page calls it once, when it starts. */
export function startWaiting(): void {
  if (started || !canKeepChanges()) return
  started = true
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(NAME)
    channel.onmessage = () => void waiting.load().catch(() => {})
  }
  void waiting.load().catch(() => {})
}
