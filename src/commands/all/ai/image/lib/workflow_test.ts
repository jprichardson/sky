import OpenAI from 'openai'
import sharp from 'sharp'
import { assert, test } from '#test'
import type { DrawingRequest } from './drawing/mod.ts'
import { drawingScene, drawingStar, solidStyle } from './drawing/testHelpers.ts'
import { prepareImageEdit } from './edit.ts'
import { imageFailureMessage, ImageStageError } from './failure.ts'
import { finishImageEdit } from './finish.ts'
import { passedReview, testMaskPlan, testRegion } from './imageEditTestHelpers.ts'
import { imageCanvas, maskFromPlan } from './mask.ts'
import type { MaskedImageEdit } from './mask.ts'
import type { MixedImagePlan } from './mixed.ts'
import { IMAGE_MODELS, validateSize } from './options.ts'
import { selectImageSettings, type ImageMethod, type ImageSelection } from './preflight.ts'
import { prepareReferenceImage, type ImageReference } from './references.ts'
import { renderImages, type ImageRenderRequest } from './render.ts'
import type { ImageEditAssessment } from './review.ts'
import { runImageWorkflow } from './workflow.ts'
import type { ImageWorkflowDependencies } from './workflow.ts'

// Use the default workflow budget for real native rendering; Bun's test timeout bounds execution.
// Short budgets can cut corrections off on slow runners. Deadline behavior is covered in attempts_test.ts.
const noPaidCalls: Partial<ImageWorkflowDependencies> = {
  renderImages: async () => {
    throw new Error('Unexpected image API call.')
  },
  planDrawing: async () => {
    throw new Error('Unexpected drawing planner call.')
  },
  planMixedImage: async () => {
    throw new Error('Unexpected mixed planner call.')
  },
  refineImageMask: async () => {
    throw new Error('Unexpected contour planner call.')
  },
  finishImageEdit: async () => {
    throw new Error('Unexpected masked review call.')
  },
  assessImage: async () => {
    throw new Error('Unexpected general review call.')
  },
}

function selection(method: ImageMethod, intent: ImageSelection['intent'] = 'create'): ImageSelection {
  return {
    method,
    intent,
    layout: 'landscape',
    complexity: 'complex',
    model: IMAGE_MODELS.sunburst,
    quality: 'max',
    reason: 'Synthetic image workflow selection.',
  }
}

function correction(detail = 'The new icon should have eight points.'): ImageEditAssessment {
  return {
    ...passedReview,
    verdict: 'needs_revision',
    score: 45,
    comparison: 'first',
    correction: detail,
    checks: [{ requirement: 'Match the requested icon.', passed: false, detail }],
  }
}

async function solid(color: string, width = 128, height = 96): Promise<Uint8Array> {
  return sharp({ create: { width, height, channels: 4, background: color } })
    .png()
    .toBuffer()
}

async function protectedGraphic(): Promise<MaskedImageEdit> {
  const pixels = Buffer.alloc(128 * 96 * 4)
  for (let i = 0; i < pixels.length; i++) pixels[i] = i % 4 === 3 ? 96 + (i % 160) : (i * 73) % 256
  const data = await sharp(pixels, { raw: { width: 128, height: 96, channels: 4 } })
    .png()
    .toBuffer()
  const canvas: ImageReference = { name: 'graphic.png', mediaType: 'image/png', data }
  const regions = [testRegion(125, 167, 875, 833)]
  const plan = {
    ...testMaskPlan(regions, [testRegion(460, 440, 540, 560)]),
    edges: 'hard' as const,
    generationRegions: regions,
    changes: 'Replace the center icon, keeping the inset and surrounding artwork.',
  }
  const mask = await maskFromPlan(plan, canvas)
  return { canvas, mask, generationMask: mask, plan, description: plan.reason, complexity: 'complex' }
}

async function changedProtectedPixels(output: Uint8Array, edit: MaskedImageEdit): Promise<number> {
  const [before, after, alpha] = await Promise.all([
    sharp(edit.canvas.data).ensureAlpha().raw().toBuffer(),
    sharp(output).ensureAlpha().raw().toBuffer(),
    sharp((edit.generationMask ?? edit.mask).data)
      .extractChannel('alpha')
      .raw()
      .toBuffer(),
  ])
  let changed = 0
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] === 255 && !before.subarray(i * 4, i * 4 + 4).equals(after.subarray(i * 4, i * 4 + 4))) changed++
  }
  return changed
}

