/**
 * Office Open XML → a flat preview document the details column can render.
 *
 * A produced `.docx`, `.pptx`, or `.xlsx` is a ZIP of XML parts, so the
 * preview needs no service round-trip beyond the bytes `host.readFile`
 * already returns: unzip the few parts that carry text, walk them, and hand
 * the panel paragraphs and tables. This is a *preview*, not a renderer —
 * layout, theming, images, and charts are deliberately dropped; the download
 * action is what preserves the real document.
 */
import { strFromU8, unzipSync } from 'fflate/browser'

/** The three package shapes with an in-app renderer. */
export type OfficeKind = 'docx' | 'pptx' | 'xlsx'

/** One styled span of text inside a paragraph. */
export interface OfficeRun {
  text: string
  bold: boolean
  italic: boolean
}

/** One paragraph: a heading, a bullet, or body text. */
export interface OfficeParagraph {
  kind: 'paragraph'
  /** Word heading level (1-6), or 0 for body text. */
  heading: number
  /** Nesting depth, from Word numbering or a slide's outline level. */
  indent: number
  bullet: boolean
  runs: readonly OfficeRun[]
}

/** One table, already flattened to plain cell text. */
export interface OfficeTable {
  kind: 'table'
  rows: readonly (readonly string[])[]
}

export type OfficeBlock = OfficeParagraph | OfficeTable

/** One document division: a Word body, a slide, or a worksheet. */
export interface OfficeSection {
  /** Worksheet name; null when the section is numbered instead (slides, body). */
  title: string | null
  blocks: readonly OfficeBlock[]
}

/** A parsed package ready to render. */
export interface OfficeDocument {
  kind: OfficeKind
  sections: readonly OfficeSection[]
  /** True when a cap dropped content the real document still holds. */
  truncated: boolean
}

/** Media types that map onto an in-app Office renderer. */
const OFFICE_MEDIA_TYPES = new Map<string, OfficeKind>([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.template', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.slideshow', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
])

/** Sections one package may contribute (slides, worksheets). */
const MAX_SECTIONS = 200
/** Blocks kept per section; the panel is a preview, not a viewer. */
const MAX_BLOCKS = 2000
/** Spreadsheet rows kept per worksheet. */
const MAX_ROWS = 500
/** Spreadsheet columns kept per worksheet. */
const MAX_COLUMNS = 60

/** A package that could not be opened or parsed. */
export class OfficePreviewError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OfficePreviewError'
  }
}

/**
 * The in-app Office renderer for one media type.
 * @param mediaType - the media type `host.readFile` reported.
 * @returns the package kind, or null when no renderer claims it.
 */
export function officeKindFor(mediaType: string): OfficeKind | null {
  return OFFICE_MEDIA_TYPES.get(mediaType) ?? null
}

/**
 * Parse one Office Open XML package into preview blocks.
 * @param kind - the package shape, from {@link officeKindFor}.
 * @param bytes - the whole file as read from the Host.
 * @returns the flattened preview document.
 * @throws OfficePreviewError when the bytes are not a readable package.
 */
export function parseOfficeDocument(kind: OfficeKind, bytes: Uint8Array): OfficeDocument {
  const entries = unzipEntries(kind, bytes)
  if (kind === 'docx') return parseWord(entries)
  if (kind === 'pptx') return parseSlides(entries)
  return parseWorkbook(entries)
}

/** Unzip only the parts the requested renderer reads. */
function unzipEntries(kind: OfficeKind, bytes: Uint8Array): Map<string, Uint8Array> {
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(bytes, { filter: file => wantedPart(kind, file.name) })
  } catch (error: unknown) {
    throw new OfficePreviewError(
      `the file is not a readable Office package (${error instanceof Error ? error.message : String(error)})`)
  }
  return new Map(Object.entries(unzipped))
}

/** Whether one ZIP entry carries text this renderer reads. */
function wantedPart(kind: OfficeKind, name: string): boolean {
  if (kind === 'docx') return name === 'word/document.xml'
  if (kind === 'pptx') return /^ppt\/slides\/slide\d+\.xml$/.test(name)
  return name === 'xl/workbook.xml'
    || name === 'xl/_rels/workbook.xml.rels'
    || name === 'xl/sharedStrings.xml'
    || name.startsWith('xl/worksheets/')
}

/** Parse one package part as XML, or fail the whole preview. */
function parsePart(entries: Map<string, Uint8Array>, name: string): Element {
  const raw = entries.get(name)
  if (raw === undefined) throw new OfficePreviewError(`the package is missing "${name}"`)
  const root = new DOMParser().parseFromString(strFromU8(raw), 'application/xml').documentElement
  if (root.localName === 'parsererror' || root.getElementsByTagName('parsererror').length > 0) {
    throw new OfficePreviewError(`"${name}" is not well-formed XML`)
  }
  return root
}

/** Read an attribute by local name, ignoring whichever prefix declared it. */
function attribute(element: Element, name: string): string | null {
  for (const attr of Array.from(element.attributes)) {
    if (attr.localName === name) return attr.value
  }
  return null
}

