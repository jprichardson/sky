import {
  MODEL_TOOLS,
  TOOL_ROLES,
  toolAssignmentFor,
  toolEffort,
  type ModelTool,
} from '#universal/ai/toolAssignments.ts'
import type { ProfileRow, SettingsData } from '../settings.tsx'
import { ModelAssignmentRow } from './ModelAssignmentRow.tsx'
import { ModelIcon } from './ModelIcon.tsx'
import { toolMethods, toolPreset } from './presets.ts'
import { toolHref } from './routes.ts'
import { ToolAssignmentDialog } from './ToolAssignmentDialog.tsx'

export function ToolAssignmentsPane({
  data,
  profiles,
  editing,
  onClose,
  onSaved,
}: {
  data: SettingsData
  profiles: Map<string, ProfileRow>
  editing?: ModelTool
  onClose: () => void
  onSaved: (message: string) => Promise<void>
}) {
  const roles = Object.fromEntries(data.models.map((r) => [r.role, r.profile]))
  return (
    <section className="sky-model-tasks sky-by-task">
      <h2>Chat tools</h2>
      <div className="sky-model-columns" aria-hidden="true">
        <span>Tool</span>
        <span>Assignment</span>
        <span>Model and effort</span>
      </div>
      {MODEL_TOOLS.map((tool) => {
        const choice = toolAssignmentFor(tool, data.toolAssignments)
        const method = toolMethods[choice.kind]
        const preset = toolPreset(choice, roles, profiles)
        return (
          <ModelAssignmentRow
            key={tool.id}
            item={tool}
            href={toolHref(tool.id)}
            icon={tool.id === 'read_image' ? 'vision' : 'notes'}
            tone={tool.id === 'read_image' ? 'blue' : 'mint'}
            method={choice.kind === 'role' ? `Follows ${TOOL_ROLES[choice.value]}` : method.label}
            methodIcon={method.icon}
            inherit={choice.kind === 'parent'}
            preset={preset}
            effort={choice.kind === 'preset' && preset ? toolEffort(preset, choice.effort) : undefined}
          />
        )
      })}
      <p className="sky-model-footnote">
        <ModelIcon name="info" />
        Changes apply the next time a chat calls the tool. Image reads through Read File use the Read Image setting too.
      </p>
      {editing && (
        <ToolAssignmentDialog
          key={editing.id}
          tool={editing}
          current={toolAssignmentFor(editing, data.toolAssignments)}
          roles={roles}
          profiles={profiles}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </section>
  )
}