test('Image corrections reuse the original source and preserve focus, refinement and review ordering', async () => {
  const edit = await protectedGraphic()
  const renders: ImageRenderRequest[] = []
  const refinedSources: Uint8Array[] = []
  const reviewSources: Array<Uint8Array | undefined> = []
  let reviews = 0
  const [result] = await runImageWorkflow(
    {
      prompt: 'Replace the center tile.',
      selection: selection('image', 'preserve_image'),
      refs: [edit.canvas],
      edit,
      size: '128x96',
      count: 1,
      maxAttempts: 3,
    },
    {
      ...noPaidCalls,
      renderImages: async (request) => {
        renders.push(request)
        const data = await solid(renders.length === 1 ? '#ee2200' : '#ff8800')
        return [{ data, generated: data, generationPrompt: request.prompt }]
      },
      refineImageMask: async (request) => {
        refinedSources.push(request.edit.canvas.data)
        return request.edit.mask
      },
      finishImageEdit: async (request) => {
        reviewSources.push(request.previous?.data)
        reviews++
        return finishImageEdit(request, async () =>
          reviews === 1 ? correction('Use the requested orange color.') : { ...passedReview, comparison: 'better' },
        )
      },
    },
  )
  assert({
    given: 'a localized image edit needs one correction after the first preserved composite',
    should: 'generate from the original each time, refine then review, and retain only protected final results',
    actual: [
      renders.length,
      renders.every((request) => request.refs[0] === edit.canvas && request.edit === edit),
      renders.map((request) => [request.count, request.focus, request.finish]),
      renders[1]!.feedback?.includes('requested orange'),
      refinedSources.every((data) => data === edit.canvas.data),
      refinedSources.length,
      reviews,
      reviewSources[0],
      reviewSources[1] === result!.versions[0]!.data,
      result!.attempts.stopped,
      result!.attempts.selected,
      await changedProtectedPixels(result!.data, edit),
      result!.refinedMask === edit.mask,
    ],
    expected: [
      2,
      true,
      [
        [1, true, false],
        [1, true, false],
      ],
      true,
      true,
      2,
      2,
      undefined,
      true,
      'passed',
      2,
      0,
      true,
    ],
  })
})

test('Image workflow honors an explicit request to disable focused rendering', async () => {
  let focused: boolean | undefined
  const data = await solid('#208080')
  await runImageWorkflow(
    {
      prompt: 'Create a graphic.',
      selection: selection('image'),
      refs: [],
      count: 1,
      focus: false,
      maxAttempts: 1,
    },
    {
      ...noPaidCalls,
      renderImages: async (request) => {
        focused = request.focus
        return [{ data, generated: data, generationPrompt: request.prompt }]
      },
      assessImage: async () => passedReview,
    },
  )
  assert({
    given: 'focus is explicitly disabled',
    should: 'pass that setting through to image rendering',
    actual: focused,
    expected: false,
  })
})

test('Precise graphic edits preserve original pixels and their SVG without invoking image generation', async () => {
  const edit = await protectedGraphic()
  const scene = drawingScene([drawingStar({ outerRadius: 32, innerRadius: 14 })])
  let request: DrawingRequest | undefined
  let fixedReview = false
  const [result] = await runImageWorkflow(
    {
      prompt: 'Add an orange eight-point star at the center.',
      selection: selection('drawing', 'preserve_image'),
      refs: [edit.canvas],
      edit,
      size: '128x96',
      count: 1,
      maxAttempts: 3,
    },
    {
      ...noPaidCalls,
      planDrawing: async (input) => {
        request = input
        return scene
      },
      finishImageEdit: async (input) => {
        fixedReview = !input.edit.plan && input.edit.mask === input.edit.generationMask
        return finishImageEdit(input, async () => passedReview)
      },
    },
  )
  const pixels = await sharp(result!.data).ensureAlpha().raw().toBuffer()
  const at = (x: number, y: number) => [...pixels.subarray((y * 128 + x) * 4, (y * 128 + x) * 4 + 4)]
  const insetBefore = await sharp(edit.canvas.data)
    .extract({ left: 64, top: 48, width: 1, height: 1 })
    .ensureAlpha()
    .raw()
    .toBuffer()
  const svgPixels = await sharp(Buffer.from(result!.svg!)).ensureAlpha().raw().toBuffer()
  assert({
    given: 'a mathematical star overlaps a protected inset on a raster design',
    should: 'use actual pixel coordinates, preserve the inset and outside, and retain a usable protected SVG',
    actual: [
      request?.mode,
      request?.width,
      request?.height,
      request?.refs?.[0]?.data === edit.canvas.data,
      at(64, 24),
      at(64, 48),
      await changedProtectedPixels(result!.data, edit),
      result!.svg?.includes('<polygon points='),
      result!.svg?.includes('sky-preserve'),
      svgPixels.length,
      fixedReview,
      result!.attempts.stopped,
      result!.drawingScene,
    ],
    expected: [
      'edit',
      128,
      96,
      true,
      [255, 128, 0, 255],
      [...insetBefore],
      0,
      true,
      true,
      128 * 96 * 4,
      true,
      'passed',
      scene,
    ],
  })
})

test('Pure drawing creation receives visual review and corrects exact geometry without image generation', async () => {
  const requests: DrawingRequest[] = []
  let reviews = 0
  const [result] = await runImageWorkflow(
    {
      prompt: 'Draw an orange eight-point star.',
      selection: selection('drawing'),
      refs: [],
      size: '128x96',
      count: 1,
      maxAttempts: 3,
    },
    {
      ...noPaidCalls,
      planDrawing: async (request) => {
        requests.push(request)
        return drawingScene([drawingStar({ points: requests.length === 1 ? 6 : 8 })])
      },
      assessImage: async () => {
        reviews++
        return reviews === 1 ? correction() : { ...passedReview, comparison: 'better' }
      },
    },
  )
  const polygonPoints = result!.svg!.match(/<polygon points="([^"]+)"/)![1]!.split(' ')
  assert({
    given: 'a first drawing has six points instead of the requested eight',
    should: 'review and correct the scene while keeping an editable final drawing and both versions',
    actual: [
      requests.map((request) => request.mode),
      requests[1]!.feedback?.includes('eight points'),
      requests[0]!.previousScene,
      requests[1]!.previousScene === result!.versions[0]!.drawingScene,
      reviews,
      polygonPoints.length,
      result!.versions.length,
      result!.attempts.used,
      result!.attempts.selected,
      result!.attempts.stopped,
    ],
    expected: [['create', 'create'], true, undefined, true, 2, 16, 2, 2, 2, 'passed'],
  })
})

