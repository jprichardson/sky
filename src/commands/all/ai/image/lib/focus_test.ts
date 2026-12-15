import OpenAI from 'openai'
import sharp from 'sharp'
import { assert, test } from '#test'
import { focusImageEdit } from './focus.ts'
import { testMaskPlan, testRegion } from './imageEditTestHelpers.ts'
import { compositeImageEdit, maskFromPlan } from './mask.ts'
import { validateSize } from './options.ts'
import { renderImages } from './render.ts'

async function buildCanvas(width: number, height: number, name = 'source.png') {
  // Smooth repeating bands compress quickly in PNG while still varying RGB and alpha across coordinates.
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const r = (y * 3) & 255
    const g = (y * 5) & 255
    const row = y * width * 4
    for (let x = 0; x < width; x++) {
      const offset = row + x * 4
      pixels[offset] = r ^ ((x >> 4) & 255)
      pixels[offset + 1] = g
      pixels[offset + 2] = 150
      pixels[offset + 3] = x % 32 === 0 ? 0 : x % 16 === 0 ? 100 : 255
    }
  }
  return {
    name,
    mediaType: 'image/png' as const,
    data: await sharp(pixels, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 1 })
      .toBuffer(),
  }
}

async function fixture(width = 1280, height = 960, region = testRegion(400, 350, 600, 650)) {
  const canvas = await buildCanvas(width, height)
  const plan = { ...testMaskPlan([region]), edges: 'hard' as const, generationRegions: [region] }
  const mask = await maskFromPlan(plan, canvas)
  return { canvas, mask, generationMask: mask, plan, description: plan.changes }
}

function countChangedOutside(
  raw: Buffer,
  original: Buffer,
  width: number,
  height: number,
  source: { left: number; top: number; width: number; height: number },
): number {
  let changed = 0
  const right = source.left + source.width
  const bottom = source.top + source.height
  for (let y = 0; y < height; y++) {
    const inY = y >= source.top && y < bottom
    const row = y * width * 4
    for (let x = 0; x < width; x++) {
      if (inY && x >= source.left && x < right) continue
      const o = row + x * 4
      if (
        raw[o] !== original[o] ||
        raw[o + 1] !== original[o + 1] ||
        raw[o + 2] !== original[o + 2] ||
        raw[o + 3] !== original[o + 3]
      ) {
        changed++
      }
    }
  }
  return changed
}

function countChangedProtected(final: Buffer, original: Buffer, alpha: Buffer): number {
  let changed = 0
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] !== 255) continue
    const o = i * 4
    if (
      final[o] !== original[o] ||
      final[o + 1] !== original[o + 1] ||
      final[o + 2] !== original[o + 2] ||
      final[o + 3] !== original[o + 3]
    ) {
      changed++
    }
  }
  return changed
}

let sharedBase: Awaited<ReturnType<typeof fixture>> | undefined
async function baseFixture() {
  sharedBase ??= await fixture(1280, 960)
  return sharedBase
}

test('Focused edits preserve source scale, full mask coverage and enough context', async () => {
  const edit = await baseFixture()
  const focused = (await focusImageEdit(edit))!
  const actual = await sharp(focused.canvas.data).ensureAlpha().raw().toBuffer()
  const expected = await sharp(edit.canvas.data).extract(focused.geometry.source).ensureAlpha().raw().toBuffer()
  const { width, height } = await sharp(focused.canvas.data).metadata()
  const alpha = await sharp(focused.mask.data).extractChannel('alpha').raw().toBuffer()
  const originalAlpha = await sharp(edit.mask.data).extractChannel('alpha').raw().toBuffer()
  assert({
    given: 'a localized change on a larger output canvas with transparency and fine source detail',
    should: 'provide a supported, smaller view at exactly the same pixel scale and retain every editable pixel',
    actual: [
      validateSize(focused.size),
      width * height < 1280 * 960 * 0.85,
      actual.equals(expected),
      alpha.filter((a) => a < 255).length,
      focused.geometry.source.left < 1280 * 0.4 - 64,
      focused.geometry.source.top < 960 * 0.35 - 64,
    ],
    expected: [null, true, true, originalAlpha.filter((a) => a < 255).length, true, true],
  })
})

