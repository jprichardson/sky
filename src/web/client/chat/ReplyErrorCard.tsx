import { Button } from '@mantine/core'
import type { ProviderKeyId } from '#shared/ai/llm/providerKeys.ts'
import type { TokenUsage } from '#universal/ai/tokenUsage.ts'
import { CONNECTION_PAGE_LABEL, connectionHref } from '../settings/settingsRoutes.ts'
import { ReplyDetails } from './replyDetails.tsx'
import { useReplyKeyAvailability } from './useReplyKeyAvailability.ts'
import './ReplyErrorCard.css'

const KEY_PROVIDERS = ['anthropic', 'openai', 'gemini', 'cerebras', 'subq'] as const satisfies readonly ProviderKeyId[]

function failureCopy(error: string, partial: boolean) {
  if (/^sky restarted while replying/i.test(error)) {
    return {
      title: 'Sky restarted while replying',
      description: error.includes("this chat isn't kept")
        ? 'Send your message again to start a new exchange.'
        : 'Your message is still here. Send it again to get a reply.',
    }
  }
  if (/^sky didn't come back/i.test(error)) {
    return { title: 'Sky is unavailable', description: 'Check that the Sky service is running, then try again.' }
  }
  const timeout = /\b(?:timed? out|timeout|ETIMEDOUT|TimeoutError)\b|No response from the AI provider/i.test(error)
  const disconnected =
    /AI stream went silent|\b(?:connection (?:closed|aborted|reset|lost|dropped)|ECONNRESET)\b/i.test(error)
  if (partial) {
    return {
      title: 'The reply was interrupted',
      description: disconnected
        ? 'The connection dropped before Sky finished.'
        : timeout
          ? 'The model stopped responding before the reply was complete.'
          : 'Sky stopped before the reply was complete.',
    }
  }
  if (timeout) {
    return {
      title: 'The reply timed out',
      description: 'The model took too long to respond. Your message is still here.',
    }
  }
  if (disconnected) {
    return { title: 'The connection dropped', description: 'Sky lost the connection while waiting for a reply.' }
  }
  return { title: 'Sky couldn’t reply', description: 'Something went wrong while preparing the reply.' }
}

function keyCopy(name: string, canRecover: boolean, availability: ReturnType<typeof useReplyKeyAvailability>) {
  if (availability === 'available') {
    return { title: 'Ready to retry', description: 'Sky can try replying to your message again.' }
  }
  if (availability === 'unavailable') {
    return {
      title: `${name} API key was missing`,
      description: 'Sky couldn’t check the connection. If you’ve added a key, you can retry the reply.',
    }
  }
  return canRecover
    ? { title: `${name} API key needed`, description: 'Add an API key in Settings, then return here to retry.' }
    : { title: `${name} API key was missing`, description: 'Sky needed an API key to finish this reply.' }
}

export function ReplyErrorCard({
  error,
  partial = false,
  onRetry,
  retryLabel = 'Retry reply',
  usage,
  model,
  timing,
}: {
  error: string
  partial?: boolean
  onRetry?: () => void
  retryLabel?: string
  usage?: TokenUsage
  model?: string
  timing?: string
}) {
  const lower = error.toLowerCase()
  const provider = KEY_PROVIDERS.find((name) => lower.includes(`no ${name} api key`))
  const availability = useReplyKeyAvailability(onRetry ? provider : undefined)
  const ready = availability === 'available'
  const setup = onRetry && provider && !ready ? provider : undefined
  const { title, description } = provider
    ? keyCopy(CONNECTION_PAGE_LABEL[provider], Boolean(onRetry), availability)
    : failureCopy(error, partial)

  return (
    <div className="sky-reply-error" data-ready={ready || undefined}>
      <svg
        className="sky-reply-error-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {provider && !ready ? (
          <>
            <path d="M2 18v3a1 1 0 0 0 1 1h3v-3h3v-3h2l2-2a6.5 6.5 0 1 0-4-4Z" />
            <path d="M16.5 7.5h.01" />
          </>
        ) : (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d={ready ? 'm8 12 2.5 2.5 5-5' : 'M12 8v4m0 4h.01'} />
          </>
        )}
      </svg>
      <div className="sky-reply-error-main">
        <div className="sky-reply-error-copy" role={onRetry ? (ready ? 'status' : 'alert') : undefined}>
          <h3>{title}</h3>
          <p>{description}</p>
        </div>
        <div className="sky-reply-error-actions">
          {setup && (
            <Button
              component="a"
              href={connectionHref(setup)}
              target="_blank"
              rel="noopener noreferrer"
              size="sm"
              variant="primary"
            >
              Set up {CONNECTION_PAGE_LABEL[setup]}
            </Button>
          )}
          {onRetry && (!setup || availability === 'unavailable') && (
            <Button type="button" size="sm" variant={setup ? 'primary-quiet' : 'primary'} onClick={onRetry}>
              {retryLabel}
            </Button>
          )}
          <ReplyDetails error={error} usage={usage} model={model} timing={timing} />
        </div>
      </div>
    </div>
  )
}