test('Mixed typography corrections reuse artwork and keep the full original request in final review', async () => {
  const artwork = await solid('#204060')
  const originalPrompt = 'Make an ocean card with the exact heading ATLAS.'
  const mixed: MixedImagePlan = {
    artworkPrompt: 'Paint an ocean scene. Reserve the top quarter for an overlay; render no new text or logos.',
    drawingPrompt: 'Overlay the exact word ATLAS, centered at x=64 with baseline y=30.',
    artworkScope: 'objects',
    regenerateArtwork: true,
    reason: 'Paint the ocean and draw its exact heading separately.',
  }
  const renders: ImageRenderRequest[] = []
  const drawings: DrawingRequest[] = []
  const planning: Array<Parameters<ImageWorkflowDependencies['planMixedImage']>[0]> = []
  const reviewPrompts: string[] = []
  const [result] = await runImageWorkflow(
    {
      prompt: originalPrompt,
      selection: selection('mixed'),
      refs: [],
      size: '128x96',
      count: 1,
      maxAttempts: 3,
    },
    {
      ...noPaidCalls,
      planMixedImage: async (request) => {
        planning.push(request)
        return { ...mixed, regenerateArtwork: !request.previousPlan }
      },
      renderImages: async (request) => {
        renders.push(request)
        return [{ data: artwork, generated: artwork, generationPrompt: request.prompt }]
      },
      planDrawing: async (request) => {
        drawings.push(request)
        return drawingScene([
          {
            type: 'text',
            x: 64,
            y: 30,
            text: drawings.length === 1 ? 'ALTAS' : 'ATLAS',
            fontFamily: 'sans-serif',
            fontSize: 16,
            fontWeight: 'bold',
            anchor: 'middle',
            letterSpacing: 0,
            rotation: 0,
            style: solidStyle,
          },
        ])
      },
      assessImage: async (request) => {
        reviewPrompts.push(request.prompt)
        return reviewPrompts.length === 1
          ? correction('Correct the heading from ALTAS to ATLAS.')
          : { ...passedReview, comparison: 'better' }
      },
    },
  )
  assert({
    given: 'painted artwork is approved but its precise heading needs correction',
    should: 'reuse the same raster, redo only the overlay and review the complete original request',
    actual: [
      renders.length,
      renders[0]!.prompt,
      renders[0]!.feedback,
      planning.length,
      planning[1]!.previousPlan === result!.versions[0]!.mixedPlan,
      planning[1]!.refs[0]!.data === artwork,
      drawings.map((request) => request.mode),
      drawings.every((request) => request.refs?.[0]?.data === artwork),
      drawings[1]!.prompt,
      drawings[1]!.feedback?.includes('ALTAS to ATLAS'),
      reviewPrompts,
      result!.artwork === artwork,
      result!.svg?.includes('ATLAS'),
      result!.attempts.used,
      result!.attempts.selected,
    ],
    expected: [
      1,
      mixed.artworkPrompt,
      undefined,
      2,
      true,
      true,
      ['overlay', 'overlay'],
      true,
      mixed.drawingPrompt,
      true,
      [originalPrompt, originalPrompt],
      true,
      true,
      2,
      2,
    ],
  })
})

