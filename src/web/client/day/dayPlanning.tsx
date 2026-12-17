import './dayPlanning.css'
import { ActionIcon, Button, Checkbox, Drawer, Loader, Modal, Select, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ClockSnapshot } from '../../../service/handler/clock/mod.ts'
import {
  normalizeDayTime,
  normalizeEntryLength,
  type DayAddKind,
  type DayPlanInput,
  type DayPlanResult,
  type NextDayItem,
  type NextDeleteResult,
  type NextDestination,
} from '../../../service/handler/day/planningTypes.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import type { DayData } from './day.tsx'
import { LinkedText } from './dayItemText.tsx'
import { DictationInput } from './DictationInput.tsx'
import { EntryMicrophone } from './EntryMicrophone.tsx'
import { revealOpacity, useSwipeToDelete } from './swipe.ts'
import { ENTRY_TEXT_LIMIT, useEntryDictation } from './useEntryDictation.ts'
import { useItemCategory } from './useItemCategory.ts'
import type { AwayActions, TakeBack } from './waitingDay.ts'

function DeleteCross() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

const LABELS: Record<DayAddKind, string> = {
  todos: 'to-do',
  commitments: 'to-do',
  reminders: 'reminder',
  complete: 'entry',
}

function PlanComposer({
  ymd,
  kind,
  opened,
  categories,
  busy,
  error,
  onOpen,
  onClose,
  onAdd,
  startTime,
}: {
  ymd: string
  kind: DayAddKind
  opened: boolean
  categories: string[]
  busy: boolean
  error: string | null
  onOpen: () => void
  onClose: () => void
  onAdd: (input: DayPlanInput, requestId: string) => Promise<void>
  /** The time the form starts at, when there is one to offer */
  startTime?: () => Promise<string | null>
}) {
  const [text, setText] = useState('')
  const entry = kind === 'complete'
  const dictation = useEntryDictation(ymd, opened)
  const subject = LABELS[kind]
  const field = { name: subject, text, setText, limit: ENTRY_TEXT_LIMIT }
  const tooLong = text.length > field.limit
  const action = entry ? 'Add entry' : `Add a ${subject}`
  useDialogTitle(opened ? `sky · ${ymd} · ${dictation.active ? `Dictating ${subject}` : action}` : null)
  const {
    category,
    status: categoryStatus,
    chooseCategory,
  } = useItemCategory({
    text,
    opened: opened && kind !== 'reminders',
    busy,
    ymd,
  })
  const [timed, setTimed] = useState(kind === 'commitments' || kind === 'complete')
  const [time, setTime] = useState('')
  const [invalidTime, setInvalidTime] = useState(false)
  const [length, setLength] = useState('')
  const [invalidLength, setInvalidLength] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const timeBox = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const mic = useRef<HTMLButtonElement>(null)
  const openedByMic = useRef(false)
  const wasOpen = useRef(false)
  const request = useRef<{ payload: string; id: string } | null>(null)
  const start = useRef(startTime)
  start.current = startTime
  useEffect(() => {
    if (opened) {
      setText('')
      setTime('')
      setTimed(kind === 'commitments' || kind === 'complete')
      setInvalidTime(false)
      setLength('')
      setInvalidLength(false)
      request.current = null
      if (openedByMic.current) mic.current?.focus({ preventScroll: true })
      else input.current?.focus()
    } else if (wasOpen.current) {
      const button = openedByMic.current ? mic.current : trigger.current
      button?.focus({ preventScroll: true })
      openedByMic.current = false
    }
    wasOpen.current = opened
  }, [opened, kind])
  useEffect(() => {
    if (!opened || !start.current) return
    let alive = true
    // A time typed before the answer arrives stays, and a box somebody is in is left alone:
    // filled under them it would be full, and drop what they type next.
    void start.current().then((now) => {
      if (!alive || !now || document.activeElement === timeBox.current) return
      // Filled at once, so nobody can step into the box between the check and the fill.
      flushSync(() => setTime((typed) => typed || now))
    })
    return () => {
      alive = false
    }
  }, [opened])
  if (!opened) {
    return (
      <div className="sky-entry-launch">
        <Button
          ref={trigger}
          variant="secondary"
          className="sky-plan-add"
          disabled={busy}
          onClick={onOpen}
          leftSection={<span aria-hidden="true">＋</span>}
        >
          {action}
        </Button>
        <EntryMicrophone
          buttonRef={mic}
          phase="idle"
          subject={subject}
          hasText={false}
          disabled={busy}
          onClick={() => {
            openedByMic.current = true
            onOpen()
            dictation.toggle({ ...field, text: '' })
          }}
        />
      </div>
    )
  }
  const destination = kind === 'reminders' || kind === 'complete' ? kind : timed ? 'commitments' : 'todos'
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (busy || dictation.active || tooLong || !text.trim()) return
    const normalized = timed ? normalizeDayTime(time) : null
    const stated = length.trim() ? normalizeEntryLength(length) : null
    const badTime = timed && !normalized
    const badLength = Boolean(length.trim()) && !stated
    if (badTime || badLength) {
      setInvalidTime(badTime)
      setInvalidLength(badLength)
      return
    }
    // Accept the visible category so a late suggestion cannot change a failed save's retry.
    chooseCategory(category)
    const input: DayPlanInput = {
      kind: destination,
      text,
      category,
      ...(normalized ? { time: normalized } : {}),
      ...(stated ? { length: stated } : {}),
    }
    const payload = JSON.stringify(input)
    if (request.current?.payload !== payload) request.current = { payload, id: crypto.randomUUID() }
    void onAdd(input, request.current.id)
  }
  return (
    <form
      className="sky-plan-composer"
      data-kind={kind}
      aria-label={action}
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <DictationInput
        dictation={dictation}
        field={field}
        inputRef={input}
        micRef={mic}
        aria-label="Item text"
        disabled={busy}
        minRows={1}
        maxRows={5}
        placeholder={
          entry ? 'What happened?' : kind === 'reminders' ? 'What do you want to remember?' : 'What needs to happen?'
        }
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
      />
      <div className="sky-plan-compose-actions">
        {kind !== 'reminders' && (
          <Select
            aria-label="Category"
            label={entry ? 'Category' : undefined}
            className="sky-plan-category"
            data={categories}
            value={category}
            allowDeselect={false}
            disabled={busy}
            rightSection={
              categoryStatus === 'pending' ? <Loader size={14} aria-label="Choosing category" /> : undefined
            }
            onChange={(value) => value && chooseCategory(value)}
          />
        )}
        {kind !== 'reminders' &&
          (timed ? (
            <div className="sky-plan-time">
              <TextInput
                ref={timeBox}
                aria-label={kind === 'complete' ? 'Entry time' : 'To-do time'}
                label={entry ? 'Time' : undefined}
                placeholder="HH:MM"
                value={time}
                maxLength={5}
                disabled={busy}
                error={invalidTime}
                onChange={(event) => {
                  setTime(event.currentTarget.value)
                  setInvalidTime(false)
                }}
              />
              {kind !== 'complete' && (
                <ActionIcon
                  aria-label="Remove time"
                  title="Remove time"
                  disabled={busy}
                  onClick={() => {
                    setTimed(false)
                    setInvalidTime(false)
                  }}
                >
                  ×
                </ActionIcon>
              )}
            </div>
          ) : (
            <Button variant="secondary" disabled={busy} onClick={() => setTimed(true)}>
              Add a time
            </Button>
          ))}
        {kind === 'complete' && (
          <TextInput
            aria-label="Duration"
            label="Duration"
            className="sky-plan-length"
            placeholder="How long?"
            value={length}
            maxLength={24}
            disabled={busy}
            error={invalidLength}
            onChange={(event) => {
              setLength(event.currentTarget.value)
              setInvalidLength(false)
            }}
          />
        )}
        <span className="sky-spacer" />
        <Button disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy} disabled={dictation.active || tooLong || !text.trim()}>
          Add {LABELS[destination]}
        </Button>
      </div>
      {categoryStatus === 'unavailable' && (
        <p className="sky-plan-note" role="status">
          Automatic category selection is unavailable. Check the category above before adding this item.
        </p>
      )}
      {timed && kind !== 'complete' && (
        <p className="sky-plan-note">Time appears beside your to-do. You choose its priority.</p>
      )}
      {(invalidTime || invalidLength || error) && (
        <p className="sky-plan-error" role="alert">
          {invalidTime
            ? 'Enter a time as HH:MM, for example 09:30.'
            : invalidLength
              ? 'Enter how long it took, for example 45m, 2h, or 1h 30m.'
              : error}
        </p>
      )}
    </form>
  )
}

