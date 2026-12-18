import { rename, writeFile } from 'node:fs/promises'
import { IMAGE_MODELS } from '#commands/all/ai/image/lib/options.ts'
import { renderImages } from '#commands/all/ai/image/lib/render.ts'
import { imagePath, isChatPng, readImage, type ImageTask } from './image.ts'

/** A single private PNG. No model-selected paths, remote references, publication or delivery. */
export default async function renderImage({ root, id, prompt, reference }: ImageTask) {
  const file = await imagePath(root, id)
  const [image] = await renderImages({
    prompt,
    model: IMAGE_MODELS.sunburst,
    quality: 'high',
    format: 'png',
    count: 1,
    refs: reference ? [{ name: 'previous.png', mediaType: 'image/png', data: await readImage(root, reference) }] : [],
    signal: AbortSignal.timeout(5 * 60_000),
  })
  if (!image || !isChatPng(Buffer.from(image.data)))
    throw new Error('The image service did not return a supported PNG.')
  await writeFile(file + '.part', image.data, { flag: 'wx', mode: 0o600 })
  await rename(file + '.part', file)
}
