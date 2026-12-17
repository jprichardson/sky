import { Button, Loader, Menu, Modal, Popover, UnstyledButton } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useMemo, useState } from 'react'
import type { BeeperRecipient, BeeperReply } from '#lib/beeper/destinations.ts'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { addressLabel } from '#lib/messaging/email.ts'
import type { Review } from '#lib/messaging/send.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { BeeperReceipt } from '../writing/BeeperReceipt.tsx'
import { BeeperPicker } from './BeeperPicker.tsx'
import { chatLinkHref, onChatLinkClick } from './chatLinks.ts'
import { EmailPicker } from './EmailPicker.tsx'
import type { EmailForm } from './emailRecipients.ts'
import { RecipientPicker } from './RecipientPicker.tsx'
import { SlackMentionPreview } from './SlackMentionPreview.tsx'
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
  saveDraft,
  chooseMention,
  busy,
  disabled,
  cancel,
  back,
  confirm,
}: {
  review: Review
  saveDraft: boolean
  chooseMention: (index: number, personId: string) => void
  busy: boolean
  disabled: boolean
  cancel: () => void
  back: () => void
  confirm: () => void
}) {
  const [raw, setRaw] = useState(false)
  const phone = useMediaQuery('(max-width: 600px)')
  const mentions = review.provider === 'slack' ? review.mentions : undefined
  const unresolved = mentions?.some((mention) => !mention.selected)
  const html = useMemo(() => (mentions?.length ? '' : renderStatic(review.text, chatLinkHref)), [review.text, mentions])
  const app = review.provider === 'gmail' ? 'Gmail' : review.provider === 'beeper' ? review.network : 'Slack'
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
          <ServiceLogo service={app} /> {saveDraft ? 'Review Slack draft' : 'Review message'}
        </span>
      }
      onClose={cancel}
    >
      <div className="sky-send-scroll" tabIndex={0} onClick={onChatLinkClick}>
        <div className="sky-send-address">
          {review.provider === 'beeper' ? (
            <>
              <div>
                <span>To</span> <strong>{review.label}</strong> <small>{review.detail}</small>
              </div>
              <div>
                <span>From</span> {review.sender} · {review.network} via Beeper
              </div>
              {review.reply && (
                <div>
                  <span>Reply to</span> {review.reply.author} · “{review.reply.excerpt}”
                </div>
              )}
              {review.attachment && (
                <div>
                  <span>File</span> {review.attachment.name} · {Math.ceil(review.attachment.size / 1024)} KB
                </div>
              )}
            </>
          ) : review.provider === 'gmail' ? (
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
              {review.replyTo && (
                <div>
                  <span>Thread</span>
                  <a
                    href={gmailThreadUrl(review.account, review.replyTo.threadId)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Original email ↗
                  </a>
                </div>
              )}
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
              ) : (
                <div>
                  <span>Via</span>
                  {review.memberIds
                    ? 'Main group DM'
                    : /^[UW]/.test(review.targetId)
                      ? 'Direct message'
                      : 'Main channel'}
                </div>
              )}
              <div>
                <span>From</span> {review.sender} · {new URL(review.workspace).hostname}{' '}
                <small>{review.senderId}</small>
              </div>
            </>
          )}
        </div>
        {mentions?.length ? (
          <SlackMentionPreview text={review.text} mentions={mentions} busy={busy} raw={raw} choose={chooseMention} />
        ) : raw ? (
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
          <Button variant="delivery" disabled={disabled || unresolved} loading={busy} onClick={confirm}>
            {saveDraft
              ? 'Create draft'
              : (review.provider === 'slack' && review.thread) || (review.provider === 'gmail' && review.replyTo)
                ? 'Reply in thread'
                : `Send via ${app}`}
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
  const [replyForm, setReplyForm] = useState<EmailForm>()
  const [separateEmail, setSeparateEmail] = useState(false)
  const source = draft.input.gmailReplyTo
  const [file, setFile] = useState<File>()
  const medium = draft.input.medium
  const network = medium.match(
    /\b(Beeper|Signal|iMessage|SMS|WhatsApp|Telegram|Discord|Messenger|Instagram|LinkedIn|Google Messages|Google Voice|Google Chat|Viber|WeChat|LINE|Tumblr|X DM)\b/i,
  )?.[0]
  const viaBeeper = selected ? selected.startsWith('beeper:') : !source && !!network
  const email = !viaBeeper && (selected ? selected !== 'slack' : !!source || /mail/i.test(medium))
  const { accounts, slack, mailError, slackError, beeper, beeperError } = useMessageConnections(menu, email, viaBeeper)
  const candidates = beeper?.filter((row) => network?.toLowerCase() === row.network.toLowerCase())
  const beeperFrom = viaBeeper
    ? selected
      ? beeper?.find((row) => 'beeper:' + row.id === selected)
      : candidates?.length === 1
        ? candidates[0]
        : undefined
    : undefined
  const suggested = useEmailAccount(
    draftPath(chatId, draft.id),
    draft.revision,
    email && (!selected || !!source) && !disabled,
    accounts?.length === 1 ? accounts[0]?.email : undefined,
    source,
  )
  const replying = !!source && !separateEmail
  const reply = replying ? suggested.reply : undefined
  const envelope = reply && (replyForm ?? { to: [reply.to], cc: [], bcc: [], subject: reply.subject })
  const service =
    selected ?? (viaBeeper ? 'beeper:' + (beeperFrom?.id ?? '') : email ? (suggested.account ?? 'gmail') : 'slack')
  const from = accounts?.find((row) => row.email.toLowerCase() === service.toLowerCase())
  const connected = slack?.installed && slack.ok ? slack : undefined
  const sender = viaBeeper ? beeperFrom?.id : email ? from?.email : connected?.userId
  const canSend = viaBeeper ? beeperFrom?.sending : email ? from?.sending : connected?.sending
  const serviceName = viaBeeper ? (beeperFrom?.network ?? network ?? 'Beeper') : email ? 'Gmail' : 'Slack'
  const label = email ? (service === 'gmail' ? 'Email' : service) : serviceName
  const state = delivery.forDraft(draft)
  const preview = state?.preview
  const review = preview?.review
  const confirming = preview?.action === 'send' || (review?.provider === 'slack' && !!review.mentions?.length)
  const current = currentDraftVersion(draft)
  const receipt = state?.result
  const persisted = receipt?.beeperChat
    ? current.beeperDrafts?.some((copy) => copy.id === receipt.beeperChat) ||
      current.deliveries?.some(
        (copy) => copy.provider === 'beeper' && copy.target === receipt.beeperChat && copy.beeperMessageID,
      )
    : receipt?.url &&
      [current.slackDrafts, current.gmailDrafts, current.deliveries].some((copies) =>
        copies?.some((copy) => copy.url === receipt.url),
      )
  const connectionError = viaBeeper
    ? beeperError ||
      (beeperFrom?.status && !/^(connected|backfilling|unknown)$/i.test(beeperFrom.status)
        ? `Check ${beeperFrom.network} in Beeper Desktop.`
        : '')
    : email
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
      setFile(undefined)
    }
    delivery.chooseService(draft.id, value)
    setDrafting(false)
    setMenu(undefined)
    delivery.dismiss()
  }
  const openTarget = () => {
    setDrafting(false)
    setFile(undefined)
    if (viaBeeper) setQuery(draft.input.recipient)
    if (email && !source && !form) setForm(delivery.initialEmail(draft))
    delivery.dismiss()
    setMenu('target')
  }
  const submitEmail = ({ to, cc, bcc, subject }: EmailForm, saveDraft: boolean) => {
    if (!sender || !email || disabled || (!canSend && !saveDraft) || !to.length) return
    if (replying && (!reply || reply.account !== sender)) return
    setMenu(undefined)
    void delivery.run(draft, {
      sender,
      destination: {
        kind: 'gmail',
        account: sender,
        subject: subject.trim(),
        ...(reply && { replyTo: { threadId: reply.threadId, messageId: reply.messageId } }),
        to: to.length === 1 ? to[0]! : to,
        ...(cc.length && { cc }),
        ...(bcc.length && { bcc }),
      },
      saveDraft,
    })
  }
  const selectBeeper = (chat: BeeperRecipient, reply?: BeeperReply) => {
    if (!beeperFrom || disabled || (!canSend && !drafting)) return
    setMenu(undefined)
    void delivery.run(draft, {
      sender: beeperFrom.id,
      destination: { kind: 'beeper', account: beeperFrom.id, to: chat.id, replyTo: reply?.id },
      saveDraft: drafting,
      beeper: { account: beeperFrom, chat, reply, file },
    })
  }
  const select = (recipient: Recipient) => {
    const { kind, id } = recipient
    const slackSelf = kind === 'self' && id === sender
    if (!sender || email || kind === 'gmail' || disabled || (!canSend && !drafting && !slackSelf)) return
    if (recipient.thread && kind === 'dm') {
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
              title={viaBeeper ? (beeperFrom?.identity ?? label) : !email && connected?.team ? connected.team : label}
            >
              <ServiceLogo service={serviceName} />
              <span className="sky-send-name">{label}</span>
              {down}
            </UnstyledButton>
          </Menu.Target>
          <Menu.Dropdown className="sky-send-menu">
            <Menu.Item
              leftSection={<ServiceLogo service="slack" />}
              rightSection={service === 'slack' && '✓'}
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
            <Menu.Divider />
            {beeper?.length ? <Menu.Label>Beeper</Menu.Label> : null}
            {beeper?.map((row) => (
              <Menu.Item
                key={row.id}
                leftSection={<ServiceLogo service={row.network} />}
                aria-label={[row.network, row.identity].filter(Boolean).join(' · ')}
                rightSection={beeperFrom?.id === row.id && '✓'}
                onClick={() => chooseService('beeper:' + row.id)}
              >
                {row.network}
                {row.identity && <small className="sky-beeper-identity">{row.identity}</small>}
              </Menu.Item>
            ))}
            {beeperError ? (
              <Menu.Item
                component="a"
                href="/settings/connections/beeper"
                target="_blank"
                rel="noopener noreferrer"
                leftSection={<ServiceLogo service="Beeper" />}
              >
                {beeperError} ↗
              </Menu.Item>
            ) : (
              !beeper && <Menu.Label>Loading Beeper accounts…</Menu.Label>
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
              <span>{email && replying ? 'Reply…' : 'Send to…'}</span>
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
                  href={`/settings/connections/${viaBeeper ? 'beeper' : email ? 'google' : 'slack'}`}
                >
                  Settings ↗
                </a>
              </p>
            ) : viaBeeper && beeperFrom ? (
              <BeeperPicker
                key={beeperFrom.id}
                path={draftPath(chatId, state?.savedId ?? draft.id)}
                account={beeperFrom}
                drafting={drafting}
                onDrafting={setDrafting}
                query={query}
                onQuery={setQuery}
                file={file}
                onFile={setFile}
                onSelect={selectBeeper}
              />
            ) : viaBeeper && beeper?.length ? (
              <>
                <p>{selected ? 'This account is unavailable. Choose a Beeper account.' : 'Choose a Beeper account'}</p>
                {beeper.map((row) => (
                  <UnstyledButton
                    key={row.id}
                    className="sky-send-row"
                    onClick={() => {
                      delivery.chooseService(draft.id, 'beeper:' + row.id)
                      setQuery(draft.input.recipient)
                      setFile(undefined)
                    }}
                  >
                    <ServiceLogo service={row.network} />
                    <span>
                      {row.network}
                      <small>{row.identity}</small>
                    </span>
                  </UnstyledButton>
                ))}
              </>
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
                thread={
                  source && {
                    source,
                    replying,
                    reply,
                    problem: suggested.problem,
                    retry: suggested.retry,
                    toggle: () => {
                      setSeparateEmail(replying)
                      if (replying && !form) setForm(envelope)
                    },
                  }
                }
                form={envelope ?? form ?? delivery.initialEmail(draft)}
                onChange={replying ? setReplyForm : setForm}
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
          {receipt.beeperChat && <BeeperReceipt chat={receipt.beeperChat}>{receipt.message}</BeeperReceipt>}
          {receipt.url && (
            <a href={receipt.url} target="_blank" rel="noopener noreferrer">
              {receipt.error ? 'Open conversation in Slack' : receipt.message} ↗
            </a>
          )}
        </div>
      )}
      {confirming && preview && review && (
        <SendReview
          review={review}
          saveDraft={preview.action === 'save-slack-draft'}
          chooseMention={(index, personId) => void delivery.run(draft, { index, personId })}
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