test('Localized mixed artwork uses the refined working footprint without sending overlay requirements to image generation', async () => {
  const original = await protectedGraphic()
  const plan = {
    ...original.plan!,
    changes: 'Replace the central artwork and add the exact heading ATLAS.',
    requirements: ['Add the exact heading ATLAS.', 'Keep the protected inset and surrounding artwork.'],
    editRegions: [testRegion(350, 350, 650, 650)],
  }
  const edit = { ...original, plan, mask: await maskFromPlan(plan, original.canvas) }
  const artwork = await solid('#8040a0')
  const mixed: MixedImagePlan = {
    artworkPrompt:
      'Paint a purple textured tile inside the permitted workspace. Reserve space for an overlay; render no new text.',
    drawingPrompt: 'Add the exact heading ATLAS along the upper edge.',
    artworkScope: 'objects',
    regenerateArtwork: true,
    reason: 'Keep artwork and precise lettering separate.',
  }
  const renders: ImageRenderRequest[] = []
  const refinements: Array<Parameters<ImageWorkflowDependencies['refineImageMask']>[0]> = []
  let reviewInput: Parameters<ImageWorkflowDependencies['finishImageEdit']>[0] | undefined
  const [result] = await runImageWorkflow(
    {
      prompt: 'Replace the central artwork and add the exact heading ATLAS.',
      selection: selection('mixed', 'preserve_image'),
      refs: [edit.canvas],
      edit,
      size: '128x96',
      count: 1,
      maxAttempts: 1,
    },
    {
      ...noPaidCalls,
      planMixedImage: async () => mixed,
      renderImages: async (request) => {
        renders.push(request)
        return [{ data: artwork, generated: artwork, generationPrompt: request.prompt }]
      },
      refineImageMask: async (request) => {
        refinements.push(request)
        return request.edit.generationMask!
      },
      planDrawing: async () =>
        drawingScene([
          {
            type: 'text',
            x: 64,
            y: 30,
            text: 'ATLAS',
            fontFamily: 'sans-serif',
            fontSize: 10,
            fontWeight: 'bold',
            anchor: 'middle',
            letterSpacing: 0,
            rotation: 0,
            style: solidStyle,
          },
        ]),
      finishImageEdit: async (request) => {
        reviewInput = request
        return finishImageEdit(request, async () => passedReview)
      },
    },
  )
  const pixels = await sharp(result!.data).ensureAlpha().raw().toBuffer()
  const at = (24 * 128 + 24) * 4
  assert({
    given: 'the generated artwork extends beyond the initial footprint but stays inside the permitted workspace',
    should:
      'retain its observed extent, preserve protected pixels and keep exact overlay text out of artwork generation',
    actual: [
      renders[0]!.prompt,
      renders[0]!.feedback,
      JSON.stringify(renders[0]!.edit?.plan ?? {}).includes('ATLAS'),
      refinements.length,
      refinements[0]?.prompt,
      refinements[0]?.edit.canvas === edit.canvas,
      [...pixels.subarray(at, at + 4)],
      await changedProtectedPixels(result!.data, edit),
      result!.svg?.includes('ATLAS'),
      reviewInput?.rawArtwork === artwork,
      Buffer.from(reviewInput!.rawArtwork!).equals(Buffer.from(result!.artwork!)),
      reviewInput?.generated === result!.generated,
      Buffer.from(reviewInput!.generated).equals(Buffer.from(reviewInput!.rawArtwork!)),
    ],
    expected: [
      mixed.artworkPrompt,
      undefined,
      false,
      1,
      mixed.artworkPrompt,
      true,
      [128, 64, 160, 255],
      0,
      true,
      true,
      false,
      true,
      false,
    ],
  })
})

test('New drawings and transformations use references for style without embedding them as the base', async () => {
  const reference: ImageReference = {
    name: 'palette.png',
    mediaType: 'image/png',
    data: await solid('#204060', 64, 32),
  }
  const captured: Array<{
    intent: string
    mode: string
    width: number
    height: number
    styleReference: boolean
    embedded: boolean
    cornerAlpha: number
  }> = []
  for (const intent of ['create', 'transform'] as const) {
    let planned: DrawingRequest | undefined
    const [result] = await runImageWorkflow(
      {
        prompt: 'Create a new star graphic using the reference colors.',
        selection: { ...selection('drawing', intent), layout: 'square' },
        refs: [reference],
        count: 1,
        maxAttempts: 1,
      },
      {
        ...noPaidCalls,
        planDrawing: async (request) => {
          planned = request
          return { ...drawingScene([drawingStar()]), width: request.width, height: request.height }
        },
        assessImage: async () => passedReview,
      },
    )
    const alpha = await sharp(result!.data).extractChannel('alpha').raw().toBuffer()
    captured.push({
      intent,
      mode: planned!.mode,
      width: planned!.width,
      height: planned!.height,
      styleReference: planned!.refs?.[0] === reference,
      embedded: result!.svg!.includes('data:image/png;base64,'),
      cornerAlpha: alpha[0]!,
    })
  }
  assert({
    given: 'a creation or creative transformation is informed by a small wide style reference',
    should: 'use the requested layout and fresh transparent drawing surface while retaining reference context',
    actual: captured,
    expected: ['create', 'transform'].map((intent) => ({
      intent,
      mode: 'create',
      width: 1024,
      height: 1024,
      styleReference: true,
      embedded: false,
      cornerAlpha: 0,
    })),
  })
})

test('A drawing edit planner sees the actual padded canvas used by the renderer and preservation mask', async () => {
  const original: ImageReference = { name: 'wide.png', mediaType: 'image/png', data: await solid('#204060', 128, 64) }
  const canvas = await imageCanvas(original, '128x128')
  const regions = [testRegion(125, 250, 875, 750)]
  const plan = { ...testMaskPlan(regions), generationRegions: regions, edges: 'hard' as const }
  const mask = await maskFromPlan(plan, canvas)
  const edit: MaskedImageEdit = {
    canvas,
    mask,
    generationMask: mask,
    plan,
    description: plan.changes,
    complexity: 'complex',
  }
  let planned: DrawingRequest | undefined
  const [result] = await runImageWorkflow(
    {
      prompt: 'Add a small star in the center of the original strip.',
      selection: selection('drawing', 'preserve_image'),
      refs: [original],
      edit,
      size: '128x128',
      count: 1,
      maxAttempts: 1,
    },
    {
      ...noPaidCalls,
      planDrawing: async (request) => {
        planned = request
        return { ...drawingScene([drawingStar({ cy: 64, outerRadius: 20, innerRadius: 9 })]), height: 128 }
      },
      finishImageEdit: async (request) => finishImageEdit(request, async () => passedReview),
    },
  )
  const preview = planned!.refs![0]!
  const metadata = await sharp(preview.data).metadata()
  const alpha = await sharp(preview.data).extractChannel('alpha').raw().toBuffer()
  assert({
    given: 'a wide original is fitted with transparent padding onto an explicitly square canvas',
    should: 'show planning the exact canvas so pixel positions align with the rendered base and masks',
    actual: [
      planned!.mode,
      planned!.width,
      planned!.height,
      preview.data === canvas.data,
      metadata.width,
      metadata.height,
      alpha[0],
      alpha[64 * 128 + 64],
      await changedProtectedPixels(result!.data, edit),
    ],
    expected: ['edit', 128, 128, true, 128, 128, 0, 255, 0],
  })
})

