import { Lexer, marked, type Token } from 'marked'

function inline(tokens: Token[]): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case 'strong':
          return `*${token.tokens ? inline(token.tokens) : token.text}*`
        case 'em':
          return `_${token.tokens ? inline(token.tokens) : token.text}_`
        case 'del':
          return `~${token.tokens ? inline(token.tokens) : token.text}~`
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
export function slackDraftText(markdown: string): string {
  return marked
    .lexer(markdown.trim())
    .map((block, index) => {
      if (block.type === 'code' || block.type === 'html') return block.raw
      if (block.type === 'heading') {
        const subject = block.tokens ? inline(block.tokens) : block.text
        const underline = index === 0 ? `\n*${'='.repeat([...block.text].length)}*` : ''
        return `*${subject}*${underline}${block.raw.match(/\n*$/)?.[0] ?? ''}`
      }
      return inline(Lexer.lexInline(block.raw))
    })
    .join('')
}
