import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { HEADLESS, NBFS_LAYOUT } from '#config'
import { writeJson } from '#lib/jobs/files.ts'
import { createDayRoutes } from '#service/handler/day/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { getThemeAsset, OFFLINE_WORKER } from '../../web/bundle.ts'
import {
  ACK_HEADER,
  API_HEADER,
  API_VERSION,
  QUEUE_HEADER,
  REQUEST_HEADER,
  SUPPORTED_QUEUES,
} from '../../web/protocol.ts'

/** Check the actual write route and its receipt across two service instances.
 * A declaration in the client bundle alone cannot prove that retries are still safe. */
async function checkReplay(home: string) {
  const dir = await mkdtemp(path.join(home, 'phone-'))
  const book = path.join(dir, 'book')
  const timeDir = path.join(book, 'time')
  const day = new PlainDate('2030-04-08')
  const file = path.join(timeDir, dayFile(day))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(
    file,
    `---\nstarted: 08:00\ntz: UTC\n---\n\n# **${day.ymd} - ${day.dayShort}**\n\n## Professional Todos\n`,
    { flag: 'wx' },
  )
  for (const version of SUPPORTED_QUEUES) {
    const id = randomUUID()
    const text = `Verify offline operation (${version})`
    for (let attempt = 0; attempt < 2; attempt++) {
      const app = createDayRoutes({
        markdownBaseDir: book,
        timeDir,
        today: () => day,
        ownerNames: [],
        files: { userDataDir: path.join(dir, 'data') },
      })
      const response = await app.request(`/${day.ymd}/item/add`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [API_HEADER]: String(API_VERSION),
          [QUEUE_HEADER]: String(version),
          [REQUEST_HEADER]: id,
        },
        body: JSON.stringify({ requestId: id, kind: 'todos', category: 'Professional', text }),
      })
      const result = (await response.json()) as { view?: { day?: { ymd?: string } } }
      if (
        !response.ok ||
        response.headers.get(ACK_HEADER) !== id ||
        result.view?.day?.ymd !== day.ymd ||
        (await readFile(file, 'utf8')).split(text).length !== 2
      )
        throw new Error(`Queue version ${version} failed its replay check.`)
    }
  }
}

/** Run inside the candidate so a broken SPA or worker cannot strand a working phone. */
if (import.meta.main) {
  const report = process.argv[2]
  if (!report) throw new Error('Missing client report path.')
  const worker = await getThemeAsset(OFFLINE_WORKER.asset)
  if (!worker?.content.byteLength) throw new Error('Missing service worker.')
  for (const name of ['main.js', 'main.css']) {
    const asset = await getThemeAsset(name)
    if (!asset?.content.byteLength || asset.build !== worker.build) throw new Error('Incomplete web client.')
  }
  await checkReplay(path.dirname(report))
  await writeJson(report, {
    build: worker.build,
    api: API_VERSION,
    queue: SUPPORTED_QUEUES,
    layout: NBFS_LAYOUT,
    headless: HEADLESS,
  })
}
