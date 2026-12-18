import { Button } from '@mantine/core'
import { useClipboard } from '@mantine/hooks'
import { useMemo } from 'react'
import { CopyIcon } from './CopyIcon.tsx'
import { renderGraphQLCode } from './graphql.ts'
import { RenderedHtml } from './renderedHtml.tsx'
import './GraphQLBlock.css'

function GraphQLIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        d="M12 2 3.4 7v10l8.6 5 8.6-5V7L12 2 3.4 17h17.2L12 2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle cx="12" cy="2" r="2" />
      <circle cx="3.4" cy="7" r="2" />
      <circle cx="3.4" cy="17" r="2" />
      <circle cx="12" cy="22" r="2" />
      <circle cx="20.6" cy="17" r="2" />
      <circle cx="20.6" cy="7" r="2" />
    </svg>
  )
}

/** Keep the original source for copying, even when a line wraps or a tool recorded only part of it. */
export function GraphQLBlock({ code, title, cut }: { code: string; title?: string; cut?: boolean }) {
  const { copy, copied, error } = useClipboard()
  const html = useMemo(() => renderGraphQLCode(code, title), [code, title])
  return (
    <div className="sky-graphql">
      <div className="sky-graphql-head">
        <GraphQLIcon />
        {title ?? 'GraphQL'}
        {cut && <span>Partial query</span>}
        <Button
          type="button"
          variant="primary-quiet"
          size="compact-sm"
          aria-label={copied ? 'Query copied' : 'Copy query'}
          onClick={() => copy(code)}
          leftSection={<CopyIcon copied={copied} size={16} />}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {error && <div role="status">Couldn’t copy the query. Select the code below to copy it.</div>}
      <RenderedHtml className="sky-graphql-source" html={html} />
    </div>
  )
}
