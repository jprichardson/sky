import { useEffect, useState } from 'react'
import type { ConnectionsData, SlackStatus } from '../settings/settingsConnections.tsx'

type Account = ConnectionsData['google']['accounts'][number]

// Only the open picker should check Slack. Loading a transcript can mount many drafts at once.
export function useMessageConnections(menu: 'service' | 'target' | undefined, email: boolean) {
  const [accounts, setAccounts] = useState<Account[]>()
  const [slack, setSlack] = useState<SlackStatus>()
  const [mailError, setMailError] = useState('')
  const [slackError, setSlackError] = useState('')
  const [reload, setReload] = useState(0)
  const open = !!menu
  const checkMail = menu === 'service' || (menu === 'target' && email)
  const checkSlack = menu === 'target' && !email

  useEffect(() => {
    if (!open) return
    const refresh = () => setReload((version) => version + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [open])
  useEffect(() => {
    if (!checkMail) return
    const controller = new AbortController()
    const { signal } = controller
    setMailError('')
    void fetch('/settings/_api/connections?accountsOnly=true', { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const data: ConnectionsData = await response.json()
        if (signal.aborted) return
        setAccounts(data.google.accounts.filter((row) => row.sending !== undefined))
        setMailError(data.accessError ?? '')
      })
      .catch(() => {
        if (signal.aborted) return
        setAccounts(undefined)
        setMailError('Could not load email accounts.')
      })
    return () => controller.abort()
  }, [checkMail, reload])
  useEffect(() => {
    if (!checkSlack) return
    const controller = new AbortController()
    const { signal } = controller
    setSlackError('')
    setSlack(undefined)
    void fetch('/settings/_api/connections/slack', { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const status: SlackStatus = await response.json()
        if (!signal.aborted) setSlack(status)
      })
      .catch(() => {
        if (!signal.aborted) setSlackError('Could not check Slack.')
      })
    return () => controller.abort()
  }, [checkSlack, reload])
  return { accounts, slack, mailError, slackError }
}
