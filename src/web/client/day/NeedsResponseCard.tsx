import { Button, UnstyledButton } from '@mantine/core'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { MoonBanner, type MoonBannerHandle } from '../moon/MoonBanner.tsx'
import { Moonrise } from '../moon/Moonrise.tsx'
import { useMoonrise } from '../moon/useMoonrise.ts'
import { ResponseScoreLink } from '../responseScore/ResponseScoreLink.tsx'
import { ScoreDots } from '../responseScore/ScoreDots.tsx'
import { Block, Cross } from './day.tsx'
import { ItemHelpButton } from './dayItemHelp.tsx'
import { MissedRepliesDialog } from './MissedRepliesDialog.tsx'
import { ReplyActivity } from './ReplyActivity.tsx'
import { ReplyDialog } from './ReplyDialog.tsx'
import { ServiceLogo } from './ServiceLogo.tsx'
import { revealOpacity, useSwipeToDelete } from './swipe.ts'
import { type NeedsResponseDismissKind, useNeedsResponse } from './useNeedsResponse.ts'
import './NeedsResponseCard.css'

function formatWaitingAge(ageHours: number): string {
  if (ageHours < 1) return `${Math.max(1, Math.round(ageHours * 60))}m`
  if (ageHours < 24) return `${Math.round(ageHours)}h`
  return `${Math.round(ageHours / 24)}d`
}

/** A message that drops within this many minutes is called out in the card's head. */
const SOON_MINUTES = 180

