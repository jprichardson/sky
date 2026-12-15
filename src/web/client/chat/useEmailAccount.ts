import { useInViewport } from '@mantine/hooks'
import { useEffect, useState } from 'react'

/** Only a visible email card needs a prediction. The picker still works while the request is in flight. */
export function useEmailAccount(path: string, revision: number, enabled: boolean, onlyMailbox?: string) {
  const { ref, inViewport } = useInViewport<HTMLDivElement>()
  const [account, setAccount] = useState<string | null>()
  const request = enabled && inViewport && account === undefined && !onlyMailbox
  // Pin the first selection. A refresh that removes it must not silently move the draft to another mailbox.
  useEffect(() => {
    if (!account && onlyMailbox) setAccount(onlyMailbox)
  }, [account, onlyMailbox])
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    void fetch(`${path}/email-account`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    })
      .then(async (response) => (response.ok ? (await response.json()).account : null))
      .catch(() => null)
      .then((email) => {
        if (!signal.aborted) setAccount(typeof email === 'string' && email.includes('@') ? email : null)
      })
    return () => controller.abort()
  }, [path, revision, request])
  return { ref, account: account ?? onlyMailbox, pending: request }
}
