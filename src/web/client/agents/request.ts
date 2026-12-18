export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/agents/_api' + path, { cache: 'no-store', ...init })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data)
    throw new Error(data?.message || 'Could not reach the agents service. Check your Sky connection and try again.')
  return data
}