test('A mixed whole-image edit normalizes unsupported reference dimensions before calling the image API', async () => {
  const reference: ImageReference = {
    name: 'small-graphic.png',
    mediaType: 'image/png',
    data: await solid('#204060', 700, 500),
  }
  let size: string | undefined
  const [result] = await runImageWorkflow(
    {
      prompt: 'Repaint the full illustration and add an exact heading.',
      selection: selection('mixed', 'other_edit'),
      refs: [reference],
      count: 1,
      maxAttempts: 1,
    },
    {
      ...noPaidCalls,
      planMixedImage: async () => ({
        artworkPrompt: 'Repaint the full scene without text.',
        drawingPrompt: 'Add the title ATLAS.',
        artworkScope: 'objects',
        regenerateArtwork: true,
        reason: 'Separate painted artwork and precise heading.',
      }),
      renderImages: async (request) => {
        size = request.size
        const [width, height] = size!.split('x').map(Number)
        const data = await solid('#8040a0', width, height)
        return [{ data, generated: data, generationPrompt: request.prompt }]
      },
      planDrawing: async (request) => ({
        ...drawingScene([drawingStar()]),
        width: request.width,
        height: request.height,
      }),
      assessImage: async () => passedReview,
    },
  )
  assert({
    given: 'an automatic mixed edit starts from a 700 by 500 graphic below the image API limits',
    should: 'choose supported artwork dimensions and use that same canvas for the overlay',
    actual: [
      validateSize(size!),
      size !== '700x500',
      `${result!.drawingScene!.width}x${result!.drawingScene!.height}` === size,
      result!.attempts.stopped,
    ],
    expected: [null, true, true, 'passed'],
  })
})

test('Mixed surface repainting keeps the full prepared panel instead of narrowing to foreground contours', async () => {
  const original = await protectedGraphic()
  const plan = {
    ...original.plan!,
    changes: 'Repaint the whole center panel including its empty background.',
    editRegions: [testRegion(350, 350, 650, 650)],
  }
  const panelMask = await maskFromPlan(plan, original.canvas)
  const automatic: MaskedImageEdit = { ...original, plan, mask: panelMask }
  const explicit: MaskedImageEdit = { ...automatic, plan: undefined, generationMask: panelMask }
  const artwork = await solid('#8040a0')
  let refinements = 0
  const results: Array<{ fullPanel: boolean; outsideFixed: boolean; protectedDamage: number; maskFixed: boolean }> = []
  const before = await sharp(original.canvas.data).ensureAlpha().raw().toBuffer()
  for (const edit of [automatic, explicit]) {
    const [result] = await runImageWorkflow(
      {
        prompt: 'Repaint the entire central illustration panel and add a small marker.',
        selection: selection('mixed', 'preserve_image'),
        refs: [edit.canvas],
        edit,
        size: '128x96',
        count: 1,
        maxAttempts: 1,
      },
      {
        ...noPaidCalls,
        planMixedImage: async () => ({
          artworkPrompt: 'Repaint the whole panel as one coherent surface, including background and negative space.',
          drawingPrompt: 'Add a small marker within the panel.',
          artworkScope: 'surface',
          regenerateArtwork: true,
          reason: 'Preserve the complete panel as a visual unit.',
        }),
        renderImages: async (request) => [{ data: artwork, generated: artwork, generationPrompt: request.prompt }],
        refineImageMask: async () => {
          refinements++
          throw new Error('Surface artwork must not narrow to foreground contours.')
        },
        planDrawing: async () =>
          drawingScene([{ type: 'rect', x: 76, y: 38, width: 3, height: 3, radius: 0, style: solidStyle }]),
        finishImageEdit: async (request) => finishImageEdit(request, async () => passedReview),
      },
    )
    const pixels = await sharp(result!.data).ensureAlpha().raw().toBuffer()
    const at = (x: number, y: number) => (y * 128 + x) * 4
    const panelColor = Buffer.from([128, 64, 160, 255])
    results.push({
      fullPanel: [at(48, 36), at(48, 60)].every((offset) => pixels.subarray(offset, offset + 4).equals(panelColor)),
      outsideFixed: pixels.subarray(at(24, 24), at(24, 24) + 4).equals(before.subarray(at(24, 24), at(24, 24) + 4)),
      protectedDamage: await changedProtectedPixels(result!.data, edit),
      maskFixed: result!.artworkMask === edit.mask,
    })
  }
  assert({
    given: 'a coherent surface repaint with either an automatic panel boundary or an explicit user mask',
    should: 'retain all panel pixels, leave the surrounding design fixed and skip foreground refinement',
    actual: [refinements, results],
    expected: [
      0,
      Array.from({ length: 2 }, () => ({ fullPanel: true, outsideFixed: true, protectedDamage: 0, maskFixed: true })),
    ],
  })
})

function noAdditionalModels(calls: string[]): Partial<ImageWorkflowDependencies> {
  const unexpected = (name: string) => async () => {
    calls.push(name)
    throw new Error(`Unexpected ${name} call.`)
  }
  return {
    assessImage: unexpected('review'),
    finishImageEdit: unexpected('masked review'),
    refineImageMask: unexpected('mask refinement'),
    planDrawing: unexpected('drawing planner'),
    planMixedImage: unexpected('mixed planner'),
  }
}