function NextOptionRow({
  item,
  checked,
  busy,
  onToggle,
  onDelete,
}: {
  item: NextDayItem
  checked: boolean
  busy: boolean
  onToggle: (checked: boolean) => void
  onDelete: () => Promise<void>
}) {
  const [removing, setRemoving] = useState(false)
  const triggerDelete = () => {
    if (!item.deletable || busy || removing) return
    setRemoving(true)
    void onDelete().finally(() => setRemoving(false))
  }
  const swipe = useSwipeToDelete(triggerDelete)
  useEffect(() => {
    if (!removing) swipe.close()
  }, [removing])
  const swipeable = item.deletable && !busy && !removing
  return (
    <div
      className="sky-next-option-row"
      data-swiping={swipe.offset < 0 || undefined}
      data-removing={removing || undefined}
      ref={swipe.ref}
    >
      {item.deletable && swipe.offset < 0 && (
        <div className="sky-irow-back" style={{ width: -swipe.offset }}>
          <button
            type="button"
            className="sky-irow-delete"
            style={{ opacity: revealOpacity(swipe.offset) }}
            tabIndex={swipe.open ? 0 : -1}
            disabled={busy || removing}
            onClick={swipe.commit}
          >
            Delete
          </button>
        </div>
      )}
      <div
        className="sky-next-option"
        data-disabled={item.already || Boolean(item.unavailable)}
        data-selected={checked}
        data-dragging={(item.deletable && swipe.dragging) || undefined}
        style={item.deletable && swipe.offset ? { transform: `translateX(${swipe.offset}px)` } : undefined}
        onClickCapture={(event) => {
          if (!item.deletable || !swipe.open) return
          event.preventDefault()
          event.stopPropagation()
          swipe.close()
        }}
        {...(swipeable ? swipe.handlers : {})}
      >
        <Checkbox
          className="sky-next-check"
          label={
            <span>
              <LinkedText text={item.text} inert />
              {(item.already || item.unavailable) && (
                <small>{item.already ? 'Already on this day' : item.unavailable}</small>
              )}
            </span>
          }
          checked={checked}
          disabled={busy || removing || item.already || Boolean(item.unavailable)}
          onChange={(event) => onToggle(event.currentTarget.checked)}
        />
        {item.deletable && (
          <button
            type="button"
            className="sky-x sky-next-delete"
            aria-label={`Delete ${item.text}`}
            title="Delete"
            disabled={busy || removing}
            onClick={triggerDelete}
          >
            <DeleteCross />
          </button>
        )}
      </div>
    </div>
  )
}

