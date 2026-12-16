/**
 * Keys and the pointer: the shortcuts `keydown` routes, clicks in and beside the document, a rule
 * selected as a whole (ATOM), a task's checkbox, and a fence's language box.
 */

import { enter, tab } from './blockKeys.ts'
import {
  at,
  bookmarkFromSelection,
  elementFor,
  inChrome,
  leafElementAt,
  offsetIn,
  selectedLeaf,
  selectRange,
} from './bookmark.ts'
import { moveHorizontal, moveVertical, selectAll } from './caret.ts'
import { moveBlock } from './commands.ts'
import { formatShortcut } from './format.ts'
import { focusEnd, reachable } from './handle.ts'
import type { Editor } from './mod.ts'
import type { Node } from './model.ts'
import { islandsOf } from './navigate.ts'
import { expandAtSelection, restore } from './repaint.ts'
import { clearSaveTimer, save } from './saving.ts'
import { anchorsAround, syncRange } from './structure.ts'
import { deleteCurrentRow, tableAction } from './tableKeys.ts'
import { redo, undo } from './undo.ts'

export function onKeyDown(editor: Editor, event: KeyboardEvent) {
  const mod = event.metaKey || event.ctrlKey
  if (
    editor.hooks.onSubmit &&
    event.key === 'Enter' &&
    !event.shiftKey &&
    !mod &&
    !event.altKey &&
    !event.isComposing &&
    !editor.composing &&
    !inChrome(document.getSelection()?.anchorNode)
  ) {
    event.preventDefault()
    editor.hooks.onSubmit()
    return
  }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') editor.goalX = null
  if (editor.atom && onAtomKey(editor, event)) return
  if (!mod && !event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    if (moveHorizontal(editor, event.key === 'ArrowRight' ? 1 : -1, event.shiftKey)) event.preventDefault()
    return
  }
  if (event.altKey && event.shiftKey && !mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    // The block swaps with its neighbor (FMT-13).
    event.preventDefault()
    const current = editor.current()
    if (!current) return
    const top = current.node.topLevel()
    const direction: -1 | 1 = event.key === 'ArrowUp' ? -1 : 1
    const anchors = anchorsAround(
      ...(top
        ? [direction === -1 ? (top.before ?? top) : top, direction === 1 ? (top.after ?? top) : top]
        : [current.node]),
    )
    editor.transact(anchors, current.bookmark, () =>
      moveBlock(current.node, direction) ? { caret: current.bookmark } : null,
    )
    return
  }
  if (!mod && !event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    if (moveVertical(editor, event.key === 'ArrowDown' ? 1 : -1, event.shiftKey)) event.preventDefault()
    return
  }
  if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'a') {
    if (selectAll(editor)) event.preventDefault()
    return
  }
  if (mod && event.shiftKey && !event.altKey && event.code === 'KeyV') {
    // The paste that follows takes the plain text (CLP-15).
    editor.plainPaste = true
    return
  }
  if (mod && !event.altKey && formatShortcut(editor, event)) {
    event.preventDefault()
    return
  }
  if (event.key === 'Tab') {
    // Tab never leaves the editor (TAB-9).
    event.preventDefault()
    const leaf = selectedLeaf(editor.root)
    if (leaf && inChrome(document.getSelection()?.anchorNode)) commitLanguage(editor, leaf, 'code')
    else tab(editor, event.shiftKey)
    return
  }
  if (event.key === 'Escape') {
    const leaf = selectedLeaf(editor.root)
    if (leaf && inChrome(document.getSelection()?.anchorNode)) {
      event.preventDefault()
      commitLanguage(editor, leaf, 'code', true)
    }
    return
  }
  if (event.key === 'Backspace' && mod && event.shiftKey) {
    if (deleteCurrentRow(editor)) event.preventDefault()
    return
  }
  if (event.key === 'Enter' && mod) {
    event.preventDefault()
    enter(editor, false, true)
    return
  }
  if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo(editor)
    else undo(editor)
    return
  }
  if (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'y') {
    event.preventDefault()
    redo(editor)
    return
  }
  if (mod && event.key.toLowerCase() === 's') {
    event.preventDefault()
    clearSaveTimer(editor)
    void save(editor, false)
  }
}

