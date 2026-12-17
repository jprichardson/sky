import { spyOn } from 'bun:test'
import { Buffer } from 'node:buffer'
import sharp from 'sharp'
import { assert, test } from '#test'
import { slackConnection } from '../../lib/agentSlack.ts'
import { SlackConnectionError } from '../../lib/connection.ts'
import {
  extractSlackFileId,
  extractSlackMessageAttachments,
  fetchSlackImage,
  isSlackFileUrl,
  parseSlackImageTarget,
  SlackImageReadError,
} from './slackImages.ts'

const workspace = 'https://atlas.slack.com'
const teamWorkspace = 'https://atlas-eng.slack.com'
const pngFixture = () =>
  sharp(
    Buffer.from(
      '<svg width="64" height="32" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="32" fill="white"/><text x="4" y="20">Atlas 42</text></svg>',
    ),
  )
    .png()
    .toBuffer()

const jpegFixture = () =>
  sharp(
    Buffer.from(
      '<svg width="64" height="32" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="32" fill="white"/></svg>',
    ),
  )
    .jpeg()
    .toBuffer()

test('parseSlackImageTarget recognizes Slack file IDs, permalinks, and files.slack.com URLs while rejecting unsafe hosts', () => {
  const priUrl = 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0001/daily-chart.png'
  const tmbUrl = 'https://files.slack.com/files-tmb/T0ATLAS0001-F0ATLAS0002-deadbeef/preview.jpg'
  const permalink = `${workspace}/files/U0JANE0001/F0ATLAS0003/roadmap.png`
  const shortPermalink = `${workspace}/files/F0ATLAS0004`
  const appLink = 'https://app.slack.com/files/U0JANE0001/F0ATLAS0005/summary.webp'

  assert({
    given: 'bare IDs, Slack file permalinks, files.slack.com URLs, and invalid or external URLs',
    should: 'extract file IDs and workspaces cleanly and reject non-Slack or unsafe URLs',
    actual: {
      ids: [
        extractSlackFileId('F0ATLAS0001'),
        extractSlackFileId(priUrl),
        extractSlackFileId(tmbUrl),
        extractSlackFileId(permalink),
        extractSlackFileId(shortPermalink),
        extractSlackFileId(appLink),
        extractSlackFileId('https://example.com/files/U0JANE0001/F0ATLAS0001/chart.png'),
      ],
      urls: [
        isSlackFileUrl(priUrl),
        isSlackFileUrl(permalink),
        isSlackFileUrl('http://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0001/chart.png'),
        isSlackFileUrl('https://files.slack.com:8443/files-pri/T0ATLAS0001-F0ATLAS0001/chart.png'),
        isSlackFileUrl('https://example.com/chart.png'),
        isSlackFileUrl('/tmp/chart.png'),
      ],
      targets: [
        parseSlackImageTarget({ slackFile: 'F0ATLAS0001', workspace }),
        parseSlackImageTarget({ path: priUrl }),
        parseSlackImageTarget({ path: permalink }),
        parseSlackImageTarget({ slackFile: 'https://example.com/chart.png' }),
        parseSlackImageTarget({ path: 'F0ATLAS0001' }),
      ],
    },
    expected: {
      ids: ['F0ATLAS0001', 'F0ATLAS0001', 'F0ATLAS0002', 'F0ATLAS0003', 'F0ATLAS0004', 'F0ATLAS0005', undefined],
      urls: [true, true, false, false, false, false],
      targets: [
        { fileId: 'F0ATLAS0001', workspace, label: 'F0ATLAS0001' },
        { fileId: 'F0ATLAS0001', directUrl: priUrl, workspace: undefined, label: 'daily-chart.png' },
        { fileId: 'F0ATLAS0003', linkWorkspace: workspace, label: 'roadmap.png' },
        undefined,
        undefined,
      ],
    },
  })
})

