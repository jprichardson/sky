import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { PriorityGroup } from '#lib/nbfs/priorityOrder.ts'
import type { DayData } from './day.tsx'

/**
 * A ranking Sky already made answers in well under a second; a slower answer means it is asking the model again.
 * Only that earns the status line, so quick answers don't make the lists jump.
 */
const STATUS_AFTER_MS = 1000
const CHANGE_SETTLE_MS = 500

export interface DayPriorityInput {
  day: DayData | null
  group: PriorityGroup
  paused: boolean
  applyView: (view: DayData) => void
}

export interface DayPrioritySnapshot {
  loading: boolean
  failure: boolean
}

type FetchPriority = (
  ymd: string,
  group: PriorityGroup,
  retry: boolean,
  signal: AbortSignal,
) => Promise<{ view?: DayData }>

async function fetchDayPriority(
  ymd: string,
  group: PriorityGroup,
  retry: boolean,
  signal: AbortSignal,
): Promise<{ view?: DayData }> {
  const response = await fetch(`/day/${ymd}/${group === 'todos' ? 'todo' : 'reminder'}-priority`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ retry }),
    signal,
  })
  if (!response.ok) throw new Error('Priority suggestions are unavailable.')
  return (await response.json()) as { view?: DayData }
}

/** Contextual ranking controller: settles bursts, waits out Organize and hidden tabs, and gates loading status. */
export class DayPriorityState {
  private value: DayPrioritySnapshot = { loading: false, failure: false }
  private listeners = new Set<() => void>()
  private settled: string | null = null
  private retried = 0
  private retryCount = 0
  private lastRevisionScope: string | null = null
  private lastEffectScope: string | null = null
  private lastInput: DayPriorityInput | null = null
  private live: { paused: boolean; applyView: (view: DayData) => void } = {
    paused: false,
    applyView: () => {},
  }
  private controller: AbortController | null = null
  private debounce: ReturnType<typeof setTimeout> | undefined
  private statusTimer: ReturnType<typeof setTimeout> | undefined
  private reschedule: (() => void) | null = null

  constructor(
    private options: {
      request?: FetchPriority
      settleMs?: number
      statusAfterMs?: number
      isHidden?: () => boolean
    } = {},
  ) {}

  snapshot = (): DayPrioritySnapshot => this.value
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(patch: Partial<DayPrioritySnapshot>) {
    const nextLoading = patch.loading ?? this.value.loading
    const nextFailure = patch.failure ?? this.value.failure
    if (nextLoading === this.value.loading && nextFailure === this.value.failure) return
    this.value = { loading: nextLoading, failure: nextFailure }
    for (const listener of this.listeners) listener()
  }

  cancel = (): void => {
    this.controller?.abort()
    this.controller = null
    clearTimeout(this.debounce)
    this.debounce = undefined
    clearTimeout(this.statusTimer)
    this.statusTimer = undefined
    this.reschedule = null
    this.lastEffectScope = null
    this.set({ loading: false })
  }

  onVisibilityChange = (): void => {
    this.reschedule?.()
  }

  retry = (): void => {
    this.retryCount++
    if (this.lastInput) this.sync(this.lastInput)
  }

  sync(input: DayPriorityInput): void {
    this.lastInput = input
    this.live = { paused: input.paused, applyView: input.applyView }
    const { day, group, paused } = input
    const ymd = day?.day.ymd
    const enabled = Boolean(day?.day.dayRelativePath && !day.record.summarized && !day.saved)
    const priority = group === 'todos' ? day?.record.todoPriority : day?.record.reminderPriority
    const revision = priority?.inputRevision
    const rankedRevision = priority?.revision
    const hasItems =
      group === 'todos'
        ? [...(day?.record.todos ?? []), ...(day?.record.commitments ?? [])].filter((item) => !item.done).length > 1
        : (day?.record.reminders.filter((item) => !item.done).length ?? 0) > 1

    const revisionScope = JSON.stringify([ymd, group, revision])
    if (revisionScope !== this.lastRevisionScope) {
      // A deletion can return to older inputs after the saved ranking has moved on.
      this.settled = null
      this.lastRevisionScope = revisionScope
    }

    const effectScope = JSON.stringify([
      ymd,
      group,
      enabled,
      revision,
      rankedRevision,
      hasItems,
      paused,
      this.retryCount,
    ])
    if (effectScope === this.lastEffectScope) return
    this.cancel()
    this.lastEffectScope = effectScope

    if (!enabled || !ymd || !revision || !hasItems || paused) return
    const key = JSON.stringify([ymd, group, revision, this.retryCount])
    const force = this.retryCount > this.retried
    if (this.settled === key || (!force && rankedRevision === revision)) return

    const controller = new AbortController()
    this.controller = controller
    const request = this.options.request ?? fetchDayPriority
    const settleMs = this.options.settleMs ?? CHANGE_SETTLE_MS
    const statusAfterMs = this.options.statusAfterMs ?? STATUS_AFTER_MS
    const isHidden = this.options.isHidden ?? (() => document.visibilityState === 'hidden')
    const currentRetry = this.retryCount
    let running = false

    const refresh = async () => {
      if (running || this.settled === key || this.live.paused || isHidden()) return
      running = true
      this.statusTimer = setTimeout(() => {
        if (!controller.signal.aborted) this.set({ loading: true })
      }, statusAfterMs)
      try {
        const result = await request(ymd, group, force, controller.signal)
        if (!controller.signal.aborted && !this.live.paused && result.view) this.live.applyView(result.view)
        if (!controller.signal.aborted) this.set({ failure: !result.view })
      } catch {
        if (!controller.signal.aborted) this.set({ failure: true })
      } finally {
        clearTimeout(this.statusTimer)
        this.statusTimer = undefined
        running = false
        if (!controller.signal.aborted) {
          this.settled = key
          this.retried = currentRetry
          this.set({ loading: false })
        }
      }
    }

    const schedule = () => {
      clearTimeout(this.debounce)
      this.debounce = setTimeout(() => void refresh(), settleMs)
    }
    this.reschedule = schedule
    schedule()
  }
}

/** Contextual ranking never blocks the day or interrupts an active organize gesture. */
export function useDayPriority(
  day: DayData | null,
  group: PriorityGroup,
  paused: boolean,
  applyView: (view: DayData) => void,
) {
  const state = useMemo(() => new DayPriorityState(), [])
  const { loading, failure } = useSyncExternalStore(state.subscribe, state.snapshot)

  useEffect(() => {
    document.addEventListener('visibilitychange', state.onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', state.onVisibilityChange)
      state.cancel()
    }
  }, [state])

  useEffect(() => {
    state.sync({ day, group, paused, applyView })
  }, [state, day, group, paused, applyView])

  return { loading, failure, retry: state.retry }
}
