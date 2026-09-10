/**
 * Renders a parsed Office package in the details column: Word body text,
 * one card per slide, one table per worksheet. Presentation only — the
 * parsing lives in office-preview.ts and the bytes arrive already read.
 */
import type { Translate } from '@gyaani/dsh-client-ui-slots'
import type { ConversationKey } from '../locales.ts'
import type { OfficeBlock, OfficeDocument, OfficeParagraph, OfficeTable } from './office-preview.ts'
import css from './OfficePreview.module.css'

/** Heading levels the pane styles distinctly; deeper ones share level 4. */
const MAX_HEADING = 4

/** Left inset per outline level, in pixels. */
const INDENT_STEP = 16

/** One paragraph's styled runs. */
function Paragraph({ block }: { block: OfficeParagraph }) {
  const heading = block.heading === 0 ? undefined : Math.min(block.heading, MAX_HEADING)
  return (
    <p
      className={css.paragraph}
      data-heading={heading}
      data-bullet={block.bullet || undefined}
      style={block.indent === 0 ? undefined : { paddingInlineStart: block.indent * INDENT_STEP }}
    >
      {block.runs.map((run, index) => (
        <span
          // Runs have no identity of their own; their position in an immutable
          // parse result is the only stable key available.
          key={index}
          data-bold={run.bold || undefined}
          data-italic={run.italic || undefined}
        >
          {run.text}
        </span>
      ))}
    </p>
  )
}

/** One flattened table; the first row reads as its header. */
function Table({ block }: { block: OfficeTable }) {
  const [header, ...body] = block.rows
  if (header === undefined) return null
  return (
    <div className={css.tableScroll}>
      <table className={css.table}>
        <thead>
          <tr>{header.map((cell, index) => <th key={index}>{cell}</th>)}</tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>{row.map((cell, index) => <td key={index}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Dispatch one block to its renderer. */
function Block({ block }: { block: OfficeBlock }) {
  return block.kind === 'table' ? <Table block={block} /> : <Paragraph block={block} />
}

/**
 * Render one parsed Office document.
 * @param props - the parsed package and the locale seat.
 * @returns the document pane, or the empty placeholder when it carries no text.
 */
export function OfficePreview({ parsed, t }: {
  parsed: OfficeDocument
  t: Translate<ConversationKey>
}) {
  const empty = parsed.sections.every(section => section.blocks.length === 0)
  if (empty) return <div className={css.empty}>{t('file.previewEmptyDocument')}</div>
  return (
    <div className={css.root} data-kind={parsed.kind}>
      {parsed.sections.map((section, index) => (
        <section className={css.section} key={index}>
          {/* A Word body is one unlabeled section; slides and sheets are numbered or named. */}
          {parsed.kind === 'docx' ? null : (
            <div className={css.sectionLabel}>
              {section.title ?? t('file.previewSlide', { index: String(index + 1) })}
            </div>
          )}
          {section.blocks.map((block, blockIndex) => <Block block={block} key={blockIndex} />)}
        </section>
      ))}
      {parsed.truncated && <div className={css.truncated}>{t('file.previewTruncated')}</div>}
    </div>
  )
}
