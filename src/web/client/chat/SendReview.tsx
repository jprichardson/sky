import { Button, Modal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useState, useMemo } from 'react'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { addressLabel } from '#lib/messaging/email.ts'
import type { Review } from '#lib/messaging/send.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { chatLinkHref, onChatLinkClick } from './chatLinks.ts'
import { SlackMentionPreview } from './SlackMentionPreview.tsx'
import './SendMessage.css'

export function SendReview({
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
  const recipient = review.provider === 'gmail' ? addressLabel(review.to) : review.label
  useDialogTitle('sky · ' + (saveDraft ? 'Review draft' : 'Review message') + ' · ' + recipient + ' · ' + app)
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
