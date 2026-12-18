import type { Locator, Page } from 'playwright'

// Playwright's snapshot keeps a form field's value but drops the text inside
// any other textbox, and a document editor marks each of its headings,
// paragraphs and table cells as one. A reader then sees the blocks'
// placeholders ("Heading 2", "List") and their links, and none of the words.
// Each such block's text goes back in as a text line under it, read through
// the block's own reference from the snapshot just taken.

/** Blocks read per snapshot, so one look at a very long document stays quick. */
export const MAX_BLOCKS = 500
/** A block gone by the time it is read stays as the snapshot had it. */
const READ_TIMEOUT_MS = 1000

/** A textbox line with no value of its own, with or without children: `- textbox [ref=e4] [box=…]:` */
const BARE_TEXTBOX = /^(\s*)- textbox(?: "(?:[^"\\]|\\.)*")?((?: \[[^\]]*\])*):?$/
const REF = /\[ref=((?:f\d+)?e\d+)\]/
const GENERIC_EDITOR = /^\s*- generic(?: "(?:[^"\\]|\\.)*")?(?: \[active\])? \[ref=(e\d+)\]/
const UNMARKED_EDITORS =
  ':is([contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i])' +
  ':not([role], [aria-hidden="true" i], [aria-hidden="true" i] *, :has([role="textbox"])):visible'

/** Playwright calls roleless editors generic and can fold one into the page body.
 * Read their own references first. Taking the whole page last keeps sibling controls addressable.
 */
export async function editableSnapshot(page: Page, boxes: boolean): Promise<string> {
  const fields = await page.locator(UNMARKED_EDITORS).all()
  const editors = new Map<string, string>()
  // Bound the extra work on large documents with many individually editable blocks.
  const roots = await Promise.all(
    fields
      .slice(0, 20)
      .map((field) => field.ariaSnapshot({ mode: 'ai', boxes, depth: 1, timeout: READ_TIMEOUT_MS }).catch(() => '')),
  )
  for (const root of roots) {
    const line = root.split('\n', 1)[0]
    const ref = line.match(GENERIC_EDITOR)?.[1]
    if (ref) editors.set(ref, line.replace('- generic', '- textbox'))
  }
  const snapshot = await page.ariaSnapshot({ mode: 'ai', boxes })
  if (!editors.size) return addEditableText(snapshot, readBlocks(page))
  const lines = snapshot.split('\n').map((line) => {
    const ref = line.match(GENERIC_EDITOR)?.[1]
    return ref && editors.delete(ref) ? line.replace('- generic', '- textbox') : line
  })
  for (const [ref, line] of editors) {
    // A reference lost to a page change must never be reassigned to its parent.
    const visible = await page
      .getByRef(ref)
      .isVisible()
      .catch(() => false)
    if (visible) lines.push(line)
  }
  return addEditableText(lines.join('\n'), readBlocks(page))
}

/** One block's words, by its reference. */
export type ReadBlock = (ref: string) => Promise<string>

/** The snapshot with the words of every textbox that had none added under it. */
export async function addEditableText(snapshot: string, read: ReadBlock): Promise<string> {
  const lines = snapshot.split('\n')
  const blocks: { at: number; indent: string; ref: string }[] = []
  for (const [at, line] of lines.entries()) {
    if (blocks.length >= MAX_BLOCKS) break
    const match = line.match(BARE_TEXTBOX)
    const ref = match?.[2].match(REF)?.[1]
    if (match && ref) blocks.push({ at, indent: match[1], ref })
  }
  const texts = await Promise.all(blocks.map(({ ref }) => read(ref).catch(() => '')))
  // From the bottom up, so the lines above keep their places.
  for (let i = blocks.length - 1; i >= 0; i--) {
    const text = texts[i].replace(/\s+/g, ' ').trim()
    if (!text) continue
    const { at, indent } = blocks[i]
    if (!lines[at].endsWith(':')) lines[at] += ':'
    // After the block's own properties, such as its placeholder, where Playwright puts them.
    let under = at + 1
    while (lines[under]?.startsWith(`${indent}  - /`)) under++
    lines.splice(under, 0, `${indent}  - text: ${yamlText(text)}`)
  }
  return lines.join('\n')
}

/** Quoted where YAML would read the text as something else, as Playwright quotes a snapshot's text. */
function yamlText(text: string): string {
  const quoted =
    /^[-&*\],?!>|@"'#%[]|:(?:\s|$)|\s#|[{}`]/.test(text) ||
    !Number.isNaN(Number(text)) ||
    /^(?:y|n|yes|no|true|false|on|off|null)$/i.test(text)
  return quoted ? JSON.stringify(text) : text
}

/** A block's words, read in the page; a form field's value is in the snapshot already. */
export function readBlocks(page: Page): ReadBlock {
  return (ref) =>
    page
      .getByRef(ref)
      .evaluate(
        (element) =>
          element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
            ? ''
            : element instanceof HTMLElement
              ? element.innerText
              : (element.textContent ?? ''),
        undefined,
        { timeout: READ_TIMEOUT_MS },
      )
}

type FillResult = 'filled' | 'protected_field' | 'not_editable' | 'text_not_confirmed'

/** Inspect, fill and optionally submit the same control, even if a reactive page replaces it. */
export async function fillEditable(locator: Locator, text: string, submit: boolean): Promise<FillResult> {
  const field = await locator.elementHandle()
  try {
    const kind = await field.evaluate((element) => {
      const native = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      if (!(element instanceof HTMLElement)) return 'not_editable'
      // A textbox role alone does not make a block writable. Never expand a child reference to the whole document.
      if (!native && !(element.isContentEditable && element.matches('[contenteditable], [role="textbox"]')))
        return 'not_editable'
      if (
        element.closest('[inert], [aria-disabled="true" i], [aria-readonly="true" i]') ||
        element.matches('[readonly], [disabled], :disabled')
      )
        return 'not_editable'

      // An editor can expose references for individual blocks. Check its containing editing host too.
      const attributes = [
        'type',
        'name',
        'id',
        'autocomplete',
        'aria-label',
        'placeholder',
        'aria-placeholder',
        'title',
      ]
      for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        const labels = (node.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/)
          .map((id) => element.ownerDocument.getElementById(id)?.textContent)
        const info = [...attributes.map((attr) => node?.getAttribute(attr)), ...labels].join(' ')
        if (
          /password|passcode|passphrase|one.?time|verification|security.?code|authenticator.?code|(?:^|[^a-z])(?:t?otp|pin|2fa|mfa)(?:[^a-z]|$)/i.test(
            info,
          ) ||
          node.matches('[autocomplete~="username" i]')
        )
          return 'protected_field'
        if (native || !node.parentElement?.isContentEditable) break
      }
      return native ? 'field' : 'editor'
    })
    if (kind === 'protected_field' || kind === 'not_editable') return kind
    // Playwright sends browser input events and treats markup as literal text.
    await field.fill(text)
    if (kind === 'editor') {
      const retained = await field
        .evaluate((element, expected) => {
          if (!(element instanceof HTMLElement) || !element.isConnected || !element.isContentEditable) return false
          const normalize = (value: string) => value.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
          const actual = normalize(element.innerText)
          return actual === normalize(expected) || (expected === '' && actual === '\n')
        }, text)
        .catch(() => false)
      if (!retained) return 'text_not_confirmed'
    }
    if (submit) await field.press('Enter')
    return 'filled'
  } finally {
    await field.dispose().catch(() => {})
  }
}
