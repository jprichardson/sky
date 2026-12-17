import { Lexer, marked, type Token } from 'marked'

// The native composer parses styled spans as a single text element. A user token inside one
// would be printed literally, so keep the mention outside and style the prose on either side.
function styled(mark: string, value: string): string {
  if (!value.includes('\u0001')) return mark + value + mark
  return value
    .split(/(\u0001\d+\u0002)/)
    .map((part, index) => (index % 2 ? part : part.replace(/^(\s*)(\S(?:.*\S)?)(\s*)$/s, `$1${mark}$2${mark}$3`)))
    .join('')
}

function inline(tokens: Token[], native: boolean): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case 'text':
          // agent-slack turns even bare broadcast words into notifications in a native draft.
          // Reviews authorize individual people only. Keep broadcast examples literal.
          return native
            ? token.raw.replace(
                /(?<![\w/])@(?:here|channel|everyone)\b|<!(?:here|channel|everyone|subteam\^[\w]+)(?:\|[^>`]*)?>/g,
                '`$&`',
              )
            : token.raw
        case 'strong':
          return styled('*', token.tokens ? inline(token.tokens, native) : token.text)
        case 'em':
          return styled('_', token.tokens ? inline(token.tokens, native) : token.text)
        case 'del':
          return styled('~', token.tokens ? inline(token.tokens, native) : token.text)
        case 'link':
          if (/^(?:https?:\/\/|mailto:)/i.test(token.href) && !/[|<>]/.test(token.href) && token.raw.startsWith('['))
            return `<${token.href}|${token.text}>`
          return token.raw
        default:
          return token.raw
      }
    })
    .join('')
}

/** Slack's native draft composer takes mrkdwn. Preserve paragraph breaks, list markers and literal code. */
export function slackDraftText(markdown: string, mode: 'draft' | 'send' = 'draft'): string {
  const native = mode === 'draft'
  return marked
    .lexer(markdown.trim())
    .map((block, index) => {
      if (block.type === 'code' || block.type === 'html') return block.raw
      if (block.type === 'heading') {
        const subject = block.tokens ? inline(block.tokens, native) : block.text
        const underline =
          native && index === 0 && !subject.includes('\u0001') ? `\n*${'='.repeat([...block.text].length)}*` : ''
        return styled('*', subject) + underline + (block.raw.match(/\n*$/)?.[0] ?? '')
      }
      return inline(Lexer.lexInline(block.raw), native)
    })
    .join('')
}