function NextPicker({
  opened,
  busy,
  error,
  undo,
  onClose,
  onLoad,
  onMove,
  onDelete,
  onUndo,
  onDismissUndo,
}: {
  opened: boolean
  busy: boolean
  error: string | null
  undo: { id: string; message: string } | null
  onClose: () => void
  onLoad: () => Promise<{ items: NextDayItem[] }>
  onMove: (kind: NextDestination, ids: string[], requestId: string) => Promise<void>
  onDelete: (item: NextDayItem, requestId: string) => Promise<NextDayItem[] | null>
  onUndo: () => Promise<boolean>
  onDismissUndo: () => void
}) {
  const mobile = useMediaQuery('(max-width: 900px)')
  const [items, setItems] = useState<NextDayItem[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All')
  const [kind, setKind] = useState<NextDestination>('todos')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [revision, setRevision] = useState(0)
  const request = useRef<{ payload: string; id: string } | null>(null)
  const load = useRef(onLoad)
  load.current = onLoad
  useEffect(() => {
    if (!opened) return
    let alive = true
    setItems(null)
    setLoadError(null)
    setSelected(new Set())
    request.current = null
    void load
      .current()
      .then((data) => {
        if (alive) setItems(data.items)
      })
      .catch((failure: Error) => {
        if (alive) setLoadError(failure.message)
      })
    return () => {
      alive = false
    }
  }, [opened, revision])
  const visible = (items ?? []).filter(
    (item) =>
      (filter === 'All' || item.category === filter) &&
      `${item.text} ${item.list} ${item.file}`.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const move = () => {
    if (busy || !selected.size) return
    const ids = [...selected].sort()
    const payload = JSON.stringify({ kind, ids })
    if (request.current?.payload !== payload) request.current = { payload, id: crypto.randomUUID() }
    void onMove(kind, ids, request.current.id)
  }
  const reconcileSelected = (nextItems: NextDayItem[], removedId?: string) => {
    setSelected((previous) => {
      if (!previous.size || !items) return new Set()
      const kept = items.filter((entry) => entry.id !== removedId && previous.has(entry.id))
      const nextSelected = new Set<string>()
      const used = new Set<string>()
      for (const oldItem of kept) {
        const match = nextItems.find(
          (candidate) =>
            !used.has(candidate.id) &&
            !candidate.already &&
            !candidate.unavailable &&
            candidate.file === oldItem.file &&
            candidate.list === oldItem.list &&
            candidate.text === oldItem.text,
        )
        if (match) {
          used.add(match.id)
          nextSelected.add(match.id)
        }
      }
      return nextSelected
    })
  }
  const remove = async (item: NextDayItem) => {
    if (busy || !item.deletable) return
    request.current = null
    const nextItems = await onDelete(item, crypto.randomUUID())
    if (!nextItems) return
    reconcileSelected(nextItems, item.id)
    setItems(nextItems)
  }
  const handleUndo = async () => {
    if (busy || !undo) return
    request.current = null
    const ok = await onUndo()
    if (!ok) return
    try {
      const data = await load.current()
      reconcileSelected(data.items)
      setItems(data.items)
      setLoadError(null)
    } catch (failure) {
      setLoadError(failure instanceof Error ? failure.message : 'Could not refresh next lists.')
    }
  }
  const body = (
    <div className="sky-next-picker">
      <div className="sky-next-tools">
        <p className="sky-plan-note">Bring a few things into this day from your Next lists.</p>
        <TextInput
          aria-label="Search next lists"
          placeholder="Search next lists…"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <div className="sky-next-filters" role="group" aria-label="Next list category">
          {['All', 'Professional', 'Personal'].map((label) => (
            <Button
              key={label}
              variant={filter === label ? 'secondary' : 'subtle'}
              aria-pressed={filter === label}
              onClick={() => setFilter(label)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
      <div className="sky-next-options" aria-busy={items === null && !loadError}>
        {items === null && !loadError && (
          <p className="sky-plan-note" role="status">
            Loading next lists…
          </p>
        )}
        {items && !visible.length && (
          <p className="sky-plan-note">
            {items.length ? 'No items match this search.' : 'Your Next lists have no unfinished items.'}
          </p>
        )}
        {(['Professional', 'Personal'] as const).map((category) => {
          const rows = visible.filter((item) => item.category === category)
          const source = rows[0]
          if (!source) return null
          return (
            <section className="sky-next-group" key={category} aria-label={category}>
              <div className="sky-next-source">
                <span>{category}</span>
                <a href={fileHref(source.path)} target="_blank" rel="noreferrer">
                  {source.file} ↗
                </a>
              </div>
              {rows.map((item) => (
                <NextOptionRow
                  key={item.id}
                  item={item}
                  checked={selected.has(item.id)}
                  busy={busy}
                  onToggle={(checked) => {
                    setSelected((previous) => {
                      const next = new Set(previous)
                      if (checked) next.add(item.id)
                      else next.delete(item.id)
                      return next
                    })
                  }}
                  onDelete={() => remove(item)}
                />
              ))}
            </section>
          )
        })}
      </div>
      {(loadError || error) && (
        <div className="sky-next-error">
          <p className="sky-plan-error" role="alert">
            {loadError || error}
          </p>
          <Button disabled={busy} onClick={() => setRevision((value) => value + 1)}>
            Refresh lists
          </Button>
        </div>
      )}
      {undo && (
        <div className="sky-next-undo" role="status" key={undo.id}>
          <span className="sky-next-undo-text">{undo.message}</span>
          <Button variant="secondary" size="compact-sm" loading={busy} onClick={() => void handleUndo()}>
            Undo
          </Button>
          <ActionIcon aria-label="Dismiss notification" disabled={busy} onClick={onDismissUndo}>
            ×
          </ActionIcon>
        </div>
      )}
      <div className="sky-dialog-footer sky-next-footer">
        <div className="sky-next-move-controls">
          <span>{selected.size} selected</span>
          <Select
            aria-label="Move to"
            data={[
              { value: 'todos', label: 'To-dos' },
              { value: 'reminders', label: 'Reminders' },
            ]}
            value={kind}
            allowDeselect={false}
            disabled={busy}
            onChange={(value) => setKind(value as NextDestination)}
          />
          <Button variant="primary" disabled={!selected.size} loading={busy} onClick={move}>
            Move {selected.size || ''} to this day
          </Button>
        </div>
        <p className="sky-plan-note">Moved items leave their Next list. You can undo moves and deletes.</p>
      </div>
    </div>
  )
  const shared = {
    opened,
    onClose,
    title: 'From next lists',
    padding: 0,
    closeOnClickOutside: !busy,
    closeOnEscape: !busy,
    withCloseButton: !busy,
    classNames: { content: 'sky-next-dialog', body: 'sky-next-dialog-body' },
  }
  return mobile ? (
    <Drawer {...shared} position="bottom" size="90dvh">
      {body}
    </Drawer>
  ) : (
    <Modal {...shared} size={780} centered>
      {body}
    </Modal>
  )
}

export function useDayPlanning(
  day: DayData | null,
  applyView: (view: DayData) => void,
  dismissItemUndo: () => void,
  itemUndo: unknown,
  /** With the Mac out of reach: how a new row is kept on this device for it. Null leaves a saved day read-only. */
  away: AwayActions | null,
) {
  const ymd = day?.day.ymd ?? ''
  const enabled = Boolean(day && (!day.saved || away) && (!day.record.summarized || day.allowSummarizedEdits))
  const [active, setActive] = useState<DayAddKind | 'next' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [undo, setUndo] = useState<{ id: string; message: string; next?: boolean; back?: TakeBack } | null>(null)
  const scope = `${ymd}/${enabled}`
  const current = useRef(scope)
  current.current = scope
  useEffect(() => {
    setActive(null)
    setBusy(false)
    setError(null)
    setUndo(null)
  }, [scope])
  useEffect(() => {
    if (itemUndo) setUndo(null)
  }, [itemUndo])
  useEffect(() => {
    if (!undo || busy) return
    const timer = setTimeout(() => setUndo(null), 8000)
    return () => clearTimeout(timer)
  }, [undo, busy])
  const request = async <T,>(route: string, body?: unknown): Promise<T> => {
    const response = await fetch(
      `/day/${ymd}/item/${route}`,
      body === undefined
        ? undefined
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    )
    const data = (await response.json()) as T & { error?: string; view?: DayData }
    if (current.current !== scope) throw new Error('The selected day changed.')
    if (!response.ok) {
      if (data.view) applyView(data.view)
      throw new Error(data.error ?? 'Could not save the item. Try again.')
    }
    return data
  }
  const save = async (route: 'add' | 'pull', body: unknown) => {
    if (busy || !enabled) return
    setBusy(true)
    setError(null)
    if (away) {
      // Out of reach, a new row is kept on this device and shown at once; the Mac gets it when it answers.
      const { requestId, ...input } = body as DayPlanInput & { requestId: string }
      const back = route === 'add' ? await away.add(input, requestId) : null
      if (current.current !== scope) return
      setBusy(false)
      if (!back) {
        setError('Could not keep this on this device. Try again.')
        return
      }
      // The words the Mac answers an add with; the row and the day's header say that it waits.
      const what = input.kind === 'complete' ? 'Entry' : input.kind === 'reminders' ? 'Reminder' : 'To-do'
      dismissItemUndo()
      setUndo({ id: requestId, message: input.time ? `${what} added at ${input.time}` : `${what} added`, back })
      setActive(null)
      return
    }
    try {
      const result = await request<DayPlanResult>(route, body)
      applyView(result.view)
      dismissItemUndo()
      setUndo({ id: result.undo, message: result.message })
      setActive(null)
    } catch (failure) {
      if (current.current === scope) setError(failure instanceof Error ? failure.message : 'Could not save. Try again.')
    } finally {
      if (current.current === scope) setBusy(false)
    }
  }
  const deleteNext = async (item: NextDayItem, requestId: string): Promise<NextDayItem[] | null> => {
    if (busy || !enabled) return null
    setBusy(true)
    setError(null)
    try {
      const result = await request<NextDeleteResult>('next/delete', { id: item.id, requestId })
      dismissItemUndo()
      setUndo({ id: result.undo, message: result.message, next: true })
      return result.items
    } catch (failure) {
      if (current.current === scope)
        setError(failure instanceof Error ? failure.message : 'Could not delete the item. Try again.')
      return null
    } finally {
      if (current.current === scope) setBusy(false)
    }
  }
  const revert = async (): Promise<boolean> => {
    if (!undo || busy || !enabled) return false
    if (undo.back) {
      await undo.back().catch(() => {})
      setUndo(null)
      return true
    }
    setBusy(true)
    setError(null)
    try {
      applyView(await request<DayData>('undo', { id: undo.id }))
      setUndo(null)
      return true
    } catch (failure) {
      if (current.current === scope) setError(failure instanceof Error ? failure.message : 'Could not undo. Try again.')
      return false
    } finally {
      if (current.current === scope) setBusy(false)
    }
  }
  const categories = [
    ...new Set([
      'Professional',
      'Personal',
      ...(day
        ? [...day.record.todos, ...day.record.commitments].flatMap((item) => (item.category ? [item.category] : []))
        : []),
    ]),
  ]
  const open = (kind: DayAddKind | 'next') => {
    setActive(kind)
    setError(null)
  }
  // An entry on the day under way starts at the notebook's now, past 24:00 after midnight.
  const startNow = async (): Promise<string | null> => {
    try {
      const response = await fetch('/clock/_api/now')
      const clock = response.ok ? ((await response.json()) as ClockSnapshot) : null
      return clock?.notebook.date === ymd ? normalizeDayTime(clock.notebook.time) : null
    } catch {
      return null
    }
  }
  return {
    editing: active !== null || busy,
    undo,
    dismissUndo: () => setUndo(null),
    composer: (kind: DayAddKind) =>
      enabled ? (
        <PlanComposer
          key={`${ymd}/${kind}`}
          ymd={ymd}
          kind={kind}
          opened={active === kind}
          categories={categories}
          busy={busy}
          error={error}
          onOpen={() => open(kind)}
          onClose={() => {
            setActive(null)
            setError(null)
          }}
          onAdd={(input, requestId) => save('add', { ...input, requestId })}
          startTime={kind === 'complete' ? startNow : undefined}
        />
      ) : null,
    // Sits beside "＋ Add a to-do" and looks like it; hidden while the to-do form is open.
    nextButton:
      enabled && !away && active !== 'todos' ? (
        <Button
          variant="secondary"
          className="sky-plan-add sky-plan-next"
          disabled={busy}
          onClick={() => open('next')}
          leftSection={<span aria-hidden="true">↓</span>}
        >
          From next lists
        </Button>
      ) : null,
    picker:
      enabled && !away ? (
        <NextPicker
          key={ymd}
          opened={active === 'next'}
          busy={busy}
          error={error}
          undo={undo?.next ? undo : null}
          onClose={() => {
            if (!busy) {
              setActive(null)
              setError(null)
            }
          }}
          onLoad={() => {
            setError(null)
            return request<{ items: NextDayItem[] }>('next')
          }}
          onMove={(kind, ids, requestId) => save('pull', { kind, ids, requestId })}
          onDelete={deleteNext}
          onUndo={revert}
          onDismissUndo={() => {
            setUndo(null)
            setError(null)
          }}
        />
      ) : null,
    toast:
      enabled && undo && active !== 'next' ? (
        <div className="sky-undo sky-plan-undo" role="status" key={undo.id}>
          <span className="sky-undo-text">{error && !active ? error : undo.message}</span>
          <Button variant="secondary" loading={busy} onClick={() => void revert()}>
            Undo
          </Button>
          <ActionIcon
            aria-label="Dismiss notification"
            onClick={() => {
              setUndo(null)
              setError(null)
            }}
          >
            ×
          </ActionIcon>
          {!busy && (
            <span className="sky-undo-track">
              <span className="sky-undo-fill" />
            </span>
          )}
        </div>
      ) : null,
  }
}
