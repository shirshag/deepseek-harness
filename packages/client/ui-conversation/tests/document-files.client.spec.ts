// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  classifyComposerFile, documentMediaType, documentPreviewUrl,
} from '../src/client/document-files.ts'

describe('composer document classification', () => {
  it('accepts images, office names without a MIME type, and csv MIME', () => {
    expect(classifyComposerFile(new File([Uint8Array.of(1)], 'a.png', { type: 'image/png' }))).toBe('image')
    expect(classifyComposerFile(new File([Uint8Array.of(1)], 'notes.docx'))).toBe('document')
    expect(classifyComposerFile(new File([Uint8Array.of(1)], 'deck.pptx'))).toBe('document')
    expect(classifyComposerFile(new File([Uint8Array.of(1)], 'book.xlsx'))).toBe('document')
    expect(classifyComposerFile(new File(['a,b'], 't.csv', { type: 'text/csv' }))).toBe('document')
    expect(classifyComposerFile(new File([Uint8Array.of(1)], 'x.pdf'))).toBeNull()
  })

  it('fills a media type from the suffix when the browser leaves it empty', () => {
    expect(documentMediaType(new File([Uint8Array.of(1)], 'a.xlsx'))).toContain('spreadsheetml')
    expect(documentPreviewUrl('q.csv')).toContain('image/svg+xml')
  })
})