test('extractSlackMessageAttachments surfaces Block Kit, file, and legacy images and deduplicates shared IDs', () => {
  const row = {
    files: [
      {
        id: 'F0ATLAS0001',
        name: 'overview.png',
        title: 'Overview',
        mimetype: 'image/png',
        size: 12000,
        original_w: 1200,
        original_h: 800,
        permalink: `${workspace}/files/U0JANE0001/F0ATLAS0001/overview.png`,
      },
      {
        id: 'F0ATLASPDF1',
        name: 'brief.pdf',
        mimetype: 'application/pdf',
        size: 5000,
        permalink: `${workspace}/files/U0JANE0001/F0ATLASPDF1/brief.pdf`,
      },
      {
        id: 'F0ATLASEXT1',
        name: 'Deck.png',
        mimetype: 'image/png',
        mode: 'external',
        is_external: true,
        permalink: `${workspace}/files/U0JANE0001/F0ATLASEXT1/Deck.png`,
      },
    ],
    blocks: [
      {
        type: 'image',
        slack_file: { id: 'F0ATLAS0001' },
        image_url: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0001/overview.png',
        alt_text: 'Overview',
        image_bytes: 12000,
      },
      {
        type: 'image',
        slack_file: { id: 'F0ATLAS0002' },
        image_url: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0002/signups.png',
        title: { type: 'plain_text', text: 'Daily Signups' },
        alt_text: 'Daily Signups',
        image_width: 1600,
        image_height: 900,
        image_bytes: 95000,
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: 'Summary' },
        accessory: {
          type: 'image',
          image_url: 'https://charts.example.com/public.png',
          alt_text: 'External chart',
        },
      },
      {
        type: 'context',
        elements: [
          { type: 'image', image_url: 'https://cdn.example.com/icon-16.png', alt_text: 'Bot icon' },
          {
            type: 'image',
            slack_file: { id: 'F0ATLAS0003' },
            image_url: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0003/context-chart.webp',
            alt_text: 'Context chart',
          },
        ],
      },
    ],
    attachments: [
      {
        image_url: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0004/legacy.jpg',
        title: 'Legacy graph',
        image_bytes: 42000,
      },
    ],
  }

  const extracted = extractSlackMessageAttachments(row, workspace)
  assert({
    given:
      'a Slack message combining uploaded files, duplicate block images, external images, context icons, and legacy attachments',
    should:
      'deduplicate by file ID, emit read_image only for Slack-hosted readable images, keep non-image files, and skip decorative context icons',
    actual: extracted,
    expected: [
      {
        id: 'F0ATLAS0001',
        name: 'overview.png',
        title: 'Overview',
        mediaType: 'image/png',
        bytes: 12000,
        width: 1200,
        height: 800,
        link: `${workspace}/files/U0JANE0001/F0ATLAS0001/overview.png`,
        read_image: { slackFile: 'F0ATLAS0001', workspace },
      },
      {
        id: 'F0ATLASPDF1',
        name: 'brief.pdf',
        mediaType: 'application/pdf',
        bytes: 5000,
        link: `${workspace}/files/U0JANE0001/F0ATLASPDF1/brief.pdf`,
      },
      {
        id: 'F0ATLASEXT1',
        name: 'Deck.png',
        mediaType: 'image/png',
        link: `${workspace}/files/U0JANE0001/F0ATLASEXT1/Deck.png`,
      },
      {
        id: 'F0ATLAS0002',
        name: 'signups.png',
        title: 'Daily Signups',
        mediaType: 'image/png',
        bytes: 95000,
        width: 1600,
        height: 900,
        link: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0002/signups.png',
        read_image: { slackFile: 'F0ATLAS0002', workspace },
      },
      {
        name: 'public.png',
        title: 'External chart',
        mediaType: 'image/png',
        link: 'https://charts.example.com/public.png',
      },
      {
        id: 'F0ATLAS0003',
        name: 'context-chart.webp',
        title: 'Context chart',
        mediaType: 'image/webp',
        link: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0003/context-chart.webp',
        read_image: { slackFile: 'F0ATLAS0003', workspace },
      },
      {
        id: 'F0ATLAS0004',
        name: 'legacy.jpg',
        title: 'Legacy graph',
        mediaType: 'image/jpeg',
        bytes: 42000,
        link: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLAS0004/legacy.jpg',
        read_image: { slackFile: 'F0ATLAS0004', workspace },
      },
    ],
  })
})

