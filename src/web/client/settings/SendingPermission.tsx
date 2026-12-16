import type { Sender } from '#lib/messaging/permissions.ts'
import { PermissionSwitch } from './PermissionSwitch.tsx'
import { API, postJson } from './settingsConnections.tsx'

export function SendingPermission({
  sender,
  enabled,
  accountLabel,
  last,
  onChanged,
}: {
  sender: Sender
  enabled: boolean
  accountLabel?: string
  last?: boolean
  onChanged: (enabled: boolean) => void
}) {
  const slack = sender.provider === 'slack'
  const beeper = sender.provider === 'beeper'
  const label = slack
    ? 'Allow sending to others in Slack'
    : beeper
      ? 'Allow sending via Beeper'
      : 'Allow sending in Gmail'
  return (
    <PermissionSwitch
      label={label}
      ariaLabel={slack ? label : `${label} from ${beeper ? (accountLabel ?? sender.accountID) : sender.email}`}
      enabled={enabled}
      save={(value) => postJson(`${API}/sending`, { sender, enabled: value })}
      onChanged={onChanged}
      last={last}
      sub={
        <>
          {enabled
            ? 'Sky asks you to review each message in chat before sending.'
            : slack
              ? 'You can still send to yourself and save drafts.'
              : 'Sending is blocked. Sky can still read messages and save drafts.'}
          {slack && ' This also controls CLI posts to others and separately authorized workstream reports.'}
        </>
      }
    />
  )
}
