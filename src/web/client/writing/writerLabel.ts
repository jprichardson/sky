import type { WriterModel } from '#lib/writingVoice/types.ts'
import { effortLabel } from '#universal/ai/effort.ts'
import { prettyModel } from '#universal/ai/modelName.ts'

export function writerLabel({ model, effort }: WriterModel): string {
  return prettyModel(model) + (effort ? ` · ${effortLabel(effort)} effort` : '')
}
