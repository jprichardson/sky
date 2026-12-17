import * as marked from 'marked'
import Document from '#shared/models/Markdown/Document/mod.ts'
import ItemList from '#shared/models/Markdown/ItemList/mod.ts'
import { type Link, mergeLinkMaps } from '#shared/models/Markdown/Link/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import { parse as parseYAML } from '#shared/yaml/mod.ts'

type numOrStr = number | string

export type ModificationOptions = {
  links?: Map<string, Link>
  sort?: boolean
}

export default class ListDocument extends Document {
  protected _lists: ItemList[]

  constructor(yaml: Record<string, unknown> = {}, markdown = '') {
    super(yaml, markdown)
    this._lists = parseItemListsFromTokens(this.markdownTokens)
  }

  public get lists(): ItemList[] {
    return [...this._lists] // remember, this is immutable
  }

  // ## ITEM METHODS

  public addItem(listIndexOrTitle: number | string, item: string, opts?: ModificationOptions): this {
    return this.insertItem(listIndexOrTitle, item, -1, opts)
  }

  public insertItem(listIndexOrTitle: numOrStr, item: string, itemIndex: number, opts?: ModificationOptions): this {
    const list = this.findListFromIndexOrTitle(listIndexOrTitle)
    let newList = list.insert(item, itemIndex)

    if (opts?.sort) newList = newList.toSorted()

    let newDoc = this.replaceList(listIndexOrTitle, newList)

    if (opts?.links) {
      const links = new Map(newDoc._links)

      opts.links.forEach((link, refLabel) => {
        links.set(refLabel, { ...link })
      })

      newDoc = newDoc.updateLinks(links)
    }

    return newDoc
  }

  public removeItem(listIndexOrTitle: number | string, itemIndex: number, opts?: ModificationOptions): this {
    const list = this.findListFromIndexOrTitle(listIndexOrTitle)
    let newList = list.remove(itemIndex).newList

    if (opts?.sort) newList = newList.toSorted()

    return this.replaceList(listIndexOrTitle, newList)
  }

  // ## END ITEM METHODS

  // ## LIST METHODS

  public addList(list: string | ItemList): this {
    let listObj: ItemList

    if (typeof list === 'string') listObj = new ItemList(list)
    else if (typeof list === 'object') listObj = list
    else throw new Error(`List is not the correct type ${typeof list}`)

    // don't render links
    const newMarkdown = this.toMarkdown({ links: false }).trim() + '\n\n' + listObj.toMarkdown() + '\n'
    let newDoc = (this.constructor as typeof ListDocument).fromMarkdown(newMarkdown) as this

    // need to set the yaml
    newDoc._yaml = structuredClone(this.yaml)

    newDoc = newDoc.updateLinks(mergeLinkMaps([this.links, listObj.links])) as this
    return newDoc
  }

  public insertList(index: number, list: string | ItemList): this {
    let listObj: ItemList
    if (typeof list === 'string') listObj = new ItemList(list)
    else if (typeof list === 'object') listObj = list
    else throw new Error(`List is not the correct type ${typeof list}`)

    // Clamp index to valid range
    const clampedIndex = Math.max(0, Math.min(index, this._lists.length))

    // Splice into the document's own text — never rebuild it from its lists.
    // The rebuild dropped prose between and after lists, and lost the whole
    // header whenever the first list could not be string-matched.
    const markdown = this.toMarkdown({ links: false })
    const lines = markdown.split('\n')
    const listLines = listObj.toMarkdown().split('\n')

    let assembled: string[]
    if (this._lists.length === 0) {
      // No lists yet: the new list starts its block after the content.
      while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
      assembled = [...lines, '', ...listLines, '']
    } else if (clampedIndex < this._lists.length) {
      const region = this.locateList(markdown, clampedIndex)
      assembled = [...lines.slice(0, region.heading), ...listLines, '', ...lines.slice(region.heading)]
    } else {
      const region = this.locateList(markdown, this._lists.length - 1)
      assembled = [...lines.slice(0, region.last + 1), '', ...listLines, ...lines.slice(region.last + 1)]
    }

    let newDoc = (this.constructor as typeof ListDocument).fromMarkdown(assembled.join('\n')) as this
    newDoc._yaml = structuredClone(this.yaml)

    // Merge links
    newDoc = newDoc.updateLinks(mergeLinkMaps([this.links, listObj.links])) as this
    if (newDoc._lists.length !== this._lists.length + 1) {
      throw new Error(`insertList(): the document did not take the "${listObj.title}" list`)
    }
    return newDoc
  }

