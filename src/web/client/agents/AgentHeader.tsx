import type { ReactNode } from 'react'
import type { NotebookAgent } from '#lib/agents/types.ts'
import { SETTINGS_PAGES } from '../settings/settingsRoutes.ts'
import { inPlace } from '../shell/inPlace.ts'
import { AgentPortrait } from './AgentPortrait.tsx'
import './AgentHeader.css'

interface Props {
  agent: NotebookAgent
  navigate: (to: string) => void
  children: ReactNode
}

export function AgentHeader({ agent, navigate, children }: Props) {
  const profile = SETTINGS_PAGES['about-me'].href
  return (
    <div className="sky-agent-header">
      {children}
      <a
        className="sky-agent-identity"
        href={profile}
        title={agent.name + ' · ' + agent.role}
        aria-label={agent.name + ', AI agent, ' + agent.role + '. Open profile'}
        onClick={(event) => inPlace(event, () => navigate(profile))}
      >
        <AgentPortrait agent={agent} size={42} />
        <span>
          <strong>{agent.name}</strong>
          <small>{agent.role}</small>
        </span>
      </a>
    </div>
  )
}
