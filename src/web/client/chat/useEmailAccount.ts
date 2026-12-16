import { useInViewport } from '@mantine/hooks'
import { useEffect, useState } from 'react'
import type { GmailReply, GmailReplySource } from '#lib/messaging/email.ts'

/** Prefetch the original envelope for a reply. Only a new email needs an account prediction. */
export function useEmailAccount(
  path: string,
  revision: number,
  enabled: boolean,
  onlyMailbox?: string,
  source?: GmailReplySource,
) {
  const { ref, inViewport } = useInViewport<HTMLDivElement>()
  const [account, setAccount] = useState<string | null>()
  const [result, setResult] = useState<{ key: string; reply?: GmailReply; problem?: string }>()
  const key = JSON.stringify([path, source?.account, source?.threadId, source?.messageId])
  const current = source && result?.key === key ? result : undefined
  const request = enabled && inViewport && (source ? !current : account === undefined && !onlyMailbox)
  // Pin the first selection. A refresh that removes it must not silently move the draft to another mailbox.
  useEffect(() => {
    if (!source && !account && onlyMailbox) setAccount(onlyMailbox)
  }, [account, onlyMailbox, source])
  const { account: mailbox, threadId, messageId } = source ?? {}
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    void fetch(`${path}/email-account`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(threadId ? 12000 : 4500)]),
    })
      .then(async (response) => response.json())
      .catch(() => null)
      .then((data) => {
        if (signal.aborted) return
        if (threadId) {
          const reply: GmailReply | undefined = data?.reply
          if (
            reply &&
            reply.account.toLowerCase() === mailbox?.toLowerCase() &&
            reply.threadId === threadId &&
            reply.messageId &&
            (!messageId || reply.messageId === messageId)
          )
            setResult({ key, reply })
          else
            setResult({
              key,
              problem: data?.message || 'Could not verify the original email. Check the thread in Gmail.',
            })
          return
        }
        const email = data?.account
        setAccount(typeof email === 'string' && email.includes('@') ? email : null)
      })
    return () => controller.abort()
  }, [path, revision, request, key, mailbox, threadId, messageId])
  return {
    ref,
    account: current?.reply?.account ?? mailbox ?? account ?? onlyMailbox,
    pending: request,
    reply: current?.reply,
    problem: current?.problem,
    retry: () => setResult(undefined),
  }
}
