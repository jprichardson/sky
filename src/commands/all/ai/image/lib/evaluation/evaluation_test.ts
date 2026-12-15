import sharp from 'sharp'
import { assert, test } from '#test'
import { createImageEvaluationFixture, imageEvaluationCases } from './fixtures.ts'
import { measureImageEvaluation } from './metrics.ts'
import { runImageEvaluations } from './runner.ts'
import type { EvaluationBounds, ImageEvaluationFixture } from './types.ts'

const SIZE = 64

async function solidPng(
  width: number,
  height: number,
  fill: { r: number; g: number; b: number; alpha: number },
  rect?: { bounds: EvaluationBounds; color: [number, number, number, number] },
): Promise<Uint8Array> {
  const pixels = Buffer.alloc(width * height * 4)
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = fill.r
    pixels[i + 1] = fill.g
    pixels[i + 2] = fill.b
    pixels[i + 3] = Math.round(fill.alpha * 255)
  }
  if (rect) {
    const { left, top, width: w, height: h } = rect.bounds
    for (let y = top; y < top + h; y++) {
      for (let x = left; x < left + w; x++) {
        const o = (y * width + x) * 4
        pixels[o] = rect.color[0]
        pixels[o + 1] = rect.color[1]
        pixels[o + 2] = rect.color[2]
        pixels[o + 3] = rect.color[3]
      }
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 1 })
    .toBuffer()
}

async function tinyGraphicFixture(id = 'expanded-star'): Promise<ImageEvaluationFixture> {
  const bounds: EvaluationBounds = { left: 16, top: 16, width: 32, height: 32 }
  const shape: EvaluationBounds = { left: 24, top: 24, width: 16, height: 16 }
  const [source, example, protectedMask, targetMask] = await Promise.all([
    solidPng(SIZE, SIZE, { r: 255, g: 255, b: 255, alpha: 1 }, { bounds: shape, color: [40, 103, 178, 255] }),
    solidPng(SIZE, SIZE, { r: 255, g: 255, b: 255, alpha: 1 }, { bounds: shape, color: [240, 120, 32, 255] }),
    solidPng(SIZE, SIZE, { r: 0, g: 0, b: 0, alpha: 1 }, { bounds, color: [0, 0, 0, 0] }),
    solidPng(SIZE, SIZE, { r: 0, g: 0, b: 0, alpha: 0 }, { bounds: shape, color: [255, 255, 255, 255] }),
  ])
  return {
    definition: imageEvaluationCases.find((c) => c.id === id) ?? imageEvaluationCases[0],
    width: SIZE,
    height: SIZE,
    source,
    protectedMask,
    example,
    targets: [
      {
        name: 'target-shape',
        bounds,
        color: [240, 120, 32],
        tolerance: 12,
        mask: targetMask,
        minimumIntersectionOverUnion: 0.9,
        maximumCenterError: 2,
      },
    ],
  }
}

async function tinyTransparentFixture(): Promise<ImageEvaluationFixture> {
  const editable: EvaluationBounds = { left: 16, top: 16, width: 32, height: 32 }
  const ring: EvaluationBounds = { left: 26, top: 26, width: 12, height: 12 }
  // Source: transparent outer margin, solid blue editable box with magenta center; Example: blue box removed to alpha=0.
  const srcBuf = Buffer.alloc(SIZE * SIZE * 4, 0)
  const exBuf = Buffer.alloc(SIZE * SIZE * 4, 0)
  const protBuf = Buffer.alloc(SIZE * SIZE * 4)
  const ringMaskBuf = Buffer.alloc(SIZE * SIZE * 4, 0)
  const clearMaskBuf = Buffer.alloc(SIZE * SIZE * 4, 0)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const o = (y * SIZE + x) * 4
      const inEdit =
        x >= editable.left &&
        x < editable.left + editable.width &&
        y >= editable.top &&
        y < editable.top + editable.height
      const inRing = x >= ring.left && x < ring.left + ring.width && y >= ring.top && y < ring.top + ring.height
      protBuf[o + 3] = inEdit ? 0 : 255
      if (inRing) {
        srcBuf[o] = exBuf[o] = 192
        srcBuf[o + 1] = exBuf[o + 1] = 64
        srcBuf[o + 2] = exBuf[o + 2] = 160
        srcBuf[o + 3] = exBuf[o + 3] = 255
        ringMaskBuf[o + 3] = 255
      } else if (inEdit) {
        srcBuf[o] = 40
        srcBuf[o + 1] = 103
        srcBuf[o + 2] = 178
        srcBuf[o + 3] = 255
        clearMaskBuf[o + 3] = 255
      }
    }
  }
  const encode = (buf: Buffer) =>
    sharp(buf, { raw: { width: SIZE, height: SIZE, channels: 4 } })
      .png({ compressionLevel: 1 })
      .toBuffer()
  const [source, example, protectedMask, ringMask, clearMask] = await Promise.all([
    encode(srcBuf),
    encode(exBuf),
    encode(protBuf),
    encode(ringMaskBuf),
    encode(clearMaskBuf),
  ])
  return {
    definition: imageEvaluationCases.find((c) => c.id === 'transparent-cutout')!,
    width: SIZE,
    height: SIZE,
    source,
    protectedMask,
    example,
    targets: [
      {
        name: 'ring',
        bounds: editable,
        color: [192, 64, 160],
        tolerance: 12,
        mask: ringMask,
        minimumIntersectionOverUnion: 0.9,
        maximumCenterError: 2,
      },
    ],
    transparentTargets: [{ name: 'removed-background', mask: clearMask }],
  }
}

