import { assert, test } from '#test'
import { graphqlTokens } from './graphql.ts'

test({ name: 'GraphQL tokens color names, arguments, strings, and numbers' }, () => {
  const code = 'documents(where: {bodyContains: "Atlas", limit: 3, open: true}) { path }'
  const tokens = graphqlTokens(code)
  assert({
    given: 'a query with arguments and a selection',
    should: 'join back to the text exactly',
    actual: tokens.map((token) => token.text).join(''),
    expected: code,
  })
  const typeOf = (text: string) => tokens.find((token) => token.text === text)?.type
  assert({
    given: 'its tokens',
    should: 'tell fields from arguments, strings, literals, and punctuation',
    actual: [
      typeOf('documents'),
      typeOf('where'),
      typeOf('bodyContains'),
      typeOf('"Atlas"'),
      typeOf('3'),
      typeOf('true'),
      typeOf('path'),
      typeOf('('),
    ],
    expected: ['name', 'arg', 'arg', 'string', 'number', 'number', 'name', 'punct'],
  })
})

test('GraphQL keeps comments, escapes, block strings and unfinished tool records intact', () => {
  const text = '"""A # inside a string\n<&> "quoted"\n"""'
  const query = [
    'query Find($term: String!) { # Atlas',
    '  documents(where: {bodyContains: $term}) @include(if: true) { path }',
    '  notes(where: {bodyContains: ' + text + '}) { path }',
    '  meetings(where: {series: "Atlas \\"Weekly\\"',
  ].join('\r\n')
  const tokens = graphqlTokens(query)
  assert({
    given: 'a partial query with comments and quotes inside strings',
    should: 'preserve every character and color the incomplete final value',
    actual: [
      tokens.map((token) => token.text).join(''),
      tokens.filter((token) => token.type === 'string').map((token) => token.text),
      tokens.filter((token) => token.type === 'comment').map((token) => token.text),
      tokens.filter((token) => token.type === 'variable').map((token) => token.text),
      tokens.find((token) => token.text === '@include')?.type,
    ],
    expected: [query, [text, '"Atlas \\"Weekly\\"'], ['# Atlas'], ['$term', '$term'], 'keyword'],
  })
})
