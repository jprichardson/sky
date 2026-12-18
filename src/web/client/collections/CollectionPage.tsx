import { Button, Modal } from '@mantine/core'
import { useState } from 'react'
import {
  count,
  fields,
  modes,
  ruleLabel,
  type Summary,
  type Access,
} from '../../../service/handler/collections/types.ts'
import { AccessPanel } from './AccessPanel.tsx'
import { request, errorText, filterOf, library, sharing, type Go } from './api.ts'
import { DocumentRows } from './DocumentRows.tsx'
import { FilterIcon } from './FilterIcon.tsx'
import { QueryDetails } from './QueryDetails.tsx'
import { useMatches } from './useMatches.ts'

export function CollectionPage({
  row,
  navigate,
  refresh,
  guest,
}: {
  row: Summary
  navigate: Go
  refresh: () => void
  guest: boolean
}) {
  const { data, issue, retry, more } = useMatches(filterOf(row), '', undefined, false, row)
  const [access, choose] = useState<Access>()
  const [remove, ask] = useState(false)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  async function run(action: string) {
    wait(true)
    fail('')
    try {
      await request(action, { id: row.id, revision: row.revision })
      if (action === 'remove') navigate(library)
      else refresh()
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <button className="skc-link skc-back" onClick={() => navigate(library)}>
        <FilterIcon name="back" />
        All collections
      </button>
      <div className="skc-pair skc-title">
        <h1>{row.name}</h1>
        <div className="skc-actions">
          <Button onClick={() => navigate(library + '/edit/' + encodeURIComponent(row.id))}>Edit collection</Button>
          {!guest && (
            <Button variant="primary" onClick={() => navigate(sharing(row.id))}>
              Share
            </Button>
          )}
        </div>
      </div>
      {row.description && <p>{row.description}</p>}
      {row.rules.length > 0 && (
        <div className="skc-refine">
          <small>{row.join === 'any' ? 'Match any' : 'Match all'}</small>
          {row.rules.map((r) =>
            r[0] === 'query' ? (
              <QueryDetails key={JSON.stringify(r)} rule={r} label={r[1]} />
            ) : (
              <span className="skc-chip" key={JSON.stringify(r)} title={fields[r[0]]}>
                <FilterIcon name={r[0]} size={16} />
                {ruleLabel(r)}
              </span>
            ),
          )}
        </div>
      )}
      {!guest && (
        <>
          <div className="skc-pair skc-head">
            <h2>Shared with</h2>
            {row.access.some((g) => g.agent) && (
              <button className="skc-link" disabled={busy} onClick={() => run('sync')}>
                {busy ? 'Syncing…' : 'Sync now'}
              </button>
            )}
          </div>
          {!row.access.length && <p>Only you can see this collection.</p>}
          {row.access.map((g) => (
            <button key={g.id} className="skc-line" onClick={() => choose(g)}>
              <span>
                <strong>{g.name}</strong>
                <small>
                  {g.email ?? 'Agent'} · {modes[g.mode]}
                  {g.recordings ? ' · Recording playback' : ''}
                </small>
                {g.agent && <small>{g.status ?? 'Waiting for sync'}</small>}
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
          ))}
          {access && (
            <AccessPanel collection={row.name} access={access} close={() => choose(undefined)} refresh={refresh} />
          )}
        </>
      )}
      <div className="skc-head">
        <h2>{count(data?.count ?? row.count)}</h2>
      </div>
      {issue ? (
        <p role="alert">
          {issue} <Button onClick={retry}>Retry</Button>
        </p>
      ) : data ? (
        <>
          <DocumentRows rows={data.rows.filter((d) => !row.exclude.includes(d.id))} term={data.highlight} />
          {data.total > data.rows.length && <Button onClick={more}>Show more</Button>}
          {!data.count && <p>No matches yet. Edit the filters or add documents to this collection.</p>}
          {data.missing.map((id) => (
            <p key={id} role="alert">
              {id} is unavailable. Edit the collection to remove this reference.
            </p>
          ))}
        </>
      ) : (
        <p>Loading documents…</p>
      )}
      {error && !remove && <p role="alert">{error}</p>}
      <button className="skc-link skc-trash" onClick={() => ask(true)}>
        Move collection to Trash
      </button>
      <Modal centered opened={remove} onClose={() => ask(false)} title="Move collection to Trash?">
        <div className="skc-dialog">
          <p>Sharing will stop for {row.name}. All original documents will stay in your notebook.</p>
          {error && <p role="alert">{error}</p>}
          <div className="sky-dialog-actions">
            <Button onClick={() => ask(false)}>Cancel</Button>
            <Button color="red" loading={busy} onClick={() => run('remove')}>
              Move to Trash
            </Button>
          </div>
        </div>
      </Modal>
    </>
  )
}