test('fetchSlackImage verifies metadata, downloads private raster bytes, handles HEIC previews, and falls back on Enterprise Grid permalinks', async () => {
  const png = await pngFixture()
  const jpg = await jpegFixture()
  const requests: { url: string; headers: Headers }[] = []

  const creds = spyOn(slackConnection, 'credentials').mockImplementation(async (selector) => {
    if (selector === teamWorkspace) throw new SlackConnectionError({ reason: 'missing' })
    return { workspace, token: 'mock-xoxc-token', cookie: 'mock-xoxd-cookie' }
  })
  const failure = spyOn(slackConnection, 'reportFailure').mockResolvedValue(undefined)
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    requests.push({ url: url.href, headers })
    if (url.origin === workspace && url.pathname === '/api/files.info') {
      const id = init?.body instanceof URLSearchParams ? init.body.get('file') : null
      if (id === 'F0ATLASPNG1') {
        return Response.json({
          ok: true,
          file: {
            id,
            name: 'chart',
            title: 'Weekly Chart',
            mimetype: 'image/png',
            size: png.byteLength,
            url_private: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLASPNG1/chart',
            permalink: `${workspace}/files/U0JANE0001/${id}/chart`,
          },
        })
      }
      if (id === 'F0ATLASHEIC') {
        return Response.json({
          ok: true,
          file: {
            id,
            name: 'photo.heic',
            mimetype: 'image/heic',
            size: 50000,
            url_private: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLASHEIC/photo.heic',
            thumb_1024: 'https://files.slack.com/files-tmb/T0ATLAS0001-F0ATLASHEIC-abc/photo_1024.jpg',
            permalink: `${workspace}/files/U0JANE0001/${id}/photo.heic`,
          },
        })
      }
    }
    if (url.href === 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLASPNG1/chart') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLASPNG1/final.png' },
      })
    }
    if (url.href === 'https://files.slack.com/files-pri/T0ATLAS0001-F0ATLASPNG1/final.png') {
      return new Response(new Uint8Array(png), { status: 200, headers: { 'content-type': 'image/png' } })
    }
    if (url.href === 'https://files.slack.com/files-tmb/T0ATLAS0001-F0ATLASHEIC-abc/photo_1024.jpg') {
      return new Response(new Uint8Array(jpg), { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }
    throw new Error(`Unexpected request: ${url.href}`)
  }) as typeof fetch)

  try {
    const teamTarget = parseSlackImageTarget({ path: `${teamWorkspace}/files/U0JANE0001/F0ATLASPNG1/chart` })!
    const fetchedPng = await fetchSlackImage(teamTarget)
    const heicTarget = parseSlackImageTarget({ slackFile: 'F0ATLASHEIC', workspace })!
    const fetchedHeic = await fetchSlackImage(heicTarget)
    const downloadReq = requests.find((r) => r.url.endsWith('/final.png'))!

    assert({
      given: 'an Enterprise Grid PNG with a same-host Slack redirect and a HEIC image with a 1024px JPEG preview',
      should:
        'send Slack credentials only to Slack hosts, add the verified extension, and use the raster preview for HEIC',
      actual: {
        pngMeta: {
          name: fetchedPng.name,
          title: fetchedPng.title,
          mediaType: fetchedPng.mediaType,
          bytes: fetchedPng.data.byteLength,
          fileId: fetchedPng.fileId,
          workspace: fetchedPng.workspace,
          preview: fetchedPng.preview,
        },
        authHeaders: [
          downloadReq.headers.get('authorization'),
          downloadReq.headers.get('cookie'),
          downloadReq.headers.get('referer'),
        ],
        heicMeta: {
          name: fetchedHeic.name,
          mediaType: fetchedHeic.mediaType,
          preview: fetchedHeic.preview,
          bytes: fetchedHeic.data.byteLength,
        },
        failures: failure.mock.calls.length,
      },
      expected: {
        pngMeta: {
          name: 'chart.png',
          title: 'Weekly Chart',
          mediaType: 'image/png',
          bytes: png.byteLength,
          fileId: 'F0ATLASPNG1',
          workspace,
          preview: undefined,
        },
        authHeaders: ['Bearer mock-xoxc-token', 'd=mock-xoxd-cookie', 'https://app.slack.com/'],
        heicMeta: {
          name: 'photo.heic.jpg',
          mediaType: 'image/jpeg',
          preview: true,
          bytes: jpg.byteLength,
        },
        failures: 0,
      },
    })
  } finally {
    fetchMock.mockRestore()
    failure.mockRestore()
    creds.mockRestore()
  }
})

