import { useEffect, useState } from 'react'
import type { DmRoot } from '#commands/all/slack/lib/dmReplies.ts'

type Result = { key: string; messages: DmRoot[]; error?: string }

/** Only read history on request. A known link fetches just its parent, even if the DM has newer messages. */
export function useDmRoots(
  path: string,
  sender: string,
  workspace: string | null | undefined,
  to: string,
  link: string | undefined,
  enabled: boolean,
) {
  const key = JSON.stringify([path, sender, workspace, to, link])
  const [result, setResult] = useState<Result>()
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
          setResult({ key, messages: [], error: 'Slack accounts changed. Reopen Send to… to check the DM.' })
        else setResult({ key, messages: data.messages })
      })
      .catch(() => {
        if (!signal.aborted)
          setResult({ key, messages: [], error: 'Could not load messages. Check the Slack connection.' })
      })
    return () => controller.abort()
  }, [enabled, key, path, to, link, sender, workspace])
  const current = enabled && result?.key === key ? result : undefined
  return { loading: enabled && !current, messages: current?.messages ?? [], error: current?.error }
}