export function onClick(editor: Editor, event: MouseEvent) {
  const anchor = (event.target as Element).closest('a[href]')
  if (anchor && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    window.open(anchor.getAttribute('href') ?? '', '_blank', 'noopener')
    return
  }
  const action = (event.target as Element).closest<HTMLElement>('[data-table-action]')
  if (action?.dataset.tableAction) {
    event.preventDefault()
    tableAction(editor, action.dataset.tableAction)
    return
  }
  if (event.target !== editor.root) return
  // A drag across blocks also fires a click on their common ancestor. Keep the range the browser just selected.
  const selection = document.getSelection()
  if (selection && !selection.isCollapsed && editor.root.contains(selection.anchorNode)) return
  clickInMargin(editor, event.clientX, event.clientY)
}

/**
 * A caret on the root itself, between blocks, takes no keys: a redraw while unfocused leaves it
 * there, and a click into an empty paragraph keeps it. On focus it goes into the block it sits
 * before, or to the end of the last one.
 */
export function onFocus(editor: Editor) {
  const selection = document.getSelection()
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  if (!range?.collapsed || range.startContainer !== editor.root) return
  const block = editor.root.childNodes[range.startOffset]
  const id = block instanceof HTMLElement ? block.dataset.node : undefined
  let leaf: Node | null = (id ? editor.doc.getNode(id)?.firstLeaf() : null) ?? null
  while (leaf && !reachable(editor, leaf)) leaf = leaf.nextLeaf()
  if (leaf) editor.place(leaf.id, 0)
  else focusEnd(editor)
}

export function onMouseDown(editor: Editor, event: MouseEvent) {
  editor.mouseDown = true
  editor.goalX = null
  const target = event.target as Element
  if (target.closest('.table-tools')) {
    // The tools act on the selection: it must stay where it is.
    event.preventDefault()
    return
  }
  const image = target.closest<HTMLElement>('[data-inline="image"], [data-inline="html"].img')
  const imageLeaf = leafElementAt(image)
  if (image && imageLeaf?.dataset.node && !inChrome(target)) {
    // A click on a rendered image selects it and shows its source (NAV-11, IMG-2). The source
    // span is its own editing host: it takes focus so keys reach it.
    event.preventDefault()
    const end = offsetIn(imageLeaf, image, image.childNodes.length)
    const id = imageLeaf.dataset.node
    editor.place(id, end)
    const source = image.querySelector<HTMLElement>('.syntax.content[contenteditable="true"]')
    if (source) {
      // Revealed first: a hidden span cannot take focus.
      source.focus({ preventScroll: true })
      restore(editor, at(id, end))
    }
    return
  }
  const atom = target.closest<HTMLElement>('.atom[data-node]')
  if (atom?.dataset.node) {
    // A rule is selected as a whole (NAV-15).
    event.preventDefault()
    selectAtom(editor, atom.dataset.node)
    return
  }
  // Islands open up while the button is down, so a drag can select across them (§7.6).
  setIslandsEditable(editor, true)
}

export function setIslandsEditable(editor: Editor, editable: boolean) {
  for (const island of islandsOf(editor.root)) island.contentEditable = editable ? 'true' : 'false'
}

/** A click beside a block lands at its start or end (NAV-14); below the last block, see NAV-13. */
function clickInMargin(editor: Editor, x: number, y: number) {
  for (const block of editor.root.children) {
    const box = block.getBoundingClientRect()
    if (y < box.top || y > box.bottom) continue
    const id = (block as HTMLElement).dataset.node
    const node = id ? editor.doc.getNode(id) : undefined
    if (!node) return
    if (node.type === 'hr') {
      selectAtom(editor, node.id)
      return
    }
    const leaf = x < box.left ? node.firstLeaf() : node.lastLeaf()
    editor.place(leaf.id, x < box.left ? 0 : leaf.text.length)
    return
  }
  clickBelow(editor, y)
}

/** A click below the last block: its empty paragraph, or a temporary one that goes if left empty (NAV-13). */
function clickBelow(editor: Editor, y: number) {
  editor.flushAll()
  const last = editor.doc.root.lastChild
  const element = last ? elementFor(editor.root, last.id) : null
  if (!last || !element || y <= element.getBoundingClientRect().bottom) return
  landBelow(editor, last)
}

/** The caret goes to the last block's empty paragraph, or to a temporary one added after it (NAV-5, NAV-13). */
export function landBelow(editor: Editor, last: Node) {
  if (last.type === 'paragraph' && last.text.length === 0) {
    editor.place(last.id, 0)
    return
  }
  const paragraph = editor.doc.createNode('paragraph')
  editor.doc.root.appendChild(paragraph)
  syncRange(editor.root, editor.doc, { before: last.id, after: null }, editor.context)
  editor.temporary = paragraph.id
  editor.place(paragraph.id, 0)
}

