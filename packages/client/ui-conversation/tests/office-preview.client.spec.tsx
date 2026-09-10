// @vitest-environment jsdom
/** Office Open XML preview: the package parser (docx / pptx / xlsx, their
 *  caps and failure modes) and the pane that renders its output. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { strToU8, zipSync } from 'fflate'
import { makeTranslate } from '@gyaani/dsh-client-test-runtime'
import { zh as commonZh } from '@gyaani/dsh-client-locale/src/locales/zh.ts'
import {
  officeKindFor, paragraphText, parseOfficeDocument, OfficePreviewError,
  type OfficeDocument, type OfficeParagraph, type OfficeTable,
} from '../src/client/skeleton/office-preview.ts'
import { OfficePreview } from '../src/client/skeleton/OfficePreview.tsx'
import { zh } from '../src/client/locales.ts'

const t = makeTranslate(zh, commonZh)

afterEach(() => { cleanup() })

/** Zip a set of XML parts into an Office package. */
function pack(parts: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)])))
}

/** Wrap Word body XML in its document part. */
function wordPackage(body: string): Uint8Array {
  return pack({
    'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`,
    // A part outside the renderer's filter must not reach the parser.
    'word/styles.xml': '<styles/>',
  })
}

/** Wrap slide shape XML in a presentation package. */
function slidePackage(slides: readonly string[]): Uint8Array {
  return pack(Object.fromEntries(slides.map((shapes, index) => [
    `ppt/slides/slide${index + 1}.xml`,
    `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`,
  ])))
}

const paragraphs = (parsed: OfficeDocument, section = 0): OfficeParagraph[] =>
  (parsed.sections[section]?.blocks ?? []).filter((block): block is OfficeParagraph => block.kind === 'paragraph')