/** Direct children with the given local name. */
function childrenNamed(element: Element, name: string): Element[] {
  return Array.from(element.children).filter(child => child.localName === name)
}

/** The first descendant with the given local name, in document order. */
function firstNamed(element: Element, name: string): Element | null {
  for (const child of Array.from(element.children)) {
    if (child.localName === name) return child
    const nested = firstNamed(child, name)
    if (nested !== null) return nested
  }
  return null
}

/** OOXML booleans: an absent `val` means on; `0`/`false` means off. */
function isOn(value: string | null): boolean {
  return value !== '0' && value !== 'false'
}

/**
 * Whether a run-property element turns a toggle on, in either dialect: Word
 * writes a child element (`<w:b/>`), DrawingML an attribute (`b="1"`).
 */
function toggled(properties: Element | null, name: string): boolean {
  if (properties === null) return false
  const asAttribute = attribute(properties, name)
  if (asAttribute !== null) return isOn(asAttribute)
  const asChild = childrenNamed(properties, name)[0]
  return asChild !== undefined && isOn(attribute(asChild, 'val'))
}

/** Text of one run, with tabs and breaks preserved as whitespace. */
function runText(run: Element): string {
  let text = ''
  for (const child of Array.from(run.children)) {
    if (child.localName === 't') text += child.textContent
    else if (child.localName === 'tab') text += '\t'
    else if (child.localName === 'br') text += '\n'
  }
  return text
}

/** Collect one paragraph's runs, merging adjacent spans that share styling. */
function paragraphRuns(paragraph: Element): OfficeRun[] {
  const runs: OfficeRun[] = []
  for (const run of childrenNamed(paragraph, 'r')) {
    const text = runText(run)
    if (text === '') continue
    const properties = childrenNamed(run, 'rPr')[0] ?? null
    const bold = toggled(properties, 'b')
    const italic = toggled(properties, 'i')
    const previous = runs.at(-1)
    if (previous !== undefined && previous.bold === bold && previous.italic === italic) {
      runs[runs.length - 1] = { ...previous, text: previous.text + text }
      continue
    }
    runs.push({ text, bold, italic })
  }
  return runs
}

/** Word heading level from a paragraph style name, or 0 for body text. */
function headingLevel(properties: Element | null): number {
  if (properties === null) return 0
  const style = childrenNamed(properties, 'pStyle')[0]
  const value = style === undefined ? null : attribute(style, 'val')
  const match = value === null ? null : /^heading\s*([1-6])$/i.exec(value)
  return match === null ? 0 : Number(match[1])
}

/** One paragraph element in either dialect. */
function readParagraph(paragraph: Element): OfficeParagraph {
  const properties = childrenNamed(paragraph, 'pPr')[0] ?? null
  const heading = headingLevel(properties)
  // Word nests through numbering properties; DrawingML through `lvl`.
  const numbered = properties !== null && childrenNamed(properties, 'numPr').length > 0
  const outline = properties === null ? null : attribute(properties, 'lvl')
  const parsed = outline === null ? 0 : Number(outline)
  const indent = Number.isFinite(parsed) ? parsed : 0
  return {
    kind: 'paragraph',
    heading,
    indent,
    bullet: numbered || indent > 0,
    runs: paragraphRuns(paragraph),
  }
}

/** Append every `<t>` descendant's text, in document order. */
function collectText(element: Element, into: string[]): void {
  for (const child of Array.from(element.children)) {
    if (child.localName === 't') into.push(child.textContent)
    else collectText(child, into)
  }
}

/** One table element in either dialect, flattened to cell text. */
function readTable(table: Element): OfficeTable {
  const rows = childrenNamed(table, 'tr').map(row => childrenNamed(row, 'tc').map((cell) => {
    const parts: string[] = []
    collectText(cell, parts)
    return parts.join('').trim()
  }))
  return { kind: 'table', rows }
}

/**
 * Walk one XML subtree into preview blocks. Paragraphs and tables terminate
 * the descent, so a table's own paragraphs are read as its cells rather than
 * a second time as body text.
 */
function collectBlocks(root: Element): OfficeBlock[] {
  const blocks: OfficeBlock[] = []
  const visit = (element: Element): void => {
    for (const child of Array.from(element.children)) {
      if (blocks.length >= MAX_BLOCKS) return
      if (child.localName === 'tbl') blocks.push(readTable(child))
      else if (child.localName === 'p') blocks.push(readParagraph(child))
      else visit(child)
    }
  }
  visit(root)
  return blocks
}

/** Whether a block carries anything worth a rendered line. */
function hasText(block: OfficeBlock): boolean {
  return block.kind === 'table' || block.runs.length > 0
}

/** `word/document.xml` → one section of body blocks. */
function parseWord(entries: Map<string, Uint8Array>): OfficeDocument {
  const root = parsePart(entries, 'word/document.xml')
  const body = childrenNamed(root, 'body')[0] ?? root
  const blocks = collectBlocks(body)
  return {
    kind: 'docx',
    sections: [{ title: null, blocks: blocks.filter(hasText) }],
    truncated: blocks.length >= MAX_BLOCKS,
  }
}

