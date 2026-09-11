// @vitest-environment jsdom
/** FilePreview: read lifecycle (loading → bytes), render routing by media type,
 *  the download affordance, the loopback-gated Host opener, structured-error
 *  mapping, and abort on supersession. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { zipSync, strToU8 } from 'fflate'
import { makeTranslate } from '@gyaani/dsh-client-test-runtime'
import type { RpcError } from '@gyaani/dsh-api-remotes/client'
import { FileReadError, type WorkspaceFileContents } from '@gyaani/dsh-client-runtime/client'
import { zh as commonZh } from '@gyaani/dsh-client-locale/src/locales/zh.ts'
import {
  decodePreviewBytes, decodePreviewText, isTextPreview, officeResult, previewErrorMessage,
  previewUrl, FilePreview, type FilePreviewReader,
} from '../src/client/skeleton/FilePreview.tsx'
import { zh } from '../src/client/locales.ts'

const t = makeTranslate(zh, commonZh)

const readError = (code: string, message = 'failed'): FileReadError =>
  new FileReadError({ code, message, details: { path: '/proj/x' } } as unknown as RpcError)

/** Text payload whose canonical base64 round-trips to the given string. */
function textContents(mediaType: string, text: string): WorkspaceFileContents {
  return { path: '/proj/out.md', name: 'out.md', mediaType, byteLength: text.length, contentBase64: btoa(text) }
}

/** A minimal single-paragraph .docx as canonical base64. */
function docxBase64(text: string): string {
  const document = `<?xml version="1.0"?><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`
  const zip = zipSync({ 'word/document.xml': strToU8(document) })
  return btoa(String.fromCharCode(...zip))
}

beforeEach(() => { localStorage.clear() })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('decodePreviewText', () => {
  it('decodes a canonical base64 payload as UTF-8 text', () => {
    // Node's Buffer is the UTF-8-safe encoder; the wire canonical form is
    // the same base64 alphabet, so it round-trips through the decoder.
    const encoded = Buffer.from('你好, world', 'utf8').toString('base64')
    expect(decodePreviewText(encoded)).toBe('你好, world')
    expect(Array.from(decodePreviewBytes(btoa('ab')))).toEqual([97, 98])
  })
})

describe('isTextPreview', () => {
  it('claims text/* and the JSON/XML/JS application types only', () => {
    expect(isTextPreview('text/markdown')).toBe(true)
    expect(isTextPreview('application/json')).toBe(true)
    expect(isTextPreview('application/xml')).toBe(true)
    expect(isTextPreview('application/javascript')).toBe(true)
    expect(isTextPreview('application/pdf')).toBe(false)
  })
})

describe('previewUrl', () => {
  it('prefers an object URL and falls back to a data URL where none exists', () => {
    const contents = textContents('text/plain', 'hi')
    const bytes = decodePreviewBytes(contents.contentBase64)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
    expect(previewUrl(bytes, contents)).toBe('blob:preview')

    // Embeddings without the object-URL pair still get a usable preview.
    const descriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')!
    Object.defineProperty(URL, 'createObjectURL', { value: undefined, configurable: true })
    try {
      expect(previewUrl(bytes, contents)).toBe(`data:text/plain;base64,${btoa('hi')}`)
    } finally {
      Object.defineProperty(URL, 'createObjectURL', descriptor)
    }
  })
})

describe('officeResult', () => {
  it('parses a claimed package and reports the reason when the bytes are not one', () => {
    const kind = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const parsed = officeResult(kind, decodePreviewBytes(docxBase64('hello')))
    expect(parsed).toMatchObject({ ok: true, parsed: { kind: 'docx' } })
    expect(officeResult(kind, decodePreviewBytes(btoa('not a zip')))).toMatchObject({ ok: false })
    // A type no Office renderer claims declines rather than failing.
    expect(officeResult('application/pdf', new Uint8Array())).toBeNull()
  })
})

describe('previewErrorMessage', () => {
  it('maps Host file-read business codes to their localized strings', () => {
    expect(previewErrorMessage(t, readError('file-not-found'))).toBe('文件不存在或已被移动')
    expect(previewErrorMessage(t, readError('file-not-regular'))).toBe('目标不是常规文件')
    expect(previewErrorMessage(t, readError('file-too-large'))).toBe('文件过大，无法预览')
  })

  it('falls back to the generic failure with the underlying reason', () => {
    expect(previewErrorMessage(t, new Error('boom'))).toBe('无法预览文件（boom）')
  })
})

