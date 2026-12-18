import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import { CopyIcon } from '../lib/CopyIcon.tsx'

/** Copies the reply as written, in Markdown, like the Copy on a draft. */
export function CopyResponseButton({ text }: { text: string }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (copy === 'idle') return
    const timer = setTimeout(() => setCopy('idle'), copy === 'failed' ? 6000 : 2000)
    return () => clearTimeout(timer)
  }, [copy])
  const copied = copy === 'copied'
  return (
    <>
      {copy === 'failed' && <span role="status">Couldn’t copy. Select the text to copy it.</span>}
      <Button
        size="compact-sm"
        variant="primary-quiet"
        className="sky-reply-action"
        leftSection={<CopyIcon copied={copied} />}
        aria-label={copied ? 'Response copied' : 'Copy response'}
        onClick={() => {
          if (!navigator.clipboard) {
            setCopy('failed')
            return
          }
          void navigator.clipboard.writeText(text).then(
            () => setCopy('copied'),
            () => setCopy('failed'),
          )
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </>
  )
}
