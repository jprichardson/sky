import { get as emoji } from 'node-emoji'
import { type InlineNode, lexInline, plainText } from '../../editor/wysiwyg/lexer.ts'
import type { Node as MarkdownNode } from '../../editor/wysiwyg/model.ts'
import { parseDocument } from '../../editor/wysiwyg/parser.ts'
import { serializeNode } from '../../editor/wysiwyg/serializer.ts'

interface ScriptBlock {
  content: InlineNode[]
  blankLines: number
}

interface Section {
  label: string
  level: number
  /** Index of the first paragraph after the heading. Adjacent headings can share a paragraph. */
  block: number
}

// Common alternate spellings and newer symbols missing from the shortcode dictionary.
const aliases: Record<string, string> = {
  thumbsup: '👍',
  thumbs_up: '👍',
  thumbsdown: '👎',
  thumbs_down: '👎',
  check: '✅',
  check_mark: '✔️',
  check_mark_button: '✅',
  party: '🥳',
  party_popper: '🎉',
  laugh: '😆',
  grinning_face: '😀',
  red_heart: '❤️',
  thinking_face: '🤔',
  smiling_face: '☺️',
  smiling_face_with_hearts: '🥰',
  clapping_hands: '👏',
  waving_hand: '👋',
  heart_hands: '🫶',
  melting_face: '🫠',
  saluting_face: '🫡',
  pleading_face: '🥺',
  pinched_fingers: '🤌',
  pause: '⏸️',
  play: '▶️',
  light_bulb: '💡',
  teacher: '🧑‍🏫',
  school_bus: '🚌',
  chart_increasing: '📈',
  raising_hands: '🙌',
}

function inline(text: string): InlineNode[] {
  const nodes = lexInline(text)
  function expand(node: InlineNode) {
    if (node.type === 'text' && node.text.includes(':')) {
      node.text = node.text.replace(/:([\w+-]+):/g, (match, name: string) => {
        const key = name.toLowerCase()
        return Object.hasOwn(aliases, key) ? aliases[key]! : (emoji(key) ?? match)
      })
    }
    if ('children' in node) node.children.forEach(expand)
  }
  nodes.forEach(expand)
  return nodes
}

/** Only the spoken text goes in the reading column. Headings are signposts in the outline. */
export function readScript(source: string) {
  const blocks: ScriptBlock[] = []
  const sections: Section[] = []
  let blankLines = 0

  function speak(content: InlineNode[]) {
    blocks.push({ content, blankLines: blocks.length ? blankLines : 0 })
    blankLines = 0
  }

  // A pause may belong to a heading, list item or quote. Carry it to the next spoken
  // paragraph so that blank lines take up space without becoming navigation targets.
  function visit(node: MarkdownNode) {
    blankLines += node.ahead ?? 0
    if (node.type === 'heading' && node.depth && node.depth >= 2) {
      const label = plainText(inline(node.text)).trim()
      if (label) sections.push({ label, level: node.depth, block: blocks.length })
    } else if (node.type === 'paragraph' || node.type === 'table_row') {
      const text = node.type === 'paragraph' ? node.text : node.children.map((cell) => cell.text).join(' · ')
      const content = inline(text)
      if (plainText(content).trim()) speak(content)
      else if (!text.trim()) blankLines += text.split('\n').length
    } else if (node.type === 'fence' && node.text.trim()) {
      const inner = node.indented ? serializeNode(node).join('\n') : node.text
      speak([{ type: 'code', inner, open: '', close: '', pre: '', post: '' }])
    } else {
      for (const child of node.children) visit(child)
      blankLines += node.tail ?? 0
    }
  }
  visit(parseDocument(source).root)
  return { blocks, sections }
}
