import { effectiveEffort, effortLabel, EFFORTS, type Effort } from '#universal/ai/effort.ts'
import type { ProfileRow } from '../settings.tsx'
import { effortText } from './presets.ts'

export function EffortSummary({
  profile,
  full = false,
  override,
}: {
  profile: ProfileRow
  full?: boolean
  override?: Effort
}) {
  const level = override ?? effectiveEffort(profile)
  return (
    <span className="sky-model-effort">
      {level && (
        <span className="sky-model-meter" aria-hidden="true">
          {EFFORTS.map((stop, i) => (
            <i key={stop} data-on={i <= EFFORTS.indexOf(level)} style={{ height: 5 + i * 2 }} />
          ))}
        </span>
      )}
      {override ? effortLabel(override) + (full ? ' effort' : '') : effortText(profile, full)}
    </span>
  )
}