test('Focused restoration copies RGBA exactly outside the crop and retains generated transparency inside it', async () => {
  const edit = await baseFixture()
  const focused = (await focusImageEdit(edit))!
  const [width, height] = focused.size.split('x').map(Number)
  const generated = await sharp({
    create: { width, height, channels: 4, background: { r: 220, g: 40, b: 10, alpha: 0.5 } },
  })
    .png({ compressionLevel: 1 })
    .toBuffer()
  const restored = await focused.restore(generated)
  const raw = await sharp(restored).ensureAlpha().raw().toBuffer()
  const original = await sharp(edit.canvas.data).ensureAlpha().raw().toBuffer()
  const changedOutside = countChangedOutside(raw, original, 1280, 960, focused.geometry.source)
  const center = (480 * 1280 + 640) * 4
  const final = await sharp(await compositeImageEdit(restored, edit))
    .ensureAlpha()
    .raw()
    .toBuffer()
  const alpha = await sharp(edit.mask.data).extractChannel('alpha').raw().toBuffer()
  const changedProtected = countChangedProtected(final, original, alpha)
  assert({
    given: 'a generated crop with partly transparent replacement pixels',
    should: 'restore without scaling or alpha-over blending, then preserve all protected source pixels',
    actual: [changedOutside, [...raw.subarray(center, center + 4)], changedProtected],
    expected: [0, [220, 40, 10, 128], 0],
  })
})

test('Focused views handle tall, wide and edge targets without losing their editable bounds', async () => {
  const results: unknown[] = []
  for (const [width, height, region] of [
    [640, 1600, testRegion(20, 10, 450, 160)],
    [1600, 640, testRegion(820, 600, 990, 980)],
    [400, 2048, testRegion(20, 10, 980, 60)],
  ] as const) {
    const edit = await fixture(width, height, region)
    const focus = (await focusImageEdit(edit))!
    const original = await sharp(edit.mask.data).extractChannel('alpha').raw().toBuffer()
    const focused = await sharp(focus.mask.data).extractChannel('alpha').raw().toBuffer()
    const restored = await sharp(await focus.restore(focus.canvas.data))
      .ensureAlpha()
      .raw()
      .toBuffer()
    const expected = await sharp(edit.canvas.data).ensureAlpha().raw().toBuffer()
    results.push([
      validateSize(focus.size),
      focused.filter((a) => a < 255).length === original.filter((a) => a < 255).length,
      restored.equals(expected),
      focus.geometry.source.left >= 0,
      focus.geometry.source.top >= 0,
    ])
  }
  assert({
    given: 'targets near canvas edges, including an extreme portrait needing protected padding',
    should: 'retain all editable pixels and round-trip the original exactly through supported focused canvases',
    actual: results,
    expected: Array.from({ length: 3 }, () => [null, true, true, true, true]),
  })
})

test('Focus skips near-full edits and rejects misaligned results and cancellation', async () => {
  const edit = await baseFixture()
  const focus = (await focusImageEdit(edit))!
  const full = await fixture(1280, 960, testRegion(10, 10, 990, 990))
  let mismatch = false
  try {
    await focus.restore(edit.canvas.data)
  } catch (error) {
    mismatch = (error as Error).message.includes('dimensions changed')
  }
  const controller = new AbortController()
  controller.abort(new Error('Cancelled focus'))
  let cancelled = false
  try {
    await focusImageEdit(edit, { signal: controller.signal })
  } catch (error) {
    cancelled = (error as Error).message === 'Cancelled focus'
  }
  assert({
    given: 'a broad edit, disabled focus, a wrongly sized result and a cancelled request',
    should: 'retain full framing when appropriate and refuse unsafe or cancelled restoration',
    actual: [await focusImageEdit(full), await focusImageEdit(edit, { enabled: false }), mismatch, cancelled],
    expected: [undefined, undefined, true, true],
  })
})