async function tinyMixedFixture(): Promise<ImageEvaluationFixture> {
  const badge: EvaluationBounds = { left: 36, top: 36, width: 16, height: 16 }
  const art: EvaluationBounds = { left: 8, top: 8, width: 20, height: 20 }
  const make = async (badgeColor: [number, number, number], artColor: [number, number, number]) => {
    const buf = Buffer.alloc(SIZE * SIZE * 4, 255)
    const paint = (b: EvaluationBounds, c: [number, number, number]) => {
      for (let y = b.top; y < b.top + b.height; y++)
        for (let x = b.left; x < b.left + b.width; x++) {
          const o = (y * SIZE + x) * 4
          buf[o] = c[0]
          buf[o + 1] = c[1]
          buf[o + 2] = c[2]
          buf[o + 3] = 255
        }
    }
    paint(badge, badgeColor)
    paint(art, artColor)
    return sharp(buf, { raw: { width: SIZE, height: SIZE, channels: 4 } })
      .png({ compressionLevel: 1 })
      .toBuffer()
  }
  const prot = Buffer.alloc(SIZE * SIZE * 4, 255)
  for (const b of [badge, art])
    for (let y = b.top; y < b.top + b.height; y++)
      for (let x = b.left; x < b.left + b.width; x++) prot[(y * SIZE + x) * 4 + 3] = 0
  const [source, example, protectedMask, badgeMask, artMask] = await Promise.all([
    make([40, 103, 178], [60, 140, 80]),
    make([240, 120, 32], [128, 70, 176]),
    sharp(prot, { raw: { width: SIZE, height: SIZE, channels: 4 } })
      .png({ compressionLevel: 1 })
      .toBuffer(),
    solidPng(SIZE, SIZE, { r: 0, g: 0, b: 0, alpha: 0 }, { bounds: badge, color: [255, 255, 255, 255] }),
    solidPng(SIZE, SIZE, { r: 0, g: 0, b: 0, alpha: 0 }, { bounds: art, color: [255, 255, 255, 255] }),
  ])
  return {
    definition: imageEvaluationCases.find((c) => c.id === 'mixed-poster')!,
    width: SIZE,
    height: SIZE,
    source,
    protectedMask,
    example,
    targets: [
      {
        name: 'badge',
        bounds: badge,
        color: [240, 120, 32],
        tolerance: 12,
        mask: badgeMask,
        minimumIntersectionOverUnion: 0.9,
        maximumCenterError: 2,
      },
      {
        name: 'artwork',
        bounds: art,
        color: [128, 70, 176],
        tolerance: 12,
        mask: artMask,
        minimumIntersectionOverUnion: 0.9,
        maximumCenterError: 2,
      },
    ],
  }
}