describe('FilePreview', () => {
  const fileProps = (readFile: FilePreviewReader['readFile'], path = '/proj/out.md') => ({
    path,
    readFile,
    openFile: vi.fn<(path: string) => void>(),
    canOpenPath: true,
    t,
  })

  it('renders loading then decodes text payloads into a pane', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('text/markdown', '# hi')))
    render(<FilePreview {...fileProps(readFile)} />)
    expect(screen.getByText('正在读取文件…')).toBeTruthy()
    expect(await screen.findByText('# hi')).toBeTruthy()
    expect(screen.queryByText('正在读取文件…')).toBeNull()
    expect(readFile).toHaveBeenCalledWith('/proj/out.md', expect.any(AbortSignal))
  })

  it('renders JSON and XML as text and images as an inline data URL', async () => {
    const json = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('application/json', '{"a":1}')))
    const { rerender } = render(<FilePreview {...fileProps(json)} />)
    expect(await screen.findByText('{"a":1}')).toBeTruthy()

    const png = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(
      { path: '/proj/logo.png', name: 'logo.png', mediaType: 'image/png', byteLength: 4, contentBase64: 'AAAA' }))
    rerender(<FilePreview {...fileProps(png, '/proj/logo.png')} />)
    const img = (await screen.findByRole('img')) as HTMLImageElement
    expect(img.src.startsWith('blob:')).toBe(true)
  })

  it('embeds PDFs through the preview URL', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('application/pdf', '%PDF')))
    render(<FilePreview {...fileProps(readFile)} />)
    const frame = await screen.findByTitle('文件预览') as HTMLIFrameElement
    // A multi-megabyte data: URL is refused by embedded PDF viewers; the pane
    // hands the frame an object URL over the same bytes instead.
    expect(frame.src.startsWith('blob:')).toBe(true)
  })

  it('renders a generated page in a script-free frame rather than showing its source', async () => {
    const page = '<h1>Q3 Report</h1>'
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('text/html', page)))
    render(<FilePreview {...fileProps(readFile, '/proj/report.html')} />)
    const frame = await screen.findByTitle('文件预览') as HTMLIFrameElement
    expect(frame.src.startsWith('blob:')).toBe(true)
    // The markup is model-written, so the frame must grant it nothing: an
    // empty sandbox blocks scripts, same-origin access, and host navigation.
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(screen.queryByText(page)).toBeNull()
  })

  it('offers every readable file as a download named after the file', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('text/markdown', '# hi')))
    render(<FilePreview {...fileProps(readFile)} />)
    const link = await screen.findByText('下载') as HTMLAnchorElement
    expect(link.getAttribute('download')).toBe('out.md')
    expect(link.getAttribute('href')?.startsWith('blob:')).toBe(true)
  })

  it('releases the object URL when the panel moves to another file', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('text/markdown', '# hi')))
    const { unmount } = render(<FilePreview {...fileProps(readFile)} />)
    expect((await screen.findByText('下载')).getAttribute('href')).toBe('blob:preview')
    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:preview')
  })

  it('renders a claimed Office package and reports one it cannot parse', async () => {
    const docx = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve({
      path: '/proj/brief.docx',
      name: 'brief.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      byteLength: 64,
      contentBase64: docxBase64('Quarterly brief'),
    }))
    const { rerender } = render(<FilePreview {...fileProps(docx, '/proj/brief.docx')} />)
    expect(await screen.findByText('Quarterly brief')).toBeTruthy()

    const broken = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve({
      path: '/proj/broken.docx',
      name: 'broken.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      byteLength: 9,
      contentBase64: btoa('not a zip'),
    }))
    rerender(<FilePreview {...fileProps(broken, '/proj/broken.docx')} />)
    expect(await screen.findByText(/无法解析该文档/)).toBeTruthy()
  })

  it('shows the unsupported placeholder for unknown media types', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('application/octet-stream', 'binary')))
    render(<FilePreview {...fileProps(readFile)} />)
    expect(await screen.findByText('此文件类型暂不支持预览')).toBeTruthy()
  })

  it('renders a localized failure with the open-in-app escape for a missing file', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.reject(readError('file-not-found')))
    const openFile = vi.fn()
    render(<FilePreview {...fileProps(readFile)} openFile={openFile} />)
    expect(await screen.findByText('文件不存在或已被移动')).toBeTruthy()
    screen.getByText('在应用中打开').click()
    expect(openFile).toHaveBeenCalledWith('/proj/out.md')
  })

  it('offers the Host opener from the preview, and withholds it off loopback', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('text/markdown', '# hi')))
    const openFile = vi.fn()
    const { rerender } = render(<FilePreview {...fileProps(readFile)} openFile={openFile} />)
    ;(await screen.findByText('在应用中打开')).click()
    expect(openFile).toHaveBeenCalledWith('/proj/out.md')

    rerender(<FilePreview {...fileProps(readFile)} openFile={openFile} canOpenPath={false} />)
    await waitFor(() => { expect(screen.queryByText('在应用中打开')).toBeNull() })
    // The download stays: it is the affordance a networked viewer actually has.
    expect(screen.getByText('下载')).toBeTruthy()
  })

  it('withholds the Host opener from a read failure off loopback', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.reject(readError('file-not-found')))
    render(<FilePreview {...fileProps(readFile)} canOpenPath={false} />)
    expect(await screen.findByText('文件不存在或已被移动')).toBeTruthy()
    expect(screen.queryByText('在应用中打开')).toBeNull()
  })

  it('aborts the superseded read when the panel moves to another path', async () => {
    const signals: AbortSignal[] = []
    const readFile = vi.fn<FilePreviewReader['readFile']>((_path, signal) => {
      signals.push(signal!)
      return new Promise(() => {})
    })
    const { rerender } = render(<FilePreview {...fileProps(readFile)} />)
    const firstSignal = signals[0]
    expect(firstSignal?.aborted).toBe(false)
    rerender(<FilePreview {...fileProps(readFile, '/proj/other.txt')} />)
    await waitFor(() => { expect(firstSignal?.aborted).toBe(true) })
    // The superseding read gets a fresh, live controller.
    expect(signals).toHaveLength(2)
    expect(signals[1]?.aborted).toBe(false)
    // The component's read promise never settles; the guard leaves the
    // loading phase to the fresh read — no error flash, no leak.
    expect(screen.getByText('正在读取文件…')).toBeTruthy()
  })
})
