import { Checkbox, Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import {
  count,
  modes,
  type Overview,
  type Selection,
  type Summary,
  type Mode,
} from '../../../service/handler/collections/types.ts'
import { errorText, request } from './api.ts'
import { CollectionEditor } from './CollectionEditor.tsx'
import { FilterIcon } from './FilterIcon.tsx'

export function CollectionSelection({
  value,
  change,
  initial,
  who,
}: {
  value: Selection
  change: (selection: Selection) => void
  initial?: Summary[]
  who?: string
}) {
  const [rows, set] = useState(initial)
  const [creating, create] = useState(false)
  const [issue, fail] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    if (initial && !revision) return
    const controller = new AbortController()
    void request<Overview>('', undefined, controller.signal)
      .then((report) => {
        set(report.collections)
        fail(report.problems.join(' '))
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [revision, initial])
  useEffect(() => {
    if (!creating) return
    const title = document.title
    document.title = 'sky · New collection'
    return () => {
      document.title = title
    }
  }, [creating])
  if (creating)
    return (
      <div className="skc-nested">
        <CollectionEditor
          back={() => create(false)}
          origin={who ? 'Share with ' + who : 'Share collections'}
          done={(id) => {
            change({ ...value, ids: [...value.ids, id] })
            reload((n) => n + 1)
            create(false)
          }}
        />
      </div>
    )
  return (
    <section className="skc-select">
      <div className="skc-pair skc-head">
        <h2>Collections</h2>
        <button type="button" className="skc-link" onClick={() => create(true)}>
          <FilterIcon name="plus" />
          New collection
        </button>
      </div>
      {issue && (
        <p role="alert">
          {issue} <Button onClick={() => reload((n) => n + 1)}>Retry</Button>
        </p>
      )}
      {rows?.length === 0 && <p>Create a collection to share documents with this {initial ? 'recipient' : 'agent'}.</p>}
      {rows?.map((c) => (
        <label className="skc-choice" key={c.id}>
          <Checkbox
            color="var(--sky-action-primary)"
            radius={6}
            aria-label={c.name}
            checked={value.ids.includes(c.id)}
            onChange={() =>
              change({
                ...value,
                ids: value.ids.includes(c.id) ? value.ids.filter((id) => id !== c.id) : [...value.ids, c.id],
              })
            }
          />
          <span>
            <strong>{c.name}</strong>
            {c.description && <small>{c.description}</small>}
          </span>
          <small>{count(c.count)}</small>
        </label>
      ))}
      {value.ids.length > 0 && (
        <div className="skc-settings">
          <label>
            Future additions{' '}
            <select
              aria-label="Future additions"
              value={value.mode}
              onChange={(e) => change({ ...value, mode: e.target.value as Mode })}
            >
              {Object.entries(modes).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Checkbox
            label="Allow playback of recordings"
            checked={value.recordings}
            onChange={(e) => change({ ...value, recordings: e.currentTarget.checked })}
            radius={6}
            color="var(--sky-action-primary)"
          />
          <small>
            Includes notes and .vtt, .srt and .txt files attached to meetings and videos. Recordings stay on your Sky.
          </small>
        </div>
      )}
    </section>
  )
}