test('Metrics separate preservation, placement, transparency, mixed targets, dimensions and invalid masks', async () => {
  const [graphic, transparent, mixed] = await Promise.all([
    tinyGraphicFixture(),
    tinyTransparentFixture(),
    tinyMixedFixture(),
  ])

  const [exampleOk, unchangedFail] = await Promise.all([
    measureImageEvaluation(graphic, graphic.example),
    measureImageEvaluation(graphic, graphic.source),
  ])

  // Single altered protected color and separate alpha pixel outside the edit.
  const tamperedRaw = await sharp(transparent.example).ensureAlpha().raw().toBuffer()
  tamperedRaw[0] = 1
  tamperedRaw[7] = 1
  const tampered = await sharp(tamperedRaw, { raw: { width: SIZE, height: SIZE, channels: 4 } })
    .png({ compressionLevel: 1 })
    .toBuffer()
  const tamperedMetrics = await measureImageEvaluation(transparent, tampered)

  // Shifted replacement inside editable bounds fails geometry while keeping preservation intact.
  const bounds = graphic.targets[0].bounds
  const moved = await sharp(graphic.example)
    .extract({ left: bounds.left, top: bounds.top, width: bounds.width - 4, height: bounds.height })
    .extend({ left: 4, right: 0, top: 0, bottom: 0, background: 'white' })
    .png({ compressionLevel: 1 })
    .toBuffer()
  const shiftedOutput = await sharp(graphic.example)
    .composite([{ input: moved, left: bounds.left, top: bounds.top }])
    .png({ compressionLevel: 1 })
    .toBuffer()
  const shiftedMetrics = await measureImageEvaluation(graphic, shiftedOutput)

  // Retained solid backdrop cannot pass a transparency edit merely by preserving the foreground shape.
  const retainedBackdrop = await measureImageEvaluation(transparent, transparent.source)

  // Mixed design with only one target satisfied fails overall while passing the satisfied target.
  const badgeBounds = mixed.targets[0].bounds
  const badge = await sharp(mixed.example).extract(badgeBounds).png({ compressionLevel: 1 }).toBuffer()
  const onlyBadge = await sharp(mixed.source)
    .composite([{ input: badge, left: badgeBounds.left, top: badgeBounds.top }])
    .png({ compressionLevel: 1 })
    .toBuffer()
  const mixedMetrics = await measureImageEvaluation(mixed, onlyBadge)

  // Mismatched dimensions fail without resampling.
  const resized = await sharp(graphic.example).resize(32, 32).png({ compressionLevel: 1 }).toBuffer()
  const mismatchMetrics = await measureImageEvaluation(graphic, resized)

  // Broken preservation mask throws instead of producing a vacuous pass.
  const invalidMask = await sharp(graphic.protectedMask).resize(16, 16).png({ compressionLevel: 1 }).toBuffer()
  let maskError = ''
  try {
    await measureImageEvaluation({ ...graphic, protectedMask: invalidMask }, graphic.example)
  } catch (error) {
    maskError = (error as Error).message
  }

  assert({
    given: 'tiny 64x64 calibration fixtures exercising every objective metric branch',
    should: 'enforce preservation, RGBA integrity, geometry, transparency, multi-target checks and dimension guards',
    actual: {
      calibration: [exampleOk.objectivePassed, unchangedFail.preservation?.passed, unchangedFail.objectivePassed],
      tampered: [
        tamperedMetrics.preservation?.changedPixels,
        tamperedMetrics.preservation?.maximumChannelDifference,
        tamperedMetrics.transparency?.changedProtectedAlphaPixels,
        tamperedMetrics.targets[0].passed,
        tamperedMetrics.objectivePassed,
      ],
      shifted: [
        shiftedMetrics.preservation?.passed,
        Math.round(shiftedMetrics.targets[0].centerError!),
        shiftedMetrics.targets[0].passed,
        shiftedMetrics.objectivePassed,
      ],
      backdrop: [
        retainedBackdrop.targets[0].passed,
        retainedBackdrop.transparentTargets[0].nontransparentPixels > 100,
        retainedBackdrop.transparentTargets[0].passed,
        retainedBackdrop.objectivePassed,
      ],
      mixed: [
        mixedMetrics.preservation?.passed,
        mixedMetrics.targets[0].passed,
        mixedMetrics.targets[1].passed,
        mixedMetrics.objectivePassed,
      ],
      mismatch: [
        mismatchMetrics.dimensions.actual,
        mismatchMetrics.dimensions.passed,
        mismatchMetrics.preservation,
        mismatchMetrics.targets.length,
        mismatchMetrics.objectivePassed,
      ],
      maskError,
    },
    expected: {
      calibration: [true, true, false],
      tampered: [2, 1, 1, true, false],
      shifted: [true, 4, false, false],
      backdrop: [true, true, false, false],
      mixed: [true, true, false, false],
      mismatch: [[32, 32], false, null, 0, false],
      maskError: 'Evaluation masks must match the source canvas dimensions.',
    },
  })
})

