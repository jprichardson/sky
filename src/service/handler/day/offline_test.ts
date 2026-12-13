import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { ACK_HEADER, API_HEADER, QUEUE_HEADER, REQUEST_HEADER } from '../../../web/protocol.ts'
import { createDayRoutes } from './mod.ts'

test('An older phone can retry a confirmed change after a service restart', async () => {
  const root = await makeTempDir({ prefix: 'sky-replay-' })
  try {
    const day = new PlainDate('2030-02-01')
    const timeDir = path.join(root, 'time')
    const file = path.join(timeDir, dayFile(day))
    await mkdir(path.dirname(file), { recursive: true })
    const content = '---\nstarted: 08:00\ntz: UTC\n---\n\n# A day\n'
    await writeFile(file, content)
    const requestId = randomUUID()
    const text = 'Review Atlas'
    const post = async (words: string, version = '1') => {
      // Fresh handlers discard every in-memory receipt between attempts.
      const app = createDayRoutes({
        markdownBaseDir: root,
        timeDir,
        today: () => day,
        ownerNames: [],
        files: { userDataDir: path.join(root, 'data') },
      })
      return app.request(`/${day.ymd}/item/add`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [API_HEADER]: '1',
          [REQUEST_HEADER]: requestId,
          [QUEUE_HEADER]: version,
        },
        body: JSON.stringify({ requestId, text: words, category: 'Professional', kind: 'todos' }),
      })
    }
    const refused = await post(text, '50')
    const first = await post(text)
    const retry = await post(text, '2')
    const wrong = await post('Different words')
    assert({
      given: 'a v1 phone, a dropped reply, a restart and a v2 retry',
      should: 'confirm the same operation twice but write only once, refusing unknown versions and ID reuse',
      actual: [
        refused.status,
        first.status,
        first.headers.get(ACK_HEADER),
        retry.status,
        retry.headers.get(ACK_HEADER),
        wrong.status,
        (await readFile(file, 'utf8')).split(text).length - 1,
      ],
      expected: [409, 200, requestId, 200, requestId, 409, 1],
    })
    await writeFile(file, content)
    const replay = await post(text)
    assert({
      given: 'the owner already removed the item',
      should: 'acknowledge a late retry without recreating it',
      actual: [replay.status, await readFile(file, 'utf8')],
      expected: [200, content],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Replaying a phone tick or clear preserves later edits and handles simultaneous retries', async () => {
  const root = await makeTempDir({ prefix: 'sky-offline-idempotency-' })
  try {
    const day = new PlainDate('2030-04-08')
    const timeDir = path.join(root, 'time')
    const file = path.join(timeDir, dayFile(day))
    const content =
      '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Review Atlas\n\n## Reminders\n\n- Water the plants\n'
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
    const tick = randomUUID()
    const clear = randomUUID()
    const replay = (id: string) => {
      const app = createDayRoutes({
        markdownBaseDir: root,
        timeDir,
        today: () => day,
        ownerNames: [],
        files: { userDataDir: path.join(root, 'data') },
      })
      const url = `/${day.ymd}/item` + (id === clear ? '/delete' : '')
      return app.request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [API_HEADER]: '1', [QUEUE_HEADER]: '2', [REQUEST_HEADER]: id },
        body: JSON.stringify(
          id === clear
            ? { list: 'Reminders', raw: 'Water the plants' }
            : { list: 'Professional Todos', raw: 'Review Atlas', done: true },
        ),
      })
    }
    const replies = await Promise.all([replay(tick), replay(tick), replay(clear), replay(clear)])
    const changed = await readFile(file, 'utf8')
    await writeFile(file, content)
    const later = await Promise.all([replay(clear), replay(tick)])
    assert({
      given: 'a page and worker racing to submit the same change, then retries after someone undoes both',
      should: 'acknowledge each request without changing the same row a second time',
      actual: [
        replies.map((reply) => reply.headers.get(ACK_HEADER)),
        changed.includes('~~Review Atlas~~'),
        changed.includes('Water the plants'),
        later.map((reply) => reply.status),
        await readFile(file, 'utf8'),
      ],
      expected: [[tick, tick, clear, clear], true, false, [200, 200], content],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
