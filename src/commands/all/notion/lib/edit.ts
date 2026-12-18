import { lstat, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import sharp from 'sharp'
import { resolveFilePath } from '#commands/lib/chat/resolveReadFile.ts'
import { IMAGE_EXTENSIONS, imageMediaType } from '#lib/documents/loadDocument.ts'
import { chatFileLinkPath } from '#lib/notebook/attachmentPaths.ts'
import type { NotionClient, NotionEdit, NotionPosition } from '#lib/notion/client.ts'
import { MAX_IMAGE_BYTES } from '#lib/notion/upload.ts'
import { notionFile } from './page.ts'

export type EditInput = {
  content?: string
  image?: string
  start?: boolean
  before?: string
  after?: string
  replace?: string
}

type EditClient = Pick<NotionClient, 'editablePage' | 'uploadImage' | 'editPage'>

export function editProblem(input: EditInput): string | undefined {
  if (Boolean(input.content?.trim()) === Boolean(input.image?.trim()))
    return 'Give either Markdown content or one image file for this edit.'
  if ([input.start, input.before, input.after, input.replace].filter(Boolean).length > 1)
    return 'Choose only one of start, before, after or replace. Omit all four to append.'
  if (input.replace === input.content && input.replace) return 'The replacement is identical to the original text.'
}

function editLocation(input: EditInput, body: string): { replace: string } | { position: NotionPosition } {
  const match = input.replace ?? input.before ?? input.after
  if (match !== undefined) {
    const index = body.indexOf(match)
    if (!match.trim() || index === -1 || body.indexOf(match, index + 1) !== -1)
      throw new Error('The selected text must occur exactly once. Read the page again and copy a unique passage.')
    if (input.replace) return { replace: match }
    if (index > 0 && body[index - 1] !== '\n')
      throw new Error('Copy the anchor from the start of its line, including indentation, heading or list markers.')
    return { position: { type: input.before ? 'before_content' : 'after_content', anchor: match } }
  }
  return { position: { type: input.start ? 'start' : 'end' } }
}

/** Read the original bytes, including older conversation clips. Never upload the containing local path. */
export async function localImage(source: string, root: string, cwd: string, signal?: AbortSignal): Promise<File> {
  const file = source.startsWith('/chat/files/') ? chatFileLinkPath(root, source) : resolveFilePath(source, cwd)
  const ext = path.extname(file).toLowerCase()
  if (!IMAGE_EXTENSIONS.has(ext)) throw new Error('Choose a PNG, JPEG, WebP or GIF image.')
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile() || !info.size)
    throw new Error('Cannot open the original image. Check the path or attach the file again.')
  if (info.size > MAX_IMAGE_BYTES) throw new Error('The image exceeds Notion’s 20 MiB limit. Choose a smaller image.')
  const bytes = await readFile(file, { signal })
  const type = imageMediaType(ext)
  const meta = await sharp(bytes)
    .metadata()
    .catch(() => undefined)
  if (bytes.length !== info.size || !meta || type !== `image/${meta.format}`)
    throw new Error('The image is unreadable or its contents do not match its extension. Check the original file.')
  return new File([bytes], path.basename(file), { type })
}

/** Empty placeholders and external images do not prove that Notion attached an upload. */
function imageBlocks(body: string) {
  const block = /^[ \t]*(?:<image\b[^>\n]*\bsource="|!\[[^\]\n]*\]\()\{*(notion-file-block:\/\/[^\s"}>)]+)/gm
  return [...body.matchAll(block)]
}

function savedImage(before: string, after: string, edit: NotionEdit): boolean {
  const existing = new Set(imageBlocks(before).map((block) => block[1]))
  const added = imageBlocks(after).filter((block) => !existing.has(block[1]))
  if (added.length !== 1) return false
  const index = added[0]!.index
  const previous = after.slice(0, index).trimEnd()
  const next = after
    .slice(index)
    .replace(/^[^\n]*/, '')
    .trimStart()
  if ('replace' in edit) {
    const at = before.indexOf(edit.replace)
    return previous === before.slice(0, at).trimEnd() && next === before.slice(at + edit.replace.length).trimStart()
  }
  const { position } = edit
  if (!('anchor' in position)) return position.type === 'start' ? !previous : !next
  if (position.type === 'before_content') return next.startsWith(position.anchor.trimStart())
  // Notion puts an after_content insert after the matched block's nested children, before its next sibling.
  const at = previous.indexOf(position.anchor)
  if (at === -1) return false
  const depth = position.anchor.split('\n').at(-1)!.search(/\S/)
  const below = previous
    .slice(at + position.anchor.length)
    .split('\n')
    .slice(1)
  return below.every((line) => !line.trim() || line.search(/\S/) > depth)
}

export async function editNotionPage(
  notion: EditClient,
  id: string,
  input: EditInput,
  readImage: (source: string) => Promise<File>,
  signal?: AbortSignal,
) {
  const page = await notion.editablePage(id)
  const location = editLocation(input, page.content)
  const url = page.url ?? `https://app.notion.com/p/${id}`
  const title = page.title ?? 'Notion page'
  const image = input.image?.trim()
  const content = image ? await notion.uploadImage(await readImage(image)) : input.content!
  signal?.throwIfAborted()
  const edit = { ...location, content }
  try {
    const warnings = await notion.editPage(id, edit)
    if (warnings.length) throw new Error(`Notion reported a problem with the edit. ${warnings.join(' ')}`)
    if (image) {
      const saved = await notion.editablePage(id)
      if (!savedImage(page.content, saved.content, edit))
        throw new Error('The upload finished, but Sky could not verify the saved image at the requested location.')
    }
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(
      `${(error as Error).message} Check “${title}” at ${url} before retrying. The edit may already be there.`,
    )
  }
  return {
    report: image ? `Inserted and verified the image on “${title}”.` : `Updated “${title}”.`,
    url,
    files: [notionFile(title, url, 'updated')],
  }
}
