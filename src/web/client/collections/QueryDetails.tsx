import type { QueryRule } from '../../../service/handler/collections/types.ts'

export function QueryDetails({ rule, label = 'View query' }: { rule: QueryRule; label?: string }) {
  return (
    <details className="skc-query-details">
      <summary title="Show GraphQL query">{label}</summary>
      <pre>{rule[2]}</pre>
    </details>
  )
}