/** A task checkbox toggled: the item's state changes, the caret stays where it was (LST-3). */
export function onChange(editor: Editor, event: Event) {
  const input = event.target
  if (!(input instanceof HTMLInputElement) || input.type !== 'checkbox') return
  const item = input.closest<HTMLElement>('li[data-node]')
  const node = item?.dataset.node ? editor.doc.getNode(item.dataset.node) : undefined
  if (!item || !node) return
  const checked = input.checked
  const cursor = bookmarkFromSelection(editor.root)
  editor.transact(anchorsAround(node), cursor, () => {
    node.checked = checked
    return { caret: cursor }
  })
}

export function selectAtom(editor: Editor, id: string) {
  const element = elementFor(editor.root, id)
  if (!element) return
  editor.flushAll()
  clearAtom(editor)
  editor.refocus(null)
  editor.atom = id
  element.classList.add('selected')
  const range = document.createRange()
  range.selectNode(element)
  selectRange(range)
  expandAtSelection(editor)
}

export function clearAtom(editor: Editor) {
  if (!editor.atom) return
  elementFor(editor.root, editor.atom)?.classList.remove('selected')
  editor.atom = null
}

export function atomStillSelected(editor: Editor): boolean {
  const selection = document.getSelection()
  const element = editor.atom ? elementFor(editor.root, editor.atom) : null
  if (!selection || selection.rangeCount === 0 || !element) return false
  const range = selection.getRangeAt(0)
  return (
    range.startContainer === element.parentNode &&
    range.endContainer === element.parentNode &&
    range.endOffset - range.startOffset === 1 &&
    element.parentNode?.childNodes[range.startOffset] === element
  )
}

/** Keys while a rule is selected: arrows leave it, Backspace and Delete remove it (DEL-17), Enter does nothing (ENT-22). */
function onAtomKey(editor: Editor, event: KeyboardEvent): boolean {
  const id = editor.atom
  const node = id ? editor.doc.getNode(id) : undefined
  if (!id || !node) return false
  const key = event.key
  if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'ArrowRight' || key === 'ArrowDown') {
    event.preventDefault()
    const forward = key === 'ArrowRight' || key === 'ArrowDown'
    const neighbor = reachable(editor, forward ? node.nextLeaf() : node.previousLeaf())
    clearAtom(editor)
    if (neighbor?.type === 'hr') selectAtom(editor, neighbor.id)
    else if (neighbor) editor.place(neighbor.id, forward ? 0 : neighbor.text.length)
    else if (forward) landBelow(editor, node)
    else selectAtom(editor, id)
    return true
  }
  if (key === 'Backspace' || key === 'Delete') {
    event.preventDefault()
    const neighbor = reachable(
      editor,
      key === 'Backspace' ? (node.previousLeaf() ?? node.nextLeaf()) : (node.nextLeaf() ?? node.previousLeaf()),
    )
    clearAtom(editor)
    const anchors = anchorsAround(node)
    editor.transact(anchors, null, () => {
      editor.doc.removeWithEmptyAncestors(node)
      editor.ensureBlock()
      return {
        caret:
          neighbor && neighbor.type !== 'hr' ? at(neighbor.id, key === 'Backspace' ? neighbor.text.length : 0) : null,
      }
    })
    if (!neighbor) {
      const first = editor.doc.root.firstChild
      if (first) editor.place(first.firstLeaf().id, 0)
    }
    return true
  }
  if (key === 'Enter' || key.length === 1) {
    event.preventDefault()
    return true
  }
  return false
}

/**
 * The language box commits what it reads: into the node, one undo step, then the caret goes
 * into the code, or stays where focus went. `revert` puts the node's language back instead.
 */
export function commitLanguage(editor: Editor, leaf: HTMLElement, then: 'code' | 'stay', revert = false) {
  const node = editor.doc.getNode(leaf.dataset.node ?? '')
  const box = leaf.querySelector<HTMLElement>('.fence-lang > span')
  if (!node || node.type !== 'fence' || !box) return
  const lang = revert ? (node.lang ?? '') : (box.textContent ?? '').trim()
  if (lang !== (node.lang ?? '')) {
    editor.transact(anchorsAround(node), null, () => {
      node.lang = lang
      return { caret: then === 'code' ? at(node.id, 0) : null }
    })
  } else if (revert) {
    box.textContent = lang
  }
  if (then === 'code') editor.place(node.id, 0)
}
