// Real browser contenteditable, Selection, IME/replacement, clipboard, undo/redo, navigation,
// and busy-mode invariants for the WYSIWYG editor (pure model/lexer/parser/style rules live in
// `src/web/client/editor/wysiwyg/*_test.ts`).

import * as path from 'node:path'
import type { Page } from 'playwright'
import { assert, test } from '#test'
import {
  caretOffset,
  dispatchClipboard,
  leafTexts,
  modShortcut,
  openEditor,
  placeCaret,
  readMarkdownFromDisk,
  ROOT,
  runWysiwygE2e,
  syntaxVisible,
  waitForAutosave,
  waitForSettle,
  writeMarkdownToDisk,
} from './httpWysiwygE2eTestHelpers.ts'

const P = `${ROOT} p.end-block`
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const UNDO = modShortcut('z')
const REDO = process.platform === 'darwin' ? 'Meta+Shift+Z' : 'Control+Shift+Z'
const tags = () => [...document.querySelectorAll('.sky-wysiwyg > *')].map((el) => el.tagName)
const rootText = () => document.querySelector('.sky-wysiwyg')?.textContent
const firstParagraphText = () => document.querySelector('p.end-block')?.textContent
const expandedStrong = () => document.querySelector('[data-inline="strong"]')?.classList.contains('expanded') ?? false
const blockCount = () => document.querySelectorAll('.sky-wysiwyg > *').length

async function selectRangeIn(page: Page, selector: string, start: number, end: number) {
  await placeCaret(page, selector, start)
  for (let i = start; i < end; i++) await page.keyboard.press('Shift+ArrowRight')
}

/**
 * Replaces the first `word` the editor shows the way the system does: the word selected, then a
 * cancelable `insertReplacementText` carrying the new text. With `caret`, only a caret sits after
 * the word and the event names the word as its target range — a desktop autocorrection. A
 * `replacement` of null is an event whose text cannot be read. True when the editor took the
 * event; one it leaves alone is finished as the browser would finish it.
 */
async function systemReplace(page: Page, word: string, replacement: string | null, caret = false): Promise<boolean> {
  return await page.evaluate(
    ({ word, replacement, caret }) => {
      const root = document.querySelector<HTMLElement>('.sky-wysiwyg[contenteditable]')
      if (!root) throw new Error('No editor on the page')
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let range: Range | null = null
      for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
        const at = text.data.indexOf(word)
        if (at < 0) continue
        range = document.createRange()
        range.setStart(text, at)
        range.setEnd(text, at + word.length)
        break
      }
      if (!range) throw new Error(`The editor does not show "${word}"`)
      const selection = document.getSelection()!
      const selected = range.cloneRange()
      if (caret) selected.collapse(false)
      selection.removeAllRanges()
      selection.addRange(selected)
      const before = root.textContent
      const transfer = replacement === null ? null : new DataTransfer()
      if (transfer && replacement !== null) transfer.setData('text/plain', replacement)
      const event = new InputEvent('beforeinput', {
        inputType: 'insertReplacementText',
        data: null,
        dataTransfer: transfer,
        targetRanges: [new StaticRange(range)],
        bubbles: true,
        cancelable: true,
        composed: true,
      })
      root.dispatchEvent(event)
      if (event.defaultPrevented || replacement === null || root.textContent !== before) return event.defaultPrevented
      range.deleteContents()
      range.insertNode(document.createTextNode(replacement))
      range.collapse(false)
      selection.removeAllRanges()
      selection.addRange(range)
      root.dispatchEvent(new InputEvent('input', { inputType: 'insertReplacementText', bubbles: true }))
      return false
    },
    { word, replacement, caret },
  )
}

