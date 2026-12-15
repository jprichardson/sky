import { spyOn } from 'bun:test'
import { runToolCommand } from '#commands/lib/chat/notebookTools.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { DRIVE_FOLDER_MIME, WORKSPACE_MIME, saveAccountTokens, saveOAuthClient } from '#lib/google/mod.ts'
import { assert, test } from '#test'
import type { CommentPage } from './lib/readComments.ts'
import type { FolderPage } from './lib/readWorkspaceFile.ts'
import GoogleRead from './read.ts'

test('google_read lists a shared Drive folder, continues it, and opens a child through the same tool', async () => {
  const id = 'atlas-shared-folder-123'
  const target = `https://drive.google.com/drive/folders/${id}?resourcekey=0-Atlas`
  const folder = { id, name: 'Atlas', mimeType: DRIVE_FOLDER_MIME, webViewLink: target }
  const sheet = {
    id: 'atlas-budget-sheet-123',
    name: 'Budget',
    mimeType: WORKSPACE_MIME.sheet,
    webViewLink: 'https://docs.google.com/spreadsheets/d/atlas-budget-sheet-123/edit',
  }
  const context = CommandContext.test(config)
  await saveOAuthClient(context.secrets, { clientId: 'id', clientSecret: 'secret' })
  for (const email of ['jane@example.com', 'jane@atlas.example']) {
    await saveAccountTokens(context.secrets, email, { refreshToken: 'rt', accessToken: email, scopes: [] })
  }
  const tasks = new CommandService(context)
  const get = spyOn(tasks, 'get').mockResolvedValue(GoogleRead)
  const requests: string[] = []
  const listings: URLSearchParams[] = []
  const http = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    const key = headers.get('X-Goog-Drive-Resource-Keys')
    const account = headers.get('Authorization')?.slice('Bearer '.length)
    requests.push(`${init?.method ?? 'GET'} ${url.pathname} ${account} ${key ?? '-'}`)
    if (url.pathname.endsWith(`/${id}`)) {
      return Response.json({ ...folder, capabilities: { canListChildren: account === 'jane@atlas.example' } })
    }
    if (url.pathname === '/drive/v3/files') {
      listings.push(url.searchParams)
      if (url.searchParams.get('pageToken') === 'more') return Response.json({ files: [sheet] })
      return Response.json({
        files: [
          { id: 'atlas-nested-folder-456', name: 'Archive', mimeType: DRIVE_FOLDER_MIME },
          { id: 'atlas-cover-image-123', name: 'Banner.png', mimeType: 'image/png' },
        ],
        nextPageToken: 'more',
      })
    }
    if (url.pathname.endsWith(`/${sheet.id}`)) return Response.json(sheet)
    if (url.pathname.endsWith(`/${sheet.id}/export`)) return new Response('Category,Cost\nHosting,1200')
    throw new Error('Unexpected Google request')
  }) as typeof fetch)
  const read = (input: Record<string, unknown>) =>
    runToolCommand(tasks, { commandName: 'google:read', toolName: 'google_read', needsApproval: false }, input)
  try {
    const first = await read({ target, account: 'jane@example.com' })
    const second = await read({ target, account: first.account, ...(first.next as FolderPage['next']) })
    const [child] = second.children as FolderPage['children']
    const opened = await read({ target: child!.url, account: second.account })
    assert({
      given: 'a folder visible to two accounts but listable by only one, with mixed types across pages',
      should: 'list only its direct children, record only the folder as read, and open the selected file separately',
      actual: {
        folder: [first.kind, first.name, first.id, first.account, first.files],
        children: first.children,
        pages: [first.complete, first.next, second.complete, second.next],
        content: opened.content,
        queries: listings.map((p) => [
          p.get('q'),
          p.get('supportsAllDrives'),
          p.get('includeItemsFromAllDrives'),
          p.get('pageToken'),
          p.get('fields')?.includes('nextPageToken'),
        ]),
        requests,
      },
      expected: {
        folder: ['folder', 'Atlas', id, 'jane@atlas.example', [{ title: 'Atlas', url: target }]],
        children: [
          { id: 'atlas-nested-folder-456', name: 'Archive', kind: 'folder' },
          { id: 'atlas-cover-image-123', name: 'Banner.png', kind: 'image/png' },
        ],
        pages: [false, { pageToken: 'more' }, true, undefined],
        content: 'Category,Cost\nHosting,1200',
        queries: [null, 'more'].map((token) => [`'${id}' in parents and trashed = false`, 'true', 'true', token, true]),
        requests: [
          `GET /drive/v3/files/${id} jane@example.com ${id}/0-Atlas`,
          `GET /drive/v3/files/${id} jane@atlas.example ${id}/0-Atlas`,
          `GET /drive/v3/files jane@atlas.example ${id}/0-Atlas`,
          `GET /drive/v3/files/${id} jane@atlas.example ${id}/0-Atlas`,
          `GET /drive/v3/files jane@atlas.example ${id}/0-Atlas`,
          `GET /drive/v3/files/${sheet.id} jane@atlas.example -`,
          `GET /drive/v3/files/${sheet.id}/export jane@atlas.example -`,
        ],
      },
    })
  } finally {
    http.mockRestore()
    get.mockRestore()
  }
})