  public replaceList(listIndexOrTitle: number | string, newList: ItemList): this {
    const list = this.findListFromIndexOrTitle(listIndexOrTitle)
    const index = this._lists.indexOf(list)
    const markdown = this.toMarkdown()
    const region = this.locateList(markdown, index)
    const newMarkdown = spliceList(markdown, region, newList.toMarkdown(region.list))
    const doc = (this.constructor as typeof ListDocument).fromMarkdown(newMarkdown) as this

    // replace links
    const newLinks = new Map<string, Link>(Array.from(this.links.entries()))

    // remove links
    list.links.forEach((_, refLabel) => {
      if (!newList.links.has(refLabel)) newLinks.delete(refLabel)
    })

    // add links
    newList.links.forEach((link, refLabel) => {
      if (!list.links.has(refLabel)) newLinks.set(refLabel, link)
    })

    const replaced = doc.updateLinks(newLinks) as this

    // The swap must have taken: a miss that returns the document unchanged is
    // how a caller ends up reporting success over an unwritten file. (An
    // emptied list re-renders as the model's own bare `-` slot — that shape
    // passes without the item check.)
    if (newList.size > 0) {
      const applied = replaced._lists.at(index)
      const items = (l: ItemList) => l.items.map((item) => item.trim()).join('\n')
      if (!applied || applied.title.trim() !== newList.title.trim() || items(applied) !== items(newList)) {
        throw new Error(`replaceList(): the document did not take the new "${newList.title}" list`)
      }
    }
    return replaced
  }

  public removeList(index: number): this {
    const itemList = this._lists.at(index)
    if (!itemList) throw new Error(`Cannot find list with index ${index}.`)
    const at = index < 0 ? this._lists.length + index : index
    const markdown = this.toMarkdown()
    const lines = markdown.split('\n')
    // Take one adjacent blank line so neighbours keep a single separator.
    const region = this.locateList(markdown, at)
    let from = region.heading
    let to = region.last
    if (to + 1 < lines.length && lines[to + 1].trim() === '') to++
    else if (from > 0 && lines[from - 1].trim() === '') from--

    const doc = (this.constructor as typeof ListDocument).fromMarkdown(
      [...lines.slice(0, from), ...lines.slice(to + 1)].join('\n'),
    ) as this
    if (doc._lists.length !== this._lists.length - 1) {
      throw new Error(`removeList(): the document did not drop the "${itemList.title}" list`)
    }
    return doc
  }

  /**
   * Use the same heading/list token pairs as the reader. A list can contain
   * paragraphs, nested lists and blank lines before its final item ends.
   */
  private locateList(markdown: string, index: number): ListRegion {
    const tokens = this.markdownTokens
    // The rendered document includes frontmatter. Marked's tokens cover the body only.
    let cursor = markdown.length - splitYamlMarkdown(markdown).markdown.length
    let ordinal = 0
    for (const [i, token] of tokens.entries()) {
      // The frontmatter splitter consumes any leading blank lines in the body.
      if (token.type === 'space') continue
      const start = markdown.indexOf(token.raw, cursor)
      if (start < 0) break
      cursor = start + token.raw.length
      if (!isListHeading(tokens, i) || ordinal++ !== index) continue

      const list = tokens[i + 1] as marked.Tokens.List
      if (!markdown.startsWith(list.raw, cursor)) break
      const heading = markdown.slice(0, start).split('\n').length - 1
      const first = heading + token.raw.split('\n').length - 1
      const last = first + list.raw.trimEnd().split('\n').length - 1
      return { heading, first, last, list }
    }
    throw new Error(`Cannot locate list ${index} ("${this._lists[index]?.title}") in the document`)
  }