test(
  {
    name: 'TYP-1..3 TYP-7 TYP-8 TYP-19..24 TYP-34 RT-4 UND-6 typing, syntax reveal/hide, auto-pairing, Shift+Enter, empty file, and surgical save',
    timeout: 40000,
  },
  async (t) => {
    const docSource = '# Title\n\nHello world\n\nx\n\nLast   paragraph.\n'
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-editing-typ-',
        initialMarkdown: '',
        files: {
          'notes/doc.md': docSource,
          'notes/pairs.md': 'call \n\nsay word\n',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // TYP-34: empty file opens with an editable paragraph.
        await openEditor(page, origin)
        await placeCaret(page, P, 0)
        await page.keyboard.type('first words')
        await waitForSettle(page)
        await waitForAutosave(page)
        const emptyCount = await page.evaluate(() => document.querySelectorAll('.end-block').length)
        const emptySaved = await readMarkdownFromDisk(file)

        // TYP-1..3, TYP-8, TYP-7, RT-4: inline render, syntax expand/hide, un-render, soft break, surgical save.
        await openEditor(page, origin, 'notes/doc.md')
        await placeCaret(page, P, 11)
        await page.keyboard.type(' **bold**')
        const immediate = await page.evaluate(firstParagraphText)
        await waitForSettle(page)
        const strong = await page.evaluate(() => document.querySelector('p.end-block strong')?.textContent ?? null)
        const expanded = await syntaxVisible(page, 'p.end-block [data-inline="strong"].expanded')
        const caretAfterBold = await caretOffset(page)
        await placeCaret(page, P, 0)
        await page.waitForFunction(() => {
          const spans = [...document.querySelectorAll('p.end-block [data-inline="strong"] .syntax')]
          return spans.length === 2 && spans.every((span) => getComputedStyle(span).display === 'none')
        })
        const hidden = await syntaxVisible(page, 'p.end-block [data-inline="strong"]')

        const p2Doc = `${ROOT} > p.end-block:nth-child(3)`
        await placeCaret(page, p2Doc, 1)
        await page.keyboard.type(' *word')
        await waitForSettle(page)
        const emOpen = await page.evaluate(() => document.querySelectorAll('p.end-block em').length)
        await page.keyboard.type('*')
        await waitForSettle(page)
        const emClosed = await page.evaluate(() => document.querySelectorAll('p.end-block em').length)
        await page.keyboard.press('Backspace')
        await waitForSettle(page)
        const emReopened = await page.evaluate(() => [
          document.querySelectorAll('p.end-block em').length,
          document.querySelectorAll('p.end-block')[1]?.textContent,
        ])
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('next')
        await waitForSettle(page)
        const caretAfterSoftBreak = await caretOffset(page)
        const paragraphCountAfterSoftBreak = await page.evaluate(() => document.querySelectorAll('p.end-block').length)
        await waitForAutosave(page)
        const docSaved = await readMarkdownFromDisk(path.join(notesDir, 'doc.md'))

        // TYP-19..24, UND-6: bracket & marker pairing, step-over, pair-backspace, selection wrap & single-step undo.
        await openEditor(page, origin, 'notes/pairs.md')
        const p1 = `${P}:nth-child(1)`
        const p2 = `${P}:nth-child(2)`
        const pText = (n: number) =>
          page.evaluate((index) => document.querySelectorAll('p.end-block')[index]?.textContent, n)
        await placeCaret(page, p1, 5)
        await page.keyboard.type('(')
        const paired = [await pText(0), (await caretOffset(page)).offset]
        await page.keyboard.type('x)')
        const stepped = [await pText(0), (await caretOffset(page)).offset]
        await page.keyboard.type(' [')
        await page.keyboard.press('Backspace')
        const removedPair = await pText(0)
        await placeCaret(page, p1, 0)
        await page.keyboard.type('[')
        const noPairBeforeLetter = await pText(0)

        await placeCaret(page, p2, 8)
        await page.keyboard.type(' *')
        const oneStar = [await pText(1), (await caretOffset(page)).offset]
        await page.keyboard.type('*')
        const twoStars = [await pText(1), (await caretOffset(page)).offset]
        await page.keyboard.type('bold**')
        await waitForSettle(page)
        const pairedStrong = await page.evaluate(() => [
          document.querySelectorAll('p.end-block')[1]?.textContent,
          document.querySelectorAll('p.end-block')[1]?.querySelectorAll('strong').length,
        ])
        await selectRangeIn(page, p2, 4, 8)
        await page.keyboard.type('(')
        const wrapped = await page.evaluate(() => [
          document.querySelectorAll('p.end-block')[1]?.textContent,
          document.getSelection()?.toString(),
        ])
        await page.keyboard.press(UNDO)
        await waitForSettle(page)
        await waitForAutosave(page)
        const pairsSaved = await readMarkdownFromDisk(path.join(notesDir, 'pairs.md'))

        assert({
          given:
            'typing into an empty file, typing inline constructs with reveal/hide and soft breaks, and auto-pairing brackets and markers with wrap undo',
          should:
            'create an editable paragraph, render and hide syntax around the caret, preserve untouched blocks on disk, and handle pairing and single-step wrap undo',
          actual: {
            empty: [emptyCount, emptySaved],
            inline: [
              immediate,
              strong,
              expanded,
              caretAfterBold.offset,
              hidden,
              emOpen,
              emClosed,
              emReopened,
              paragraphCountAfterSoftBreak,
              caretAfterSoftBreak.offset,
              docSaved,
            ],
            pairs: [
              paired,
              stepped,
              removedPair,
              noPairBeforeLetter,
              oneStar,
              twoStars,
              pairedStrong,
              wrapped,
              pairsSaved,
            ],
            errors,
          },
          expected: {
            empty: [1, 'first words\n'],
            inline: [
              'Hello world **bold**',
              'bold',
              [true, true],
              20,
              [false, false],
              1,
              1,
              [0, 'x *word'],
              3,
              12,
              docSource.replace('Hello world', 'Hello world **bold**').replace('\nx\n', '\nx *word\nnext\n'),
            ],
            pairs: [
              ['call ()', 6],
              ['call (x)', 8],
              'call (x) ',
              '[call (x) ',
              ['say word **', 10],
              ['say word ****', 11],
              ['say word **bold**', 1],
              ['say (word) **bold**', 'word'],
              '[call (x) \n\nsay word **bold**\n',
            ],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'ENT-1..3 ENT-9 DEL-12 DEL-15 DEL-21 DEL-22 DEL-24 FMT-1 FMT-2 FMT-5 FMT-7 FMT-9 FMT-10 Enter, Delete, and Format shortcuts across blocks and hidden syntax',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-editing-ops-',
        initialMarkdown: 'Hello **bold** end\n',
        files: {
          'notes/delete.md': 'say **bold** now\n\n# Head\n\nkeep\n\n---\n\n- gone\n\nlast words\n',
          'notes/format.md': 'make bold text here\n\nfirst line\n\nsecond one\n\ntitle\n\none\ntwo\n\nquoted\n',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // ENT-1..3: Enter at end, middle of **bold** (balanced split), and start.
        await openEditor(page, origin)
        await placeCaret(page, P, 18)
        await page.keyboard.press('Enter')
        await page.keyboard.type('after')
        await placeCaret(page, `${P}:nth-child(1)`, 10)
        await page.keyboard.press('Enter')
        const middleSplit = await caretOffset(page)
        await placeCaret(page, `${P}:nth-child(1)`, 0)
        await page.keyboard.press('Enter')
        const startSplit = await caretOffset(page)
        await waitForSettle(page)
        const enterTags = await page.evaluate(tags)
        await waitForAutosave(page)
        const enterSaved = await readMarkdownFromDisk(file)

        // DEL-21, ENT-9, DEL-12, DEL-15, DEL-22, DEL-24: inline marker-widening delete, Enter replacing selection,
        // heading Backspace, forward Delete merge, and cross-block DOM Selection delete across hr + list.
        await openEditor(page, origin, 'notes/delete.md')
        await page.evaluate(() => {
          const strong = document.querySelector('.sky-wysiwyg strong')!.firstChild!.firstChild!
          const range = document.createRange()
          range.setStart(strong, 0)
          range.setEnd(strong, 4)
          const selection = document.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
        })
        await page.keyboard.press('Backspace')
        await waitForSettle(page)
        const afterInlineDelete = await page.evaluate(firstParagraphText)
        await placeCaret(page, P, 4)
        await page.keyboard.type('x')
        await page.evaluate(() => {
          const p = document.querySelector('p.end-block')!
          const text = p.querySelector('[data-inline="plain"]')!.firstChild!
          const range = document.createRange()
          range.setStart(text, 0)
          range.setEnd(text, 3)
          const selection = document.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
        })
        await page.keyboard.press('Enter')
        await waitForSettle(page)
        await placeCaret(page, `${ROOT} > h1.end-block`, 0)
        await page.keyboard.press('Backspace')
        await waitForSettle(page)
        await placeCaret(page, `${ROOT} > p.end-block:nth-child(2)`, 6)
        await page.keyboard.press('Delete')
        await waitForSettle(page)
        await page.evaluate(() => {
          const leaves = [...document.querySelectorAll('.sky-wysiwyg .end-block')]
          const from = leaves[2]!.querySelector('[data-inline="plain"]')!.firstChild!
          const to = leaves[leaves.length - 1]!.querySelector('[data-inline="plain"]')!.firstChild!
          const range = document.createRange()
          range.setStart(from, 2)
          range.setEnd(to, 5)
          const selection = document.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
        })
        await page.keyboard.press('Backspace')
        await waitForSettle(page)
        await waitForAutosave(page)
        const deleteSaved = await readMarkdownFromDisk(path.join(notesDir, 'delete.md'))

        // FMT-1, FMT-2, FMT-5, FMT-7, FMT-9, FMT-10: inline selection/word toggle, cross-block bold + clear format,
        // and heading/list/task/quote keyboard shortcuts.
        await openEditor(page, origin, 'notes/format.md')
        await selectRangeIn(page, `${P}:nth-child(1)`, 5, 9)
        await page.keyboard.press(modShortcut('b'))
        const bold = await page.evaluate(() => [
          document.querySelector('p.end-block')?.textContent,
          document.getSelection()?.toString(),
        ])
        await placeCaret(page, `${P}:nth-child(1)`, 16)
        await page.keyboard.press(modShortcut('i'))
        const italic = await page.evaluate(firstParagraphText)
        await placeCaret(page, `${P}:nth-child(1)`, 8)
        await page.keyboard.press(modShortcut('b'))
        const unbolded = await page.evaluate(firstParagraphText)

        await placeCaret(page, `${P}:nth-child(2)`, 6)
        for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+ArrowRight')
        await page.keyboard.press(modShortcut('b'))
        await waitForSettle(page)
        const boldAcross = await page.evaluate(() =>
          [...document.querySelectorAll('p.end-block')].slice(1, 3).map((p) => p.textContent),
        )
        await selectRangeIn(page, `${P}:nth-child(2)`, 0, 14)
        await page.keyboard.press(`${mod}+\\`)
        await waitForSettle(page)

        await placeCaret(page, `${P}:nth-child(4)`, 2)
        await page.keyboard.press(modShortcut('2'))
        await waitForSettle(page)
        const h2 = await page.evaluate(() => document.querySelector('.sky-wysiwyg > h2')?.textContent ?? null)
        await page.keyboard.press(modShortcut('2'))
        await waitForSettle(page)
        const h2Cleared = await page.evaluate(() => document.querySelector('.sky-wysiwyg > h2') === null)
        await page.keyboard.press(modShortcut('3'))
        await placeCaret(page, `${ROOT} > p.end-block:nth-child(5)`, 1)
        await page.keyboard.press(`${mod}+Shift+Digit8`)
        await waitForSettle(page)
        const bulletCount = await page.evaluate(() => document.querySelectorAll('.sky-wysiwyg > ul > li').length)
        await page.keyboard.press(`${mod}+Shift+Digit9`)
        await waitForSettle(page)
        await placeCaret(page, `${ROOT} > p.end-block:last-child`, 0)
        await page.keyboard.press(`${mod}+Shift+KeyQ`)
        await waitForSettle(page)
        await waitForAutosave(page)
        const formatSaved = await readMarkdownFromDisk(path.join(notesDir, 'format.md'))

        assert({
          given:
            'Enter splits, Backspace/Delete across blocks and hidden markers, and inline/block formatting shortcuts in contenteditable',
          should:
            'preserve balanced markers, DOM selection, block lifting/merging, and shortcut toggles cleanly through disk save',
          actual: {
            enter: [middleSplit.offset, startSplit.offset, enterTags, enterSaved],
            del: [afterInlineDelete, deleteSaved],
            fmt: [bold, italic, unbolded, boldAcross, h2, h2Cleared, bulletCount, formatSaved],
            errors,
          },
          expected: {
            enter: [0, 0, ['P', 'P', 'P', 'P'], '\n\nHello **bo**\n\n**ld** end\n\nafter\n'],
            del: ['say  now', '\n\n x nowHead\n\nkewords\n'],
            fmt: [
              ['make **bold** text here', 'bold'],
              'make **bold** *text* here',
              'make bold *text* here',
              ['first **line**', '**second** one'],
              'title',
              true,
              2,
              'make bold *text* here\n\nfirst line\n\n**second** one\n\n### title\n\n- [ ] one\n- [ ] two\n\n> quoted\n',
            ],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'NAV-1 NAV-2 NAV-4..6 NAV-14 NAV-15 NAV-20 NAV-21 ATOM DEL-17 ENT-22 TYP-33 caret navigation across hidden syntax, visual lines, HR atoms, scoped Select All, and margin clicks',
    timeout: 40000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-editing-nav-',
        initialMarkdown: 'ab **bold** cd\n\nnext\n',
        files: {
          'notes/vertical.md': 'short\n\na much longer paragraph line\n',
          'notes/atom.md': 'before\n\n---\n\nafter\n',
          'notes/fence.md': '```js\ncode here\n```\n\ntext\n',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // NAV-1, NAV-2, NAV-20: horizontal stepping reveals hidden syntax, crosses blocks, and extends selection.
        await openEditor(page, origin)
        await placeCaret(page, `${P}:nth-child(1)`, 3)
        const steps: Array<[number, boolean]> = []
        for (let i = 0; i < 3; i++) {
          await page.keyboard.press('ArrowRight')
          steps.push([(await caretOffset(page)).offset, await page.evaluate(expandedStrong)])
        }
        await placeCaret(page, `${P}:nth-child(1)`, 14)
        await page.keyboard.press('ArrowRight')
        const intoNext = await caretOffset(page)
        await page.keyboard.press('ArrowLeft')
        const backToEnd = await caretOffset(page)
        await page.keyboard.press('Shift+ArrowRight')
        const extended = await page.evaluate(() => {
          const selection = document.getSelection()!
          const leafOf = (node: Node | null) =>
            (node instanceof Element ? node : node?.parentElement)?.closest('.end-block')?.textContent
          return [leafOf(selection.anchorNode), leafOf(selection.focusNode), selection.isCollapsed]
        })

        // NAV-4, NAV-5, NAV-6: visual x-preservation and temporary paragraph past end.
        await openEditor(page, origin, 'notes/vertical.md')
        await placeCaret(page, `${P}:nth-child(2)`, 29)
        await page.keyboard.press('ArrowUp')
        const up = await caretOffset(page)
        await page.keyboard.press('ArrowUp')
        const upAgain = await caretOffset(page)
        await page.keyboard.press('ArrowDown')
        const down = await caretOffset(page)
        await page.keyboard.press('ArrowDown')
        const below = [await page.evaluate(blockCount), (await caretOffset(page)).offset]
        await page.keyboard.press('ArrowUp')
        await waitForSettle(page)
        const backCount = await page.evaluate(blockCount)

        // ATOM, NAV-2, NAV-15, DEL-17, ENT-22, TYP-33: HR selected whole, ignores typing/Enter, Backspace deletes.
        await openEditor(page, origin, 'notes/atom.md')
        await placeCaret(page, `${P}:nth-child(1)`, 6)
        await page.keyboard.press('ArrowRight')
        const selectedAtom = await page.evaluate(() => document.querySelector('.atom.selected') !== null)
        await page.keyboard.type('x')
        await page.keyboard.press('Enter')
        const untouchedAtom = await page.evaluate(() => [
          document.querySelector('p.end-block')?.textContent,
          document.querySelectorAll('.sky-wysiwyg > *').length,
        ])
        await page.keyboard.press('ArrowRight')
        const afterAtom = await caretOffset(page)
        await page.keyboard.press('ArrowLeft')
        const reselectedAtom = await page.evaluate(() => document.querySelector('.atom.selected') !== null)
        await page.keyboard.press('Backspace')
        const landedAtom = await caretOffset(page)
        await waitForSettle(page)
        await waitForAutosave(page)
        const atomSaved = await readMarkdownFromDisk(path.join(notesDir, 'atom.md'))

        // NAV-21, NAV-14: scoped Cmd+A inside fence then whole doc; click in right margin lands at paragraph end.
        await openEditor(page, origin, 'notes/fence.md')
        await placeCaret(page, `${ROOT} pre.fence`, 2)
        await page.keyboard.press(modShortcut('a'))
        const firstSelectAll = await page.evaluate(() => document.getSelection()?.toString())
        await page.keyboard.press(modShortcut('a'))
        const secondSelectAll = await page.evaluate(() => document.getSelection()?.toString().includes('text'))
        const marginPoint = await page.evaluate(() => {
          const p = document.querySelector('p.end-block')!.getBoundingClientRect()
          const root = document.querySelector('.sky-wysiwyg')!.getBoundingClientRect()
          return { x: root.right - 8, y: p.top + p.height / 2 }
        })
        await page.mouse.click(marginPoint.x, marginPoint.y)
        const marginCaret = await caretOffset(page)

        assert({
          given: 'horizontal/vertical caret movement, HR atom navigation, scoped Select All, and margin clicks',
          should:
            'reveal syntax across hidden spans, preserve visual x, manage temporary paragraphs and atoms, scope Cmd+A, and land margin clicks at block end',
          actual: {
            horizontal: [steps, intoNext.offset, backToEnd.offset, extended],
            vertical: [up.offset, upAgain.offset, down.offset >= 20, below, backCount],
            atom: [selectedAtom, untouchedAtom, afterAtom.offset, reselectedAtom, landedAtom.offset, atomSaved],
            selectAndMargin: [firstSelectAll, secondSelectAll, marginCaret.offset],
            errors,
          },
          expected: {
            horizontal: [
              [
                [4, true],
                [5, true],
                [6, true],
              ],
              0,
              14,
              ['ab **bold** cd', 'next', false],
            ],
            vertical: [5, 5, true, [3, 0], 2],
            atom: [true, ['before', 3], 0, true, 6, 'before\n\nafter\n'],
            selectAndMargin: ['code here', true, 4],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'replace & IME — insertReplacementText across formatting/blocks/caret-fallback and compositionend commit',
    timeout: 40000,
  },
  async (t) => {
    const formattedBlocks = [
      'say **teh** now',
      'see [teh](https://example.com/page) too',
      '# Read teh title',
      '- fix teh item',
      '| A   | B   |\n| --- | --- |\n| teh | two |',
      '```\nconst teh = 1\n```',
    ]
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-editing-replace-',
        initialMarkdown: 'Please recieve teh parcel today\n',
        files: {
          'notes/format.md': `${formattedBlocks.join('\n\n')}\n`,
          'notes/typed.md': 'Please recieve\n',
          'notes/caret.md': 'Please recieve teh parcel today\n',
          'notes/ime.md': 'Hello \n',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // Unreadable replacement carries no text (no-op), then selected word suggestion + undo/redo + typing after.
        await openEditor(page, origin)
        await page.locator(P).click()
        const takenUnread = await systemReplace(page, 'teh', null)
        await waitForSettle(page)
        const unreadText = await page.evaluate(rootText)
        const takenWord = await systemReplace(page, 'teh', 'the')
        const replaced = [await page.evaluate(rootText), (await caretOffset(page)).offset]
        await page.keyboard.press(UNDO)
        const undone = await page.evaluate(rootText)
        await page.keyboard.press(REDO)
        await page.keyboard.type('!')
        await waitForSettle(page)
        await waitForAutosave(page)
        const wordSaved = await readMarkdownFromDisk(file)

        // Replacement preserves surrounding bold, link, heading, list item, table cell, and fence.
        await openEditor(page, origin, 'notes/format.md')
        const takenFormat: boolean[] = []
        for (let index = 0; index < formattedBlocks.length; index++) {
          takenFormat.push(await systemReplace(page, 'teh', 'the'))
        }
        await waitForSettle(page)
        await waitForAutosave(page)
        const formatSaved = await readMarkdownFromDisk(path.join(notesDir, 'format.md'))

        // Word typed and autocorrected immediately before repaint, then continued typing.
        await openEditor(page, origin, 'notes/typed.md')
        await placeCaret(page, P, 14)
        await page.keyboard.type(' teh')
        const takenTyped = await systemReplace(page, 'teh', 'the')
        await page.keyboard.type(' parcel')
        await waitForSettle(page)
        await waitForAutosave(page)
        const typedSaved = await readMarkdownFromDisk(path.join(notesDir, 'typed.md'))

        // Caret-only replacement is left to the browser and its mutation saved.
        await openEditor(page, origin, 'notes/caret.md')
        await page.locator(P).click()
        const takenCaret = await systemReplace(page, 'teh', 'the', true)
        await waitForSettle(page)
        await waitForAutosave(page)
        const caretSaved = await readMarkdownFromDisk(path.join(notesDir, 'caret.md'))

        // IME composition: repaint waits for compositionend, then renders and saves.
        await openEditor(page, origin, 'notes/ime.md')
        await placeCaret(page, P, 6)
        const duringCompositionStrong = await page.evaluate(() => {
          const root = document.querySelector<HTMLElement>('.sky-wysiwyg[contenteditable]')!
          root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
          const selection = document.getSelection()!
          const range = selection.getRangeAt(0)
          const textNode = document.createTextNode('**ime**')
          range.insertNode(textNode)
          range.setStartAfter(textNode)
          range.collapse(true)
          selection.removeAllRanges()
          selection.addRange(range)
          root.dispatchEvent(
            new InputEvent('input', { inputType: 'insertCompositionText', data: '**ime**', bubbles: true }),
          )
          return root.querySelectorAll('strong').length
        })
        await page.evaluate(() => {
          const root = document.querySelector<HTMLElement>('.sky-wysiwyg[contenteditable]')!
          root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '**ime**' }))
        })
        await waitForSettle(page)
        const afterCompositionStrong = await page.evaluate(
          () => document.querySelector('p.end-block strong')?.textContent ?? null,
        )
        await waitForAutosave(page)
        const imeSaved = await readMarkdownFromDisk(path.join(notesDir, 'ime.md'))

        assert({
          given: 'system insertReplacementText events in every mode and an IME composition cycle',
          should:
            'swap selected words with undo/redo, preserve surrounding blocks/formatting, leave caret-only edits to the browser, and commit IME text on compositionend',
          actual: {
            word: [takenWord, replaced, undone, wordSaved],
            format: [takenFormat, formatSaved],
            typed: [takenTyped, typedSaved],
            unread: [takenUnread, unreadText],
            caret: [takenCaret, caretSaved],
            ime: [duringCompositionStrong, afterCompositionStrong, imeSaved],
            errors,
          },
          expected: {
            word: [
              true,
              ['Please recieve the parcel today', 18],
              'Please recieve teh parcel today',
              'Please recieve the! parcel today\n',
            ],
            format: [formattedBlocks.map(() => true), `${formattedBlocks.join('\n\n').replaceAll('teh', 'the')}\n`],
            typed: [true, 'Please recieve the parcel\n'],
            unread: [true, 'Please recieve teh parcel today'],
            caret: [false, 'Please recieve the parcel today\n'],
            ime: [0, 'ime', 'Hello **ime**\n'],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'CLP-1 CLP-2 CLP-6..8 CLP-10..15 CLP-17 CLP-19 clipboard copy, cut, plain/URL/block/fence/list paste, HTML conversion, and Cmd+Shift+V',
    timeout: 40000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-editing-clp-',
        initialMarkdown: 'one **two**\n\n- item\n\nlast\n\ntarget\n',
        files: {
          'notes/plain.md': 'ab\n',
          'notes/fence.md': '```\ncode\n```\n\n- one\n- two\n',
          'notes/html.md': '',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // CLP-1, CLP-2, CLP-14, CLP-6: cross-block copy flavors, paste rebuilding structure, and cut.
        await openEditor(page, origin)
        await placeCaret(page, `${P}:nth-child(1)`, 4)
        for (let i = 0; i < 16; i++) await page.keyboard.press('Shift+ArrowRight')
        const copied = await dispatchClipboard(page, 'copy')
        await placeCaret(page, `${ROOT} > p.end-block:last-child`, 6)
        await dispatchClipboard(page, 'paste', copied)
        await waitForSettle(page)
        const pastedStructure = await page.evaluate(tags)
        await placeCaret(page, `${P}:nth-child(1)`, 0)
        for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight')
        const cutData = await dispatchClipboard(page, 'cut')
        await waitForSettle(page)
        await waitForAutosave(page)
        const copyCutSaved = await readMarkdownFromDisk(file)

        // CLP-7, CLP-8, CLP-17, CLP-19: inline paste, URL autolink after settle, multi-block paste & single-step undo.
        await openEditor(page, origin, 'notes/plain.md')
        await placeCaret(page, P, 1)
        await dispatchClipboard(page, 'paste', { 'text/plain': 'X' })
        const inlinePaste = await page.evaluate(firstParagraphText)
        await dispatchClipboard(page, 'paste', { 'text/plain': ' https://example.com ' })
        await waitForSettle(page)
        const linkedUrls = await page.evaluate(() => document.querySelectorAll('p.end-block a').length)
        await placeCaret(page, P, 2)
        await dispatchClipboard(page, 'paste', { 'text/plain': 'first\n\n# Head\n\n- one\n- two' })
        await waitForSettle(page)
        const pastedBlocks = await page.evaluate(tags)
        await page.keyboard.press(UNDO)
        await waitForSettle(page)
        const undoneBlocks = await page.evaluate(tags)
        await waitForAutosave(page)
        const plainSaved = await readMarkdownFromDisk(path.join(notesDir, 'plain.md'))

        // CLP-10, CLP-11: pasting into a fence stays literal; into a list splices items.
        await openEditor(page, origin, 'notes/fence.md')
        await placeCaret(page, `${ROOT} pre.fence`, 4)
        await dispatchClipboard(page, 'paste', { 'text/plain': '\n# not a heading' })
        await placeCaret(page, `${ROOT} li:first-child p.end-block`, 3)
        await dispatchClipboard(page, 'paste', { 'text/plain': '- x\n- y' })
        await waitForSettle(page)
        const fenceTags = await page.evaluate(tags)
        await waitForAutosave(page)
        const fenceSaved = await readMarkdownFromDisk(path.join(notesDir, 'fence.md'))

        // CLP-12, CLP-13, CLP-15: rich HTML converts, markdown-looking HTML stays text, Cmd+Shift+V forces plain.
        await openEditor(page, origin, 'notes/html.md')
        await placeCaret(page, P, 0)
        await dispatchClipboard(page, 'paste', {
          'text/html':
            '<meta charset="utf-8"><h2>Title</h2><p>a <b>bold</b> and <span style="font-style:italic">it</span> <a href="https://x.y">link</a></p><ul><li>one<ul><li>sub</li></ul></li><li><input type="checkbox" checked> done</li></ul><table><tr><th>h1</th><th align="right">h2</th></tr><tr><td>c1</td><td>c2</td></tr></table><pre><code class="language-js">let a = 1</code></pre>',
          'text/plain': 'Title\na bold and it link\none\nsub\ndone\nh1 h2\nc1 c2\nlet a = 1',
        })
        await waitForSettle(page)
        await waitForAutosave(page)
        const convertedHtml = await readMarkdownFromDisk(path.join(notesDir, 'html.md'))
        await dispatchClipboard(page, 'paste', {
          'text/html': '<p># Not html</p><p>- item</p>',
          'text/plain': '# Not html\n- item',
        })
        await waitForSettle(page)
        // Dispatch the Cmd+Shift+V keydown directly so Chromium's own paste-as-plain-text on Linux does not consume it.
        await page.evaluate(() => {
          const anchor = document.getSelection()?.anchorNode
          const target =
            (anchor instanceof Element ? anchor : anchor?.parentElement) ?? document.querySelector('.sky-wysiwyg')!
          target.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'V',
              code: 'KeyV',
              shiftKey: true,
              metaKey: true,
              bubbles: true,
              cancelable: true,
            }),
          )
        })
        await dispatchClipboard(page, 'paste', { 'text/html': '<p><b>rich</b></p>', 'text/plain': 'plain' })
        await waitForSettle(page)
        await waitForAutosave(page)
        const htmlSaved = await readMarkdownFromDisk(path.join(notesDir, 'html.md'))

        assert({
          given:
            'cross-block copy/cut/paste, inline/URL/block/fence/list pastes, rich HTML conversion, and Cmd+Shift+V plain paste',
          should:
            'roundtrip markdown/HTML/sky flavors, autolink URLs, undo block paste in one step, keep fence text literal, splice list items, and convert external HTML',
          actual: {
            copyCut: [
              copied['text/plain'],
              copied['text/html'],
              copied['application/x-sky-markdown'] === copied['text/plain'],
              pastedStructure,
              cutData['text/plain'],
              copyCutSaved,
            ],
            plain: [inlinePaste, linkedUrls, pastedBlocks, undoneBlocks, plainSaved],
            fenceList: [fenceTags, fenceSaved],
            html: [convertedHtml, htmlSaved],
            errors,
          },
          expected: {
            copyCut: [
              '**two**\n\n- item\n\nlas\n',
              '<p><strong>two</strong></p>\n<ul><li>item</li></ul>\n<p>las</p>',
              true,
              ['P', 'UL', 'P', 'P', 'UL', 'P'],
              'one',
              ' **two**\n\n- item\n\nlast\n\ntarget**two**\n\n- item\n\nlas\n',
            ],
            plain: ['aXb', 1, ['P', 'H1', 'UL'], ['P'], 'aX https://example.com b\n'],
            fenceList: [['PRE', 'UL'], '```\ncode\n# not a heading\n```\n\n- one\n- x\n- y\n- two\n'],
            html: [
              '## Title\n\na **bold** and *it* [link](https://x.y)\n\n- one\n  - sub\n- [x] done\n\n| h1 | h2 |\n| --- | --: |\n| c1 | c2 |\n\n```js\nlet a = 1\n```\n',
              '## Title\n\na **bold** and *it* [link](https://x.y)\n\n- one\n  - sub\n- [x] done\n\n| h1 | h2 |\n| --- | --: |\n| c1 | c2 |\n\n```js\nlet a = 1# Not html\n- itemplain\n```\n',
            ],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'UND-1..4 UND-7 UND-8 TYP-17 MODE-5 undo/redo coalescing, conversion undo, unified fence stack, and external disk reload',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-editing-undo-',
        initialMarkdown: 'Hello\n',
        files: {
          'notes/convert.md': 'one two\n',
          'notes/fence.md': '```js\ncode\n```\n\ntext\n',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // UND-1, UND-2, UND-8: typing run + delete run undo/redo with caret restoration; new edit drops redo.
        await openEditor(page, origin)
        await placeCaret(page, P, 5)
        await page.keyboard.type(' there')
        await page.keyboard.press('Backspace')
        await page.keyboard.press('Backspace')
        await waitForSettle(page)
        await page.keyboard.press(UNDO)
        const afterFirstUndo = [await page.evaluate(rootText), (await caretOffset(page)).offset]
        await page.keyboard.press(UNDO)
        const afterSecondUndo = [await page.evaluate(rootText), (await caretOffset(page)).offset]
        await page.keyboard.press(REDO)
        const afterRedo = await page.evaluate(rootText)
        await page.keyboard.type('!')
        await page.keyboard.press(REDO)
        await waitForSettle(page)
        await waitForAutosave(page)
        const typingSaved = await readMarkdownFromDisk(file)

        // UND-3, TYP-17: Enter undo and committed heading/bullet conversion undo restore marker text and caret.
        await openEditor(page, origin, 'notes/convert.md')
        await placeCaret(page, P, 3)
        await page.keyboard.press('Enter')
        await page.keyboard.press(UNDO)
        const afterEnterUndo = [await page.evaluate(blockCount), (await caretOffset(page)).offset]
        await placeCaret(page, P, 0)
        await page.keyboard.type('## ')
        await waitForSettle(page)
        await page.keyboard.type('X')
        await waitForSettle(page)
        const committedH2 = await page.evaluate(() => document.querySelector('.sky-wysiwyg > h2') !== null)
        await page.keyboard.press(UNDO)
        const afterCommitUndo = [await page.evaluate(firstParagraphText), (await caretOffset(page)).offset]
        await page.keyboard.press(UNDO)
        const afterMarkerUndo = await page.evaluate(firstParagraphText)
        await placeCaret(page, P, 0)
        await page.keyboard.type('- ')
        await waitForSettle(page)
        const listed = await page.evaluate(() => document.querySelector('.sky-wysiwyg > ul') !== null)
        await page.keyboard.press(UNDO)
        await waitForSettle(page)
        await waitForAutosave(page)
        const convertSaved = await readMarkdownFromDisk(path.join(notesDir, 'convert.md'))

        // UND-4, UND-7, MODE-5: fence + paragraph share one undo stack; external disk rewrite reloads cleanly,
        // undoes back to pre-reload state in one step, and stays editable after redo.
        const fenceFile = path.join(notesDir, 'fence.md')
        await openEditor(page, origin, 'notes/fence.md')
        await placeCaret(page, `${ROOT} pre.fence`, 4)
        await page.keyboard.type(' more')
        await placeCaret(page, P, 4)
        await page.keyboard.type(' too')
        await waitForSettle(page)
        await page.keyboard.press(UNDO)
        await page.keyboard.press(UNDO)
        const bothUndone = [...(await leafTexts(page, 'pre.fence')), ...(await leafTexts(page, 'p.end-block'))]
        await page.keyboard.press(REDO)
        await page.keyboard.press(REDO)
        await waitForAutosave(page)
        const savedBeforeReload = await readMarkdownFromDisk(fenceFile)
        await writeMarkdownToDisk(fenceFile, 'replaced\n')
        await page.waitForFunction(() => document.querySelector('p.end-block')?.textContent === 'replaced', null, {
          timeout: 8000,
        })
        await page.keyboard.press(UNDO)
        await waitForSettle(page)
        const afterReloadUndo = await leafTexts(page, '.sky-wysiwyg > *')
        await page.keyboard.press(REDO)
        await waitForSettle(page)
        await placeCaret(page, P, 8)
        await page.keyboard.type('!')
        await waitForSettle(page)
        await waitForAutosave(page)
        const afterReloadEdit = await readMarkdownFromDisk(fenceFile)

        assert({
          given: 'typing/delete runs, Enter and block conversions, fence+paragraph edits, and an external disk rewrite',
          should:
            'coalesce runs, restore text and caret on undo, share one undo stack across blocks and disk reloads, and keep editing reloaded files',
          actual: {
            typing: [afterFirstUndo, afterSecondUndo, afterRedo, typingSaved],
            convert: [afterEnterUndo, committedH2, afterCommitUndo, afterMarkerUndo, listed, convertSaved],
            fenceReload: [bothUndone, savedBeforeReload, afterReloadUndo, afterReloadEdit],
            errors,
          },
          expected: {
            typing: [['Hello there', 11], ['Hello', 5], 'Hello there', 'Hello there!\n'],
            convert: [[1, 3], true, ['## Xone two', 4], 'one two', true, '- one two\n'],
            fenceReload: [
              ['code', 'text'],
              '```js\ncode more\n```\n\ntext too\n',
              ['code more', 'text too'],
              'replaced!\n',
            ],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'MODE-4 a very large document edits with one block as the editing host and a slower repaint',
    timeout: 60000,
  },
  async (t) => {
    const big = Array.from({ length: 1700 }, (_, i) => `Paragraph ${i} with **bold** text.`).join('\n\n') + '\n'
    await runWysiwygE2e(t, { tempPrefix: 'wysiwyg-mode-4-', initialMarkdown: big }, async ({ page, origin, file }) => {
      await openEditor(page, origin)
      const busy = await page.evaluate(() => document.querySelector('.sky-wysiwyg')?.getAttribute('contenteditable'))
      await placeCaret(page, `${P}:nth-child(3)`, 11)
      await page.waitForFunction(
        () =>
          document.activeElement?.tagName === 'P' &&
          document.activeElement?.getAttribute('contenteditable') === 'true' &&
          document.querySelectorAll('.end-block[contenteditable="true"]').length === 1,
      )
      const host = await page.evaluate(() => [
        document.activeElement?.tagName,
        document.activeElement?.getAttribute('contenteditable'),
        document.querySelectorAll('.end-block[contenteditable="true"]').length,
      ])
      await page.keyboard.type(' edited')
      await page.keyboard.press('Enter')
      await page.keyboard.type('new block')
      await waitForSettle(page)
      await page.keyboard.press('ArrowDown')
      await page.waitForFunction(
        () =>
          document.querySelectorAll('.end-block[contenteditable="true"]').length === 1 &&
          (document.activeElement as HTMLElement | null)?.textContent?.startsWith('Paragraph 3'),
      )
      const moved = await page.evaluate(() => [
        document.querySelectorAll('.end-block[contenteditable="true"]').length,
        (document.activeElement as HTMLElement | null)?.dataset.type,
      ])
      await waitForAutosave(page)
      const disk = await readMarkdownFromDisk(file)
      assert({
        given: '1700 paragraphs, a caret placed in the third, typing, Enter, typing, then Down',
        should:
          'make the root non-editable with exactly the focused block editable, keep editing working, and hand the host to the next block',
        actual: [busy, host, moved, disk.split('\n').slice(4, 9)],
        expected: [
          'false',
          ['P', 'true', 1],
          [1, 'paragraph'],
          ['Paragraph 2 edited', '', 'new block with **bold** text.', '', 'Paragraph 3 with **bold** text.'],
        ],
      })
    })
  },
)
