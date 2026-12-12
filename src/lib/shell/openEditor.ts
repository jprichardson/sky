import { setTimeout as delay } from 'node:timers/promises'
import oe from 'open-editor'
import { HEADLESS } from '#config'

// would like to see this included
// https://github.com/sindresorhus/open-editor/pull/17

export type PathLike = {
  file: string
  line?: number
  column?: number
}

/** Commands that require an edit must not silently proceed with the untouched file. */
export const openEditor: typeof oe = async (files, options) => {
  if (!HEADLESS) return oe(files, options)
  if (options?.wait)
    throw new Error('This command requires an interactive editor. Open the file on a desktop to edit it.')
}

export default async function openEditorWithDelay(files: PathLike[], options?: { editor?: string }) {
  if (HEADLESS) return
  await oe(files, options?.editor ? { editor: options.editor } : undefined)
  await delay(500)
}
