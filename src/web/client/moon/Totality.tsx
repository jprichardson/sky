import { useId } from 'react'
import type { CoronaRay } from './eclipse.ts'
import { MoonSeas } from './MoonSeas.tsx'

/** The dark disc's radius, in a picture 300 across */
const DISC = 62
const LIMB = DISC - 6

/** One streamer of the corona: wide at the rim and drawn out to a point. */
function streamer(angle: number, reach: number, half: number): string {
  const spread = half / LIMB
  const at = (radius: number, turn: number) =>
    `${(Math.cos(angle + turn) * radius).toFixed(1)} ${(Math.sin(angle + turn) * radius).toFixed(1)}`
  const waist = DISC + reach * 0.35
  return `M${at(LIMB, -spread)}Q${at(waist, -spread * 0.42)} ${at(DISC + reach, 0)}Q${at(waist, spread * 0.42)} ${at(LIMB, spread)}Z`
}

/** Flames standing on the rim: where, in degrees, and how big. */
const FLAMES = [
  [205, 3.1],
  [232, 2.1],
  [96, 2.6],
  [12, 1.9],
]
/** The last bead of sunlight, where a ring would hold its stone */
const BEAD = (-42 * Math.PI) / 180

/** The eclipse itself. Each streamer is one of the last thirty days; the long ones kept every streak. */
export function Totality({ rays }: { rays: readonly CoronaRay[] }) {
  const id = useId().replace(/[^\w-]/g, '')
  const url = (name: string) => `url(#${id}${name})`
  const corona = rays.map(({ angle, full, share }, index) => ({
    angle,
    full,
    reach: full ? 76 + ((index * 7) % 5) * 3 : 14 + share * 32,
    half: full ? 7.6 : 5.4,
  }))
  return (
    <svg className="sky-totality" viewBox="-150 -150 300 300" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}ray`} gradientUnits="userSpaceOnUse" cx="0" cy="0" r="168">
          <stop offset=".35" stopColor="#fffefb" />
          <stop offset=".48" stopColor="#fff1cb" stopOpacity=".95" />
          <stop offset=".66" stopColor="#ffd166" stopOpacity=".6" />
          <stop offset=".84" stopColor="#fbb040" stopOpacity=".22" />
          <stop offset="1" stopColor="#f08c00" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}glow`} gradientUnits="userSpaceOnUse" cx="0" cy="0" r="150">
          <stop offset=".4" stopColor="#fffaf0" stopOpacity=".95" />
          <stop offset=".48" stopColor="#fff0cf" stopOpacity=".62" />
          <stop offset=".6" stopColor="#ffd98c" stopOpacity=".26" />
          <stop offset=".76" stopColor="#ffc55a" stopOpacity=".08" />
          <stop offset=".9" stopColor="#ffb52e" stopOpacity=".02" />
          <stop offset="1" stopColor="#f08c00" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}bead`}>
          <stop offset="0" stopColor="#fff" />
          <stop offset=".2" stopColor="#fff" stopOpacity=".95" />
          <stop offset=".46" stopColor="#ffe9f3" stopOpacity=".36" />
          <stop offset="1" stopColor="#ffd0e4" stopOpacity="0" />
        </radialGradient>
        <filter id={`${id}haze`} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
        <filter id={`${id}soft`} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="1.5" />
        </filter>
        <filter id={`${id}rim`} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="2.6" />
        </filter>
        <clipPath id={`${id}disc`}>
          <circle r={DISC} />
        </clipPath>
      </defs>
      <g className="sky-totality-corona">
        <circle r="150" fill={url('glow')} />
        <g fill={url('ray')} filter={url('haze')} opacity=".85">
          {corona.map(({ angle, reach, half }) => (
            <path key={angle} d={streamer(angle, reach * 1.1, half * 2.3)} />
          ))}
        </g>
        <g fill={url('ray')} filter={url('soft')}>
          {corona.map(({ angle, reach, half }) => (
            <path key={angle} d={streamer(angle, reach, half * 1.15)} />
          ))}
        </g>
        <g fill={url('ray')} opacity=".5">
          {corona
            .filter(({ full }) => full)
            .map(({ angle, reach, half }) => (
              <path key={angle} d={streamer(angle, reach * 0.94, half * 0.4)} />
            ))}
        </g>
      </g>
      <circle r={DISC + 1.6} fill="none" stroke="#ff3fa0" strokeWidth="5" filter={url('rim')} />
      <circle r={DISC + 0.6} fill="none" stroke="#ff8cc4" strokeWidth="1.6" />
      <circle r={DISC} fill="#04070f" />
      <g clipPath={url('disc')} fill="#9db4de" opacity=".055" filter={url('rim')}>
        <MoonSeas scale={DISC / 100} />
      </g>
      <g fill="#ff5fae">
        {FLAMES.map(([degrees, r]) => (
          <circle
            key={degrees}
            cx={Math.cos((degrees * Math.PI) / 180) * (DISC + 0.4)}
            cy={Math.sin((degrees * Math.PI) / 180) * (DISC + 0.4)}
            r={r}
          />
        ))}
      </g>
      <g transform={`translate(${Math.cos(BEAD) * DISC} ${Math.sin(BEAD) * DISC})`}>
        <g className="sky-totality-bead" fill={url('bead')}>
          <circle r="31" />
          <ellipse rx="62" ry="1.5" />
          <ellipse rx="1.5" ry="46" />
          <circle r="5.4" fill="#fff" />
        </g>
      </g>
    </svg>
  )
}
