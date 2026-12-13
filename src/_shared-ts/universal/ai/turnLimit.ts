/** Why the engine ended tool use for this answer. */
export type TurnCut = 'steps' | 'repetition' | 'stalled'

export interface TurnLimit {
  cutShort?: TurnCut
  /** The limit when the reply was written, even if the default changes later. */
  stepLimit?: number
}

/** Read just the limit fields from a turn, stream event or recovery record. */
export function turnLimitOf({ cutShort, stepLimit }: { cutShort?: unknown; stepLimit?: unknown }): TurnLimit {
  if (cutShort === 'repetition' || cutShort === 'stalled') return { cutShort }
  if (cutShort !== 'steps') return {}
  return typeof stepLimit === 'number' && Number.isSafeInteger(stepLimit) && stepLimit > 0
    ? { cutShort, stepLimit }
    : { cutShort }
}

export function turnLimitText({ cutShort, stepLimit }: TurnLimit): string | null {
  if (cutShort === 'stalled') return 'Sky wrapped up because recent searches were yielding little new evidence.'
  if (cutShort === 'repetition') return 'Sky stopped using tools because the same call kept returning the same result.'
  if (cutShort !== 'steps') return null
  return stepLimit
    ? `Sky reached the limit of ${stepLimit} tool ${stepLimit === 1 ? 'round' : 'rounds'} for this reply.`
    : 'Sky reached the tool limit for this reply.'
}