let cachedTiny: Promise<ImageEvaluationFixture> | undefined
const loadTiny = (id: string) => {
  cachedTiny ??= tinyGraphicFixture(id)
  return cachedTiny.then((base) => ({
    ...base,
    definition: imageEvaluationCases.find((c) => c.id === id) ?? base.definition,
  }))
}

test('Evaluation retains attempts and callback evidence with metrics, latency, usage and cost', async () => {
  const observed: { priorFailed: boolean; budget: number; aborted: boolean }[] = []
  const saved: number[] = []
  const report = await runImageEvaluations({
    caseIds: ['expanded-star'],
    createFixture: loadTiny,
    maxAttemptsPerCase: 5,
    generate: async ({ fixture, attempt, previous, signal, remaining }) => {
      observed.push({
        priorFailed: previous?.metrics?.objectivePassed === false,
        budget: remaining.attempts,
        aborted: signal.aborted,
      })
      return {
        data: attempt === 1 ? fixture.source : fixture.example,
        review: { status: 'passed', reason: 'A mock visual judgment, separate from measured checks.' },
        usage: { inputTokens: 100, outputTokens: 200, imageGenerations: 1 },
        costUsd: 0.25,
        artifacts: { result: `example-${attempt}.png` },
      }
    },
    onAttempt: async (_fixture, _output, attempt) => {
      saved.push(attempt.attempt)
    },
  })
  assert({
    given: 'a model review incorrectly approves a no-op before the second output satisfies the checks',
    should: 'retain both attempts, stop on measured success, and report the actual accounting',
    actual: {
      observed,
      saved,
      status: report.cases[0].status,
      stop: report.cases[0].stopReason,
      best: report.cases[0].bestAttempt,
      attempts: report.totals.attempts,
      cost: report.totals.reportedCostUsd,
      usage: report.totals.usage,
      costComplete: report.totals.costComplete,
      latencyMeasured: report.totals.latencyMs > 0,
      scope: report.scope,
    },
    expected: {
      observed: [
        { priorFailed: false, budget: 5, aborted: false },
        { priorFailed: true, budget: 4, aborted: false },
      ],
      saved: [1, 2],
      status: 'objective_pass',
      stop: 'passed',
      best: 2,
      attempts: 2,
      cost: 0.5,
      usage: { inputTokens: 200, outputTokens: 400, imageGenerations: 2 },
      costComplete: true,
      latencyMeasured: true,
      scope: 'objective_metrics_with_separate_visual_review',
    },
  })
})

