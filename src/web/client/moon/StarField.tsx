import { type CSSProperties, useId } from 'react'
import type { Star } from './stars.ts'
import './StarField.css'

/**
 * Stars in their places, one for each answered message. Those from `from` on make an entrance, `stagger`
 * milliseconds apart; the ones before it were already there.
 */
export function StarField({
  stars,
  from = stars.length,
  stagger = 0,
}: {
  stars: readonly Star[]
  from?: number
  stagger?: number
}) {
  const glow = `${useId().replace(/[^\w-]/g, '')}glow`
  return (
    <>
      <defs>
        <radialGradient id={glow}>
          <stop offset="0" stopColor="#ff209e" stopOpacity=".7" />
          <stop offset=".45" stopColor="#ff209e" stopOpacity=".28" />
          <stop offset="1" stopColor="#ff209e" stopOpacity="0" />
        </radialGradient>
      </defs>
      {stars.map(({ x, y, size }, index) => (
        <g key={index} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}>
          <g
            className="sky-star"
            data-new={index >= from || undefined}
            style={stagger ? ({ '--sky-star-wait': `${(index - from) * stagger}ms` } as CSSProperties) : undefined}
          >
            <circle r={size * 5.4} fill={`url(#${glow})`} />
            <circle r={size * 1.25} fill="#ffd9ea" />
          </g>
        </g>
      ))}
    </>
  )
}
