import { readFile, readdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { collectionSources } from '#lib/agents/collectionSources.ts'
import { assert, test } from '#test'
import { first, fixture, handbook, meeting, second, third, transcript } from './fixture.ts'
import { blank, type Interpretation, type Overview, type Matches, type Review } from './types.ts'

const draft = { ...blank, rules: [['series', 'Atlas Call']], name: 'Team Calls', description: 'Shared meetings' }
function client(app: Awaited<ReturnType<typeof fixture>>['app']) {
  const send = (route: string, body?: unknown) =>
    app.request(
      'http://localhost/collections/_api' + (route ? '/' + route : ''),
      body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {},
    )
  async function read<T>(route: string, body?: unknown): Promise<T> {
    const res = await send(route, body)
    if (!res.ok) throw new Error(route + ' ' + res.status + ' ' + (await res.text()))
    return (await res.json()) as T
  }
  const search = (q: string) => read<Matches>('search', { ...blank, q, limit: 50 })
  const overview = () => read<Overview>('')
  const save = async () => (await read<{ id: string }>('save', draft)).id
  const sync = () => read('sync', {})
  return { send, read, search, overview, save, sync }
}

test('Collections searches the actual transcript, stores a named query and respects exclusions', async () => {
  const env = await fixture()
  try {
    const { search, read, overview, send } = client(env.app)
    await env.owner.put(
      first,
      meeting('Summer roadmap', true).replace('file: Source.mp4', 'file: Source.mp4\n  - file: ../Other.txt'),
    )
    const raw = await search('atlas call')
    const text = await search('trail signs')
    assert({
      given: 'a loose match, an attached transcript and two calls',
      should: 'suggest the series and return the matching meeting only once',
      actual: [
        raw.count,
        raw.options[0]?.rule,
        raw.options[0]?.count,
        text.count,
        text.rows[0]?.id,
        text.rows[0]?.transcripts,
        text.rows[0]?.text,
        text.rows[0]?.missing,
      ],
      expected: [
        3,
        ['series', 'Atlas Call'],
        2,
        1,
        first,
        ['Notes.vtt'],
        'Transcript · Jane Doe: Check the trail signs on Friday.',
        ['../Other.txt'],
      ],
    })
    const { id } = await read<{ id: string }>('save', { ...draft, include: [handbook], exclude: [second] })
    const row = (await overview()).collections[0]
    const before = await read<Review>('review', { ids: [id], mode: 'live', recordings: false })
    await env.owner.put(third, meeting('Next steps'))
    const after = (await overview()).collections[0]
    const stale = await send('share', {
      ids: [id],
      mode: 'live',
      recordings: false,
      revision: before.revision,
      recipient: { agent: 'eleanor' },
    })
    assert({
      given: 'a new match after preview',
      should: 'keep the manual item, reject stale approval and update the count',
      actual: [row.name, row.count, before.items.map((i) => i.id).sort(), after.count, stale.status],
      expected: ['Team Calls', 2, [handbook, first].sort(), 3, 409],
    })
    await read('save', { ...draft, id, revision: row.revision, name: 'Revised' })
    const conflict = await send('save', { ...draft, id, revision: row.revision })
    const updated = (await overview()).collections[0]
    await read('remove', { id, revision: updated.revision })
    assert({
      given: 'concurrent edits followed by removal',
      should: 'refuse a stale write and trash only the definition',
      actual: [
        conflict.status,
        (await overview()).collections.length,
        await readdir(env.owner.trashDir),
        !!(await readFile(path.join(env.owner.base, first))),
      ],
      expected: [409, 0, [id + '.md'], true],
    })
  } finally {
    await env.close()
  }
})

test(
  {
    name: 'The guest receives approved documents and transcripts, seeks into recordings and loses access on revoke',
    timeout: 30000,
  },
  async () => {
    const f = await fixture()
    try {
      const { save, read, sync, overview } = client(f.app)
      const id = await save()
      const selection = { ids: [id], mode: 'review', recordings: true }
      const review = await read<Review>('review', selection)
      await read('share', { ...selection, revision: review.revision, recipient: { agent: 'eleanor' } })
      await sync()
      const access = async () => (await overview()).collections[0].access[0]
      const folder = path.join(f.guest.base, 'library/Shared')
      const copies = await readdir(folder)
      const doc = await readFile(
        path.join(
          folder,
          copies.find((s) => s.includes('Summer'))!,
        ),
        'utf8',
      )
      const media = doc.match(/\/collections\/_api\/play\/[a-f0-9]+/)![0]
      const actual = await f.remote.request('http://localhost' + media, { headers: { Range: 'bytes=2-5' } })
      const files = path.join(f.guest.data, 'files/library/Shared')
      const names = await readdir(files)
      const result = await f.remote.request('http://localhost/search/_api?q=trail%20signs')
      const hits = (await result.json()) as { total: number }
      assert({
        given: 'an authorized guest requesting four bytes',
        should: 'keep one searchable entry per meeting and the original transcript with no recording replica',
        actual: [
          copies.length,
          names.length,
          await readFile(path.join(files, names[0]), 'utf8'),
          hits.total,
          actual.status,
          actual.headers.get('content-range'),
          await actual.text(),
        ],
        expected: [2, 1, transcript, 1, 206, 'bytes 2-5/10', '2345'],
      })
      await f.owner.put(third, meeting('Updates'))
      await sync()
      const sources = () =>
        collectionSources(
          f.guest.base,
          path.join(f.guest.data, 'state'),
          'What did we decide during the last three atlas calls?',
        )
      const excerpts = await sources()
      assert({
        given: 'an agent preparing a response with an unapproved match and a separate transcript',
        should: 'see only the two reviewed deliveries and be able to cite the transcript',
        actual: [
          excerpts.map((s) => s.title),
          excerpts.some((s) => s.content.includes('00:01:15.000') && s.content.includes('trail signs')),
        ],
        expected: [['Atlas Call · A new trail guide', 'Atlas Call · Summer roadmap'], true],
      })
      const pending = await access()
      const n = (await readdir(folder)).length
      await read('access', { id: pending.id, action: 'allow', document: third })
      await sync()
      const m = (await readdir(folder)).length
      await read('access', { id: pending.id, action: 'revoke' })
      await sync()
      assert({
        given: 'one additional meeting under review and a revocation',
        should: 'wait for approval, then retire all managed copies on revoke',
        actual: [
          pending.pending.map((d) => d.id),
          n,
          m,
          (await readdir(folder)).length,
          (await readdir(files)).length,
          await sources(),
          (await f.remote.request('http://localhost' + media)).status,
        ],
        expected: [[third], 2, 3, 0, 0, [], 403],
      })
    } finally {
      await f.close()
    }
  },
)

test('A connection invitation is read-only and scoped to one verified login and one approved list', async () => {
  const f = await fixture()
  try {
    const { save, read, overview } = client(f.app)
    const id = await save()
    const selection = { ids: [id], mode: 'snapshot', recordings: false }
    const review = await read<Review>('review', selection)
    const { link } = await read<{ link: string }>('share', {
      ...selection,
      revision: review.revision,
      recipient: { name: 'Jane Doe', email: 'jane@example.com' },
    })
    await f.owner.put(third, meeting('Another meeting'))
    const get = (login = 'jane@example.com', url = link) =>
      f.app.request(url, { headers: { 'Tailscale-User-Login': login } })
    const page = await (await get()).text()
    const file = page.match(/\?transcript=[a-f0-9]+/)![0]
    const attached = await get(undefined, link + file)
    assert({
      given: 'a private link, an extra match and an unrelated account',
      should: 'expose only approved records with the original transcript and no recording',
      actual: [
        page.includes('Summer roadmap'),
        page.includes('Another meeting'),
        page.includes('Private plans'),
        page.includes('Source.mp4'),
        await attached.text(),
        (await get('elsewhere@example.com')).status,
        (await get(undefined, link.replace('sky.example.com', 'other.example.com'))).status,
        (await get(undefined, 'https://sky.example.com/collections/_api')).status,
      ],
      expected: [true, false, false, false, transcript, 403, 403, 403],
    })
    await writeFile(
      path.join(f.owner.base, 'collections', id + '.md'),
      (await readFile(path.join(f.owner.base, 'collections', id + '.md'), 'utf8')) + '\n',
    )
    assert({
      given: 'an external definition edit',
      should: 'pause access pending explicit review',
      actual: [(await overview()).collections[0].access[0].paused, (await get()).status],
      expected: [true, 403],
    })
  } finally {
    await f.close()
  }
})

test(
  { name: 'Overlapping collections deliver one up-to-date document with the union of permissions', timeout: 30000 },
  async () => {
    const f = await fixture()
    try {
      const { save, read, overview, sync } = client(f.app)
      const id = await save()
      const { id: single } = await read<{ id: string }>('save', {
        ...draft,
        name: 'Roadmap',
        rules: [],
        include: [first],
      })
      for (const selected of [id, single]) {
        const selection = { ids: [selected], mode: 'live', recordings: selected === single }
        const check = await read<Review>('review', selection)
        await read('share', { ...selection, revision: check.revision, recipient: { agent: 'eleanor' } })
      }
      await sync()
      const folder = path.join(f.guest.base, 'library/Shared')
      const names = await readdir(folder)
      const shared = path.join(
        folder,
        names.find((n) => n.includes('Summer'))!,
      )
      const old = await readFile(shared, 'utf8')
      const link = old.match(/\/collections\/_api\/play\/[a-f0-9]+/)![0]
      const access = (await overview()).collections.find((c) => c.id === single)!.access[0]
      await read('access', { id: access.id, action: 'revoke' })
      await f.owner.put(third, meeting('Update'))
      await f.owner.put(
        first,
        meeting('Summer roadmap', true).replace('offline maps', '[offline maps](https://example.com/)'),
      )
      await sync()
      const doc = await readFile(shared, 'utf8')
      assert({
        given: 'an additional matching meeting, a link-only edit and a playback grant removed',
        should: 'sync the new content and keep the overlapping document without its playback link',
        actual: [
          names.length,
          (await readdir(folder)).length,
          doc.includes('https://example.com/'),
          doc.includes(link),
        ],
        expected: [2, 3, true, false],
      })
      await f.owner.put(
        first,
        meeting('Summer roadmap', true).replace('offline maps', '[offline maps](https://example.com/changed)'),
      )
      await sync()
      const updated = await readFile(shared, 'utf8')
      await writeFile(shared, updated + '\nLocal edit')
      const sources = await collectionSources(f.guest.base, path.join(f.guest.data, 'state'), 'signs')
      assert({
        given: 'a second link-only edit followed by an unrelated local change',
        should: 'deliver the link change and exclude modified documents from agent evidence',
        actual: [updated.includes('https://example.com/changed'), sources.length],
        expected: [true, 0],
      })
      const last = (await overview()).collections.find((c) => c.id === id)!.access[0]
      await read('access', { id: last.id, action: 'revoke' })
      await sync()
      assert({
        given: 'a locally edited delivery alongside two other copies',
        should: 'preserve the local edit and retract the remaining documents and attachments',
        actual: [
          (await readdir(folder)).length,
          (await readFile(shared, 'utf8')).includes('Local edit'),
          (await readdir(path.join(f.guest.data, 'files/library/Shared'))).length,
        ],
        expected: [1, true, 0],
      })
    } finally {
      await f.close()
    }
  },
)

test({ name: 'Playback is bounded, seekable and reauthorized during a long stream', timeout: 30000 }, async () => {
  const f = await fixture()
  try {
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 3, 65)
    bytes.set([66, 67, 68], bytes.length - 3)
    await writeFile(path.join(f.owner.data, 'attachments/2031/01/15/Source.mp4'), bytes)
    const { save, read, overview } = client(f.app)
    const id = await save()
    const selection = { ids: [id], mode: 'snapshot', recordings: true }
    const review = await read<Review>('review', selection)
    const { link } = await read<{ link: string }>('share', {
      ...selection,
      revision: review.revision,
      recipient: { name: 'Jane Doe', email: 'jane@example.com' },
    })
    const open = (url: string, range?: string) =>
      f.app.request(url, {
        headers: { 'Tailscale-User-Login': 'jane@example.com', ...(range ? { Range: range } : {}) },
      })
    const page = await (await open(link)).text()
    const media = link + page.match(/\?recording=[a-f0-9]+/)![0]
    const whole = await open(media)
    const suffix = await open(media, 'bytes=-3')
    const invalid = await open(media, 'bytes=5000000-')
    assert({
      given: 'an approved recording longer than a single transfer',
      should: 'stream the full body on demand, support suffix seeks and reject invalid offsets',
      actual: [
        whole.status,
        bytes.equals(Buffer.from(await whole.arrayBuffer())),
        suffix.status,
        await suffix.text(),
        invalid.status,
      ],
      expected: [200, true, 206, 'BCD', 416],
    })
    const reader = (await open(media, 'bytes=1-')).body!.getReader()
    const first = await reader.read()
    const access = (await overview()).collections[0].access[0]
    await read('access', { id: access.id, action: 'change', recordings: false })
    const stopped = await reader.read().then(
      () => false,
      () => true,
    )
    assert({
      given: 'a playback permission revoked during a read',
      should: 'stop the next chunk and block new requests',
      actual: [first.value?.length, stopped, (await open(media)).status],
      expected: [1024 * 1024, true, 403],
    })
  } finally {
    await f.close()
  }
})