  public findListIndex(predicate: (list: ItemList) => boolean): number {
    return this._lists.findIndex(predicate)
  }

  public findLastListIndex(predicate: (list: ItemList) => boolean): number {
    return this._lists.findLastIndex(predicate)
  }

  protected findListFromIndexOrTitle(listIndexOrTitle: number | string): ItemList {
    let itemListVal: ItemList | undefined

    if (typeof listIndexOrTitle === 'number') {
      itemListVal = this._lists.at(listIndexOrTitle)
    } else if (typeof listIndexOrTitle === 'string') {
      itemListVal = this._lists.at(this._lists.findIndex((il) => il.title === listIndexOrTitle))
    }

    if (!itemListVal) {
      throw new Error(`findListFromIndexOrTitle(): Cannot find ItemList by ${listIndexOrTitle}`)
    }

    return itemListVal
  }

  static override fromMarkdown(contentsWithOptionalYamlHeader: string): ListDocument {
    const { yaml, markdown } = splitYamlMarkdown(contentsWithOptionalYamlHeader)
    const yamlData = parseYAML(yaml) ?? {}

    return new this(yamlData as Record<string, unknown>, markdown)
  }
}

interface ListRegion {
  heading: number
  first: number
  last: number
  list: marked.Tokens.List
}

function isListHeading(tokens: marked.TokensList, index: number): boolean {
  const token = tokens[index]
  return token.type === 'heading' && token.depth === 2 && tokens[index + 1]?.type === 'list'
}

/**
 * Swap one list's region for `replacement`, leaving every other byte of
 * the document alone — the file's own spelling between heading and first
 * bullet included.
 */
function spliceList(markdown: string, region: ListRegion, replacement: string): string {
  const lines = markdown.split('\n')
  const gap = lines.slice(region.heading + 1, region.first)
  const [newHeading, ...newItems] = replacement.split('\n')
  return [...lines.slice(0, region.heading), newHeading, ...gap, ...newItems, ...lines.slice(region.last + 1)].join(
    '\n',
  )
}

function parseItemListsFromTokens(tokens: marked.TokensList): ItemList[] {
  const items: ItemList[] = []

  tokens.forEach((token, i) => {
    if (isListHeading(tokens, i)) {
      const dic = ItemList.fromMarkdownTokens([token, tokens[i + 1]] as marked.TokensList)
      items.push(dic)
      return
    }
  })

  return items
}

// ## Design: Why `ListDocument` extends `Document`, not `SectionDocument`
//
// A list *is* a section conceptually — an `## H2` heading followed by `- items`.
// But the data structures don't align:
//
// - **`SectionDocument`** parses headings into a tree of `Section` objects with
//   rendered `content: string` fields.
// - **`ListDocument`** needs `ItemList` objects built from raw `marked.Token`
//   pairs (heading + list tokens).
//
// If `ListDocument` extended `SectionDocument`, it would still need its own
// `parseItemListsFromTokens()` — you can't build `ItemList`s from
// `Section.content` strings without re-parsing them. So you'd gain an unused
// section tree on every `DayDocument` instance and save zero lines.
//
// ```
// Document
// ├── SectionDocument   (heading tree)
// └── ListDocument      (named item lists)
//     └── DayDocument
// ```
//
// **Positions (line/char):** If `ItemList` ever needs source positions (e.g.,
// for VSCode CodeLens, gutter decorations, or document symbols), the heading
// tokens in `parseItemListsFromTokens()` already carry that data from
// `marked.lexer`. Extract it there — no need to go through a `SectionDocument`
// section tree to get back to the same token info.
//
// Revisit if something ever needs *both* section traversal and list
// manipulation on the same document.
