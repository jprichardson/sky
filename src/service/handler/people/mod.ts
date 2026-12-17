import { readFile, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { linkedInUrl } from '#lib/linkedin/types.ts'
import { safeAttachmentName } from '#lib/notebook/attachments.ts'
import {
  createCardStaging,
  emptyBusinessCardDraft,
  extractBusinessCard,
  rasterImageInfo,
  type CardImageInput,
  type CardScanResult,
  type StagedCardPhoto,
} from '#lib/people/businessCard.ts'
import {
  SOCIAL_NETWORK_LABEL,
  socialImportFromLinkedIn,
  socialProfileUrl,
  type SocialImportHost,
} from '#lib/social/types.ts'
import { hold } from '../../activity.ts'
import { SaveProfileSchema } from './schema.ts'
import type { createPeopleStore } from './store.ts'
import { ProfileError, type PeopleOptions } from './types.ts'

const MAX_CARD_FILE_BYTES = 12 * 1024 * 1024

function resolveSocialHost(options: PeopleOptions): SocialImportHost | null {
  if (options.social) return options.social
  if (!options.linkedIn) return null
  const linkedIn = options.linkedIn
  return {
    networks: { linkedin: true, x: false, instagram: false },
    async start(network, value) {
      if (network !== 'linkedin')
        throw new ProfileError(`${SOCIAL_NETWORK_LABEL[network]} import is not available on this server.`, 503)
      return socialImportFromLinkedIn(await linkedIn.start(value))
    },
    async status() {
      const job = await linkedIn.status()
      return job ? socialImportFromLinkedIn(job) : null
    },
    cancel: (id) => linkedIn.cancel(id),
    dismiss: (id) => linkedIn.dismiss(id),
  }
}

export function createPeopleRoutes(
  profiles: ReturnType<typeof createPeopleStore> | null,
  options: PeopleOptions,
): Hono {
  const app = new Hono()
  const cardStaging = createCardStaging(options.stateDir)
  const social = resolveSocialHost(options)
  const small = bodyLimit({ maxSize: 256 * 1024 })
  // Updating references lists every file it changes
  const large = bodyLimit({ maxSize: 4 * 1024 * 1024 })
  // Business card scans accept front and optional back camera photos
  const cardUpload = bodyLimit({ maxSize: 24 * 1024 * 1024 })
  app.use('*', (c, next) => {
    if (c.req.path.endsWith('/card/scan')) return cardUpload(c, next)
    if (c.req.path.endsWith('/references')) return large(c, next)
    return small(c, next)
  })
  app.use('*', async (c, next) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ message: 'Open People & Orgs directly in Sky.' }, 403)
    if (!profiles) return c.json({ message: 'Your notebook is still loading. Try again in a moment.' }, 503)
    const release = c.req.method !== 'GET' ? hold('people') : () => {}
    try {
      await next()
    } finally {
      release()
    }
  })
  app.onError((error, c) =>
    c.json(
      {
        message:
          error instanceof z.ZodError ? (error.issues[0]?.message ?? 'Check the profile fields.') : error.message,
      },
      error instanceof ProfileError
        ? error.status
        : error instanceof z.ZodError || error instanceof SyntaxError
          ? 400
          : 500,
    ),
  )
  app.get('/', async (c) => c.json(await profiles!.index()))
  const type = z.enum(['person', 'org'])
  app.get('/profile', async (c) => {
    const kind = type.parse(c.req.query('type'))
    const slug = c.req.query('slug')
    const id = slug ? (await profiles!.resolveRoute(kind, slug))?.id : c.req.query('id')
    if (!id) throw new ProfileError('This profile could not be found.', 404)
    return c.json(await profiles!.detail(kind, id))
  })
  app.post('/profile', async (c) => c.json(await profiles!.save(SaveProfileSchema.parse(await c.req.json()))))
  app.get('/organization/pending', async (c) => c.json(await profiles!.pendingOrganizations()))
  app.post('/organization/retry', async (c) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(300) }).parse(await c.req.json())
    await profiles!.retryOrganization(name)
    return c.json({ ok: true })
  })
  app.post('/note', async (c) => {
    const input = z
      .object({
        type,
        id: z.string().min(1),
        revision: z.string().length(64),
        text: z.string().trim().min(1).max(80_000),
      })
      .parse(await c.req.json())
    return c.json(await profiles!.addNote(input.type, input.id, input.revision, input.text))
  })
  app.post('/activity/unlink', async (c) => {
    const input = z
      .object({
        type,
        id: z.string().min(1).max(2048),
        path: z.string().min(1).max(2048),
      })
      .parse(await c.req.json())
    return c.json(await profiles!.unlinkActivity(input.type, input.id, input.path))
  })
  const references = z.object({
    type,
    id: z.string().min(1).max(2048),
    spellings: z.array(z.string().trim().min(1).max(300)).max(20),
  })
  app.post('/references/preview', async (c) => {
    const input = references.parse(await c.req.json())
    return c.json(await profiles!.previewReferences(input.type, input.id, input.spellings))
  })
  app.post('/references', async (c) => {
    const input = references
      .extend({
        files: z.array(z.object({ id: z.string().min(1).max(2048), revision: z.string().length(64) })).max(20_000),
        file: z.string().min(1).max(2048).optional(),
      })
      .parse(await c.req.json())
    return c.json(await profiles!.updateReferences(input.type, input.id, input.spellings, input.files, input.file))
  })
  app.get('/linkedin', async (c) => c.json(options.linkedIn ? await options.linkedIn.status() : null))
  app.post('/linkedin', async (c) => {
    if (!options.linkedIn) throw new ProfileError('LinkedIn import is not available on this server.', 503)
    const { url } = z.object({ url: z.string().max(2048) }).parse(await c.req.json())
    try {
      linkedInUrl(url)
    } catch (error) {
      throw new ProfileError((error as Error).message)
    }
    return c.json(await options.linkedIn.start(url))
  })
  app.post('/linkedin/cancel', async (c) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(await c.req.json())
    await options.linkedIn?.cancel(id)
    return c.json({ ok: true })
  })
  app.post('/linkedin/dismiss', async (c) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(await c.req.json())
    await options.linkedIn?.dismiss(id)
    return c.json({ ok: true })
  })

  app.get('/social', async (c) => c.json(social ? await social.status() : null))
  app.post('/social', async (c) => {
    if (!social) throw new ProfileError('Social profile import is not available on this server.', 503)
    const { network, url } = z
      .object({ network: z.enum(['linkedin', 'x', 'instagram']), url: z.string().max(2048) })
      .parse(await c.req.json())
    let canonical: string
    try {
      canonical = socialProfileUrl(network, url)
    } catch (error) {
      throw new ProfileError((error as Error).message)
    }
    return c.json(await social.start(network, canonical))
  })
  app.post('/social/cancel', async (c) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(await c.req.json())
    await social?.cancel(id)
    return c.json({ ok: true })
  })
  app.post('/social/dismiss', async (c) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(await c.req.json())
    await social?.dismiss(id)
    return c.json({ ok: true })
  })

  app.post('/card/scan', async (c) => {
    const form = await c.req.formData()
    const front = form.get('front')
    const back = form.get('back')
    if (!(front instanceof File) || front.size === 0)
      throw new ProfileError('Add a photo of the front of the business card.')
    if (front.size > MAX_CARD_FILE_BYTES)
      throw new ProfileError('The front card photo is too large. Choose an image under 12 MB.')
    if (back !== null && !(back instanceof File)) throw new ProfileError('Invalid back card photo.')
    if (back instanceof File && back.size > MAX_CARD_FILE_BYTES)
      throw new ProfileError('The back card photo is too large. Choose an image under 12 MB.')

    const images: CardImageInput[] = []
    const photos: StagedCardPhoto[] = []
    const stagedIds: string[] = []
    try {
      const frontStaged = await cardStaging.stage('front', new Uint8Array(await front.arrayBuffer()), front.name)
      stagedIds.push(frontStaged.id)
      images.push({ side: 'front', bytes: frontStaged.bytes, mediaType: frontStaged.mediaType })
      photos.push({ id: frontStaged.id, side: 'front', url: `/people/_api/card/staged/${frontStaged.id}` })

      if (back instanceof File && back.size > 0) {
        const backStaged = await cardStaging.stage('back', new Uint8Array(await back.arrayBuffer()), back.name)
        stagedIds.push(backStaged.id)
        images.push({ side: 'back', bytes: backStaged.bytes, mediaType: backStaged.mediaType })
        photos.push({ id: backStaged.id, side: 'back', url: `/people/_api/card/staged/${backStaged.id}` })
      }
    } catch (error) {
      for (const id of stagedIds) await cardStaging.discard(id).catch(() => {})
      throw new ProfileError(error instanceof Error ? error.message : 'Could not read that image.')
    }

    const scanner = options.scanBusinessCard ?? extractBusinessCard
    let draft: CardScanResult['draft']
    try {
      draft = await scanner(images)
    } catch {
      draft = emptyBusinessCardDraft(
        'Sky saved the card photo, but could not extract the text automatically. You can fill in the details below.',
      )
    }
    return c.json<CardScanResult>({ draft, photos })
  })

  app.get('/card/staged/:id', async (c) => {
    const record = await cardStaging.read(c.req.param('id'))
    if (!record) return c.json({ message: 'Business card preview not found.' }, 404)
    const data = await readFile(record.filePath)
    const info = rasterImageInfo(data)
    if (!info) return c.json({ message: 'Unsupported card image.' }, 415)
    return c.body(data, 200, {
      'content-type': info.mediaType,
      'content-disposition': `inline; filename="card-${record.side}${info.ext}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    })
  })

  app.post('/card/staged/discard', async (c) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).max(4) }).parse(await c.req.json())
    for (const id of ids) await cardStaging.discard(id)
    return c.json({ ok: true })
  })

  app.get('/card-file/*', async (c) => {
    if (!options.filesRoot) return c.json({ message: 'Person files are not available on this server.' }, 404)
    const pathname = new URL(c.req.url).pathname
    const marker = '/card-file/'
    const at = pathname.indexOf(marker)
    if (at < 0) return c.json({ message: 'Invalid attachment.' }, 400)
    let segments: string[]
    try {
      segments = pathname
        .slice(at + marker.length)
        .split('/')
        .map(decodeURIComponent)
    } catch {
      return c.json({ message: 'Invalid attachment.' }, 400)
    }
    if (
      !segments.length ||
      segments.some((seg) => !seg || seg === '.' || seg === '..' || safeAttachmentName(seg) !== seg)
    ) {
      return c.json({ message: 'Invalid attachment.' }, 400)
    }
    const target = path.join(options.filesRoot, ...segments)
    try {
      const [root, resolved] = await Promise.all([realpath(options.filesRoot), realpath(target)])
      if (!resolved.startsWith(root + path.sep)) return c.json({ message: 'Invalid attachment.' }, 400)
      const data = await readFile(resolved)
      const info = rasterImageInfo(data)
      if (!info) return c.json({ message: 'This attachment cannot be previewed as an image.' }, 415)
      return c.body(data, 200, {
        'content-type': info.mediaType,
        'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(target))}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return c.json({ message: 'File not found.' }, 404)
      throw error
    }
  })

  return app
}
