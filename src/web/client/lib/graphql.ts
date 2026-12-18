import { escapeAttr, escapeHtml } from '../editor/wysiwyg/html.ts'

type GraphQLTokenType = 'string' | 'number' | 'keyword' | 'arg' | 'name' | 'variable' | 'comment' | 'punct' | 'text'

interface GraphQLToken {
  type: GraphQLTokenType
  text: string
}

const KEYWORDS = new Set(['query', 'mutation', 'subscription', 'fragment', 'on'])
const LITERALS = new Set(['true', 'false', 'null'])
// A streaming reply or an older tool record can stop inside a string, even a multiline block string.
const TOKEN =
  /#[^\r\n]*|"""(?:\\"""|(?!""")[\s\S])*(?:""")?|"(?:[^"\\\r\n]|\\.)*"?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[$@]?[A-Za-z_]\w*|\.\.\.|\s+|./g

/**
 * A query's text in tokens, for coloring: joined back, the tokens are the
 * text exactly. A name followed by a colon is an argument or an object
 * field; any other name is a field.
 */
export function graphqlTokens(code: string): GraphQLToken[] {
  const tokens: GraphQLToken[] = []
  for (const match of code.matchAll(TOKEN)) {
    const text = match[0]
    tokens.push({ type: typeOf(text, code.slice(match.index + text.length)), text })
  }
  return tokens
}

function typeOf(text: string, after: string): GraphQLTokenType {
  if (text.startsWith('#')) return 'comment'
  if (text.startsWith('"')) return 'string'
  if (text.startsWith('$')) return 'variable'
  if (text.startsWith('@') || text === '...') return 'keyword'
  if (/^-?\d/.test(text)) return 'number'
  if (/^[A-Za-z_]/.test(text)) {
    if (KEYWORDS.has(text)) return 'keyword'
    if (LITERALS.has(text)) return 'number'
    return /^\s*:/.test(after) ? 'arg' : 'name'
  }
  if (/^[{}()[\]:,!=|&]$/.test(text)) return 'punct'
  return 'text'
}

/** Shared by the query viewer and read-only Markdown fences, including unfinished replies. */
export function renderGraphQLCode(code: string, label = 'GraphQL query'): string {
  const body = graphqlTokens(code)
    .map(({ type, text }) => {
      const value = escapeHtml(text).replaceAll('\r', '&#13;')
      return type === 'text' ? value : `<span class="sky-gql-${type}">${value}</span>`
    })
    .join('')
  return `<pre class="sky-gql-code" tabindex="0" aria-label="${escapeAttr(label)}"><code class="language-graphql">${body}</code></pre>`
}
