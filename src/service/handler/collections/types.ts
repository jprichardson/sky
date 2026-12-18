import type { SearchKind } from '../search/types.ts'

const manualFields = {
  series: 'Meeting series',
  tag: 'Tag',
  kind: 'Document type',
  project: 'Project',
  date: 'Date',
  until: 'Through',
  text: 'Text',
}
export const fields = { ...manualFields, query: 'Notebook query' }
export type Field = keyof typeof manualFields
export const fieldNames = Object.keys(manualFields) as Field[]
export type QueryRule = ['query', request: string, graphql: string]
export type ManualRule = [Field, string]
export type Rule = ManualRule | QueryRule
export interface Filter {
  rules: Rule[]
  join: 'all' | 'any'
  include: string[]
  exclude: string[]
}
export type QueryPlan = { rule: QueryRule; label: string }
export type Interpretation = { plan: QueryPlan | null }
export const blank: Filter = { rules: [], join: 'all', include: [], exclude: [] }
export const modes = {
  snapshot: 'Current documents only',
  review: 'Ask before sharing additions',
  live: 'Share new matches automatically',
}
export type Mode = keyof typeof modes
export type Definition = Filter & { name: string; description: string }
export type Saved = Definition & { id: string; revision: string }
export interface Item {
  id: string
  title: string
  kind: SearchKind
  date?: string
  href: string
  text?: string
  transcripts: string[]
  recordings: string[]
  missing: string[]
}
export type Selection = { ids: string[]; mode: Mode; recordings: boolean }
export interface Suggestion {
  rule: Rule
  rules: Rule[]
  count: number
}
export interface Matches {
  highlight?: string
  count: number
  rows: Item[]
  total: number
  options: Suggestion[]
  facets: [string, number][]
  missing: string[]
}
export interface Grant {
  id: string
  invite?: string
  collection: string
  agent?: string
  name: string
  email?: string
  mode: Mode
  recordings: boolean
  approved: string[]
  skipped: string[]
  scope: string
}
export type Access = Omit<Grant, 'approved' | 'skipped' | 'scope'> & {
  count: number
  pending: Item[]
  link?: string
  paused: boolean
  status?: string
}
export type Summary = Saved & { count: number; access: Access[] }
export type Overview = { collections: Summary[]; problems: string[]; guest: boolean }
export type Review = { items: Item[]; revision: string; groups: { name: string; count: number }[] }
export type Detail = { item: Item; body: string; files: { name: string; text: string }[] }
export type Recipient = { agent: string } | { name: string; email: string }
export const count = (n: number, what = 'document') => n + ' ' + what + (n === 1 ? '' : 's')
export const kindLabel = (kind: string) =>
  kind === 'org' ? 'Organization' : kind.charAt(0).toUpperCase() + kind.slice(1)
export const ruleLabel = ([key, value]: Rule) =>
  key === 'kind'
    ? kindLabel(value)
    : key === 'date'
      ? 'Since ' + value
      : key === 'until'
        ? 'Through ' + value
        : key === 'text'
          ? '“' + value + '”'
          : value
