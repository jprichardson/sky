import { rm, unlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTempDir, delay, eventually, liveWatcher, PATIENCE_MS } from './test-helpers.ts'

// Opt in to testing the real filesystem watcher backend alongside the scripted tests in mod_test.ts.
const ignore = !['darwin', 'linux'].includes(process.platform) || !env.get('SKY_WATCH_TESTS')

test('MarkdownWatcher delivers live create, modify, and remove events for .md files', { ignore }, async () => {
  const tempDir = await createTempDir('mdwatch-live-')
  const { events, stop } = await liveWatcher(tempDir, ['create', 'modify', 'remove'])

  try {
    // 1. Create
    const filePath = path.join(tempDir, 'note.md')
    let deadline = performance.now() + PATIENCE_MS
    while (performance.now() < deadline && !events.some((e) => e.file === filePath && e.contents === '# Hello')) {
      await writeFile(filePath, '# Hello')
      await delay(100)
    }

    // 2. Modify
    deadline = performance.now() + PATIENCE_MS
    while (performance.now() < deadline && !events.some((e) => e.file === filePath && e.contents === '# Updated')) {
      await writeFile(filePath, '# Updated')
      await delay(100)
    }

    // 3. Remove (retry with a fresh file if FSEvents drops the first unlink under load)
    const removed = (file: string | undefined) => /note(-\d+)?\.md$/.test(file ?? '')
    deadline = performance.now() + PATIENCE_MS
    for (let n = 1; performance.now() < deadline && !events.some((e) => removed(e.file) && e.event === 'remove'); n++) {
      const target = n === 1 ? filePath : path.join(tempDir, `note-${n}.md`)
      if (n > 1) await writeFile(target, '# Will be deleted')
      await unlink(target)
      await eventually(() => events.some((e) => removed(e.file) && e.event === 'remove'), 2000)
    }

    const removeEvent = events.find((e) => removed(e.file) && e.event === 'remove')
    assert({
      given: 'a .md file created, modified, and removed under a live watcher',
      should: 'deliver create and modify with contents, and remove without contents',
      actual: {
        created: events.some((e) => e.file === filePath && e.contents === '# Hello'),
        modified: events.some((e) => e.file === filePath && e.contents === '# Updated'),
        removed: removeEvent !== undefined,
        removeContents: removeEvent?.contents,
      },
      expected: {
        created: true,
        modified: true,
        removed: true,
        removeContents: undefined,
      },
    })
  } finally {
    await stop()
    await rm(tempDir, { recursive: true, force: true })
  }
})
