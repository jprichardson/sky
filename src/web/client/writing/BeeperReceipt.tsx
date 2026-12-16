import { UnstyledButton } from '@mantine/core'
import { useState } from 'react'

export function BeeperReceipt({ chat, children }: { chat: string; children: string }) {
  const [error, setError] = useState('')
  const open = async () => {
    setError('')
    try {
      const response = await fetch(`/settings/_api/connections/beeper/chats/${encodeURIComponent(chat)}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!response.ok) throw new Error()
    } catch {
      setError('Open Beeper Desktop and try again.')
    }
  }
  return (
    <>
      <UnstyledButton className="sky-beeper-receipt" onClick={() => void open()}>
        {children} ↗
      </UnstyledButton>
      {error && <span role="alert"> {error}</span>}
    </>
  )
}
