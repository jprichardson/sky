import { Checkbox } from '@mantine/core'
import { useState } from 'react'
import { kindLabel, type Item } from '../../../service/handler/collections/types.ts'
import { meta } from './api.ts'
import { DocumentPreview } from './DocumentPreview.tsx'
function Highlight({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (!q || i === -1) return text
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  )
}
export function DocumentRows({
  rows,
  term = '',
  checked,
  toggle,
  sharing,
}: {
  rows: Item[]
  term?: string
  checked?: (id: string) => boolean
  toggle?: (id: string) => void
  sharing?: { recordings: boolean }
}) {
  const [preview, set] = useState<Item>()
  return (
    <div className="skc-rows">
      {rows.map((d) => (
        <div className="skc-row" key={d.id}>
          {checked && (
            <Checkbox
              color="var(--sky-action-primary)"
              radius={6}
              aria-label={d.title}
              checked={checked(d.id)}
              onChange={() => toggle?.(d.id)}
            />
          )}
          <button className="skc-doc" type="button" onClick={() => set(d)}>
            <span>
              <strong>
                <Highlight text={d.title} q={term} />
              </strong>
              {sharing && (d.transcripts.length > 0 || (sharing.recordings && d.recordings.length > 0)) && (
                <small>{[...d.transcripts, ...(sharing.recordings ? d.recordings : [])].join(' · ')}</small>
              )}
              {d.text && (
                <small>
                  <Highlight text={d.text} q={term} />
                </small>
              )}
            </span>
            <span className="skc-meta">
              {kindLabel(d.kind)}
              <small>{sharing ? d.date : meta(d)}</small>
            </span>
          </button>
        </div>
      ))}
      {preview && <DocumentPreview item={preview} term={term} close={() => set(undefined)} />}
    </div>
  )
}
