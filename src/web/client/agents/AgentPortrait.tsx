import { Avatar } from '@mantine/core'
import type { AgentSummary } from '#lib/agents/types.ts'
import './AgentPortrait.css'

interface Props {
  agent?: Pick<AgentSummary, 'name' | 'key' | 'portraitVersion'>
  name?: string
  size?: number
}

export function AgentPortrait({ agent, name, size = 54 }: Props) {
  const src =
    agent?.portraitVersion === undefined
      ? undefined
      : '/agents/_api/' + encodeURIComponent(agent.key) + '/portrait?v=' + agent.portraitVersion
  return (
    <span className="sky-agent-portrait" role="img" aria-label="AI agent" style={{ width: size }}>
      <Avatar
        component="span"
        size="100%"
        radius="50%"
        color="blue"
        src={src}
        alt=""
        classNames={{ placeholder: 'sky-agent-portrait-initials' }}
      >
        {(agent?.name ?? name)?.trim()[0]?.toUpperCase()}
      </Avatar>
      <span className="sky-agent-portrait-badge">AI</span>
    </span>
  )
}