test('google_read delivers a long discussion through the last Drive page on the original file', async () => {
  const target = 'https://drive.google.com/file/d/atlas-source/view'
  const opening = 'Which milestone moved?\n' + 'Opening details. '.repeat(300)
  const quoted = 'Quoted passage. '.repeat(40)
  const answer = 'First milestone. '.repeat(1300)
  const followUp = 'Revised schedule. '.repeat(1300)
  let question = opening
  const requests: string[] = []
  const context = CommandContext.test(config)
  await saveOAuthClient(context.secrets, { clientId: 'id', clientSecret: 'secret' })
  await saveAccountTokens(context.secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const tasks = new CommandService(context)
  const get = spyOn(tasks, 'get').mockResolvedValue(GoogleRead)
  const http = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname === '/drive/v3/files/atlas-source') {
      return Response.json({
        id: 'atlas-source',
        name: 'Atlas.docx',
        webViewLink: target,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
    }
    if (url.pathname !== '/drive/v3/files/atlas-source/comments') throw new Error('Unexpected Drive request')
    if (url.searchParams.get('pageToken') === 'next-drive-page') {
      return Response.json({ comments: [{ id: 'last', content: 'All milestones confirmed.' }] })
    }
    return Response.json({
      comments: [
        {
          id: 'thread',
          content: question,
          quotedFileContent: { value: quoted },
          replies: [
            { id: 'answer', content: answer },
            { id: 'closed', action: 'resolve' },
            { id: 'change', content: followUp, action: 'reopen' },
          ],
        },
      ],
      nextPageToken: 'next-drive-page',
    })
  }) as typeof fetch)
  const call = (position?: CommentPage['next']) =>
    runToolCommand(
      tasks,
      { commandName: 'google:read', toolName: 'google_read', needsApproval: false },
      { target, comments: true, ...position },
    )
  try {
    const pages: CommentPage[] = []
    let position: CommentPage['next']
    do {
      const result = await call(position)
      if (!result.success) throw new Error(String(result.error))
      const page = result as unknown as CommentPage
      pages.push(page)
      position = page.next
    } while (position && pages.length < 5)
    const first = pages[0]!.comments[0]!
    const continuation = pages[1]!.comments[0]!
    question = 'The discussion changed.'
    const stale = await call(pages[0]!.next)
    assert({
      given: 'an uploaded file with a conversation spanning the tool budget and a second Drive page',
      should: 'read the original discussion without conversion, deliver every reply once, and reject a shifted offset',
      actual: {
        opening: 'content' in first && first.content === opening && first.quoted === quoted,
        replies: pages
          .flatMap((page) => page.comments.flatMap((thread) => thread.replies ?? []))
          .map((reply) => [reply.id, reply.content, reply.action]),
        progress: pages.map((page) => [page.repliesReturned, page.complete]),
        continuing: 'replyOffset' in continuation && [
          continuation.id,
          continuation.replyCount,
          continuation.replyOffset,
        ],
        last: pages.at(-1)!.comments[0]?.id,
        stale: stale.success === false && String(stale.error).includes('Restart'),
        readOnly: requests.every(
          (request) =>
            request === 'GET /drive/v3/files/atlas-source' || request === 'GET /drive/v3/files/atlas-source/comments',
        ),
      },
      expected: {
        opening: true,
        replies: [
          ['answer', answer, undefined],
          ['closed', undefined, 'resolve'],
          ['change', followUp, 'reopen'],
        ],
        progress: [
          [2, false],
          [1, false],
          [0, true],
        ],
        continuing: ['thread', 3, 2],
        last: 'last',
        stale: true,
        readOnly: true,
      },
    })
  } finally {
    http.mockRestore()
    get.mockRestore()
  }
})
