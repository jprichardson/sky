import { assignedPreset, assignmentFor, SUMMARY_TASKS, TASK_ROLES, type SummaryTask } from '#universal/ai/tasks.ts'
import type { ProfileRow, SettingsData } from '../settings.tsx'
import { ModelAssignmentRow } from './ModelAssignmentRow.tsx'
import { ModelIcon } from './ModelIcon.tsx'
import { taskIcon } from './presets.ts'
import { taskHref } from './routes.ts'
import { TaskAssignmentDialog } from './TaskAssignmentDialog.tsx'

export function TaskAssignmentsPane({
  data,
  profiles,
  editing,
  navigate,
  onClose,
  onSaved,
}: {
  data: SettingsData
  profiles: Map<string, ProfileRow>
  editing?: SummaryTask
  navigate: (to: string) => void
  onClose: () => void
  onSaved: (message: string) => Promise<void>
}) {
  const roles = Object.fromEntries(data.models.map((r) => [r.role, r.profile]))
  return (
    <section className="sky-model-tasks sky-by-task">
      <h2>Summaries</h2>
      <div className="sky-model-columns" aria-hidden="true">
        <span>Task</span>
        <span>Assignment</span>
        <span>Model and effort</span>
      </div>
      {SUMMARY_TASKS.map((task) => {
        const choice = assignmentFor(task, data.taskAssignments)
        const name = assignedPreset(choice, roles)
        return (
          <ModelAssignmentRow
            key={task.id}
            item={task}
            href={taskHref(task.id)}
            icon={taskIcon[task.id]}
            method={choice.kind === 'role' ? `Follows ${TASK_ROLES[choice.value]}` : 'Specific preset'}
            methodIcon={choice.kind === 'role' ? 'assignments' : 'pin'}
            preset={name ? profiles.get(name) : undefined}
          />
        )
      })}
      <p className="sky-model-footnote">
        <ModelIcon name="info" />
        Tasks that follow a role pick up changes you make in Assignments.
      </p>
      {editing && (
        <TaskAssignmentDialog
          key={editing.id}
          task={editing}
          current={assignmentFor(editing, data.taskAssignments)}
          roles={roles}
          profiles={profiles}
          navigate={navigate}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </section>
  )
}