test('fetchSlackImage rejects non-images, cross-host redirects, HTML login pages, oversized responses, and aborts', async () => {
  const png = await pngFixture()
  const creds = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace,
    token: 'mock-token',
    cookie: 'mock-cookie',
  })
  const failure = spyOn(slackConnection, 'reportFailure').mockResolvedValue(undefined)
  const visited: string[] = []
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    visited.push(url.href)
    if (url.origin === workspace && url.pathname === '/api/files.info') {
      const id = init?.body instanceof URLSearchParams ? init.body.get('file') : null
      if (id === 'F0VIDEO0001') {
        return Response.json({
          ok: true,
          file: {
            id,
            name: 'clip.mp4',
            mimetype: 'video/mp4',
            size: 1000,
            url_private: 'https://files.slack.com/files-pri/T0-F0VIDEO0001/clip.mp4',
          },
        })
      }
      if (id === 'F0REDIR0001') {
        return Response.json({
          ok: true,
          file: {
            id,
            name: 'leak.png',
            mimetype: 'image/png',
            size: 100,
            url_private: 'https://files.slack.com/files-pri/T0-F0REDIR0001/leak.png',
          },
        })
      }
      if (id === 'F0HTML00001') {
        return Response.json({
          ok: true,
          file: {
            id,
            name: 'login.png',
            mimetype: 'image/png',
            size: 100,
            url_private: 'https://files.slack.com/files-pri/T0-F0HTML00001/login.png',
          },
        })
      }
      if (id === 'F0HUGE00001') {
        return Response.json({
          ok: true,
          file: {
            id,
            name: 'huge.png',
            mimetype: 'image/png',
            size: 50,
            url_private: 'https://files.slack.com/files-pri/T0-F0HUGE00001/huge.png',
          },
        })
      }
    }
    if (url.href.endsWith('/leak.png')) {
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/steal.png' } })
    }
    if (url.href.endsWith('/login.png')) {
      return new Response('<html>Sign in to Slack</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    }
    if (url.href.endsWith('/huge.png')) {
      return new Response(new Uint8Array(png), { status: 200, headers: { 'content-type': 'image/png' } })
    }
    throw new Error(`Unexpected request: ${url.href}`)
  }) as typeof fetch)

  const failMessage = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'unexpected-success'
    } catch (error) {
      return error instanceof SlackImageReadError ? error.message : String(error)
    }
  }

  try {
    const videoErr = await failMessage(() => fetchSlackImage({ fileId: 'F0VIDEO0001', workspace, label: 'clip.mp4' }))
    const redirErr = await failMessage(() => fetchSlackImage({ fileId: 'F0REDIR0001', workspace, label: 'leak.png' }))
    const htmlErr = await failMessage(() => fetchSlackImage({ fileId: 'F0HTML00001', workspace, label: 'login.png' }))
    const hugeErr = await failMessage(() =>
      fetchSlackImage({ fileId: 'F0HUGE00001', workspace, label: 'huge.png' }, { maxBytes: 100 }),
    )
    const aborted = await fetchSlackImage(
      { fileId: 'F0VIDEO0001', workspace, label: 'clip.mp4' },
      { signal: AbortSignal.abort() },
    ).then(
      () => false,
      () => true,
    )

    assert({
      given:
        'a video attachment, a cross-host redirect, an HTML sign-in response, an oversized download, and an aborted signal',
      should: 'fail clearly without leaking credentials to non-Slack hosts and propagate aborts',
      actual: {
        videoRejected: videoErr.includes('video/mp4'),
        redirectRejected: redirErr.includes('sign-in redirect'),
        neverHitExternalHost: visited.every((href) => !href.includes('evil.example')),
        htmlRejected: htmlErr.includes('HTML page'),
        hugeRejected: hugeErr.includes('limit') || hugeErr.includes('largest image'),
        aborted,
      },
      expected: {
        videoRejected: true,
        redirectRejected: true,
        neverHitExternalHost: true,
        htmlRejected: true,
        hugeRejected: true,
        aborted: true,
      },
    })
  } finally {
    fetchMock.mockRestore()
    failure.mockRestore()
    creds.mockRestore()
  }
})
