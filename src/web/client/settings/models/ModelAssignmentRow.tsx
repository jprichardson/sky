import type { Effort } from '#universal/ai/effort.ts'
import { prettyModel } from '#universal/ai/modelName.ts'
import type { ProfileRow } from '../settings.tsx'
import { EffortSummary } from './EffortSummary.tsx'
import { ModelIcon, type ModelIconName } from './ModelIcon.tsx'

export function ModelAssignmentRow({
  item,
  href,
  icon,
  tone,
  method,
  methodIcon,
  preset,
  effort,
  inherit,
}: {
  item: { id: string; label: string; description: string }
  href: string
  icon: ModelIconName
  tone?: 'blue' | 'mint'
  method: string
  methodIcon: ModelIconName
  preset?: ProfileRow
  effort?: Effort
  inherit?: boolean
}) {
  return (
    <a
      className="sky-model-row sky-task-row"
      href={href}
      aria-label={`Change model for ${item.label}`}
      aria-describedby={`${item.id}-method ${item.id}-model`}
    >
      <span className="sky-model-cell">
        <span className="sky-task-icon" data-task={item.id} data-tone={tone}>
          <ModelIcon name={icon} />
        </span>
        <span>
          <strong>{item.label}</strong>
          <small>{item.description}</small>
        </span>
      </span>
      <span className="sky-task-method" id={`${item.id}-method`} data-pinned={methodIcon === 'pin'}>
        <ModelIcon name={methodIcon} />
        {method}
      </span>
      <span className="sky-task-model" id={`${item.id}-model`}>
        {inherit ? (
          'Same as the chat'
        ) : preset ? (
          <>
            {prettyModel(preset.model)}
            <EffortSummary profile={preset} override={effort} full />
          </>
        ) : (
          'Preset unavailable'
        )}
      </span>
      <ModelIcon name="right" />
    </a>
  )
}