test('A query uses the same GraphQL paths on preview, save, review and live delivery', async () => {
  const q = 'All Atlas weeklies'
  const prompts: unknown[] = []
  const f = await fixture(async (input) => {
    prompts.push({ ...input, today: /^\d{4}-\d{2}-\d{2}$/.test(input.today) })
    return 'meetings(where: { series: "Atlas Weekly" }) { path }'
  })
  try {
    const { read, send, overview, sync } = client(f.app)
    const folder = 'time/2031/W03/01-16/meetings/'
    const put = async (file: string, metadata: string) => {
      const id = folder + file + '.md'
      await f.owner.put(id, '---\n' + metadata + '\n---\n\nAgenda')
      return id
    }
    const series = await put('Opening', 'series: Atlas Weekly')
    const title = await put('Discussion', 'summary: Division | Atlas weeklies · Discussion')
    const tagged = await put('Budget', 'tags: Team/Atlas/Weekly/Design')
    const filename = await put('10-00_Atlas-Weekly-Review', 'summary: Review')
    await put('Other', 'who: Atlas Weekly\nsummary: Atlas Weeklyish')
    await f.owner.put(folder + 'Mention.md', '---\nsummary: Planning\n---\n\nPrepare the Atlas Weekly.')
    const invalid = await send('interpret', { q, include: [first] })
    const { plan } = await read<Interpretation>('interpret', { q })
    if (!plan) throw new Error('Missing query')
    const filter = { ...blank, rules: [plan.rule] }
    const results = await read<Matches>('search', { ...filter, q: '', limit: 1 })
    const { id } = await read<{ id: string }>('save', { ...draft, ...filter, include: [handbook], exclude: [title] })
    const saved = (await overview()).collections[0]
    const selection = { ids: [id], mode: 'live', recordings: false }
    const review = await read<Review>('review', selection)
    await read('share', { ...selection, revision: review.revision, recipient: { agent: 'eleanor' } })
    const later = await put('Follow-up', 'meeting_series: Atlas Weekly')
    await sync()
    const access = (await overview()).collections[0].access[0]
    const shared = await read<{ id: string }[]>('shared-documents', { id: access.id })
    assert({
      given: 'mixed meeting names, a passing mention, manual selections and another match after sharing',
      should: 'use one generated query and deliver only current eligible matches, independent of preview pagination',
      actual: [
        invalid.status,
        prompts,
        results.count,
        results.rows.length,
        saved.rules,
        saved.count,
        review.items.map((r) => r.id).sort(),
        shared.map((r) => r.id).sort(),
        (await readdir(path.join(f.guest.base, 'library/Shared'))).filter((file) => file.endsWith('.md')).length,
      ],
      expected: [
        400,
        [{ query: q, today: true }],
        4,
        1,
        filter.rules,
        4,
        [series, tagged, filename, handbook].sort(),
        [series, tagged, filename, handbook, later].sort(),
        5,
      ],
    })
  } finally {
    await f.close()
  }
})

