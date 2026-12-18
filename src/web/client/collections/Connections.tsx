import { Button } from '@mantine/core'
import { useState } from 'react'
import { count, modes, type Access, type Summary } from '../../../service/handler/collections/types.ts'
import { AccessPanel } from './AccessPanel.tsx'
import { library, sharing, type Go } from './api.ts'
import { FilterIcon } from './FilterIcon.tsx'

type Entry = { access: Access; collection: string }
export function Connections({ rows, navigate, refresh }: { rows: Summary[]; navigate: Go; refresh: () => void }) {
  const [selected, choose] = useState<Entry>()
  const byEmail = new Map<string, Entry[]>()
  for (const row of rows)
    for (const access of row.access) {
      if (!access.email) continue
      const links = byEmail.get(access.email) ?? []
      links.push({ access, collection: row.name })
      byEmail.set(access.email, links)
    }
  return (
    <>
      <button className="skc-link skc-back" onClick={() => navigate(library)}>
        <FilterIcon name="back" />
        All collections
      </button>
      <div className="skc-title skc-pair">
        <h1>Connections</h1>
        <Button variant="primary" onClick={() => navigate(sharing())}>
          New connection
        </Button>
      </div>
      {!byEmail.size && <p>Share a collection to invite someone. You can review their access here.</p>}
      {[...byEmail]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([email, entries]) => {
          const { name, id } = entries[0].access
          return (
            <section key={email}>
              <div className="skc-pair skc-head">
                <div>
                  <h2>{name}</h2>
                  <small>{email}</small>
                </div>
                <button className="skc-link" onClick={() => navigate(sharing() + '?connection=' + id)}>
                  Share collections
                </button>
              </div>
              {entries.map((entry) => {
                const g = entry.access
                return (
                  <button className="skc-line" key={g.id} onClick={() => choose(entry)}>
                    <span>
                      <strong>{entry.collection}</strong>
                      <small>
                        {modes[g.mode]}
                        {g.recordings ? ' · Recording playback' : ''}
                      </small>
                    </span>
                    <small>
                      {g.paused
                        ? 'Sharing paused'
                        : g.pending.length
                          ? 'Review additions · ' + g.pending.length
                          : count(g.count)}
                    </small>
                    <FilterIcon name="next" />
                  </button>
                )
              })}
            </section>
          )
        })}
      {selected && <AccessPanel {...selected} refresh={refresh} close={() => choose(undefined)} />}
    </>
  )
}