async function rgbPixels(color: string, width = 48, height = 64): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .png({ compressionLevel: 1 })
    .toBuffer()
}

test('Direct image generation and photo editing send full prompts/references without SVG or review stages', async () => {
  const diagramPrompt = 'Create an Atlas hub-and-spoke diagram with violet hub and navy background.'
  const generated = await rgbPixels('#5544aa')
  const diagramRequests: Request[] = []
  const diagramExtra: string[] = []
  const selected = await selectImageSettings({ prompt: diagramPrompt, refs: [], count: 1 }, async () => ({
    layout: 'landscape',
    intent: 'create',
    complexity: 'complex',
    model: 'sunburst',
    quality: 'xhigh',
    reason: 'A polished composition with precise labels.',
    method: 'drawing',
  }))
  const diagramClient = new OpenAI({
    apiKey: 'mock-api-key',
    baseURL: 'https://example.com/v1',
    maxRetries: 0,
    fetch: async (url, init) => {
      diagramRequests.push(new Request(url, init))
      return Response.json({ data: [{ b64_json: generated.toString('base64') }] })
    },
  })
  const [diagramResult] = await runImageWorkflow(
    { prompt: diagramPrompt, selection: selected, refs: [], count: 1 },
    { ...noAdditionalModels(diagramExtra), renderImages: (request) => renderImages(request, diagramClient) },
  )
  const diagramBody = await diagramRequests[0]!.json()

  const photoPrompt = 'Repaint the blue test vase green.'
  const original = await sharp(await rgbPixels('#2255bb', 96, 128))
    .jpeg()
    .toBuffer()
  const reference = await prepareReferenceImage(original, 'synthetic-vase.jpeg')
  const photoGenerated = await rgbPixels('#337744', 48, 64)
  const photoExtra: string[] = []
  const photoRequests: Request[] = []
  const prepared = await prepareImageEdit(
    { prompt: photoPrompt, refs: [reference], intent: 'preserve_photo', method: 'image', complexity: 'complex' },
    async () => {
      photoExtra.push('mask planner')
      throw new Error('Default photograph editing must not plan a mask.')
    },
  )
  const photoClient = new OpenAI({
    apiKey: 'mock-api-key',
    baseURL: 'https://example.com/v1',
    maxRetries: 0,
    fetch: async (url, init) => {
      if (url === 'data:,') return new Response('')
      photoRequests.push(new Request(url, init))
      return Response.json({ data: [{ b64_json: photoGenerated.toString('base64') }] })
    },
  })
  const [photoResult] = await runImageWorkflow(
    { prompt: photoPrompt, selection: selection('image', 'preserve_photo'), refs: [reference], count: 1, ...prepared },
    { ...noAdditionalModels(photoExtra), renderImages: (request) => renderImages(request, photoClient) },
  )
  const form = await photoRequests[0]!.formData()
  const uploads = form.getAll('image[]') as File[]
  const upload = Buffer.from(await uploads[0]!.arrayBuffer())
  const metadata = await sharp(upload).metadata()

  assert({
    given: 'a direct diagram creation and a default photographic edit',
    should: 'route straight to OpenAI Images without SVG or review stages and preserve uploaded/returned bytes',
    actual: {
      diagram: [
        diagramResult!.method,
        new URL(diagramRequests[0]!.url).pathname,
        diagramBody.prompt,
        diagramBody.model,
        diagramBody.quality,
        diagramExtra,
        generated.equals(Buffer.from(diagramResult!.data)),
        diagramResult!.svg,
        diagramResult!.review,
      ],
      photo: [
        prepared,
        new URL(photoRequests[0]!.url).pathname,
        form.get('prompt'),
        ['model', 'quality', 'size', 'n', 'output_format'].map((key) => form.get(key)),
        form.get('mask'),
        uploads.map((file) => [file.name, file.type]),
        upload.equals(Buffer.from(reference.data)),
        [metadata.width, metadata.height],
        photoExtra,
        photoGenerated.equals(Buffer.from(photoResult!.data)),
        photoResult!.review,
        photoResult!.attempts.stopped,
      ],
    },
    expected: {
      diagram: [
        'image',
        '/v1/images/generations',
        diagramPrompt,
        'gpt-image-2.6-sunburst',
        'xhigh',
        [],
        true,
        undefined,
        undefined,
      ],
      photo: [
        { size: '2448x3264' },
        '/v1/images/edits',
        photoPrompt,
        ['gpt-image-2.6-sunburst', 'max', '2448x3264', '1', 'png'],
        null,
        [['synthetic-vase.png', 'image/png']],
        true,
        [96, 128],
        [],
        true,
        undefined,
        'completed',
      ],
    },
  })
})

