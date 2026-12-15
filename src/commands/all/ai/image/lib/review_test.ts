import { createOpenAI } from '@ai-sdk/openai'
import sharp from 'sharp'
import { assert, test } from '#test'
import { passedReview, testMaskPlan } from './imageEditTestHelpers.ts'
import { maskFromPlan } from './mask.ts'
import { imagePlanningModel } from './planningModel.ts'
import { reviewImageEdit } from './review.ts'
import { imageVisualFacts } from './visualFacts.ts'

test('Visual review sees the source, raw generation, final composite and permitted workspace in a declared order', async () => {
  let body: Record<string, unknown> = {}
  let signal: AbortSignal | null | undefined
  const provider = createOpenAI({
    apiKey: 'mock-api-key',
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      signal = init?.signal
      return Response.json({
        id: 'review-test',
        model: 'gpt-6.3-astra',
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'review-message',
            content: [{ type: 'output_text', text: JSON.stringify(passedReview), annotations: [] }],
          },
        ],
      })
    }) as typeof fetch,
  })
  const data = await sharp({ create: { width: 160, height: 128, channels: 4, background: '#206080' } })
    .png()
    .toBuffer()
  const canvas = { name: 'graphic.png', mediaType: 'image/png' as const, data }
  const plan = { ...testMaskPlan(), edges: 'hard' as const }
  const mask = await maskFromPlan(plan, canvas)
  const result = await reviewImageEdit(
    {
      prompt: 'Replace the center icon, preserving the lettering.',
      brief: 'Keep the flat graphic style and sharp outlines.',
      generated: data,
      composite: data,
      edit: { canvas, mask, generationMask: mask, plan, complexity: 'complex', description: plan.changes },
      allowMaskRevision: true,
    },
    { model: { ...imagePlanningModel('complex'), model: provider('gpt-6.3-astra') } },
  )
  const input = body.input as Array<{ role: string; content: Array<Record<string, unknown>> }>
  const content = input.find((message) => message.role === 'user')!.content
  const context = JSON.parse(String(content[0]!.text))
  assert({
    given: 'a complex graphic edit with preservation constraints',
    should: 'review the actual composite and its evidence with structured checks and high image detail',
    actual: [
      context.imageOrder,
      context.brief,
      context.allowMaskRevision,
      context.finalImageFacts,
      content.slice(1).map((part) => [part.type, part.detail]),
      (body.reasoning as { effort: string }).effort,
      !!signal,
      result,
    ],
    expected: [
      ['original', 'raw generation', 'final composite to review', 'original with permitted working area in cyan'],
      'Keep the flat graphic style and sharp outlines.',
      true,
      { width: 160, height: 128, transparentPixels: 0, fractionalAlphaPixels: 0, opaquePixels: 20480 },
      Array.from({ length: 4 }, () => ['input_image', 'high']),
      'high',
      true,
      passedReview,
    ],
  })
})

