import type { Effort } from '#universal/ai/effort.ts'
import { prettyModel, PROVIDER_LABEL } from '#universal/ai/modelName.ts'
import type { ProfileRow } from '../settings.tsx'
import { EffortSummary } from './EffortSummary.tsx'

export function EffectiveModel({
  preset,
  effort,
  unavailable,
}: {
  preset?: ProfileRow
  effort?: Effort
  unavailable: string
}) {
  return (
    <div className="sky-task-effective">
      <small>Effective model</small>
      <strong>{preset ? prettyModel(preset.model) : 'Preset unavailable'}</strong>
      {preset ? (
        <>
          <span>
            {PROVIDER_LABEL[preset.provider] ?? preset.provider} · {preset.name}
          </span>
          <EffortSummary profile={preset} override={effort} full />
        </>
      ) : (
        <span>{unavailable}</span>
      )}
    </div>
  )
}
