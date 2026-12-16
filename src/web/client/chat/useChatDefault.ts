import { useEffect, useState } from 'react'
import type { Chat } from './chat.tsx'
import { clearChoices, differentChoice, savedDefault, type ChatDefault } from './defaultChoice.ts'

export function useChatDefault(chat: Chat) {
  const { settings, inherited, defaultOffer } = chat.state
  const [undo, setUndo] = useState<{ before: ChatDefault; after: ChatDefault } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const suggest = defaultOffer === 'suggest' && !expired
  const choice = settings && differentChoice(settings)
  // The client bundle can update while the service waits for active conversations before restarting.
  const available =
    settings?.defaultEffort !== undefined && !inherited && (!settings.modelSettingsLocked || defaultOffer)
  const transient = (suggest || !!undo) && !busy && !focused && !hovered && !error

  useEffect(() => {
    setUndo(null)
    setError('')
  }, [settings?.model.current, settings?.effort])

  useEffect(() => {
    if (!transient) return
    const timer = setTimeout(() => {
      setExpired(true)
      setUndo(null)
    }, 12000)
    return () => clearTimeout(timer)
  }, [transient])

  const save = async () => {
    const next = undo?.before ?? choice
    if (busy || !settings || !next) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/settings/_api/set', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: 'ai.roles.chat',
          value: next.profile,
          effort: next.effort,
          inherit: next.inherit,
          expected: undo?.after ?? savedDefault(settings),
        }),
      }).catch(() => null)
      if (!response) throw new Error('Couldn’t reach Sky. Try again.')
      const result = (await response.json().catch(() => ({}))) as {
        ok?: boolean
        previous?: ChatDefault
        current?: ChatDefault
        message?: string
      }
      if (!response.ok || !result.ok) {
        if (result.current) {
          chat.defaultChanged(result.current)
          setUndo(null)
        }
        throw new Error(result.message ?? 'Try again.')
      }
      clearChoices()
      chat.defaultChanged(next)
      setUndo(undo ? null : { before: result.previous ?? savedDefault(settings), after: next })
    } catch (reason) {
      const problem = reason instanceof Error ? reason.message : 'Try again.'
      setError(`Couldn’t ${undo ? 'restore' : 'save'} the default for new chats. ${problem}`)
    } finally {
      setBusy(false)
    }
  }

  return {
    available: !!available && !!(choice || undo),
    collapsed: suggest || !!undo || busy || !!error,
    transient,
    undo: !!undo,
    busy,
    error,
    save,
    setFocused,
    setHovered,
  }
}
