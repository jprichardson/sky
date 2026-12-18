import { useId, useState, type ReactNode } from 'react'
import type { QueryRule } from '../../../service/handler/collections/types.ts'
import { GraphQLBlock } from '../lib/GraphQLBlock.tsx'
import { FilterIcon } from './FilterIcon.tsx'

export function QueryDetails({ rule, label, children }: { rule: QueryRule; label?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className="skc-query-details">
      <div className="skc-query-heading">
        <button
          type="button"
          className="skc-query-toggle"
          title={open ? 'Hide GraphQL query' : 'Show GraphQL query'}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <FilterIcon name="next" />
          <span>{label ?? (open ? 'Hide query' : 'View query')}</span>
        </button>
        {children && <div className="skc-query-actions">{children}</div>}
      </div>
      <div id={id} hidden={!open}>
        {open && <GraphQLBlock code={rule[2]} />}
      </div>
    </div>
  )
}