test('Mixed review labels and transmits actual raw artwork separately from composed overlays and the previous best', async () => {
  let body: Record<string, unknown> = {}
  const provider = createOpenAI({
    apiKey: 'mock-api-key',
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return Response.json({
        id: 'mixed-review-test',
        model: 'gpt-6.3-astra',
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'mixed-review-message',
            content: [
              { type: 'output_text', text: JSON.stringify({ ...passedReview, comparison: 'better' }), annotations: [] },
            ],
          },
        ],
      })
    }) as typeof fetch,
  })
  const [source, preparedWithOverlays, composite, rawArtwork, previousBest] = await Promise.all(
    ['#204060', '#406080', '#608020', '#802040', '#a04060'].map((background) =>
      sharp({ create: { width: 160, height: 128, channels: 4, background } })
        .png()
        .toBuffer(),
    ),
  )
  const canvas = { name: 'panel.png', mediaType: 'image/png' as const, data: source! }
  const plan = { ...testMaskPlan(), edges: 'hard' as const }
  const mask = await maskFromPlan(plan, canvas)
  const previousAssessment = { ...passedReview, score: 70, comparison: 'first' as const }
  await reviewImageEdit(
    {
      prompt: 'Repaint the panel and add exact lettering.',
      generated: preparedWithOverlays!,
      composite: composite!,
      rawArtwork: rawArtwork!,
      edit: { canvas, mask, generationMask: mask, plan, complexity: 'complex', description: plan.changes },
      allowMaskRevision: false,
      previous: { data: previousBest!, assessment: previousAssessment },
    },
    { model: { ...imagePlanningModel('complex'), model: provider('gpt-6.3-astra') } },
  )
  const input = body.input as Array<{ role: string; content: Array<Record<string, unknown>> }>
  const content = input.find((message) => message.role === 'user')!.content
  const context = JSON.parse(String(content[0]!.text))
  const pixels = await Promise.all(
    content.slice(1).map(async (part) => {
      const data = Buffer.from(String(part.image_url).split(',')[1]!, 'base64')
      const pixel = await sharp(data).extract({ left: 0, top: 0, width: 1, height: 1 }).ensureAlpha().raw().toBuffer()
      return [...pixel]
    }),
  )
  assert({
    given:
      'the actual paid artwork, prepared overlay candidate, preserved result and previous best contain different pixels',
    should: 'make their evidence roles explicit and transmit the matching image bytes in exactly that order',
    actual: [
      context.imageOrder,
      pixels,
      context.previousAssessment,
      context.allowMaskRevision,
      content.slice(1).map((part) => [part.type, part.detail]),
    ],
    expected: [
      [
        'original',
        'prepared artwork with drawing overlays before final preservation',
        'final composite to review',
        'original with permitted working area in cyan',
        'actual raw artwork generation, before any compositing or vector overlays',
        'previous best composite',
      ],
      [
        [32, 64, 96, 255],
        [64, 96, 128, 255],
        [96, 128, 32, 255],
        [32, 64, 96, 255],
        [128, 32, 64, 255],
        [160, 64, 96, 255],
      ],
      previousAssessment,
      false,
      Array.from({ length: 6 }, () => ['input_image', 'high']),
    ],
  })
})

test('Visual facts classify transparent, fractional, opaque RGB pixels and reject undecodable bytes', async () => {
  const pixels = Buffer.from([
    0, 0, 0, 255, 0, 0, 0, 0, 120, 60, 30, 1, 120, 60, 30, 254, 255, 255, 255, 0, 255, 255, 255, 255, 255, 0, 0, 128, 0,
    255, 0, 255,
  ])
  const mixed = await sharp(pixels, { raw: { width: 4, height: 2, channels: 4 } })
    .png()
    .toBuffer()
  const opaque = await sharp({ create: { width: 7, height: 3, channels: 3, background: '#000000' } })
    .png()
    .toBuffer()
  const clear = await sharp({
    create: { width: 2, height: 5, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } },
  })
    .png()
    .toBuffer()
  let rejected = 0
  for (const bad of [new Uint8Array(), new Uint8Array([1, 2, 3, 4])]) {
    try {
      await imageVisualFacts(bad)
    } catch {
      rejected++
    }
  }
  assert({
    given: 'RGBA, RGB, clear PNGs and undecodable byte arrays',
    should: 'measure exact alpha categories and reject invalid images without fabricating facts',
    actual: [await imageVisualFacts(mixed), await imageVisualFacts(opaque), await imageVisualFacts(clear), rejected],
    expected: [
      { width: 4, height: 2, transparentPixels: 2, fractionalAlphaPixels: 3, opaquePixels: 3 },
      { width: 7, height: 3, transparentPixels: 0, fractionalAlphaPixels: 0, opaquePixels: 21 },
      { width: 2, height: 5, transparentPixels: 10, fractionalAlphaPixels: 0, opaquePixels: 0 },
      2,
    ],
  })
})
