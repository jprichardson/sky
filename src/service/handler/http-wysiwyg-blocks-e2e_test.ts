// Real browser block-level WYSIWYG E2E journeys: live block conversions, lists/tasks/quotes/Tab,
// tables, fenced code blocks with highlight.js chrome, images, and pasted file attachments.

import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import {
  caretOffset,
  dispatchFilePaste,
  leafTexts,
  openDocumentMenu,
  openEditor,
  placeCaret,
  PNG_1X1_BASE64,
  readMarkdownFromDisk,
  ROOT,
  runWysiwygE2e,
  waitForAutosave,
  waitForSettle,
  writeSiblingPng,
} from './httpWysiwygE2eTestHelpers.ts'

const P = `${ROOT} p.end-block`
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const TABLE = '| a | b |\n|---|---|\n| 1 | 2 |\n'
const DAY = new PlainDate('2026-03-05')
const DAY_DOC = path.posix.join('time', dayDir(DAY), 'standup.md')

const tags = () => [...document.querySelectorAll('.sky-wysiwyg > *')].map((el) => el.tagName)
const cellText = () =>
  (
    (document.getSelection()?.anchorNode instanceof Element
      ? document.getSelection()?.anchorNode
      : document.getSelection()?.anchorNode?.parentElement) as Element | null | undefined
  )?.closest('[data-type="table_cell"]')?.textContent ?? null

const inFence = () => {
  const anchor = document.getSelection()?.anchorNode
  const element = anchor instanceof Element ? anchor : anchor?.parentElement
  return element?.closest('pre.fence') !== null && element !== undefined
}

