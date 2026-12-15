import { asSchema } from 'ai'
import { assert, test } from '#test'
import { EmailDestination } from './send.ts'

test('send_message checks email subject control characters locally', async () => {
  const schema = asSchema(EmailDestination)
  assert({
    given: 'the Gmail destination shared by web and terminal chat',
    should: 'expose the subject length limits without a Unicode regex that OpenAI rejects',
    actual: (await schema.jsonSchema).properties?.subject,
    expected: { type: 'string', minLength: 1, maxLength: 300 },
  })
  const accepts = async (subject: string) => (await schema.validate!({ to: 'jane@example.com', subject })).success
  assert({
    given: 'Unicode text, an injected header and a C1 control character',
    should: 'accept only the ordinary Unicode text',
    actual: [await accepts('Café ☕'), await accepts('Hi\r\nBcc: bob@example.com'), await accepts('Hi\u0085there')],
    expected: [true, false, false],
  })
})
