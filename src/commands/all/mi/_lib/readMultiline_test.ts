import { PassThrough } from 'node:stream'
import { assert, test } from '#test'
import { readMultiline } from './readMultiline.ts'

async function readAnswer(text: string): Promise<string | null> {
  const input = new PassThrough()
  const output = new PassThrough()
  const pending = readMultiline('Describe the outcome', undefined, { input, output })
  input.end(text)
  return pending
}

for (const { given, input, expected } of [
  { given: 'three Enter presses after text', input: 'Review Atlas\r\r\rIgnored\r', expected: 'Review Atlas' },
  {
    given: 'paragraph breaks separated by more text',
    input: 'First paragraph\r\rSecond paragraph\r\rThird paragraph\r\r\r',
    expected: 'First paragraph\n\nSecond paragraph\n\nThird paragraph',
  },
  { given: 'whitespace-only empty lines', input: 'Review Atlas\r \r\t\r', expected: 'Review Atlas' },
  { given: 'a period on its own line', input: 'First\r.\rLast\r\r\r', expected: 'First\n.\nLast' },
  {
    given: 'a bracketed paste containing multiple blank lines',
    input: '\x1b[200~First\n\n\nLast\x1b[201~\r\r\r',
    expected: 'First\n\n\nLast',
  },
  { given: 'empty input submitted like CLI chat', input: '\r\r', expected: '' },
  { given: 'Ctrl+D after a completed line', input: 'Review Atlas\r\x04', expected: 'Review Atlas' },
  { given: 'Ctrl+C after typing', input: 'Review Atlas\x03', expected: null },
]) {
  test(`multiline answer: ${given}`, async () => {
    assert({ given, should: 'return the complete answer or cancellation', actual: await readAnswer(input), expected })
  })
}
