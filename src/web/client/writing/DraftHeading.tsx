import type { DraftVersion, WritingDraft } from '#lib/writingVoice/draftTypes.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import { writerLabel } from './writerLabel.ts'

export function DraftHeading({ input, agentModel }: Pick<WritingDraft, 'input'> & Pick<DraftVersion, 'agentModel'>) {
  return (
    <div>
      <strong>Draft</strong>
      <span>
        {input.medium}
        {input.recipient ? ` · ${input.recipient}` : ''}
      </span>
      {agentModel && (
        <span className="sky-writing-draft-model" title={agentModel.model}>
          {toolDisplayName('me_voice')} · {writerLabel(agentModel)}
        </span>
      )}
    </div>
  )
}