function untilText(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, minutes)} min`
  if (minutes < 36 * 60) return `${Math.round(minutes / 60)} h`
  return `${Math.round(minutes / (24 * 60))} days`
}

/** What the dots mean, in words, for the pointer and for screen readers. */
function worthNote(item: NeedsResponseItem): string {
  const waited = `Waiting ${formatWaitingAge(item.ageHours)}.`
  if (item.dropsInMinutes === null) return `${waited} A reply earns nothing now.`
  return `${waited} A reply earns ${item.points} now, ${item.points - 20} in ${untilText(item.dropsInMinutes)}.`
}

function compactContextLabel(label: string | undefined): string | undefined {
  if (!label) return undefined
  const trimmed = label.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('#')) return trimmed
  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length > 2) return `Group (${parts.length})`
  return trimmed
}

function TickIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M2 6.5l2.5 2.5L10 3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function NeedsResponseRow({
  item,
  removing,
  onClear,
  onOpenInApp,
  reply,
}: {
  reply: (item: NeedsResponseItem) => void
  item: NeedsResponseItem
  removing: boolean
  /** `from` is where the tick sits, for the star it becomes */
  onClear: (item: NeedsResponseItem, how: NeedsResponseDismissKind, from?: DOMRect) => void
  onOpenInApp: (item: NeedsResponseItem) => void
}) {
  const swipe = useSwipeToDelete(() => onClear(item, 'dismissed'))
  useEffect(() => {
    if (removing) swipe.close()
  }, [removing])

  const contextLabel = compactContextLabel(item.contextLabel)
  const content = (
    <>
      <span className="sky-nr-sender">{item.sender}</span>
      <span className="sky-nr-copy">
        {contextLabel && <span className="sky-nr-context">{contextLabel}</span>}
        {item.urgency === 'low' && <span className="sky-nr-context">Flexible</span>}
        {item.urgency === 'high' && <span className="sky-nr-context sky-nr-urgent">Time-sensitive</span>}
        {item.summary && <span className="sky-nr-summary">{item.summary}</span>}
      </span>
    </>
  )

  return (
    <div className="sky-prow sky-irow sky-nr-row" data-phase={removing ? 'removed' : undefined} ref={swipe.ref}>
      {swipe.offset < 0 && (
        <div className="sky-irow-back" style={{ width: -swipe.offset }}>
          <button
            type="button"
            className="sky-irow-delete"
            style={{ opacity: revealOpacity(swipe.offset) }}
            tabIndex={swipe.open ? 0 : -1}
            onClick={swipe.commit}
          >
            Dismiss
          </button>
        </div>
      )}
      <div
        className="sky-irow-front"
        data-dragging={swipe.dragging || undefined}
        style={swipe.offset ? { transform: `translateX(${swipe.offset}px)` } : undefined}
        onClickCapture={(event) => {
          if (!swipe.open) return
          event.preventDefault()
          event.stopPropagation()
          swipe.close()
        }}
        {...(removing ? {} : swipe.handlers)}
      >
        <button
          type="button"
          className="sky-check"
          aria-label={`Mark ${item.sender} responded`}
          aria-pressed={removing}
          disabled={removing}
          onClick={(event) => onClear(item, 'responded', event.currentTarget.getBoundingClientRect())}
        >
          <span className="sky-check-box" data-on={removing}>
            {removing && <TickIcon />}
          </span>
        </button>
        <ServiceLogo service={item.source} />
        {item.href ? (
          <a className="sky-ptext sky-nr-link" href={item.href} target="_blank" rel="noopener noreferrer">
            {content}
          </a>
        ) : item.openInApp === 'beeper' ? (
          <button type="button" className="sky-ptext sky-nr-link" onClick={() => onOpenInApp(item)}>
            {content}
          </button>
        ) : item.savedPath ? (
          <a className="sky-ptext sky-nr-link" href={fileHref(item.savedPath)}>
            {content}
          </a>
        ) : (
          <span className="sky-ptext sky-nr-link">{content}</span>
        )}
        <span className="sky-item-actions">
          <ItemHelpButton item={item} disabled={removing} />
          <button
            type="button"
            className="sky-x"
            aria-label={`Dismiss ${item.sender}`}
            title="Dismiss"
            disabled={removing}
            onClick={() => onClear(item, 'dismissed')}
          >
            <Cross />
          </button>
        </span>
        <UnstyledButton
          className="sky-nr-reply"
          aria-label={'Reply to ' + item.sender}
          title={'Reply to ' + item.sender + ' with Ghostwriter'}
          disabled={removing}
          onClick={() => reply(item)}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M10 6 4 12l6 6M4 12h11a5 5 0 0 1 5 5v2" />
          </svg>
        </UnstyledButton>
        <span className="sky-nr-age">{formatWaitingAge(item.ageHours)}</span>
        <span className="sky-nr-dots" title={worthNote(item)}>
          <ScoreDots points={item.points} />
        </span>
      </div>
    </div>
  )
}

/** Today's cross-app queue of messages awaiting a reply. */
export function NeedsResponseCard({
  enabled,
  navigate,
  onUndoActive,
}: {
  enabled: boolean
  navigate: (path: string) => void
  onUndoActive: (active: boolean) => void
}) {
  const {
    items,
    hasMissed,
    stats,
    reload,
    onAdded,
    todayPoints,
    weekPoints,
    tonight,
    removing,
    undo,
    openError,
    clearItem,
    revertUndo,
    holdUndo,
    openInApp,
  } = useNeedsResponse(enabled)
  const [reply, setReply] = useState<NeedsResponseItem>()
  const [sent, setSent] = useState('')
  useEffect(() => {
    if (!enabled) {
      setReply(undefined)
      setSent('')
    }
  }, [enabled])
  useEffect(() => {
    if (!sent) return
    const timer = setTimeout(() => setSent(''), 6000)
    return () => clearTimeout(timer)
  }, [sent])
  const onSent = useCallback(() => {
    if (reply) setSent('Replied to ' + reply.sender + ' on ' + reply.source)
    setReply(undefined)
    void reload()
  }, [reply, reload])
  const [showAll, setShowAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const undoActive = enabled && Boolean(undo)
  useEffect(() => {
    if (!undoActive) return
    onUndoActive(true)
    return () => onUndoActive(false)
  }, [undoActive, onUndoActive])

  // Tonight's moon waits on the messages that came in today. Once the day has one, they come first.
  const banner = useRef<MoonBannerHandle>(null)
  const place = useCallback(() => banner.current?.place() ?? null, [])
  const ofToday = items.filter((item) => item.today)
  const moonrise = useMoonrise(tonight, tonight && ofToday.length)
  useEffect(() => (moonrise.open ? holdUndo() : undefined), [moonrise.open, holdUndo])
  const showMoon = tonight !== null && (ofToday.length > 0 || tonight.answered > 0)

  // With points earned this week the card stays even when nothing is waiting: it holds the only link to the score.
  const scoring = weekPoints > 0
  const showCard =
    items.length > 0 || scoring || hasMissed || adding || showMoon || !!stats?.total || !!stats?.delegating
  if (!enabled || (!showCard && !undo && !reply && !sent)) return null

  const ordered = showMoon ? [...ofToday, ...items.filter((item) => !item.today)] : items
  const visible = showAll ? ordered : ordered.slice(0, 5)
  const clear = (item: NeedsResponseItem, how: NeedsResponseDismissKind, from?: DOMRect) => {
    if (how === 'responded' && item.today && from) banner.current?.send(from)
    void clearItem(item, how)
  }
  const mini = items.length > 0 ? `${items.length > 5 && !showAll ? 'Top 5 · ' : ''}${items.length} waiting` : undefined

  const soon = items.filter((item) => item.dropsInMinutes !== null && item.dropsInMinutes <= SOON_MINUTES).length

  return (
    <>
      {showCard && (
        <Block
          head="Needs response"
          mini={mini}
          action={
            <>
              {soon > 0 && (
                <span className="sky-nr-soon">
                  {soon} {soon === 1 ? 'loses' : 'lose'} points within 3 hours
                </span>
              )}
              <ResponseScoreLink points={todayPoints} navigate={navigate} />
            </>
          }
          className="sky-needs-response"
        >
          {openError && (
            <p className="sky-nr-error" role="alert">
              {openError}
            </p>
          )}
          {showMoon && <MoonBanner ref={banner} tonight={tonight} left={ofToday.length} onOpen={moonrise.show} />}
          {items.length === 0 && !showMoon && <p className="sky-nr-clear">No replies flagged.</p>}
          <div className="sky-nr-list">
            {visible.map((item, index) => (
              <Fragment key={item.id}>
                {showMoon && !item.today && (index === 0 || visible[index - 1].today) && (
                  <p className="sky-nr-older">From before today. These don’t count against tonight.</p>
                )}
                <NeedsResponseRow
                  item={item}
                  removing={Boolean(removing[item.id])}
                  onClear={clear}
                  onOpenInApp={openInApp}
                  reply={setReply}
                />
              </Fragment>
            ))}
          </div>
          {stats && (
            <ReplyActivity
              stats={stats}
              reload={reload}
              open={(id) => setReply(items.find((item) => item.id === id))}
            />
          )}
          <div className="sky-nr-footer">
            {items.length > 5 && (
              <UnstyledButton
                className="sky-todos-disclosure"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                <span aria-hidden="true">{showAll ? '⌄' : '›'}</span>
                {showAll ? 'Show top 5' : `Show ${items.length - 5} more`}
              </UnstyledButton>
            )}
            {hasMissed && (
              <Button variant="primary-quiet" size="compact-sm" onClick={() => setAdding(true)}>
                Add a missed reply
              </Button>
            )}
          </div>
        </Block>
      )}
      {reply && (
        <ReplyDialog
          key={JSON.stringify([reply.id, reply.version])}
          item={reply}
          items={ordered}
          close={() => setReply(undefined)}
          select={setReply}
          open={openInApp}
          onSent={onSent}
        />
      )}
      {sent && !undo && (
        <div className="sky-undo sky-nr-undo" role="status">
          <span className="sky-undo-text">{sent}</span>
          <button type="button" className="sky-undo-btn" onClick={() => setSent('')}>
            Dismiss
          </button>
        </div>
      )}
      {moonrise.open && tonight && <Moonrise tonight={tonight} place={place} onClose={moonrise.close} />}
      {adding && (
        <MissedRepliesDialog
          onClose={() => setAdding(false)}
          onAdded={(list) => {
            onAdded(list)
            setShowAll(true)
            setAdding(false)
          }}
        />
      )}
      {undo && (
        <div className="sky-undo sky-nr-undo" key={undo.key}>
          <span className="sky-undo-tick" data-how={undo.how === 'dismissed' ? 'deleted' : 'cleared'}>
            {undo.how === 'dismissed' ? <Cross /> : <TickIcon />}
          </span>
          <span className="sky-undo-text">
            {undo.how === 'dismissed' ? 'Dismissed' : 'Responded'} — {undo.sender}
          </span>
          <button type="button" className="sky-undo-btn" onClick={revertUndo}>
            Undo
          </button>
          <span className="sky-undo-track">
            <span className="sky-undo-fill" />
          </span>
        </div>
      )}
    </>
  )
}
