import { spyOn } from 'bun:test'
import { assert, test } from '#test'
import { addPerson, AddPersonError, canAddPerson } from './addPerson.ts'
import { resolveNames } from './complete.ts'

/** The service answering every request one way, and what it was asked. */
function answering(status: number, body: unknown) {
  const asked: Array<{ url: string; body: Record<string, unknown> }> = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    asked.push({ url: String(input), body: JSON.parse(String(init?.body ?? 'null')) as Record<string, unknown> })
    return Response.json(body, { status })
  }) as typeof globalThis.fetch)
  return { asked, restore: () => fetch.mockRestore() }
}

test({ name: 'add person - a name can be added, an address cannot' }, () => {
  assert({
    given: 'a full name, a first name, an address, a name with an address, and blanks',
    should: 'offer to add the names alone',
    actual: ['Jane Doe', 'Jane', 'jane@example.com', 'Jane Doe <jane@example.com>', '  '].map(canAddPerson),
    expected: [true, true, false, false, false],
  })
})

test(
  { name: 'add person - one request makes the person from the name alone, and primes resolution cache' },
  async () => {
    const service = answering(200, { id: 'people/2026/ja/Jane-Doe.md' })
    try {
      const added = await addPerson('Jane Doe')
      const [first] = service.asked.splice(0)
      const again = await resolveNames(['Jane Doe'], 'time/2026/W32/08-05/meetings/10-15_Atlas-sync.md')
      assert({
        given: 'a name the notebook has no profile for',
        should: 'post a person profile with the name, return its path, and resolve without asking again',
        actual: {
          url: first?.url,
          type: first?.body.type,
          name: first?.body.name,
          added,
          again,
          askedAgain: service.asked.length,
        },
        expected: {
          url: '/people/_api/profile',
          type: 'person',
          name: 'Jane Doe',
          added: { type: 'person', path: 'people/2026/ja/Jane-Doe.md' },
          again: { 'Jane Doe': { type: 'person', path: 'people/2026/ja/Jane-Doe.md' } },
          askedAgain: 0,
        },
      })
    } finally {
      service.restore()
    }
  },
)

test({ name: 'add person - a 409 sets exists and other refusals propagate the server reason' }, async () => {
  const outcome = async (status: number, body: unknown) => {
    const service = answering(status, body)
    try {
      await addPerson('Sam Rivera')
      return 'added'
    } catch (error) {
      return error instanceof AddPersonError
        ? { hasMessage: error.message.length > 0, message: error.message, exists: error.exists }
        : String(error)
    } finally {
      service.restore()
    }
  }
  const conflict = await outcome(409, { message: 'A profile with this name already exists.' })
  const unavailable = await outcome(503, { message: 'Your notebook is still loading. Try again in a moment.' })
  assert({
    given: 'a 409 duplicate refusal and a 503 loading refusal',
    should: 'flag exists=true on 409 and pass through the server message with exists=false on 503',
    actual: {
      conflictExists: typeof conflict === 'object' && conflict.exists && conflict.hasMessage,
      unavailable,
    },
    expected: {
      conflictExists: true,
      unavailable: {
        hasMessage: true,
        message: 'Your notebook is still loading. Try again in a moment.',
        exists: false,
      },
    },
  })
})
