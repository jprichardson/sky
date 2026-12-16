import { useEffect, useState } from 'react'
import type { SlackRoot } from '#commands/all/slack/lib/dmReplies.ts'
import type { Recipient } from './useMessageDelivery.ts'

type Result = { key: string; messages: SlackRoot[]; recipient?: Recipient; error?: string }

/** A permalink gives us the conversation and parent together. Only read DM history on request. */
export function useDmRoots(
  path: string,
  sender: string,
  workspace: string | null | undefined,
  to: string | undefined,
  link: string | undefined,
  enabled: boolean,
) {
  const key = JSON.stringify([path, sender, workspace, to, link])
  const [result, setResult] = useState<Result>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    void fetch(`${path}/slack-replies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, link }),
      signal,
    })
      .then(async (response) => {
        const data = await response.json()
        if (signal.aborted) return
        if (!response.ok) setResult({ key, messages: [], error: data.message })
        else if (data.senderId !== sender || (workspace && new URL(workspace).origin !== data.workspace))
          setResult({ key, messages: [], error: 'Slack accounts changed. Reopen Send to… to check the conversation.' })
        else setResult({ key, messages: data.messages, recipient: data.recipient })
      })
      .catch(() => {
        if (!signal.aborted)
          setResult({ key, messages: [], error: 'Could not load messages. Check the Slack connection.' })
      })
    return () => controller.abort()
  }, [enabled, key, path, to, link, sender, workspace, attempt])
  const current = enabled && result?.key === key ? result : undefined
  const retry = () => {
    setResult(undefined)
    setAttempt((value) => value + 1)
  }
  return {
    loading: enabled && !current,
    messages: current?.messages ?? [],
    recipient: current?.recipient,
    error: current?.error,
    retry,
  }
}