test('Evaluation enforces stalling, attempt/cost/time limits, unknown cost, validation and cancellation', async () => {
  const stalled = await runImageEvaluations({
    caseIds: ['expanded-star'],
    createFixture: loadTiny,
    maxAttemptsPerCase: 5,
    generate: async ({ fixture, attempt }) => ({
      data: attempt === 1 ? fixture.example : fixture.source,
      review: { status: 'needs_revision', reason: 'The visual evaluator still found a defect.' },
    }),
  })
  const cost = await runImageEvaluations({
    caseIds: ['expanded-star', 'diagram-label'],
    createFixture: loadTiny,
    maxAttemptsPerCase: 5,
    maxCostUsd: 0.6,
    estimatedAttemptCostUsd: 0.3,
    generate: async ({ fixture }) => ({ data: fixture.source, costUsd: 0.35 }),
  })
  const count = await runImageEvaluations({
    caseIds: ['expanded-star', 'diagram-label'],
    createFixture: loadTiny,
    maxTotalAttempts: 1,
    generate: async ({ fixture }) => ({ data: fixture.example }),
  })
  const unknownCost = await runImageEvaluations({
    caseIds: ['expanded-star'],
    createFixture: loadTiny,
    maxAttemptsPerCase: 5,
    maxCostUsd: 1,
    estimatedAttemptCostUsd: 0.3,
    generate: async ({ fixture }) => ({ data: fixture.source }),
  })
  const timedOut = await runImageEvaluations({
    caseIds: ['expanded-star'],
    createFixture: loadTiny,
    maxDurationMs: 25,
    generate: async () => new Promise(() => {}),
  })

  let invalidCalls = 0
  const invalidRejected: boolean[] = []
  for (const options of [
    { caseIds: ['unknown'] },
    { caseIds: ['expanded-star', 'expanded-star'] },
    { maxAttemptsPerCase: 6 },
    { maxDurationMs: -1 },
    { maxCostUsd: 1 },
  ]) {
    try {
      await runImageEvaluations({
        ...options,
        createFixture: loadTiny,
        generate: async ({ fixture }) => {
          invalidCalls++
          return { data: fixture.example }
        },
      })
    } catch (error) {
      invalidRejected.push(error instanceof Error)
    }
  }

  const controller = new AbortController()
  controller.abort(new Error('Cancelled synthetic evaluation'))
  let cancelCalls = 0
  let cancelMessage = ''
  try {
    await runImageEvaluations({
      caseIds: ['expanded-star'],
      createFixture: loadTiny,
      signal: controller.signal,
      generate: async ({ fixture }) => {
        cancelCalls++
        return { data: fixture.example }
      },
    })
  } catch (error) {
    cancelMessage = (error as Error).message
  }

  assert({
    given: 'stalled runs, cost/attempt/duration limits, missing billing, invalid inputs and caller cancellation',
    should: 'stop predictably, keep best candidates and never spend callbacks after limit or cancel',
    actual: {
      stalled: [
        stalled.cases[0].bestAttempt,
        stalled.cases[0].stopReason,
        stalled.cases[0].attempts.length,
        stalled.cases[0].status,
        stalled.cases[0].attempts[0].review?.status,
        stalled.totals.costComplete,
        stalled.totals.usageComplete,
      ],
      cost: [cost.totals.attempts, cost.cases.map((i) => i.stopReason), cost.cases[1].status],
      count: [count.totals.attempts, count.cases[1].status],
      unknownCost: [unknownCost.totals.attempts, unknownCost.cases[0].stopReason, unknownCost.totals.costComplete],
      timedOut: [timedOut.cases[0].stopReason, timedOut.cases[0].status, timedOut.totals.latencyMs < 2000],
      invalid: [invalidRejected.length, invalidCalls],
      cancelled: [cancelCalls, cancelMessage],
    },
    expected: {
      stalled: [1, 'stalled', 3, 'objective_pass', 'needs_revision', false, false],
      cost: [1, ['cost_limit', 'cost_limit'], 'incomplete'],
      count: [1, 'incomplete'],
      unknownCost: [1, 'cost_unavailable', false],
      timedOut: ['time_limit', 'incomplete', true],
      invalid: [5, 0],
      cancelled: [0, 'Cancelled synthetic evaluation'],
    },
  })
})

// Full 1024px SVG procedural fixture benchmark — opt-in via SKY_IMAGE_EVAL_TESTS=1 to keep CI fast.
if (process.env.SKY_IMAGE_EVAL_TESTS === '1') {
  test('Full 1024px synthetic calibration fixtures are reproducible and pass objective checks', async () => {
    const [first, second] = await Promise.all([
      createImageEvaluationFixture('mixed-poster'),
      createImageEvaluationFixture('mixed-poster'),
    ])
    const results: Array<{
      id: string
      examplePasses: boolean
      unchangedPreserved: boolean | undefined
      unchangedPasses: boolean
      requiresVisualAssessment: boolean
    }> = []
    for (const definition of imageEvaluationCases) {
      const fixture = await createImageEvaluationFixture(definition.id)
      const [example, unchanged] = await Promise.all([
        measureImageEvaluation(fixture, fixture.example),
        measureImageEvaluation(fixture, fixture.source),
      ])
      results.push({
        id: definition.id,
        examplePasses: example.objectivePassed,
        unchangedPreserved: unchanged.preservation?.passed,
        unchangedPasses: unchanged.objectivePassed,
        requiresVisualAssessment: example.visualRequirements.length > 0,
      })
    }
    assert({
      given: 'all full-resolution procedural evaluation fixtures',
      should: 'be deterministic and separate valid calibration edits from unchanged sources',
      actual: {
        reproducible: [
          Buffer.from(first.source).equals(Buffer.from(second.source)),
          Buffer.from(first.example).equals(Buffer.from(second.example)),
          Buffer.from(first.protectedMask).equals(Buffer.from(second.protectedMask)),
        ],
        results,
      },
      expected: {
        reproducible: [true, true, true],
        results: imageEvaluationCases.map(({ id }) => ({
          id,
          examplePasses: true,
          unchangedPreserved: true,
          unchangedPasses: false,
          requiresVisualAssessment: true,
        })),
      },
    })
  })
}
