import { Button } from '@mantine/core'
import type { DayMoon } from '#lib/needsResponse/store.ts'
import type { DaySummary, SummaryPassage } from '../../../service/handler/day/summary.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { MoonMark } from '../moon/MoonMark.tsx'
import { StreakSun } from '../streaks/StreakSun.tsx'

function Passage({ passage, className }: { passage: SummaryPassage; className: string }) {
  return (
    <>
      <RenderedHtml html={passage.html} className={className} />
      {passage.sources.length > 0 && (
        <div className="sky-summary-sources" aria-label="Sources">
          {passage.sources.map((source) => (
            <a key={source.href} href={source.href}>
              {source.label}
              <span aria-hidden="true">↗</span>
            </a>
          ))}
        </div>
      )}
    </>
  )
}

export function DaySummaryView({
  summary,
  weekday,
  ymd,
  moon,
  onNavigate,
  canRefresh = false,
  refreshing = false,
  refreshError = null,
  onRefresh,
}: {
  summary: DaySummary
  weekday: string
  /** The day itself; with it, a day that kept every streak opens with its sun */
  ymd?: string
  /** Set when everyone who wrote that day got an answer: the day opens under its moon */
  moon?: DayMoon
  onNavigate?: (path: string) => void
  canRefresh?: boolean
  refreshing?: boolean
  refreshError?: string | null
  onRefresh?: () => void
}) {
  const document = summary.documentHtml !== null
  return (
    <article className="sky-day-summary" aria-label={`${weekday} summary`}>
      {canRefresh && (summary.stale || refreshError) && (
        <div className="sky-summary-stale" role="status">
          <div className="sky-summary-stale-copy">
            <strong>
              {refreshError ? 'Could not refresh summary' : 'New activity since this summary was written'}
            </strong>
            <span>
              {refreshError ?? 'Late meeting notes, recaps, or edits landed on this day. Refresh to include them.'}
            </span>
          </div>
          {onRefresh && (
            <Button size="sm" variant="secondary" loading={refreshing} onClick={onRefresh}>
              {refreshing ? 'Refreshing…' : 'Refresh summary'}
            </Button>
          )}
        </div>
      )}
      <header className="sky-summary-opening">
        {ymd &&
          onNavigate &&
          (moon ? (
            <MoonMark key={ymd} ymd={ymd} moon={moon} onNavigate={onNavigate} />
          ) : (
            <StreakSun ymd={ymd} onNavigate={onNavigate} />
          ))}
        <div className="sky-summary-kicker">
          <span className="sky-summary-kicker-line" aria-hidden="true" />
          <span>The day, remembered</span>
          {summary.location && <span className="sky-summary-location">{summary.location}</span>}
        </div>
        <h1>{summary.headline || (document ? 'Daily summary' : `${weekday}, remembered`)}</h1>
        {!document && <Passage passage={summary.opening} className="sky-summary-story" />}
      </header>

      <div className="sky-summary-rest">
        {document &&
          (summary.documentHtml ? (
            <RenderedHtml html={summary.documentHtml} className="sky-summary-document" />
          ) : (
            <p className="sky-summary-empty">
              This summary is empty. Open the file to add to it, or visit the day record.
            </p>
          ))}

        {summary.moments.length > 0 && (
          <section className="sky-summary-moments" aria-labelledby="sky-summary-moments-title">
            <h2 id="sky-summary-moments-title">Meaningful moments</h2>
            <div className="sky-summary-moment-grid" data-count={summary.moments.length}>
              {summary.moments.map((moment, index) => (
                <section className="sky-summary-moment" key={index}>
                  <div className="sky-summary-moment-top">
                    <span className="sky-summary-moment-mark" aria-hidden="true">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    {moment.when && <span className="sky-summary-moment-time">{moment.when}</span>}
                    <span className="sky-summary-moment-line" aria-hidden="true" />
                  </div>
                  <h3>{moment.title}</h3>
                  <Passage passage={moment} className="sky-summary-moment-prose" />
                </section>
              ))}
            </div>
          </section>
        )}

        <footer className="sky-summary-file">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Zm0 0v15" />
          </svg>
          <div className="sky-summary-file-copy">
            <strong>The rest of {weekday} is here.</strong>
            <span>Decisions, commitments, insights, and the complete record.</span>
          </div>
          <div className="sky-summary-file-actions">
            {canRefresh && onRefresh && (
              <Button size="sm" variant="subtle" loading={refreshing} onClick={onRefresh}>
                {refreshing ? 'Refreshing…' : 'Refresh summary'}
              </Button>
            )}
            <a className="sky-summary-read-full" href={fileHref(summary.path)}>
              <span>
                Read full summary <span aria-hidden="true">↗</span>
              </span>
              <small>summary.md</small>
            </a>
          </div>
        </footer>
      </div>
    </article>
  )
}
