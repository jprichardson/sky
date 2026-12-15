import { useEffect, useMemo, useSyncExternalStore } from 'react'

export type CategoryStatus = 'idle' | 'pending' | 'unavailable'

export interface ItemCategoryInput {
  text: string
  opened: boolean
  busy: boolean
  ymd: string
}

export interface ItemCategorySnapshot {
  category: string
  status: CategoryStatus
}

type SuggestCategory = (ymd: string, text: string, signal: AbortSignal) => Promise<string | null>

async function fetchCategory(ymd: string, text: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(`/day/${ymd}/item/category`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  })
  const data = response.ok ? ((await response.json()) as { category?: unknown }) : null
  return data?.category === 'Personal' || data?.category === 'Professional' ? data.category : null
}

/** Debounced draft-category controller: suggests until the person chooses a category themselves. */
export class ItemCategoryState {
  private value: ItemCategorySnapshot = { category: 'Professional', status: 'idle' }
  private listeners = new Set<() => void>()
  private manual = false
  private request: AbortController | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private current: ItemCategoryInput | null = null

  constructor(
    private suggest: SuggestCategory = fetchCategory,
    private debounceMs = 600,
  ) {}

  snapshot = (): ItemCategorySnapshot => this.value
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(patch: Partial<ItemCategorySnapshot>) {
    const nextCategory = patch.category ?? this.value.category
    const nextStatus = patch.status ?? this.value.status
    if (nextCategory === this.value.category && nextStatus === this.value.status) return
    this.value = { category: nextCategory, status: nextStatus }
    for (const listener of this.listeners) listener()
  }

  cancel = (): void => {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.request?.abort()
    this.request = null
  }

  update(input: ItemCategoryInput): void {
    const previous = this.current
    const scopeChanged = previous !== null && (previous.opened !== input.opened || previous.ymd !== input.ymd)
    this.current = input
    this.cancel()
    if (scopeChanged) {
      this.manual = false
      this.set({ category: 'Professional', status: 'idle' })
    } else {
      this.set({ status: 'idle' })
    }
    const trimmed = input.text.trim()
    if (!input.opened || input.busy || !trimmed || this.manual) return
    const controller = new AbortController()
    this.request = controller
    const active = () =>
      !controller.signal.aborted &&
      !this.manual &&
      this.current?.opened === true &&
      !this.current.busy &&
      this.current.text === input.text &&
      this.current.ymd === input.ymd
    this.timer = setTimeout(() => {
      this.timer = null
      void (async () => {
        if (!active()) return
        this.set({ status: 'pending' })
        try {
          const category = await this.suggest(input.ymd, trimmed, controller.signal)
          if (!active()) return
          if (category === 'Personal' || category === 'Professional') {
            this.set({ category, status: 'idle' })
          } else this.set({ status: 'unavailable' })
        } catch {
          if (active()) this.set({ status: 'unavailable' })
        }
      })()
    }, this.debounceMs)
  }

  chooseCategory = (category: string): void => {
    this.manual = true
    this.cancel()
    this.set({ category, status: 'idle' })
  }
}

/** Each new draft gets suggestions until the person chooses a category themselves. */
export function useItemCategory({ text, opened, busy, ymd }: ItemCategoryInput) {
  const state = useMemo(() => new ItemCategoryState(), [])
  const { category, status } = useSyncExternalStore(state.subscribe, state.snapshot)

  useEffect(() => {
    state.update({ text, opened, busy, ymd })
    return () => state.cancel()
  }, [state, text, opened, busy, ymd])

  return { category, status, chooseCategory: state.chooseCategory }
}
