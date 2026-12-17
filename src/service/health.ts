import { slackIssueMessage, type SlackIssue } from '#commands/all/slack/lib/connection.ts'
import type { BeeperNotice } from '#lib/beeper/notice.ts'
import type { Installation } from '#lib/upgrade/state.ts'
import { notice, updateProblem, type UpdateEvent } from '#lib/upgrade/status.ts'
import * as jsend from './jsend.ts'
import type { ReloadStatus } from './reload.ts'

interface ServiceStatusHost {
  install: Installation
  reload: () => ReloadStatus
  slackIssues: () => Promise<SlackIssue[]>
  beeperNotice: () => BeeperNotice | null
}

type HealthIssue = { message: string; href: string } & (
  | { component: 'update'; phase?: UpdateEvent['phase']; target?: string; at?: number; gate?: UpdateEvent['gate'] }
  | { component: 'slack'; reason?: SlackIssue['reason'] }
  | { component: 'beeper'; title: string }
)

const headers = { 'Cache-Control': 'no-store' }

function slackProblem(issue: SlackIssue): HealthIssue {
  return {
    component: 'slack',
    reason: issue.reason,
    message: slackIssueMessage(issue),
    href: issue.workspace
      ? `/settings/connections?slackWorkspace=${encodeURIComponent(issue.workspace)}`
      : '/settings/connections',
  }
}

/** Both reads use the same local signals. Polling never contacts a provider or runs an update check. */
export function serviceStatusRoutes(host: ServiceStatusHost) {
  const routes = new Map<string, (req: Request) => Promise<Response>>()
  const methodNotAllowed = (allow: string) =>
    new Response('Method not allowed', { status: 405, headers: { Allow: allow } })

  routes.set('/service/status', async (req) => {
    if (req.method !== 'GET') return methodNotAllowed('GET')
    const issues = await host.slackIssues().catch(() => [])
    const issue = issues.find((issue) => issue.reason !== 'network') ?? issues[0]
    const update = await notice(host.install).catch(() => null)
    const beeper = host.beeperNotice()
    return Response.json(
      jsend.success({
        ...host.reload(),
        ...(update ? { update: { id: update.id, phase: update.phase, message: update.message } } : {}),
        ...(issue
          ? {
              slack: {
                message: slackIssueMessage(issue),
                count: issues.length,
                workspace: issue.workspace,
                reason: issue.reason,
              },
            }
          : {}),
        ...(beeper ? { beeper } : {}),
      }),
      { headers },
    )
  })

  routes.set('/health', async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed('GET, HEAD')
    const [update, slack] = await Promise.allSettled([
      updateProblem(host.install),
      host.slackIssues().then((issues) => issues.map(slackProblem)),
    ])
    const issues: HealthIssue[] = []
    if (update.status === 'rejected') {
      issues.push({ component: 'update', message: 'Could not read update status.', href: '/settings/about' })
    } else if (update.value) {
      const { phase, message, target, at, gate } = update.value
      issues.push({ component: 'update', phase, message, target, at, gate, href: '/settings/about' })
    }
    if (slack.status === 'rejected') {
      issues.push({ component: 'slack', message: 'Could not read Slack sync status.', href: '/settings/connections' })
    } else {
      issues.push(...slack.value)
    }
    const beeper = host.beeperNotice()
    if (beeper) issues.push({ component: 'beeper', ...beeper, href: '/settings/connections/beeper' })

    const { pending, holding } = host.reload()
    const restart = pending && { since: pending.since, reasons: pending.reasons, holding }
    return Response.json(
      { status: issues.length ? 'degraded' : 'healthy', issues, restart },
      { status: issues.length ? 503 : 200, headers },
    )
  })
  return routes
}