test('Direct batches, explicit attempt budgets, partial failures and cancellations behave predictably', async () => {
  const generated = await rgbPixels('#5544aa')
  const modelCalls: string[] = []
  const counts: number[] = []
  const batch = await runImageWorkflow(
    { prompt: 'Create a purple test vase.', selection: selection('image', 'create'), refs: [], count: 3 },
    {
      ...noAdditionalModels(modelCalls),
      renderImages: async (request) => {
        counts.push(request.count)
        return [{ data: generated, generated, generationPrompt: request.prompt }]
      },
    },
  )

  const reviewed: Array<[number, number, string, string | undefined]> = []
  for (const maxAttempts of [1, 3]) {
    let reviews = 0
    const [result] = await runImageWorkflow(
      {
        prompt: 'Create an orange test vase.',
        selection: selection('image', 'create'),
        refs: [],
        count: 1,
        maxAttempts,
      },
      {
        ...noAdditionalModels([]),
        renderImages: async (request) => [{ data: generated, generated, generationPrompt: request.prompt }],
        assessImage: async () => {
          reviews++
          return passedReview
        },
      },
    )
    reviewed.push([maxAttempts, reviews, result!.attempts.stopped, result!.review?.status])
  }

  let directRenders = 0
  const partialDirect = await runImageWorkflow(
    { prompt: 'Create a red test vase.', selection: selection('image', 'create'), refs: [], count: 3 },
    {
      ...noAdditionalModels([]),
      renderImages: async (request) => {
        if (++directRenders === 2) throw new Error('Synthetic provider failure.')
        return [{ data: generated, generated, generationPrompt: request.prompt }]
      },
    },
  )

  let reviewedRenders = 0
  const partialReviewed = await runImageWorkflow(
    {
      prompt: 'Create two orange tiles.',
      refs: [],
      selection: selection('image', 'create'),
      count: 2,
      maxAttempts: 1,
      budgetMs: 5000,
    },
    {
      renderImages: async () => {
        if (++reviewedRenders === 2) throw new Error('Synthetic provider outage on image two')
        return [{ data: generated, generated, generationPrompt: 'Create an orange tile.' }]
      },
      assessImage: async () => passedReview,
    },
  )

  const cancelCounts: number[] = []
  const cancelFailures: string[] = []
  for (const cancelBefore of [true, false]) {
    const controller = new AbortController()
    const reason = new Error('Synthetic image cancellation.')
    let renders = 0
    if (cancelBefore) controller.abort(reason)
    try {
      await runImageWorkflow(
        {
          prompt: 'Create a green test vase.',
          selection: selection('image', 'create'),
          refs: [],
          count: 2,
          signal: controller.signal,
        },
        {
          ...noAdditionalModels([]),
          renderImages: async (request) => {
            renders++
            controller.abort(reason)
            return [{ data: generated, generated, generationPrompt: request.prompt }]
          },
        },
      )
    } catch (error) {
      cancelFailures.push((error as Error).message)
    }
    cancelCounts.push(renders)
  }

  assert({
    given: 'multi-image batches, opt-in attempt budgets, mid-batch provider outages and cancellation',
    should: 'skip review by default, honor explicit budgets, keep completed images and propagate cancellation',
    actual: {
      counts,
      modelCalls,
      batchStopped: batch.map((img) => [img.data === generated, img.review, img.attempts.stopped]),
      reviewed,
      partialDirect: [
        directRenders,
        partialDirect.length,
        partialDirect[0]!.batchWarning?.includes('Created 1 of 3 images'),
      ],
      partialReviewed: [reviewedRenders, partialReviewed.length, !!partialReviewed[0]!.batchWarning],
      cancelCounts,
      cancelFailures,
    },
    expected: {
      counts: [1, 1, 1],
      modelCalls: [],
      batchStopped: [
        [true, undefined, 'completed'],
        [true, undefined, 'completed'],
        [true, undefined, 'completed'],
      ],
      reviewed: [
        [1, 1, 'passed', 'passed'],
        [3, 1, 'passed', 'passed'],
      ],
      partialDirect: [2, 1, true],
      partialReviewed: [2, 1, true],
      cancelCounts: [0, 1],
      cancelFailures: ['Synthetic image cancellation.', 'Synthetic image cancellation.'],
    },
  })
})