/**
 * `ppt/slides/slideN.xml` → one section per slide, in slide order. The part
 * names share a fixed prefix and suffix, so shorter sorts before longer puts
 * slide9 ahead of slide10 without parsing the ordinal out.
 */
function parseSlides(entries: Map<string, Uint8Array>): OfficeDocument {
  const names = [...entries.keys()].sort((a, b) => a.length - b.length || a.localeCompare(b))
  if (names.length === 0) throw new OfficePreviewError('the presentation holds no slides')
  const kept = names.slice(0, MAX_SECTIONS)
  const sections = kept.map((name) => {
    const blocks = collectBlocks(parsePart(entries, name))
    return { title: null, blocks: blocks.filter(hasText) }
  })
  return { kind: 'pptx', sections, truncated: names.length > kept.length }
}

/** Relationship id → worksheet part path, from the workbook's own rels part. */
function worksheetTargets(entries: Map<string, Uint8Array>): Map<string, string> {
  const targets = new Map<string, string>()
  if (!entries.has('xl/_rels/workbook.xml.rels')) return targets
  const root = parsePart(entries, 'xl/_rels/workbook.xml.rels')
  for (const relationship of childrenNamed(root, 'Relationship')) {
    const id = attribute(relationship, 'Id')
    const target = attribute(relationship, 'Target')
    if (id === null || target === null) continue
    targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`)
  }
  return targets
}

/** The shared-string table every `t="s"` cell indexes into. */
function sharedStrings(entries: Map<string, Uint8Array>): string[] {
  if (!entries.has('xl/sharedStrings.xml')) return []
  const root = parsePart(entries, 'xl/sharedStrings.xml')
  return childrenNamed(root, 'si').map((item) => {
    const parts: string[] = []
    collectText(item, parts)
    return parts.join('')
  })
}

/** Zero-based column index from a cell reference such as `AB7`. */
function columnIndex(reference: string | null): number {
  if (reference === null) return 0
  let index = 0
  for (const character of reference) {
    const position = character.toUpperCase().charCodeAt(0) - 64
    if (position < 1 || position > 26) break
    index = index * 26 + position
  }
  return Math.max(0, index - 1)
}

/** One cell's display text, resolving shared and inline strings. */
function cellText(cell: Element, shared: readonly string[]): string {
  const type = attribute(cell, 't')
  if (type === 'inlineStr') {
    const parts: string[] = []
    collectText(cell, parts)
    return parts.join('')
  }
  const raw = childrenNamed(cell, 'v')[0]?.textContent ?? ''
  if (type === 's') return shared[Number(raw)] ?? ''
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE'
  return raw
}

/** One worksheet as a dense, capped grid. */
function readSheet(
  entries: Map<string, Uint8Array>, part: string, shared: readonly string[],
): { table: OfficeTable; truncated: boolean } {
  if (!entries.has(part)) return { table: { kind: 'table', rows: [] }, truncated: false }
  const data = firstNamed(parsePart(entries, part), 'sheetData')
  const sourceRows = data === null ? [] : childrenNamed(data, 'row')
  const kept = sourceRows.slice(0, MAX_ROWS)
  let width = 0
  const sparse = kept.map((row) => {
    const cells = new Map<number, string>()
    for (const cell of childrenNamed(row, 'c')) {
      const column = columnIndex(attribute(cell, 'r'))
      if (column >= MAX_COLUMNS) continue
      const text = cellText(cell, shared)
      if (text === '') continue
      cells.set(column, text)
      width = Math.max(width, column + 1)
    }
    return cells
  })
  return {
    table: {
      kind: 'table',
      rows: sparse.map(cells => Array.from({ length: width }, (_, column) => cells.get(column) ?? '')),
    },
    truncated: sourceRows.length > kept.length,
  }
}

/** Workbook parts → one section per worksheet, each a single table. */
function parseWorkbook(entries: Map<string, Uint8Array>): OfficeDocument {
  const workbook = parsePart(entries, 'xl/workbook.xml')
  const sheetsElement = firstNamed(workbook, 'sheets')
  const declared = sheetsElement === null ? [] : childrenNamed(sheetsElement, 'sheet')
  if (declared.length === 0) throw new OfficePreviewError('the workbook holds no worksheets')
  const sheets = declared.slice(0, MAX_SECTIONS)
  const targets = worksheetTargets(entries)
  const shared = sharedStrings(entries)
  let truncated = declared.length > sheets.length
  const sections = sheets.map((sheet, index) => {
    const relationship = attribute(sheet, 'id')
    const part = (relationship === null ? undefined : targets.get(relationship))
      ?? `xl/worksheets/sheet${index + 1}.xml`
    const grid = readSheet(entries, part, shared)
    if (grid.truncated) truncated = true
    return { title: attribute(sheet, 'name') ?? `Sheet${index + 1}`, blocks: [grid.table] }
  })
  return { kind: 'xlsx', sections, truncated }
}

/**
 * Plain-text flattening of one paragraph, for titles and accessible labels.
 * @param paragraph - the paragraph block.
 * @returns its runs concatenated.
 */
export function paragraphText(paragraph: OfficeParagraph): string {
  return paragraph.runs.map(run => run.text).join('')
}
