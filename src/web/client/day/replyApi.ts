export const replyApi = '/day/needs-response'
export class ReplyError extends Error {
  constructor(
    message: string,
    readonly uncertain = false,
  ) {
    super(message)
  }
}

export async function readReply<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(replyApi + path, {
    signal,
    cache: 'no-store',
    ...(body !== undefined && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data)
    throw new ReplyError(
      data?.error ?? 'Sky couldn’t load the reply. Check your connection and try again.',
      data?.uncertain ?? response.status >= 500,
    )
  return data as T
}
