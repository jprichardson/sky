import { effortLevels, isEffort, type Effort, type EffortProfile } from './effort.ts'
import { TASK_ROLES } from './tasks.ts'
import { toolDisplayName } from './toolDisplay.ts'

// Chat has its own choice because it uses the calling conversation, including its overrides.
export const TOOL_ROLES = { ...TASK_ROLES, vision: 'Vision' } as const
export type ToolRole = keyof typeof TOOL_ROLES
export type ToolAssignment =
  | { kind: 'parent' }
  | { kind: 'role'; value: ToolRole }
  | { kind: 'preset'; value: string; effort?: Effort }

/** Only tools with their own language model call have an assignment. */
export const MODEL_TOOLS = [
  {
    id: 'me_voice',
    label: toolDisplayName('me_voice'),
    description: 'Drafts and revises messages in your voice',
    defaultAssignment: { kind: 'parent' },
  },
  {
    id: 'read_image',
    label: toolDisplayName('read_image'),
    description: 'Reads text and details in images and screenshots',
    defaultAssignment: { kind: 'role', value: 'vision' },
  },
] as const

export type ModelTool = (typeof MODEL_TOOLS)[number]
export type ModelToolId = ModelTool['id']
export type ToolAssignments = Partial<Record<ModelToolId, ToolAssignment>>

export function parseToolAssignment(choice: unknown): ToolAssignment | undefined {
  if (!choice || typeof choice !== 'object' || !('kind' in choice)) return
  const effort = 'effort' in choice ? choice.effort : undefined
  if (effort !== undefined && (choice.kind !== 'preset' || !isEffort(effort))) return
  if (choice.kind === 'parent') return { kind: 'parent' }
  // Older settings stored Vision as its own assignment method.
  if (choice.kind === 'vision') return { kind: 'role', value: 'vision' }
  if (!('value' in choice) || typeof choice.value !== 'string' || !choice.value.trim()) return
  if (choice.kind === 'role' && Object.hasOwn(TOOL_ROLES, choice.value))
    return { kind: 'role', value: choice.value as ToolRole }
  if (choice.kind === 'preset') return { kind: 'preset', value: choice.value, ...(effort ? { effort } : {}) }
}

export function toolAssignmentFor(tool: ModelTool, saved?: ToolAssignments): ToolAssignment {
  return parseToolAssignment(saved?.[tool.id]) ?? tool.defaultAssignment
}

export function isDefaultToolAssignment(tool: ModelTool, choice: ToolAssignment): boolean {
  const initial = tool.defaultAssignment
  return initial.kind === 'parent' ? choice.kind === 'parent' : choice.kind === 'role' && choice.value === initial.value
}

/** A preset can be edited after an override was saved. Keep the picker and runtime in agreement. */
export function toolEffort(profile: EffortProfile, effort?: Effort): Effort | undefined {
  return effort && effortLevels(profile).includes(effort) ? effort : undefined
}