test('A Slack channel collection keeps similarly named channels out of previews and sharing', async () => {
  const f = await fixture(async () => '{ messages(where: { medium: "Slack", to: "#atlas" }) { path } }')
  try {
    const { read, overview } = client(f.app)
    const put = async (file: string, to: string, medium = 'Slack') => {
      const id = 'time/2031/W03/01-16/messages/' + file + '.md'
      await f.owner.put(id, `---\nmedium: ${medium}\nto: "${to}"\nsummary: ${file}\n---\n\nSee #atlas for details.`)
      return id
    }
    const firstPost = await put('Design', '#atlas')
    await put('News', '#atlas-news')
    await put('Email', '#atlas', 'Email')
    const { plan } = await read<Interpretation>('interpret', { q: 'All Slack posts in #atlas' })
    if (!plan) throw new Error('Missing query')
    const filter = { ...blank, rules: [plan.rule] }
    const preview = await read<Matches>('search', { ...filter, q: '', limit: 10 })
    const { id } = await read<{ id: string }>('save', { ...filter, name: 'Atlas posts', description: '' })
    await put('Planning', '#atlas-planning')
    const nextPost = await put('Update', '#atlas')
    const review = await read<Review>('review', { ids: [id], mode: 'live', recordings: false })
    assert({
      given: 'a named channel and new messages after saving',
      should: 'keep only Slack posts to that exact channel, including in the sharing review',
      actual: [
        preview.rows.map((row) => row.id),
        (await overview()).collections[0].count,
        review.items.map((item) => item.id).sort(),
      ],
      expected: [[firstPost], 2, [firstPost, nextPost].sort()],
    })
  } finally {
    await f.close()
  }
})

