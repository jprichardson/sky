import { assert, test } from '#test'
import { filesHref, filesRouteOf } from './filesRoute.ts'

test({ name: 'day files page - the route is the day and the folder open in it' }, () => {
  assert({
    given: "the day's files, a folder two deep with an encoded space, and other pages",
    should: 'name the day and the folder, and nothing for the rest',
    actual: [
      filesRouteOf('/2026-09-03/files'),
      filesRouteOf('/2026-09-03/files/photos/raw%20shots'),
      filesRouteOf('/2026-09-03'),
      filesRouteOf('/explorer/time/x.md'),
    ],
    expected: [{ ymd: '2026-09-03', folder: '' }, { ymd: '2026-09-03', folder: 'photos/raw shots' }, null, null],
  })
  assert({
    given: 'a folder with a space',
    should: 'write the page path the route reads back',
    actual: filesRouteOf(filesHref('2026-09-03', 'photos/raw shots')),
    expected: { ymd: '2026-09-03', folder: 'photos/raw shots' },
  })
})
