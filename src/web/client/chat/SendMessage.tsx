import { Button, Loader, Menu, Modal, Popover, UnstyledButton } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useMemo, useState } from 'react'
import { addressLabel } from '#lib/messaging/email.ts'
import type { Review } from '#lib/messaging/send.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { chatLinkHref, onChatLinkClick } from './chatLinks.ts'
import { EmailPicker } from './EmailPicker.tsx'
import type { EmailForm } from './emailRecipients.ts'
import { RecipientPicker } from './RecipientPicker.tsx'
import { useEmailAccount } from './useEmailAccount.ts'
import { useMessageConnections } from './useMessageConnections.ts'
import { draftPath, type MessageDelivery, type Recipient } from './useMessageDelivery.ts'
import './SendMessage.css'

const down = (
  <svg
    aria-hidden="true"
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m3 6 5 5 5-5" />
  </svg>
)

function SendReview({
  review,
  busy,
  disabled,
  cancel,
  back,
  confirm,
}: {
  review: Review
  busy: boolean
  disabled: boolean
  cancel: () => void
  back: () => void
  confirm: () => void
}) {
  const [raw, setRaw] = useState(false)
  const phone = useMediaQuery('(max-width: 600px)')
  const html = useMemo(() => renderStatic(review.text, chatLinkHref), [review.text])
  const app = review.provider === 'gmail' ? 'Gmail' : 'Slack'
  return (
    <Modal
      opened
      centered
      padding={0}
      size={680}
      fullScreen={phone}
      yOffset="4dvh"
      withCloseButton={!busy}
      classNames={{ content: 'sky-send-review', body: 'sky-send-review-body' }}
      title={
        <span className="sky-send-title">
          <ServiceLogo service={app} /> Review message
        </span>
      }
      onClose={cancel}
    >
      <div className="sky-send-scroll" tabIndex={0} onClick={onChatLinkClick}>
        <div className="sky-send-address">
          {review.provider === 'gmail' ? (
            <>
              <div>
                <span>To</span> <strong>{addressLabel(review.to)}</strong>
              </div>
              {!!review.cc?.length && (
                <div>
                  <span>Cc</span> {addressLabel(review.cc)}
                </div>
              )}
              {!!review.bcc?.length && (
                <div>
                  <span>Bcc</span> {addressLabel(review.bcc)}
                </div>
              )}
              <div>
                <span>From</span> {review.account}
              </div>
              <div>
                <span>Subject</span> {review.subject}
              </div>
            </>
          ) : (
            <>
              <div>
                <span>To</span> <strong>{review.label}</strong> <small>{review.targetId}</small>
              </div>
              {review.thread ? (
                <div className="sky-send-parent">
                  <span>Thread</span>
                  <a href={review.thread.url} target="_blank" rel="noopener noreferrer">
                    “{review.thread.excerpt}” ↗
                  </a>
                </div>
              ) : review.targetId.startsWith('U') || review.targetId.startsWith('W') ? (
                <div>
                  <span>Via</span>Direct message
                </div>
              ) : null}
              <div>
                <span>From</span> {review.sender} · {new URL(review.workspace).hostname}{' '}
                <small>{review.senderId}</small>
              </div>
            </>
          )}
        </div>
        {raw ? (
          <pre className="sky-send-source">{review.text}</pre>
        ) : (
          <RenderedHtml html={html} className="sky-send-message sky-rendered" />
        )}
      </div>
      <div className="sky-dialog-footer sky-send-footer">
        <Button size="sm" onClick={() => setRaw(!raw)}>
          {raw ? 'Formatted' : 'View source'}
        </Button>
        <div>
          <Button disabled={busy} onClick={back}>
            Back
          </Button>
          <Button variant="delivery" disabled={disabled} loading={busy} onClick={confirm}>
            {review.provider === 'slack' && review.thread ? 'Reply in thread' : `Send via ${app}`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function SendMessage({
  chatId,
  draft,
  disabled,
  delivery,
}: {
  chatId: string
  draft: WritingDraftView
  disabled: boolean
  delivery: MessageDelivery
}) {
  const [menu, setMenu] = useState<'service' | 'target'>()
  const selected = delivery.serviceFor(draft.id)
  const [drafting, setDrafting] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedThread, setSelectedThread] = useState<Recipient>()
  const [form, setForm] = useState<EmailForm>()
  const email = selected ? selected !== 'slack' : /mail/i.test(draft.input.medium)
  const { accounts, slack, mailError, slackError } = useMessageConnections(menu, email)
  const suggested = useEmailAccount(
    draftPath(chatId, draft.id),
    draft.revision,
    email && !selected && !disabled,
    accounts?.length === 1 ? accounts[0]?.email : undefined,
  )
  const service = selected ?? (email ? (suggested.account ?? 'gmail') : 'slack')
  const from = accounts?.find((row) => row.email === service)
  const connected = slack?.installed && slack.ok ? slack : undefined
  const sender = email ? from?.email : connected?.userId
  const canSend = email ? from?.sending : connected?.sending
  const serviceName = email ? 'Gmail' : 'Slack'
  const label = email ? (service === 'gmail' ? 'Email' : service) : 'Slack'
  const state = delivery.forDraft(draft)
  const preview = state?.preview
  const review = preview?.review
  const confirming = preview?.action === 'send'
  const current = currentDraftVersion(draft)
  const receipt = state?.result
  const persisted =
    receipt?.url &&
    [current.slackDrafts, current.gmailDrafts, current.deliveries].some((copies) =>
      copies?.some((copy) => copy.url === receipt.url),
    )
  const connectionError = email
    ? mailError || (accounts && !accounts.length ? 'Connect a Google account with Mail access.' : '')
    : slackError ||
      (slack && !slack.installed
        ? 'Connect Slack to continue.'
        : slack?.installed && !slack.ok
          ? slack.error
          : connected && !sender
            ? 'Check your signed-in Slack account.'
            : '')
  const chooseService = (value: string) => {
    if (service !== value) {
      setQuery('')
      setSelectedThread(undefined)
    }
    delivery.chooseService(draft.id, value)
    setDrafting(false)
    setMenu(undefined)
    delivery.dismiss()
  }
  const openTarget = () => {
    setDrafting(false)
    if (email && !form) setForm(delivery.initialEmail(draft))
    delivery.dismiss()
    setMenu('target')
  }
  const submitEmail = ({ to, cc, bcc, subject }: EmailForm, saveDraft: boolean) => {
    if (!sender || !email || disabled || (!canSend && !saveDraft) || !to.length) return
    setMenu(undefined)
    void delivery.run(draft, {
      sender,
      destination: {
        kind: 'gmail',
        account: sender,
        subject: subject.trim(),
        to: to.length === 1 ? to[0]! : to,
        ...(cc.length && { cc }),
        ...(bcc.length && { bcc }),
      },
      saveDraft,
    })
  }
  const select = (recipient: Recipient) => {
    const { kind, id } = recipient
    const slackSelf = kind === 'self' && id === sender
    if (!sender || email || kind === 'gmail' || disabled || (!canSend && !drafting && !slackSelf)) return
    if (recipient.thread) {
      setSelectedThread(recipient)
      setQuery('')
    }
    setMenu(undefined)
    void delivery.run(draft, {
      recipient,
      destination: kind === 'self' ? { kind } : { kind, to: id, replyTo: recipient.thread?.url },
      sender,
      workspace: connected?.workspace,
      saveDraft: drafting,
    })
  }
  const returnToPicker = () => {
    if (delivery.busy) return
    delivery.dismiss()
    setMenu('target')
  }

  return (
    <>
      <div ref={suggested.ref} className="sky-send" role="group" aria-label="Message delivery">
        <Menu
          position="top-end"
          width={300}
          radius="lg"
          shadow="md"
          opened={menu === 'service'}
          onChange={(open) => setMenu(open ? 'service' : undefined)}
        >
          <Menu.Target>
            <UnstyledButton
              className="sky-send-service"
              disabled={disabled}
              aria-label={`Send via ${label}`}
              title={!email && connected?.team ? connected.team : label}
            >
              <ServiceLogo service={serviceName} />
              <span className="sky-send-name">{label}</span>
              {down}
            </UnstyledButton>
          </Menu.Target>
          <Menu.Dropdown className="sky-send-menu">
            <Menu.Item
              leftSection={<ServiceLogo service="slack" />}
              rightSection={!email && '✓'}
              aria-label="Slack"
              onClick={() => chooseService('slack')}
            >
              Slack
            </Menu.Item>
            <Menu.Divider />
            {accounts?.map(({ email: address }) => (
              <Menu.Item
                key={address}
                leftSection={<ServiceLogo service="gmail" />}
                rightSection={from?.email === address && '✓'}
                aria-label={`Email · ${address}`}
                onClick={() => chooseService(address)}
              >
                {address}
              </Menu.Item>
            ))}
            {mailError || accounts?.length === 0 ? (
              <Menu.Item
                component="a"
                href="/settings/connections/google"
                target="_blank"
                rel="noopener noreferrer"
                leftSection={<ServiceLogo service="gmail" />}
              >
                {mailError || 'Connect email'} ↗
              </Menu.Item>
            ) : (
              !accounts && <Menu.Label>Loading email accounts…</Menu.Label>
            )}
          </Menu.Dropdown>
        </Menu>
        <Popover
          position="top-end"
          offset={7}
          preventPositionChangeWhenVisible={false}
          middlewares={{ shift: { padding: 10, crossAxis: true } }}
          width={email ? 430 : draft.input.slackReplyTo || selectedThread ? 385 : 340}
          radius="lg"
          shadow="md"
          trapFocus
          returnFocus
          withRoles={false}
          opened={menu === 'target' || (!!preview && !confirming)}
          onChange={(open) => {
            if (open) openTarget()
            else {
              setMenu(undefined)
              if (preview && !confirming) delivery.dismiss()
            }
          }}
        >
          <Popover.Target>
            <UnstyledButton
              className="sky-send-target"
              disabled={disabled}
              aria-busy={!!state?.pending}
              aria-label={state?.pending}
              title={state?.pending}
              aria-expanded={menu === 'target' || (!!preview && !confirming)}
              onClick={() => {
                if (menu === 'target' || preview) {
                  setMenu(undefined)
                  delivery.dismiss()
                } else openTarget()
              }}
            >
              {state?.pending && <Loader className="sky-send-loading" size={16} color="currentColor" />}
              <span>Send to…</span>
              {down}
            </UnstyledButton>
          </Popover.Target>
          <Popover.Dropdown className="sky-send-menu" role="group" tabIndex={-1} aria-label="Destination" p={7}>
            {review && !confirming && review.provider === 'slack' ? (
              <>
                <UnstyledButton className="sky-send-row sky-send-back" onClick={returnToPicker}>
                  ← Create draft for…
                </UnstyledButton>
                <UnstyledButton className="sky-send-row" disabled={disabled} onClick={() => void delivery.run(draft)}>
                  <span>
                    {review.label}
                    <small>
                      {review.targetId} · {new URL(review.workspace).hostname}
                    </small>
                    {review.thread && <small>Reply in thread · “{review.thread.excerpt}”</small>}
                  </span>
                </UnstyledButton>
              </>
            ) : connectionError ? (
              <p role="alert">
                {connectionError}{' '}
                <a
                  target="_blank"
                  rel="noopener noreferrer"
                  href={`/settings/connections/${email ? 'google' : 'slack'}`}
                >
                  Settings ↗
                </a>
              </p>
            ) : !sender && email && accounts?.length && !suggested.pending ? (
              <>
                <p>
                  {service === 'gmail'
                    ? 'Choose a sending account'
                    : `${service} is unavailable. Choose another account.`}
                </p>
                {accounts.map(({ email }) => (
                  <UnstyledButton
                    key={email}
                    className="sky-send-row"
                    onClick={() => {
                      delivery.chooseService(draft.id, email)
                      setQuery('')
                    }}
                  >
                    <ServiceLogo service="gmail" />
                    <span>{email}</span>
                  </UnstyledButton>
                ))}
              </>
            ) : !sender ? (
              <p role="status">Checking {serviceName}…</p>
            ) : email ? (
              <EmailPicker
                sender={sender}
                canSend={!!canSend}
                hint={draft.input.recipient}
                form={form ?? delivery.initialEmail(draft)}
                onChange={setForm}
                onSubmit={submitEmail}
              />
            ) : (
              <RecipientPicker
                path={draftPath(chatId, state?.savedId ?? draft.id)}
                sender={sender}
                workspace={connected?.workspace}
                replyTo={draft.input.slackReplyTo}
                selectedThread={selectedThread}
                canSend={!!canSend}
                hint={draft.input.recipient}
                drafting={drafting}
                onDrafting={setDrafting}
                query={query}
                onQuery={setQuery}
                onSelect={select}
              />
            )}
          </Popover.Dropdown>
        </Popover>
      </div>
      {receipt && !persisted && (
        <div role={receipt.error ? 'alert' : 'status'} className="sky-send-result">
          {receipt.error && receipt.message}
          {receipt.url && (
            <a href={receipt.url} target="_blank" rel="noopener noreferrer">
              {receipt.error ? 'Open conversation in Slack' : receipt.message} ↗
            </a>
          )}
        </div>
      )}
      {confirming && review && (
        <SendReview
          review={review}
          busy={!!state?.pending}
          disabled={disabled}
          cancel={delivery.dismiss}
          back={returnToPicker}
          confirm={() => void delivery.run(draft)}
        />
      )}
    </>
  )
}