test('GraphQL topic constraints include the original transcript and preserve other filters', async () => {
  const f = await fixture(
    async () =>
      '{ meetings(where:{series:"Atlas Weekly", bodyContains:"trail signs", dateGte:"2031-01-15",dateLte:"2031-01-15"}) {path} }',
  )
  try {
    const { read, overview } = client(f.app)
    await f.owner.put(first, meeting('Outdoors', true).replace('series: Atlas Call', 'series: Atlas Weekly'))
    await f.owner.put(second, meeting('Signs').replace('series: Atlas Call', 'series: Atlas Weekly') + '\ntrail signs')
    const { plan } = await read<Interpretation>('interpret', { q: 'Atlas weeklies about trail signs on 2031-01-15' })
    if (!plan) throw new Error('Missing query')
    const filter = { ...blank, rules: [plan.rule] }
    const matches = await read<Matches>('search', { ...filter, q: '', limit: 3 })
    await read('save', { ...draft, ...filter })
    await writeFile(
      path.join(f.owner.data, 'attachments/2031/01/15/Notes.vtt'),
      transcript.replace('trail signs', 'road markings'),
    )
    await f.owner.put(
      first,
      meeting('Outdoors', true).replace('series: Atlas Call', 'series: Atlas Weekly') + '\nUpdated',
    )
    assert({
      given: 'a match only in an attached transcript and a different meeting outside the requested date',
      should: 'highlight the topic and re-evaluate a changed attachment with the same GraphQL',
      actual: [
        matches.rows.map((r) => r.id),
        matches.highlight,
        matches.rows[0]?.text,
        (await overview()).collections[0].count,
      ],
      expected: [[first], 'trail signs', 'Transcript · Jane Doe: Check the trail signs on Friday.', 0],
    })
  } finally {
    await f.close()
  }
})