test('Mixed overlay failures retain bounded artwork while explicit cancellation still propagates', async () => {
  const canvas = { name: 'synthetic.png', mediaType: 'image/png' as const, data: await solid('#204080', 128, 128) }
  const plan = {
    ...testMaskPlan([testRegion(300, 300, 700, 700)], [testRegion(450, 450, 550, 550)]),
    edges: 'hard' as const,
  }
  const mask = await maskFromPlan(plan, canvas)
  const generationMask = await maskFromPlan({ ...plan, editRegions: plan.generationRegions }, canvas)
  const edit: MaskedImageEdit = {
    canvas,
    plan,
    mask,
    generationMask,
    complexity: 'simple',
    description: 'Replace a tile and preserve the inset.',
  }
  const generated = await solid('#f07820', 128, 128)
  const mixedPlan = async (): Promise<MixedImagePlan> => ({
    artworkPrompt: 'Orange texture.',
    drawingPrompt: 'Add READY.',
    artworkScope: 'objects',
    regenerateArtwork: true,
    reason: 'Combine artwork and precise type.',
  })

  const [image] = await runImageWorkflow(
    {
      prompt: 'Replace the tile with textured orange artwork and add READY.',
      refs: [canvas],
      edit,
      size: '128x128',
      selection: selection('mixed', 'preserve_image'),
      count: 1,
      maxAttempts: 1,
      budgetMs: 5000,
    },
    {
      planMixedImage: mixedPlan,
      renderImages: async () => [{ data: generated, generated, generationPrompt: 'Orange texture.' }],
      refineImageMask: async () => generationMask,
      planDrawing: async () => {
        throw new Error('Synthetic overlay planner outage')
      },
    },
  )
  const source = await sharp(canvas.data).ensureAlpha().raw().toBuffer()
  const output = await sharp(image!.data).ensureAlpha().raw().toBuffer()
  const permission = await sharp(generationMask.data).extractChannel('alpha').raw().toBuffer()
  let damaged = 0
  for (let pixel = 0; pixel < permission.length; pixel++) {
    if (
      permission[pixel] === 255 &&
      !source.subarray(pixel * 4, pixel * 4 + 4).equals(output.subarray(pixel * 4, pixel * 4 + 4))
    )
      damaged++
  }
  const at = (x: number, y: number) => [...output.subarray((y * 128 + x) * 4, (y * 128 + x) * 4 + 4)]

  const controller = new AbortController()
  let cancelMessage = ''
  try {
    await runImageWorkflow(
      {
        prompt: 'Create a mixed design.',
        refs: [canvas],
        edit,
        size: '128x128',
        selection: selection('mixed', 'preserve_image'),
        count: 1,
        maxAttempts: 1,
        budgetMs: 5000,
        signal: controller.signal,
      },
      {
        planMixedImage: mixedPlan,
        renderImages: async () => [{ data: generated, generated, generationPrompt: 'Orange texture.' }],
        refineImageMask: async () => generationMask,
        planDrawing: async () => {
          controller.abort(new Error('Cancelled synthetic mixed design'))
          controller.signal.throwIfAborted()
          throw new Error('Unreachable')
        },
      },
    )
  } catch (error) {
    cancelMessage = (error as Error).message
  }

  assert({
    given: 'a mixed overlay planner outage vs explicit user cancellation after artwork generation',
    should: 'preserve bounded artwork on planner error but propagate explicit cancellation',
    actual: [
      damaged,
      at(30, 30),
      at(64, 64),
      image!.review?.status,
      image!.attempts.stopped,
      !!image!.artwork,
      cancelMessage,
    ],
    expected: [
      0,
      [240, 120, 32, 255],
      [32, 64, 128, 255],
      'unavailable',
      'generation_error',
      true,
      'Cancelled synthetic mixed design',
    ],
  })
})

test('Stage errors distinguish SVG planning, OpenAI generate/edit endpoints, and budget vs provider timeouts', async () => {
  const timeout = new DOMException('The operation timed out.', 'TimeoutError')
  let imageCalls = 0
  let drawingFailure: unknown
  try {
    await runImageWorkflow(
      { prompt: 'Draw an editable Atlas diagram.', selection: selection('drawing', 'create'), refs: [], count: 1 },
      {
        planDrawing: async () => {
          throw timeout
        },
        renderImages: async () => {
          imageCalls++
          throw new Error('Unexpected image fallback')
        },
      },
    )
  } catch (error) {
    drawingFailure = error
  }
  const drawingMessage = imageFailureMessage(drawingFailure, 'drawing', 15, false)

  const providerErrors: Array<[string | undefined, boolean, boolean]> = []
  for (const editing of [false, true]) {
    const client = new OpenAI({
      apiKey: 'mock-api-key',
      maxRetries: 0,
      fetch: async () => Response.json({ error: { message: 'Synthetic rate limit' } }, { status: 429 }),
    })
    let failure: unknown
    try {
      await renderImages(
        {
          prompt: 'Create a beautiful Atlas illustration.',
          model: 'gpt-image-2.6-flare',
          quality: 'high',
          count: 1,
          refs: editing ? [{ name: 'synthetic.png', mediaType: 'image/png', data: new Uint8Array([1]) }] : [],
        },
        client,
      )
    } catch (error) {
      failure = error
    }
    providerErrors.push([
      failure instanceof ImageStageError ? failure.stage : undefined,
      failure instanceof Error && failure.cause instanceof OpenAI.RateLimitError,
      imageFailureMessage(failure, 'image', 15, false).includes('Synthetic rate limit'),
    ])
  }

  const timeoutFailure = new ImageStageError('image:generate', new OpenAI.APIConnectionTimeoutError())
  const providerTimeoutMsg = imageFailureMessage(timeoutFailure, 'image', 15, false)
  const budgetTimeoutMsg = imageFailureMessage(timeoutFailure, 'image', 15, true)

  assert({
    given: 'drawing timeouts, OpenAI rate limits on generate/edit, and provider vs request-budget timeouts',
    should: 'preserve exact failure stages, SDK causes and honest timeout reporting',
    actual: {
      drawing: [
        drawingFailure instanceof ImageStageError ? drawingFailure.stage : undefined,
        drawingFailure instanceof Error ? drawingFailure.cause : undefined,
        drawingMessage.includes('SVG drawing planning'),
        drawingMessage.includes('No image was returned'),
        drawingMessage.includes('15'),
        imageCalls,
      ],
      providerErrors,
      timeouts: [
        providerTimeoutMsg.includes('15'),
        budgetTimeoutMsg.includes('15-minute request budget expired'),
        budgetTimeoutMsg.includes('OpenAI'),
      ],
    },
    expected: {
      drawing: ['drawing:plan', timeout, true, true, false, 0],
      providerErrors: [
        ['image:generate', true, true],
        ['image:edit', true, true],
      ],
      timeouts: [false, true, true],
    },
  })
})
