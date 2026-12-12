import { assert, test } from '#test'
import { openedFromAfar, readsSoFar } from './register.ts'

test('only a page opened from another device keeps the app for when the Mac is out of reach', () => {
  assert({
    given: 'the names a browser on the Mac itself uses',
    should: 'not count as opened from afar',
    actual: ['localhost', '127.0.0.1', '[::1]'].map(openedFromAfar),
    expected: [false, false, false],
  })

  assert({
    given: 'the Mac’s name on the owner’s private network, as a phone opens it',
    should: 'count as opened from afar',
    actual: openedFromAfar('mac.example.ts.net'),
    expected: true,
  })
})

test('a page asks again for what it read before its worker could keep it', () => {
  const origin = 'https://mac.example.ts.net'
  assert({
    given:
      'what a page has loaded so far: reads, one of them twice, the clock, a script, a picture, and another site’s data',
    should: 'name once each read the worker keeps, and nothing else',
    actual: readsSoFar(
      [
        { name: `${origin}/day`, initiatorType: 'fetch' },
        { name: `${origin}/streaks/_api/report`, initiatorType: 'fetch' },
        { name: `${origin}/day`, initiatorType: 'fetch' },
        { name: `${origin}/clock/_api/now`, initiatorType: 'fetch' },
        { name: `${origin}/_assets/main.js`, initiatorType: 'script' },
        { name: `${origin}/favicon.png`, initiatorType: 'img' },
        { name: 'https://example.com/data', initiatorType: 'fetch' },
      ],
      origin,
    ),
    expected: [`${origin}/day`, `${origin}/streaks/_api/report`],
  })
})
