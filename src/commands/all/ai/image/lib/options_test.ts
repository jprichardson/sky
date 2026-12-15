import { mkdtemp, readFile, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import OpenAI from 'openai'
import { assert, test } from '#test'
import { validateDrawingSize } from './drawingSize.ts'
import { writeImageEvidence } from './evidence.ts'
import {
  IMAGE_FORMATS,
  imageModelName,
  parseRefs,
  validateBackground,
  validateImageOutput,
  validateModel,
  validateQuality,
  validateSize,
} from './options.ts'
import { renderImages } from './render.ts'

test('validateSize', () => {
  assert({
    given: 'a popular landscape size',
    should: 'accept it',
    expected: null,
    actual: validateSize('1536x1024'),
  })

  assert({
    given: 'the 4K ceiling size',
    should: 'accept it',
    expected: null,
    actual: validateSize('3840x2160'),
  })

  assert({
    given: 'the minimum-area size',
    should: 'accept it',
    expected: null,
    actual: validateSize('1024x640'),
  })

  assert({
    given: 'automatic sizing supplied explicitly by a chat tool call',
    should: 'accept it like an omitted size',
    expected: null,
    actual: validateSize('auto'),
  })

  assert({
    given: 'an unknown word instead of dimensions',
    should: 'name the expected format',
    expected: true,
    actual: (validateSize('large') ?? '').includes('WIDTHxHEIGHT'),
  })

  assert({
    given: 'edges not divisible by 16',
    should: 'reject with the multiple rule',
    expected: true,
    actual: (validateSize('1000x1000') ?? '').includes('multiples of 16'),
  })

  assert({
    given: 'an edge past 3840',
    should: 'reject with the edge ceiling',
    expected: true,
    actual: (validateSize('4096x2160') ?? '').includes('at most 3840'),
  })

  assert({
    given: 'an aspect ratio past 3:1',
    should: 'reject with the aspect rule',
    expected: true,
    actual: (validateSize('3840x1024') ?? '').includes('aspect ratio'),
  })

  assert({
    given: 'a size under the pixel floor',
    should: 'reject as too small',
    expected: true,
    actual: (validateSize('512x512') ?? '').includes('too small'),
  })

  assert({
    given: 'a size over the pixel ceiling despite legal edges',
    should: 'reject as too large',
    expected: true,
    actual: (validateSize('3840x2560') ?? '').includes('too large'),
  })
})

test('validateQuality', () => {
  for (const quality of ['low', 'medium', 'high', 'xhigh', 'max', 'auto']) {
    assert({
      given: `quality ${quality}`,
      should: 'accept it',
      expected: null,
      actual: validateQuality(quality),
    })
  }

  assert({
    given: 'an unknown quality',
    should: 'list the supported ones',
    expected: true,
    actual: (validateQuality('ultra') ?? '').includes('low, medium, high, xhigh, max, auto'),
  })
})

test('validateModel accepts both aliases and full API IDs', () => {
  for (const model of ['auto', 'flare', 'sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
    assert({ given: model, should: 'accept it', actual: validateModel(model), expected: null })
  }
  assert({
    given: 'a stale or unknown image model',
    should: 'reject it before a paid request',
    actual: [validateModel('gpt-image-2'), validateModel('best')].every(Boolean),
    expected: true,
  })
  assert({
    given: 'a full API model ID',
    should: 'resolve the same explicit choice as the short name',
    actual: imageModelName('gpt-image-2.6-sunburst'),
    expected: 'sunburst',
  })
})

test('validateBackground', () => {
  assert({
    given: 'a supported background',
    should: 'accept it',
    expected: null,
    actual: validateBackground('transparent'),
  })

  assert({
    given: 'an unknown background',
    should: 'list the supported ones',
    expected: true,
    actual: (validateBackground('clear') ?? '').includes('transparent, opaque, auto'),
  })
})

test('parseRefs', () => {
  assert({
    given: 'a comma-separated list with stray whitespace',
    should: 'split into trimmed paths',
    expected: ['~/Pictures/lighthouse.png', '/tmp/logo.webp'],
    actual: parseRefs(' ~/Pictures/lighthouse.png , /tmp/logo.webp '),
  })

  assert({
    given: 'empty segments from trailing commas',
    should: 'drop them',
    expected: ['a.png'],
    actual: parseRefs('a.png,,'),
  })
})

test('Drawing sizes retain small native grids, arbitrary aspect ratios and their separate canvas budget', () => {
  const sizes = ['auto', '1x1', '64x64', '63x65', '8192x1', '1x8192', '4096x4096', '8192x2048']
  assert({
    given: 'native icons, non-grid sizes, extreme aspect ratios and exact drawing pixel-budget boundaries',
    should: 'accept dimensions independently of Image API minimum area and grid restrictions',
    actual: sizes.map(validateDrawingSize),
    expected: sizes.map(() => null),
  })
  assert({
    given: 'malformed input, zero, oversized edges, unsafe numbers and canvases over the drawing pixel budget',
    should: 'return useful errors before drawing allocation or planning',
    actual: [
      ['64', '64.5x64', '-1x64', '64X64', '64x64px', ''].every((size) =>
        validateDrawingSize(size)?.includes('WIDTHxHEIGHT'),
      ),
      ['0x64', '64x0', '8193x1', '1x8193', '999999999999999999999999x1'].every((size) =>
        validateDrawingSize(size)?.includes('1 to 8192'),
      ),
      ['8192x2049', '4097x4096', '8192x8192'].every((size) => validateDrawingSize(size)?.includes('16,777,216 pixels')),
    ],
    expected: [true, true, true],
  })
})

test('Native formats retain provider bytes, format parameters and correctly named evidence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-image-formats-'))
  try {
    for (const format of IMAGE_FORMATS) {
      const data =
        format === 'svg'
          ? '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>'
          : `synthetic ${format} bytes`
      let body: Record<string, unknown> = {}
      const client = new OpenAI({
        apiKey: 'mock-api-key',
        baseURL: 'https://example.com/v1',
        fetch: async (url, init) => {
          const request = new Request(url, init)
          body = await request.json()
          return Response.json({ created: 0, data: [{ b64_json: Buffer.from(data).toString('base64') }] })
        },
      })
      const [image] = await renderImages(
        {
          prompt: 'An Atlas lantern.',
          model: 'gpt-image-2.6-flare',
          quality: 'high',
          count: 1,
          refs: [],
          format,
          ...(format === 'gif' ? { frameCount: 9, frameDurationMs: 200 } : {}),
        },
        client,
      )
      const evidence = await writeImageEvidence(path.join(root, `Atlas.${format}`), image!, {
        prompt: 'An Atlas lantern.',
        model: 'gpt-image-2.6-flare',
        quality: 'high',
        format,
      })
      assert({
        given: `${format} generation`,
        should: 'send the native format and preserve its bytes with a truthful extension',
        actual: [
          body.output_format,
          body.frame_count ?? null,
          body.frame_duration_ms ?? null,
          Buffer.from(image!.data).toString(),
          await readFile(path.join(evidence.directory, `selected.${format}`), 'utf8'),
        ],
        expected: [format, format === 'gif' ? 9 : null, format === 'gif' ? 200 : null, data, data],
      })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Unsupported edit formats and animation combinations fail locally', () => {
  const base = { format: 'png', references: 0, count: 1 }
  const invalid = [
    { format: 'svg', references: 1 },
    { format: 'gif', references: 1 },
    { format: 'svg', count: 2 },
    { format: 'png', frameCount: 9 },
    { format: 'gif', frameCount: 17 },
    { format: 'gif', frameDurationMs: 0 },
    { format: 'jpeg', background: 'transparent' },
    { markup: true },
    { markup: true, mask: true, references: 1 },
    { format: 'gif', reviewed: true },
    { format: 'webp', method: 'mixed' },
    { complexity: 'extreme' },
  ]
  assert({
    given: 'format options that cannot be combined',
    should: 'return actionable validation errors before any paid call',
    actual: invalid.map((options) => !!validateImageOutput({ ...base, ...options })),
    expected: invalid.map(() => true),
  })
  assert({
    given: 'a small animation and a marked WebP photo',
    should: 'allow each supported native request',
    actual: [
      validateImageOutput({ ...base, format: 'gif', frameCount: 16, frameDurationMs: 200, size: '256x256' }),
      validateImageOutput({ ...base, format: 'webp', references: 1, markup: true }),
    ],
    expected: [null, null],
  })
})