test('Focused rendering uploads a crop-aligned mask, retains full context and restores source coordinates exactly', async () => {
  const canvas = { ...(await baseFixture()).canvas, name: 'source-canvas.png' }
  const style = {
    name: 'style-reference.png',
    mediaType: 'image/png' as const,
    data: await sharp({ create: { width: 64, height: 64, channels: 4, background: '#e08020' } })
      .png({ compressionLevel: 1 })
      .toBuffer(),
  }
  const plan = {
    ...testMaskPlan([testRegion(300, 300, 400, 400)], [testRegion(320, 320, 340, 340)]),
    generationRegions: [testRegion(200, 200, 500, 500)],
    edges: 'hard' as const,
  }
  const mask = await maskFromPlan(plan, canvas)
  const generationMask = await maskFromPlan({ ...plan, editRegions: plan.generationRegions }, canvas)
  const edit = { canvas, mask, generationMask, plan, description: plan.changes }
  const expectedFocus = (await focusImageEdit(edit))!
  let form: FormData | undefined
  let providerGenerated = Buffer.alloc(0)
  const client = new OpenAI({
    apiKey: 'mock-api-key',
    baseURL: 'https://example.com/v1',
    maxRetries: 0,
    fetch: async (url, init) => {
      if (url === 'data:,') return new Response('')
      form = await new Request(url, init).formData()
      const [width, height] = String(form.get('size')).split('x').map(Number)
      providerGenerated = await sharp({
        create: { width, height, channels: 4, background: { r: 240, g: 60, b: 20, alpha: 0.5 } },
      })
        .png({ compressionLevel: 1 })
        .toBuffer()
      return Response.json({ data: [{ b64_json: providerGenerated.toString('base64') }] })
    },
  })
  const [output] = await renderImages(
    {
      prompt: 'Change the tile centered near (448, 336) in the full source canvas.',
      brief: 'Retain the surrounding pattern and use the style reference palette.',
      refs: [canvas, style],
      edit,
      model: 'gpt-image-2.6-sunburst',
      quality: 'max',
      count: 1,
      size: '1280x960',
      focus: true,
      finish: false,
    },
    client,
  )
  const images = form!.getAll('image[]') as File[]
  const uploadedMask = form!.get('mask') as File
  const uploadSizes = await Promise.all(
    images.map(async (file) => {
      const metadata = await sharp(await file.arrayBuffer()).metadata()
      return [metadata.width, metadata.height]
    }),
  )
  const maskInfo = await sharp(await uploadedMask.arrayBuffer()).metadata()
  const restored = await sharp(output!.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const original = await sharp(canvas.data).ensureAlpha().raw().toBuffer()
  const changedOutside = countChangedOutside(restored.data, original, 1280, 960, expectedFocus.geometry.source)
  const protectedResult = await sharp(await compositeImageEdit(output!.generated, edit))
    .ensureAlpha()
    .raw()
    .toBuffer()
  const alpha = await sharp(mask.data).extractChannel('alpha').raw().toBuffer()
  const changedProtected = countChangedProtected(protectedResult, original, alpha)
  const center = (336 * 1280 + 448) * 4
  const prompt = String(form!.get('prompt'))
  assert({
    given: 'a focused request with source coordinates, transparency, a separate style reference and protected inset',
    should:
      'send the matching crop and mask, preserve full context ordering, and restore a full frame before bounded compositing',
    actual: {
      files: images.map((file) => file.name),
      uploadSizes,
      mask: [uploadedMask.name, uploadedMask.type, maskInfo.width, maskInfo.height],
      cropMatches: Buffer.from(await images[0]!.arrayBuffer()).equals(Buffer.from(expectedFocus.canvas.data)),
      maskMatches: Buffer.from(await uploadedMask.arrayBuffer()).equals(Buffer.from(expectedFocus.mask.data)),
      contextMatches: Buffer.from(await images[2]!.arrayBuffer()).equals(Buffer.from(canvas.data)),
      size: form!.get('size'),
      background: form!.get('background'),
      instructions: [
        prompt.includes('Image 1 is a focused editing crop'),
        prompt.includes('Image 3 is the complete original canvas for context only'),
        prompt.includes(`Return the crop at exactly ${expectedFocus.size}`),
      ],
      restoredSize: [restored.info.width, restored.info.height],
      retainedProvider: Buffer.from(output!.providerGenerated!).equals(providerGenerated),
      generatedAndResultMatch: Buffer.from(output!.generated).equals(Buffer.from(output!.data)),
      center: [...restored.data.subarray(center, center + 4)],
      changedOutside,
      changedProtected,
    },
    expected: {
      files: ['focused-canvas.png', 'style-reference.png', 'source-canvas.png'],
      uploadSizes: [expectedFocus.size.split('x').map(Number), [64, 64], [1280, 960]],
      mask: ['generation-mask.png', 'image/png', ...expectedFocus.size.split('x').map(Number)],
      cropMatches: true,
      maskMatches: true,
      contextMatches: true,
      size: expectedFocus.size,
      background: 'transparent',
      instructions: [true, true, true],
      restoredSize: [1280, 960],
      retainedProvider: true,
      generatedAndResultMatch: true,
      center: [240, 60, 20, 128],
      changedOutside: 0,
      changedProtected: 0,
    },
  })
})