describe('officeKindFor', () => {
  it('claims the Word, PowerPoint, and Excel package types only', () => {
    expect(officeKindFor('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx')
    expect(officeKindFor('application/vnd.openxmlformats-officedocument.wordprocessingml.template')).toBe('docx')
    expect(officeKindFor('application/vnd.openxmlformats-officedocument.presentationml.presentation')).toBe('pptx')
    expect(officeKindFor('application/vnd.openxmlformats-officedocument.presentationml.slideshow')).toBe('pptx')
    expect(officeKindFor('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('xlsx')
    expect(officeKindFor('application/pdf')).toBeNull()
  })
})

describe('parseOfficeDocument: failures', () => {
  it('refuses bytes that are not a ZIP', () => {
    expect(() => parseOfficeDocument('docx', strToU8('not a zip')))
      .toThrow(/not a readable Office package/)
  })

  it('refuses a package missing the part its renderer reads', () => {
    expect(() => parseOfficeDocument('docx', pack({ 'word/styles.xml': '<styles/>' })))
      .toThrow(new OfficePreviewError('the package is missing "word/document.xml"'))
  })

  it('refuses a part that is not well-formed XML', () => {
    expect(() => parseOfficeDocument('docx', pack({ 'word/document.xml': '<w:document><oops>' })))
      .toThrow(/not well-formed XML/)
  })

  it('refuses a presentation with no slides and a workbook with no sheets', () => {
    expect(() => parseOfficeDocument('pptx', pack({ 'ppt/presentation.xml': '<p/>' })))
      .toThrow(/holds no slides/)
    expect(() => parseOfficeDocument('xlsx', pack({
      'xl/workbook.xml': '<?xml version="1.0"?><workbook><sheets/></workbook>',
    }))).toThrow(/holds no worksheets/)
    // A workbook whose root carries no <sheets> at all fails the same way.
    expect(() => parseOfficeDocument('xlsx', pack({
      'xl/workbook.xml': '<?xml version="1.0"?><workbook/>',
    }))).toThrow(/holds no worksheets/)
  })
})

describe('parseOfficeDocument: docx', () => {
  it('reads headings, bullets, styled runs, tabs, and breaks', () => {
    const parsed = parseOfficeDocument('docx', wordPackage(`
      <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Findings</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>Plain</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>Bulleted</w:t></w:r></w:p>
      <w:p>
        <w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r>
        <w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>Both</w:t></w:r>
        <w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Off</w:t></w:r>
        <w:r><w:t>A</w:t><w:tab/><w:br/><w:t>B</w:t><w:noProof/></w:r>
        <w:r><w:t></w:t></w:r>
      </w:p>
    `))
    const [heading, plain, bulleted, styled] = paragraphs(parsed)
    expect(heading).toMatchObject({ heading: 2, bullet: false, indent: 0 })
    expect(paragraphText(heading!)).toBe('Findings')
    expect(plain).toMatchObject({ heading: 0, bullet: false })
    expect(bulleted).toMatchObject({ heading: 0, bullet: true })
    // Adjacent runs merge only while bold/italic agree; the empty run is dropped.
    expect(styled!.runs).toEqual([
      { text: 'Bold', bold: true, italic: false },
      { text: 'Both', bold: true, italic: true },
      // An explicitly-off toggle rejoins the unstyled run that follows it.
      { text: 'OffA\t\nB', bold: false, italic: false },
    ])
    expect(parsed.truncated).toBe(false)
  })

  it('reads a table without re-reading its cells as body text', () => {
    const parsed = parseOfficeDocument('docx', wordPackage(`
      <w:tbl>
        <w:tr><w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Total</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t> EU </w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
    `))
    expect(parsed.sections[0]?.blocks).toEqual([
      { kind: 'table', rows: [['Region', 'Total'], ['EU', '12']] },
    ])
  })

  it('descends through wrappers and falls back to the root when there is no body', () => {
    const wrapped = parseOfficeDocument('docx', wordPackage(
      '<w:sdt><w:sdtContent><w:p><w:r><w:t>Nested</w:t></w:r></w:p></w:sdtContent></w:sdt>'))
    expect(paragraphText(paragraphs(wrapped)[0]!)).toBe('Nested')

    const bodyless = parseOfficeDocument('docx', pack({
      'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="w"><w:p><w:r><w:t>Loose</w:t></w:r></w:p></w:document>',
    }))
    expect(paragraphText(paragraphs(bodyless)[0]!)).toBe('Loose')
  })

  it('caps the blocks one body contributes and says so', () => {
    const body = '<w:p><w:r><w:t>x</w:t></w:r></w:p>'.repeat(2001)
    const parsed = parseOfficeDocument('docx', wordPackage(body))
    expect(parsed.sections[0]?.blocks).toHaveLength(2000)
    expect(parsed.truncated).toBe(true)
  })
})

describe('parseOfficeDocument: pptx', () => {
  it('reads one section per slide in slide order, with outline levels and tables', () => {
    const slides = Array.from({ length: 10 }, (_, index) =>
      `<p:sp><p:txBody><a:p><a:r><a:t>Slide ${index + 1}</a:t></a:r></a:p></p:txBody></p:sp>`)
    slides[9] = `
      <p:sp><p:txBody>
        <a:p><a:pPr lvl="2"/><a:r><a:rPr b="1" i="1"/><a:t>Deep</a:t></a:r></a:p>
        <a:p><a:pPr lvl="oops"/><a:r><a:t>Unparsed level</a:t></a:r></a:p>
      </p:txBody></p:sp>
      <p:graphicFrame><a:tbl>
        <a:tr><a:tc><a:txBody><a:p><a:r><a:t>H</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      </a:tbl></p:graphicFrame>`
    const parsed = parseOfficeDocument('pptx', slidePackage(slides))
    expect(parsed.sections).toHaveLength(10)
    // slide10 sorts after slide9, not after slide1.
    expect(paragraphText(paragraphs(parsed, 8)[0]!)).toBe('Slide 9')
    const deep = paragraphs(parsed, 9)[0]!
    expect(deep).toMatchObject({ indent: 2, bullet: true })
    expect(deep.runs).toEqual([{ text: 'Deep', bold: true, italic: true }])
    // A level that is not a number falls back to no indent rather than NaN.
    expect(paragraphs(parsed, 9)[1]).toMatchObject({ indent: 0, bullet: false })
    expect(parsed.sections[9]?.blocks.at(-1)).toEqual({ kind: 'table', rows: [['H']] })
    expect(parsed.truncated).toBe(false)
  })

  it('caps the slides it renders and says so', () => {
    const slides = Array.from({ length: 201 }, (_, index) =>
      `<p:sp><p:txBody><a:p><a:r><a:t>S${index + 1}</a:t></a:r></a:p></p:txBody></p:sp>`)
    const parsed = parseOfficeDocument('pptx', slidePackage(slides))
    expect(parsed.sections).toHaveLength(200)
    expect(parsed.truncated).toBe(true)
  })
})

describe('parseOfficeDocument: xlsx', () => {
  const workbook = (sheets: string): string =>
    `<?xml version="1.0"?><workbook xmlns:r="r"><bookViews/><sheets>${sheets}</sheets></workbook>`

  it('resolves worksheets through the workbook relationships and renders one grid per sheet', () => {
    const parsed = parseOfficeDocument('xlsx', pack({
      'xl/workbook.xml': workbook(
        '<sheet name="Revenue" r:id="rId1"/><sheet name="Notes" r:id="rId9"/><sheet r:id="rId2"/>'),
      'xl/_rels/workbook.xml.rels': `<?xml version="1.0"?><Relationships>
        <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Target="./worksheets/sheet2.xml"/>
        <Relationship Id="rId3" Target="/xl/worksheets/sheet3.xml"/>
        <Relationship Target="worksheets/orphan.xml"/>
      </Relationships>`,
      'xl/sharedStrings.xml': '<?xml version="1.0"?><sst><si><t>Region</t></si><si><r><t>EU</t></r></si></sst>',
      'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet><sheetData>
        <row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Total</t></is></c></row>
        <row><c r="A2" t="s"><v>1</v></c><c r="B2"><v>12</v></c><c r="C2" t="b"><v>1</v></c></row>
        <row><c r="A3" t="s"><v>7</v></c><c r="B3" t="b"><v>0</v></c><c r="C3"/><c r="BZ3"><v>9</v></c></row>
      </sheetData></worksheet>`,
      'xl/worksheets/sheet2.xml': '<?xml version="1.0"?><worksheet/>',
    }))
    expect(parsed.sections.map(section => section.title)).toEqual(['Revenue', 'Notes', 'Sheet3'])
    expect(parsed.sections[0]?.blocks[0]).toEqual({
      kind: 'table',
      rows: [
        // Column B is empty on the header row; the grid stays rectangular.
        ['Region', '', 'Total'],
        ['EU', '12', 'TRUE'],
        // An out-of-range shared index, a false boolean, an empty cell, and a
        // column past the cap all read as blanks rather than breaking the row.
        ['', 'FALSE', ''],
      ],
    })
    // "Notes" resolves no relationship and no fallback part: an empty grid.
    expect(parsed.sections[1]?.blocks[0]).toEqual({ kind: 'table', rows: [] })
    // The unnamed third sheet falls back to its positional part, which exists
    // but carries no sheetData.
    expect(parsed.sections[2]?.blocks[0]).toEqual({ kind: 'table', rows: [] })
    expect(parsed.truncated).toBe(false)
  })

  it('falls back to positional worksheet parts when the package has no relationships', () => {
    const parsed = parseOfficeDocument('xlsx', pack({
      'xl/workbook.xml': workbook('<sheet name="Only"/>'),
      'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet><sheetData>
        <row><c><v>7</v></c></row>
      </sheetData></worksheet>`,
    }))
    // No sharedStrings part either: a numeric cell still renders.
    expect(parsed.sections[0]?.blocks[0]).toEqual({ kind: 'table', rows: [['7']] })
  })

  it('caps worksheet rows and the sheet count, and says so', () => {
    const rows = '<row><c r="A1"><v>1</v></c></row>'.repeat(501)
    const capped = parseOfficeDocument('xlsx', pack({
      'xl/workbook.xml': workbook('<sheet name="Big"/>'),
      'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet><sheetData>${rows}</sheetData></worksheet>`,
    }))
    expect((capped.sections[0]?.blocks[0] as OfficeTable).rows).toHaveLength(500)
    expect(capped.truncated).toBe(true)

    const many = Array.from({ length: 201 }, (_, index) => `<sheet name="S${index}"/>`).join('')
    const wide = parseOfficeDocument('xlsx', pack({ 'xl/workbook.xml': workbook(many) }))
    expect(wide.sections).toHaveLength(200)
    expect(wide.truncated).toBe(true)
  })
})

describe('OfficePreview', () => {
  const paragraph = (text: string, extra: Partial<OfficeParagraph> = {}): OfficeParagraph => ({
    kind: 'paragraph', heading: 0, indent: 0, bullet: false, runs: [{ text, bold: false, italic: false }], ...extra,
  })

  it('renders a Word body without section labels', () => {
    const parsed: OfficeDocument = {
      kind: 'docx',
      truncated: false,
      sections: [{
        title: null,
        blocks: [
          paragraph('Title', { heading: 1 }),
          // A level past the styled range clamps rather than losing its weight.
          paragraph('Deep heading', { heading: 6 }),
          paragraph('Nested bullet', { bullet: true, indent: 2 }),
          {
            kind: 'paragraph',
            heading: 0,
            indent: 0,
            bullet: false,
            runs: [{ text: 'em', bold: false, italic: true }, { text: 'strong', bold: true, italic: false }],
          },
        ],
      }],
    }
    const { container } = render(<OfficePreview parsed={parsed} t={t} />)
    // getByText resolves the run span; the styling rides its paragraph.
    const line = (text: string): HTMLElement => screen.getByText(text).closest('p')!
    expect(line('Title').getAttribute('data-heading')).toBe('1')
    expect(line('Deep heading').getAttribute('data-heading')).toBe('4')
    const bullet = line('Nested bullet')
    expect(bullet.getAttribute('data-bullet')).toBe('true')
    expect(bullet.style.paddingInlineStart).toBe('32px')
    expect(container.querySelector('[data-italic]')?.textContent).toBe('em')
    expect(container.querySelector('[data-bold]')?.textContent).toBe('strong')
    expect(screen.queryByText('第 1 页')).toBeNull()
  })

  it('numbers slides, names worksheets, and flags a truncated preview', () => {
    const parsed: OfficeDocument = {
      kind: 'pptx',
      truncated: true,
      sections: [
        { title: null, blocks: [paragraph('Agenda')] },
        { title: 'Revenue', blocks: [{ kind: 'table', rows: [['Region', 'Total'], ['EU', '12']] }] },
        // A table with no rows renders nothing rather than an empty grid.
        { title: 'Empty', blocks: [{ kind: 'table', rows: [] }] },
      ],
    }
    const { container } = render(<OfficePreview parsed={parsed} t={t} />)
    expect(screen.getByText('第 1 页')).toBeTruthy()
    expect(screen.getByText('Revenue')).toBeTruthy()
    expect(container.querySelectorAll('table')).toHaveLength(1)
    expect(screen.getByRole('columnheader', { name: 'Region' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: '12' })).toBeTruthy()
    expect(screen.getByText('预览已截断，下载文件可查看完整内容')).toBeTruthy()
  })

  it('shows the empty placeholder when the package carries no text', () => {
    render(<OfficePreview parsed={{ kind: 'docx', truncated: false, sections: [{ title: null, blocks: [] }] }} t={t} />)
    expect(screen.getByText('该文档没有可预览的文本')).toBeTruthy()
  })
})
