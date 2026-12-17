import type { ProfileDetail, SaveProfile } from '../../../service/handler/people/types.ts'

export function saveProfile(draft: SaveProfile) {
  // The editor keeps empty email rows while typing so clearing a row never moves the next address under the caret.
  const addresses = (rows: string[]) => [...new Set(rows.map((row) => row.trim()).filter(Boolean))]
  return peopleApi<ProfileDetail>('/profile', {
    ...draft,
    emailBusiness: addresses(draft.emailBusiness),
    emailPersonal: addresses(draft.emailPersonal),
  })
}

export async function peopleApi<T>(path = '', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/people/_api${path}`, {
    ...(body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    signal,
  })
  const value = await response.json().catch(() => ({ message: 'Sky could not read the response. Try again.' }))
  if (!response.ok) throw new Error(value.message ?? 'The request could not be completed.')
  return value as T
}

export async function peopleUpload<T>(path: string, body: FormData, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/people/_api${path}`, { method: 'POST', body, signal })
  const value = await response.json().catch(() => ({ message: 'Sky could not read the response. Try again.' }))
  if (!response.ok) throw new Error(value.message ?? 'The upload could not be completed.')
  return value as T
}
