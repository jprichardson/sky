import type { Filter, Item, Summary } from '../../../service/handler/collections/types.ts'
export const library = '/collections'
export const view = (id: string) => library + '/view/' + encodeURIComponent(id)
export const sharing = (id?: string) => library + '/share' + (id ? '?id=' + encodeURIComponent(id) : '')
export const filterOf = ({ rules, join, include, exclude }: Filter): Filter => ({ rules, join, include, exclude })
export type Go = (to: string) => void
export type Recipients = { tailnet?: string; agents: { key: string; name: string; role: string }[] }
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : 'Could not load Collections. Try again.'
}
export async function request<T>(action = '', input?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/collections/_api' + (action ? '/' + action : ''), {
    method: input ? 'POST' : 'GET',
    headers: input ? { 'content-type': 'application/json' } : undefined,
    body: input ? JSON.stringify(input) : undefined,
    cache: 'no-store',
    signal,
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new Error(result?.message || 'Could not reach Collections. Check that Sky is running and retry.')
  return result
}
export function meta(item: Item) {
  const files = [
    item.transcripts.length ? 'Transcript' : '',
    item.recordings.length ? 'Recording' : '',
    item.missing.length ? 'File unavailable' : '',
  ]
  return [...files, item.date].filter(Boolean).join(' · ')
}
export const getAccess = (cols: Summary[], key: string) => cols.filter((c) => c.access.some((g) => g.agent === key))