test('Invalid, partial and broad GraphQL requests cannot become sharing rules', async () => {
  const f = await fixture(async ({ query }) => query)
  try {
    const { send, search, overview } = client(f.app)
    const bad = [
      'mutation { meetings { path } }',
      '{ __schema { types { name } } }',
      '{ meetings { path markdown } }',
      '{ meetings { day { path } } }',
      '{ meetings { path } unknown { path } }',
      '{ meetings(where:{bogus:"oops"}) {path} }',
      '{ documents {path} }',
      '{ meetings(where:{series:""}) {path} }',
      '{ meetings(limit:1) {path} }',
      '{ meetings(where:{dateGte:"2031-02-30"}) {path} }',
      '{ meetings(where:{bodyContains:null}) {path} }',
      '{ meetings @skip(if:true) {path} }',
    ]
    for (const query of bad) {
      const rules = [['query', 'Test', query]]
      assert({
        given: query,
        should: 'reject the entire operation during interpretation, preview and save',
        actual: [
          (await send('interpret', { q: query })).status,
          (await send('search', { ...blank, rules, q: '', limit: 10 })).status,
          (await send('save', { ...draft, rules })).status,
        ],
        expected: [503, 409, 409],
      })
    }
    assert({
      given: 'failed searches',
      should: 'leave normal search available and create no collection',
      actual: [(await search('offline')).count, (await overview()).collections.length],
      expected: [2, 0],
    })
  } finally {
    await f.close()
  }
})

test('Saved GraphQL unions reach beyond the default cap and never return documents outside the catalog', async () => {
  const f = await fixture(async () => '{ meetings {path} documents(where:{bodyContains:"hiking"}) {path} }')
  try {
    const { read, overview } = client(f.app)
    const root = 'time/2031/W03/01-16/meetings/'
    for (let i = 0; i < 501; i++)
      f.owner.store.set(path.join(f.owner.base, root + 'Example-' + i + '.md'), meeting('Walk') + '\nhiking')
    await f.owner.put('agents/Example/time/2031/W03/01-16/meetings/Other.md', meeting('Walk') + '\nhiking')
    const { plan } = await read<Interpretation>('interpret', { q: 'meetings or hiking documents' })
    if (!plan) throw new Error('Missing query')
    const filter = { ...blank, rules: [plan.rule] }
    const results = await read<Matches>('search', { ...filter, q: '', limit: 2 })
    await read('save', { ...draft, ...filter })
    assert({
      given: 'overlapping query roots, a nested agent and more than 500 results',
      should: 'deduplicate readable paths before pagination and keep complete membership',
      actual: [results.total, results.rows.length, (await overview()).collections[0].count],
      expected: [503, 2, 503],
    })
  } finally {
    await f.close()
  }
})
