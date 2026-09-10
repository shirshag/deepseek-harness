/** previewMediaType: the suffix table the preview pane routes on. */
import { describe, expect, it } from 'vitest'
import { previewMediaType } from '../src/preview-media-type.ts'

describe('previewMediaType', () => {
  it('maps documents, images, and Office Open XML by suffix', () => {
    expect(previewMediaType('/p/readme.md')).toBe('text/markdown')
    expect(previewMediaType('/p/page.HTM')).toBe('text/html')
    expect(previewMediaType('/p/report.pdf')).toBe('application/pdf')
    expect(previewMediaType('/p/logo.png')).toBe('image/png')
    expect(previewMediaType('/p/photo.jpeg')).toBe('image/jpeg')
    expect(previewMediaType('/p/brief.docx'))
      .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(previewMediaType('/p/deck.pptx'))
      .toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect(previewMediaType('/p/model.xlsx'))
      .toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(previewMediaType('/p/legacy.ppt')).toBe('application/vnd.ms-powerpoint')
  })

  it('previews source and configuration suffixes as plain text', () => {
    for (const path of ['/p/a.ts', '/p/a.py', '/p/a.yaml', '/p/a.sql', '/p/a.diff']) {
      expect(previewMediaType(path)).toBe('text/plain')
    }
  })

  it('falls back to octet-stream for an unknown or absent suffix', () => {
    expect(previewMediaType('/p/blob.unknownext')).toBe('application/octet-stream')
    expect(previewMediaType('/p/Makefile')).toBe('application/octet-stream')
  })
})
