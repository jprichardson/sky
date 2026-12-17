import { epochMillisecondsNow, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { plural, sinceLabel } from './settingsBlocks.tsx'

// Render both Git and updater instants in the viewer's local zone, including on phones without Temporal.
const clock = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function AboutTime({ at, format = 'activity' }: { at: number; format?: 'commit' | 'activity' | 'history' }) {
  if (!Number.isFinite(at) || Math.abs(at) > 8.64e15) return null
  const parts = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, value]))
  const date = `${parts.year}-${parts.month}-${parts.day}`
  const time = `${parts.hour}:${parts.minute}:${parts.second}`
  const today = format === 'activity' && date === PlainDate.today().ymd
  const now = epochMillisecondsNow()
  const seconds = Math.floor((now - at) / 1000)
  const age = seconds > 0 && seconds < 60 ? `${plural(seconds, 'second')} ago` : sinceLabel(at, now)
  return (
    <>
      <time dateTime={`${date}T${time}`} title={`${date} ${time} ${clock.resolvedOptions().timeZone}`}>
        {!today && `${date} `}
        {format === 'commit' ? time.slice(0, 5) : time}
      </time>
      {format !== 'commit' && (
        <>
          {' '}
          · <span style={{ whiteSpace: 'nowrap' }}>{age}</span>
        </>
      )}
    </>
  )
}