test(
  {
    name: 'TYP-9..18 ENT-4 ENT-21 live block conversions, heading preview-to-commit, blur commits, Enter block creation, and definition exit',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-blocks-conv-',
        initialMarkdown: 'first\n\nalpha\n\n- one\n\nnext\n\nquoted\n\n- item\n',
        files: {
          'notes/preview-commit.md': 'text\n\none\n\ntwo\n\nthree\n',
          'notes/enter-blocks.md': '[ref]: https://example.com\n',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // TYP-9, TYP-10, TYP-11, TYP-13: immediate list/join/nested-ol/quote/task conversions and mid-paragraph split.
        await openEditor(page, origin)
        await placeCaret(page, `${ROOT} > p.end-block:nth-child(1)`, 0)
        await page.keyboard.type('- ')
        await waitForSettle(page)
        const afterBullet = await page.evaluate(() => [
          document.querySelector('.sky-wysiwyg > ul[data-bullet="-"] > li > p.end-block')?.textContent ?? null,
          document.querySelectorAll('.sky-wysiwyg > p').length,
        ])
        const bulletCaret = await caretOffset(page)
        await page.keyboard.type('x')
        await waitForSettle(page)

        await placeCaret(page, `${ROOT} > p.end-block:nth-child(4)`, 0)
        await page.keyboard.type('- ')
        await waitForSettle(page)
        const joinedItems = await page.evaluate(
          () => document.querySelectorAll('.sky-wysiwyg > ul:nth-child(3) > li').length,
        )
        await placeCaret(page, `${ROOT} > ul:nth-child(3) > li:last-child p.end-block`, 4)
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('3) three')
        await waitForSettle(page)

        await placeCaret(page, `${ROOT} > p.end-block:nth-child(4)`, 0)
        await page.keyboard.type('> ')
        await waitForSettle(page)
        const quote = await page.evaluate(
          () => document.querySelector('.sky-wysiwyg > blockquote > p.end-block')?.textContent ?? null,
        )
        await placeCaret(page, `${ROOT} > ul:nth-child(5) li p.end-block`, 0)
        await page.keyboard.type('[x] ')
        await waitForSettle(page)
        const task = await page.evaluate(() => [
          document.querySelector('li.task.done input[type="checkbox"]') !== null,
          document.querySelector('li.task p.end-block')?.textContent,
        ])

        await placeCaret(page, `${ROOT} > p.end-block:nth-child(2)`, 5)
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('- beta')
        await waitForSettle(page)
        const splitCaret = await caretOffset(page)
        const convTags = await page.evaluate(tags)
        await waitForAutosave(page)
        const convSaved = await readMarkdownFromDisk(file)

        // TYP-14, TYP-15, TYP-16, TYP-18: "## " heading preview -> commit on typing, blur commits (setext, fence, #nope).
        await openEditor(page, origin, 'notes/preview-commit.md')
        const block = (n: number) => `${ROOT} > .end-block:nth-child(${n})`
        await placeCaret(page, block(1), 0)
        await page.keyboard.type('## ')
        await waitForSettle(page)
        const headingPreview = await page.evaluate(() => {
          const p = document.querySelector('p.end-block')
          return [p?.getAttribute('data-looks-like'), p?.querySelector('.block-syntax')?.textContent, p?.textContent]
        })
        await page.keyboard.type('T')
        await waitForSettle(page)
        const headingCommitted = await page.evaluate(
          () => document.querySelector('.sky-wysiwyg > h2.end-block')?.textContent ?? null,
        )
        const headingCaret = await caretOffset(page)

        await placeCaret(page, block(2), 3)
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('===')
        await placeCaret(page, block(3), 0)
        await waitForSettle(page)
        await page.keyboard.type('```js')
        await page.keyboard.press('Shift+Enter')
        await placeCaret(page, block(4), 0)
        await waitForSettle(page)
        await page.keyboard.type('#nope ')
        await placeCaret(page, block(1), 0)
        await waitForSettle(page)
        const blurTags = await page.evaluate(tags)
        await waitForAutosave(page)
        const blurSaved = await readMarkdownFromDisk(path.join(notesDir, 'preview-commit.md'))

        // ENT-21, ENT-4: Enter exits link definition, then creates heading, fence (caret inside), rule, and table.
        await openEditor(page, origin, 'notes/enter-blocks.md')
        await placeCaret(page, `${ROOT} pre.definition`, 26)
        await page.keyboard.press('Enter')
        await page.keyboard.type('## Title')
        await page.keyboard.press('Enter')
        await page.keyboard.type('```js')
        await page.keyboard.press('Enter')
        const caretInFence = await page.evaluate(inFence)
        await page.keyboard.type('let a = 1')
        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await page.keyboard.type('---')
        await page.keyboard.press('Enter')
        await page.keyboard.type('| a | b |')
        await page.keyboard.press('Enter')
        await page.keyboard.type('cell')
        await waitForSettle(page)
        const enterBlockTags = await page.evaluate(tags)
        await waitForAutosave(page)
        const enterBlocksSaved = await readMarkdownFromDisk(path.join(notesDir, 'enter-blocks.md'))

        assert({
          given:
            'live list/quote/task/heading/fence/rule/table/definition conversions via typing, blur commits, and Enter',
          should:
            'convert and commit each block at the right moment, keep caret placement exact, leave invalid tags as paragraphs, and persist to disk',
          actual: {
            immediate: [
              afterBullet,
              bulletCaret.offset,
              joinedItems,
              quote,
              task,
              splitCaret.offset,
              convTags,
              convSaved,
            ],
            previewCommit: [headingPreview, headingCommitted, headingCaret.offset, blurTags, blurSaved],
            enterBlocks: [caretInFence, enterBlockTags, enterBlocksSaved],
            errors,
          },
          expected: {
            immediate: [
              ['first', 3],
              0,
              2,
              'quoted',
              [true, 'item'],
              4,
              ['UL', 'P', 'UL', 'UL', 'BLOCKQUOTE', 'UL'],
              '- xfirst\n\nalpha\n- beta\n\n- one\n\n- next\n  3) three\n\n> quoted\n\n- [x] item\n',
            ],
            previewCommit: [
              ['h2', '## ', '## text'],
              'Ttext',
              1,
              ['H2', 'H1', 'PRE', 'P'],
              '## Ttext\n\none\n===\n\n```js\ntwo\n```\n\n#nope three\n',
            ],
            enterBlocks: [
              true,
              ['PRE', 'H2', 'PRE', 'DIV', 'FIGURE', 'P'],
              '[ref]: https://example.com\n\n## Title\n\n```js\nlet a = 1\n```\n\n---\n\n| a    | b   |\n| ---- | --- |\n| cell |     |\n\n\n',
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
    name: 'LST-3 ENT-7 ENT-8 ENT-11 ENT-14..16 TAB-1..4 TAB-8 TAB-9 FMT-13 ENT-5 NAV-13 RT-11 checkboxes, list/quote Enter, Tab/Shift+Tab indentation, block moves, frontmatter creation, and indent guard',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-blocks-lists-',
        initialMarkdown: '- [ ] task\n- [x] two\n\n> quote\n\n# Head\n\n- item\n',
        files: {
          'notes/tab.md': 'text\n\n> quoted\n\n- a\n- b\n- c\n',
          'notes/multi.md': '- a\n- b\n- c\n\nlast\n',
        },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // LST-3, ENT-11, ENT-14..16, ENT-7, ENT-8: checkbox click, task/list Enter + exit, quote Enter/lift,
        // Shift+Enter at heading end, and Cmd+Enter inside list item.
        await openEditor(page, origin)
        await page.click('li.task input[type="checkbox"]')
        await waitForSettle(page)
        const taskClass = await page.evaluate(() => document.querySelector('li.task')?.className)
        await placeCaret(page, `${ROOT} > ul:nth-child(1) li:nth-child(2) p.end-block`, 3)
        await page.keyboard.press('Enter')
        await page.keyboard.type('three')
        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await page.keyboard.type('out')
        await placeCaret(page, `${ROOT} blockquote p.end-block`, 5)
        await page.keyboard.press('Enter')
        await page.keyboard.type('more')
        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await page.keyboard.type('lifted')
        await placeCaret(page, `${ROOT} h1.end-block`, 4)
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('after head')
        await placeCaret(page, `${ROOT} > ul:last-child li p.end-block`, 4)
        await page.keyboard.press(`${mod}+Enter`)
        await page.keyboard.type('inside')
        await waitForSettle(page)
        await waitForAutosave(page)
        const listsQuotesSaved = await readMarkdownFromDisk(file)

        // TAB-8, TAB-9, TAB-1..3, NAV-13: Tab keeps focus in prose, Shift+Tab lifts quote, list indent/outdent/unwrap,
        // and clicking below the last block adds a paragraph.
        await openEditor(page, origin, 'notes/tab.md')
        await placeCaret(page, `${ROOT} > p.end-block:nth-child(1)`, 0)
        await page.keyboard.press('Tab')
        const tabKeptFocus = await page.evaluate(() => document.activeElement?.classList.contains('sky-wysiwyg'))
        await page.keyboard.press('Shift+Tab')
        await placeCaret(page, `${ROOT} blockquote p.end-block`, 0)
        await page.keyboard.press('Shift+Tab')
        await waitForSettle(page)
        await placeCaret(page, `${ROOT} > ul > li:nth-child(1) p.end-block`, 1)
        await page.keyboard.press('Tab')
        await waitForSettle(page)
        const firstTabUnnested = await page.evaluate(() => document.querySelectorAll('.sky-wysiwyg > ul > li').length)
        await placeCaret(page, `${ROOT} > ul > li:nth-child(2) p.end-block`, 1)
        await page.keyboard.press('Tab')
        await waitForSettle(page)
        await placeCaret(page, `${ROOT} > ul > li:nth-child(2) p.end-block`, 1)
        await page.keyboard.press('Tab')
        await waitForSettle(page)
        await waitForAutosave(page)
        const tabNested = await readMarkdownFromDisk(path.join(notesDir, 'tab.md'))
        await placeCaret(page, `${ROOT} li li p.end-block`, 1)
        await page.keyboard.press('Shift+Tab')
        await waitForSettle(page)
        await page.keyboard.press('Shift+Tab')
        await waitForSettle(page)
        const editorBox = await page.evaluate(() => document.querySelector('.sky-wysiwyg')!.getBoundingClientRect())
        await page.mouse.click(editorBox.x + 40, editorBox.y + editorBox.height - 4)
        await page.keyboard.type('below')
        await waitForSettle(page)
        await waitForAutosave(page)
        const tabFinalSaved = await readMarkdownFromDisk(path.join(notesDir, 'tab.md'))

        // TAB-4, FMT-13, ENT-5, RT-11 (TYP-30): multi-item Tab indent, Alt+Shift+Up block move,
        // "---" frontmatter creation, and 4-space indent guard surviving API reload.
        await openEditor(page, origin, 'notes/multi.md')
        await placeCaret(page, `${ROOT} li:nth-child(2) p.end-block`, 0)
        await page.keyboard.press('Shift+ArrowDown')
        await page.keyboard.press('Tab')
        await waitForSettle(page)
        await placeCaret(page, `${ROOT} > p.end-block`, 0)
        await page.keyboard.press('Alt+Shift+ArrowUp')
        await waitForSettle(page)
        await page.keyboard.press('Alt+Shift+ArrowUp')
        await waitForSettle(page)
        await page.keyboard.type('---')
        await page.keyboard.press('Enter')
        await page.click('.sky-props-faces button[data-face="yaml"]')
        await page.locator('.sky-props-yaml-input textarea').fill('title: x')
        await page.click('.sky-props-faces button[data-face="properties"]')
        await placeCaret(page, `${ROOT} > p.end-block`, 0)
        await page.keyboard.type('    ')
        await waitForSettle(page)
        const stayedParagraph = await page.evaluate(() => document.querySelector('.sky-wysiwyg > .end-block')?.tagName)
        await waitForAutosave(page)
        const multiSaved = await readMarkdownFromDisk(path.join(notesDir, 'multi.md'))
        const reopened = await page.evaluate(async () => {
          const response = await fetch(location.pathname.replace('/explorer/', '/docs/_api/content/'))
          return ((await response.json()) as { content: string }).content
        })

        assert({
          given:
            'task checkbox clicks, list/quote Enter rules, single/multi-item Tab/Shift+Tab, block moves, frontmatter creation, and 4-space leading indent',
          should:
            'toggle checkboxes, split/exit containers, indent/outdent keeping focus, click below document, move blocks, create frontmatter, and guard indented paragraphs',
          actual: {
            listsQuotes: [taskClass, listsQuotesSaved],
            tab: [tabKeptFocus, firstTabUnnested, tabNested, tabFinalSaved],
            multi: [stayedParagraph, multiSaved, reopened === multiSaved],
            errors,
          },
          expected: {
            listsQuotes: [
              'task done',
              '- [x] task\n- [x] two\n- [ ] three\n\nout\n\n> quote\n>\n> more\n\nlifted\n\n# Head\n\nafter head\n\n- item\n\n  inside\n',
            ],
            tab: [true, 3, 'text\n\nquoted\n\n- a\n  - b\n  - c\n', 'text\n\nquoted\n\n- a\n\nb\n\n- c\n\nbelow\n'],
            multi: ['P', '---\ntitle: x\n---\n\n\u200b    last\n\n- a\n  - b\n  - c\n', true],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'NAV-3 NAV-7 ENT-7 ENT-8 ENT-17 TAB-5 DEL-6 DEL-20 TBL-1..3 tables — keyboard navigation, cell/row shortcuts, toolbar actions, and re-padding',
    timeout: 40000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-blocks-table-',
        initialMarkdown: `text\n\n${TABLE}\nafter\n`,
        files: { 'notes/tools.md': TABLE },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // NAV-7, NAV-3: ArrowDown enters header -> body; ArrowRight crosses to next cell.
        await openEditor(page, origin)
        await placeCaret(page, P, 0)
        await page.keyboard.press('ArrowDown')
        const navHeader = await page.evaluate(cellText)
        await page.keyboard.press('ArrowDown')
        const navBody = await page.evaluate(cellText)
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('ArrowRight')
        const navNextCell = await page.evaluate(cellText)

        // ENT-17, TAB-5, ENT-8, DEL-20, ENT-7, TBL-1: table editing & row shortcuts.
        await placeCaret(page, `${ROOT} [data-type="table_cell"]`, 1)
        await page.keyboard.press('Enter')
        const belowSelected = [
          await page.evaluate(cellText),
          await page.evaluate(() => document.getSelection()?.toString()),
        ]
        await page.keyboard.press('Tab')
        const nextCell = [await page.evaluate(cellText), await page.evaluate(() => document.getSelection()?.toString())]
        await page.keyboard.press('Tab')
        const rowsAfterAppend = await page.evaluate(() => document.querySelectorAll('.sky-wysiwyg tr').length)
        await page.keyboard.type('new')
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('line')
        await page.keyboard.press(`${mod}+Enter`)
        const rowsAfterCmdEnter = await page.evaluate(() => document.querySelectorAll('.sky-wysiwyg tr').length)
        await page.keyboard.press(`${mod}+Shift+Backspace`)
        const rowsAfterDelete = await page.evaluate(() => document.querySelectorAll('.sky-wysiwyg tr').length)
        await page.keyboard.press('Enter')
        await waitForSettle(page)
        const leftTable = await caretOffset(page)
        await waitForAutosave(page)
        const keysSaved = await readMarkdownFromDisk(file)

        // DEL-6, TBL-2, TBL-3: Backspace at cell start, .table-tools buttons, and re-padding.
        await openEditor(page, origin, 'notes/tools.md')
        const cells = `${ROOT} [data-type="table_cell"]`
        await placeCaret(page, `${cells}:nth-of-type(1)`, 0)
        await page.waitForSelector('.table-tools')
        const toolsVisible = await page.evaluate(() => document.querySelector('.table-tools') !== null)
        await page.evaluate(() => {
          const cell = document.querySelectorAll('[data-type="table_cell"]')[3] as HTMLElement
          const text = cell.firstChild!.firstChild ?? cell
          const range = document.createRange()
          range.setStart(text, 0)
          range.collapse(true)
          document.getSelection()!.removeAllRanges()
          document.getSelection()!.addRange(range)
        })
        await page.keyboard.press('Backspace')
        const backCell = await page.evaluate(cellText)
        await page.keyboard.type('x')
        await page.click('[data-table-action="col-right"]')
        await waitForSettle(page)
        await page.click('[data-table-action="align-right"]')
        await waitForSettle(page)
        const caretAfterTools = await page.evaluate(cellText)
        await waitForAutosave(page)
        const toolsSaved = await readMarkdownFromDisk(path.join(notesDir, 'tools.md'))

        assert({
          given: 'arrow entry, Enter/Tab/Shift+Enter/Cmd+Enter/Backspace in a table, plus toolbar column and alignment',
          should:
            'navigate cells, select on Enter/Tab, add/remove rows, leave the table, show table tools, and save re-padded tables',
          actual: {
            nav: [navHeader, navBody, navNextCell],
            keys: [
              belowSelected,
              nextCell,
              rowsAfterAppend,
              rowsAfterCmdEnter,
              rowsAfterDelete,
              leftTable.offset,
              keysSaved,
            ],
            tools: [toolsVisible, backCell, caretAfterTools, toolsSaved],
            errors,
          },
          expected: {
            nav: ['a', '1', '2'],
            keys: [
              ['1', '1'],
              ['2', '2'],
              3,
              4,
              3,
              0,
              'text\n\n| a           | b   |\n| ----------- | --- |\n| 1           | 2   |\n| new<br>line |     |\n\nafter\n',
            ],
            tools: [true, '1', '1x', '|   a |     | b   |\n| --: | --- | --- |\n|  1x |     | 2   |\n'],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'FEN-1 FEN-2 TAB-7 ENT-7 fenced code blocks — syntax highlighting in read & edit views, language box, auto-indent, and outdent',
    timeout: 40000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-blocks-fence-',
        initialMarkdown: "```JavaScript\nconsole.log('hello')\n```\n\nafter\n",
        files: { 'notes/indent.md': '```\nif x:\n    y\n```\n' },
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)

        // FEN-1 read mode: highlight survives text-size re-render.
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector('.sky-doc-body pre code .hljs-string')
        await openDocumentMenu(page)
        await page.getByRole('menuitem', { name: 'Larger' }).click()
        await page.getByRole('menuitem', { name: 'Default size' }).click()
        await page.keyboard.press('Escape')
        await waitForSettle(page)
        const readHighlight = await page.evaluate(() => [
          [...document.querySelectorAll('.sky-doc-body pre code .hljs-string')].map((span) => span.textContent),
          document.querySelector('.sky-doc-body pre code')?.textContent ?? null,
        ])

        // FEN-1, ENT-7 edit mode: live highlight, caret offset after comment, Shift+Enter stays in fence, text drops color.
        await page.getByRole('button', { name: 'Edit', exact: true }).click()
        await page.waitForSelector(ROOT)
        const editStrings = await page.evaluate(() =>
          [...document.querySelectorAll('pre.fence .hljs-string')].map((span) => span.textContent),
        )
        await placeCaret(page, `${ROOT} pre.fence`, 20)
        await page.keyboard.type(' // hi')
        await waitForSettle(page)
        const editComment = await page.evaluate(
          () => document.querySelector('pre.fence .hljs-comment')?.textContent ?? null,
        )
        const caretAfterComment = await caretOffset(page)
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('x')
        await waitForSettle(page)
        const stayedInFence = await page.evaluate(inFence)
        await page.click('.sky-wysiwyg .fence-lang > span')
        await page.keyboard.press('End')
        for (let i = 0; i < 'JavaScript'.length; i++) await page.keyboard.press('Backspace')
        await page.keyboard.type('text')
        await page.keyboard.press('Enter')
        await waitForSettle(page)
        const plainTokens = await page.evaluate(() => document.querySelectorAll('pre.fence [class^="hljs-"]').length)
        await waitForAutosave(page)
        const colorSaved = await readMarkdownFromDisk(file)

        // FEN-1, FEN-2, TAB-7: language box commits to code at 0, Enter auto-indents, Shift+Tab outdents.
        await openEditor(page, origin, 'notes/indent.md')
        await page.click('.sky-wysiwyg .fence-lang > span')
        await page.keyboard.type('python')
        await page.keyboard.press('Enter')
        const caretInCode = await caretOffset(page)
        await placeCaret(page, `${ROOT} pre.fence`, 11)
        await page.keyboard.press('Enter')
        await page.keyboard.type('z')
        const [indented] = await leafTexts(page, 'pre.fence')
        await page.keyboard.press('Shift+Tab')
        await waitForSettle(page)
        await waitForAutosave(page)
        const indentSaved = await readMarkdownFromDisk(path.join(notesDir, 'indent.md'))

        assert({
          given:
            'a highlighted fence in read and edit views, language box edits, Shift+Enter, auto-indent, and Shift+Tab',
          should:
            'keep highlight across read re-renders, highlight live while editing, keep Shift+Enter inside, clear color for text, and indent/outdent cleanly',
          actual: {
            readHighlight,
            editColor: [editStrings, editComment, caretAfterComment.offset, stayedInFence, plainTokens, colorSaved],
            indent: [caretInCode.offset, indented, indentSaved],
            errors,
          },
          expected: {
            readHighlight: [["'hello'"], "console.log('hello')\n"],
            editColor: [["'hello'"], '// hi', 26, true, 0, "```text\nconsole.log('hello') // hi\n\nx\n```\n\nafter\n"],
            indent: [0, 'if x:\n    y\n    z', '```python\nif x:\n    y\nz\n```\n'],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'IMG-1 IMG-2 IMG-4 DEL-19 CLP-16 images resolve and reveal source on click, delete on Backspace, and pasted files attach to library and day documents',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'wysiwyg-blocks-media-',
        initialMarkdown: 'see ![dot](dot.png) here\n\n<img src="dot.png" width="8"> tag\n',
        files: {
          'notes/paste.md': 'Hello\n',
          [DAY_DOC]: '---\ntitle: Standup\n---\n\nHello\n',
        },
      },
      async ({ page, origin, file, userDataDir, errors }) => {
        const notebookRoot = path.dirname(path.dirname(file))

        // IMG-1, IMG-2, IMG-4, DEL-19: sibling PNG resolves through file API, click reveals source, Backspace deletes island.
        await writeSiblingPng(file, 'dot.png')
        await openEditor(page, origin)
        await page.waitForFunction(() => {
          const imgs = [...document.querySelectorAll<HTMLImageElement>('.sky-wysiwyg img')]
          return imgs.length === 2 && imgs.every((img) => img.complete && img.naturalWidth === 1)
        })
        const loadedImages = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>('.sky-wysiwyg img')].map((img) => [
            img.getAttribute('src'),
            img.naturalWidth,
          ]),
        )
        await page.evaluate(() => {
          const img = document.querySelector('.sky-wysiwyg [data-inline="image"] img')!
          img.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        })
        const revealedImage = await page.evaluate(() => {
          const island = document.querySelector('[data-inline="image"]')!
          return [
            island.classList.contains('expanded'),
            getComputedStyle(island.querySelector('.syntax')!).display !== 'none',
          ]
        })
        await page.keyboard.type('!')
        await waitForSettle(page)
        const editedImage = await page.evaluate(() => document.querySelector('p.end-block')?.textContent)
        await page.evaluate(() => {
          const island = document.querySelector('[data-inline="image"]')!
          const after = island.nextSibling!.firstChild!
          const range = document.createRange()
          range.setStart(after, 0)
          range.collapse(true)
          const selection = document.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
          ;(document.querySelector('.sky-wysiwyg') as HTMLElement).focus()
          selection.removeAllRanges()
          selection.addRange(range)
        })
        await page.keyboard.press('Backspace')
        await waitForSettle(page)
        await waitForAutosave(page)
        const imageSaved = await readMarkdownFromDisk(file)

        // CLP-16 (library doc): pasted PNG stores under media mirror files/notes/ and renders.
        await openEditor(page, origin, 'notes/paste.md')
        await placeCaret(page, 'p', 5)
        await page.keyboard.press('Enter')
        await dispatchFilePaste(page, { name: 'pasted.png', type: 'image/png', base64: PNG_1X1_BASE64 })
        await page.waitForFunction(() => {
          const img = document.querySelector<HTMLImageElement>('.sky-wysiwyg img')
          return img !== null && img.complete && img.naturalWidth === 1
        })
        await waitForAutosave(page)
        const pasteLibSaved = await readMarkdownFromDisk(path.join(notebookRoot, 'notes/paste.md'))
        const pasteLibMirror = await readdir(path.join(userDataDir, 'files', 'notes'))

        // CLP-16 (day doc): pasted PDF stores in day attachments, joins frontmatter, and serves with PDF content-type.
        await openEditor(page, origin, DAY_DOC)
        await placeCaret(page, 'p', 5)
        await page.keyboard.press('Enter')
        const pdf = Buffer.from('%PDF-1.4 stub').toString('base64')
        await dispatchFilePaste(page, { name: 'report.pdf', type: 'application/pdf', base64: pdf })
        await page.waitForSelector('.sky-wysiwyg a[href="report.pdf"]')
        await waitForAutosave(page)
        const servedPdf = await fetch(`${origin}/docs/_api/file/${path.posix.dirname(DAY_DOC)}/report.pdf`)
        const pasteDaySaved = await readMarkdownFromDisk(path.join(notebookRoot, DAY_DOC))
        const pasteDayFiles = await readdir(path.join(userDataDir, 'attachments', dayAttachmentsDir(DAY)))

        assert({
          given: 'sibling markdown and <img> images, plus PNG and PDF files pasted into library and day documents',
          should:
            'resolve images, expand source on click, delete image on Backspace, mirror library attachments, and file day attachments into frontmatter and the file API',
          actual: {
            images: [loadedImages, revealedImage, editedImage, imageSaved],
            pasteLib: [pasteLibSaved, pasteLibMirror],
            pasteDay: [pasteDaySaved, pasteDayFiles, [servedPdf.status, servedPdf.headers.get('content-type')]],
            errors,
          },
          expected: {
            images: [
              [
                ['/docs/_api/file/notes/dot.png', 1],
                ['/docs/_api/file/notes/dot.png', 1],
              ],
              [true, true],
              'see ![dot](dot.png)! here',
              'see ! here\n\n<img src="dot.png" width="8"> tag\n',
            ],
            pasteLib: ['Hello\n\n![pasted.png](pasted.png)\n', ['pasted.png']],
            pasteDay: [
              '---\ntitle: Standup\nattachments:\n  - { file: "report.pdf" }\n---\n\nHello\n\n[report.pdf](report.pdf)\n',
              ['report.pdf'],
              [200, 'application/pdf'],
            ],
            errors: [],
          },
        })
      },
    )
  },
)
