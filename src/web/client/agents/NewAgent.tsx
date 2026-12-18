import { Button, TextInput } from '@mantine/core'
import { useState } from 'react'
import { agentKey, agentName, type AgentBrief, type AgentsReport, pressRelations } from '#lib/agents/types.ts'
import type { Selection } from '../../../service/handler/collections/types.ts'
import { CollectionSelection } from '../collections/CollectionSelection.tsx'
import { GrantReview } from '../collections/GrantReview.tsx'
import { MarkdownField } from '../editor/markdownEditor.tsx'
import { AgentPortrait } from './AgentPortrait.tsx'

const sections = [
  ['responsibilities', 'Responsibilities', 5000],
  ['success', 'What does success look like?', 4000],
  ['personality', 'Personality', 4000],
] as const

export function NewAgent({
  report,
  save,
  busy,
  error,
}: {
  report: AgentsReport
  save: (brief: AgentBrief, access?: Selection & { revision: string }) => Promise<void>
  busy: boolean
  error: string
}) {
  const [brief, set] = useState<AgentBrief>(() => ({
    ...pressRelations,
    name: report.agents.some((a) => a.key === agentKey(pressRelations.name)) ? '' : pressRelations.name,
  }))
  const [access, change] = useState<Selection>(() => ({
    ids: new URLSearchParams(location.search).getAll('collection'),
    mode: 'review',
    recordings: false,
  }))
  const [review, show] = useState(false)
  const duplicate = report.agents.some((a) => a.key === agentKey(brief.name))
  const invalid = brief.name && !agentName.test(brief.name.trim())
  const ready =
    report.available &&
    !invalid &&
    !duplicate &&
    brief.name.trim() &&
    brief.role.trim() &&
    sections.every(([field, , limit]) => brief[field].trim() && brief[field].length <= limit)
  return (
    <>
      <header className="sky-agent-title">
        <AgentPortrait name={brief.name} size={68} />
        <div>
          <h1>New agent</h1>
          <p>Start with press relations or describe a different role.</p>
        </div>
      </header>
      <div className="sky-agent-fields">
        <TextInput
          label="Name"
          placeholder="Name your agent"
          disabled={busy}
          value={brief.name}
          maxLength={40}
          onChange={(e) => set({ ...brief, name: e.currentTarget.value })}
          error={
            duplicate
              ? 'That name is taken. Choose another.'
              : invalid
                ? 'Start with a letter or number. Use letters, numbers, spaces or hyphens.'
                : undefined
          }
        />
        <TextInput
          label="Role"
          disabled={busy}
          value={brief.role}
          maxLength={80}
          onChange={(e) => set({ ...brief, role: e.currentTarget.value })}
        />
      </div>
      {sections.map(([field, label, limit]) => (
        <section key={field} className="sky-agent-input">
          <h2>{label}</h2>
          <MarkdownField
            label={label}
            initial={brief[field]}
            disabled={busy}
            onChange={(value) => set((prev) => ({ ...prev, [field]: value }))}
          />
          {brief[field].length > limit && (
            <p role="alert">Shorten this section to {limit.toLocaleString()} characters.</p>
          )}
        </section>
      ))}
      <CollectionSelection value={access} change={change} />
      <section className="sky-agent-info">
        <h2>Private workspace</h2>
        <p>
          Sky will install Linux, Sky and Chromium in a separate SmolVM on this computer. The agent gets its own
          notebook and data folder. Your accounts, keys and browser sessions stay here.
        </p>
        <p>Time zone · {report.timezone}</p>
      </section>
      {error && <p role="alert">{error}</p>}
      <div className="sky-agent-actions">
        <span>Setup continues in the background.</span>
        <Button
          variant="primary"
          loading={busy}
          disabled={!ready}
          onClick={() => (access.ids.length ? show(true) : void save(brief))}
        >
          {access.ids.length ? 'Review access' : 'Create agent'}
        </Button>
      </div>
      {review && (
        <GrantReview
          selection={access}
          who={brief.name}
          agent
          label="Create agent"
          busy={busy}
          error={error}
          close={() => show(false)}
          confirm={(revision) => void save(brief, { ...access, revision })}
        />
      )}
    </>
  )
}
