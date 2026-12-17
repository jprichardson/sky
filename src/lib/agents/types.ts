/** Both the creation form and the guest's initial profile use this brief. */
export interface AgentBrief {
  name: string
  role: string
  responsibilities: string
  success: string
  personality: string
}

// This key names the agent's three permanent directories. A later display-name change must keep it.
export const agentKey = (name: string) => name.trim().toLowerCase().replace(/[ -]+/g, '-').replace(/-$/, '')
export const agentName = /^[a-zA-Z0-9][a-zA-Z0-9 -]*$/

export const pressRelations: AgentBrief = {
  name: 'Eleanor',
  role: 'Press relations',
  responsibilities:
    'Prepare press releases when assigned a launch brief. Check claims against the supplied sources, confirm wording for quotes, and flag missing facts. Keep drafts internal. Leave publication and external messages to the owner.',
  success:
    'Deliver a sourced draft by the deadline. Identify any open questions and provide a clear revision for one final human review.',
  personality:
    'Be curious, direct and precise. Lead with the most important verified fact. Write in plain language and distinguish evidence from assumptions.',
}

export type AgentAction = 'start' | 'stop'
export interface AgentSummary extends AgentBrief {
  key: string
  portraitVersion?: number
  timezone: string
  port: number
  status: 'starting' | 'stopping' | 'running' | 'degraded' | 'stopped' | 'failed'
  message: string
}

export interface AgentsReport {
  agents: AgentSummary[]
  problems?: string[]
  timezone: string
  available: boolean
}
