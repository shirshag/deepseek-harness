// @vitest-environment jsdom
/** FilePreview: read lifecycle (loading → bytes), render routing by media type,
 *  structured-error mapping, abort on supersession, and the open-in-app action. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@gyaani/dsh-client-test-runtime'
import type { RpcError } from '@gyaani/dsh-api-remotes/client'
import { FileReadError, type WorkspaceFileContents } from '@gyaani/dsh-client-runtime/client'
import { zh as commonZh } from '@gyaani/dsh-client-locale/src/locales/zh.ts'
import {
  decodePreviewText, previewErrorMessage, FilePreview,
  type FilePreviewReader,
} from '../src/client/skeleton/FilePreview.tsx'
import { zh } from '../src/client/locales.ts'

const t = makeTranslate(zh, commonZh)

const readError = (code: string, message = 'failed'): FileReadError =>
  new FileReadError({ code, message, details: { path: '/proj/x' } } as unknown as RpcError)

/** Text payload whose canonical base64 round-trips to the given string. */
function textContents(mediaType: string, text: string): WorkspaceFileContents {
  return { path: '/proj/out.md', name: 'out.md', mediaType, byteLength: text.length, contentBase64: btoa(text) }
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
    expect(img.src).toBe('data:image/png;base64,AAAA')
  })

  it('embeds PDFs through a data-URL frame', async () => {
    const readFile = vi.fn<FilePreviewReader['readFile']>(() => Promise.resolve(textContents('application/pdf', '%PDF')))
    render(<FilePreview {...fileProps(readFile)} />)
    const frame = await screen.findByTitle('文件预览') as HTMLIFrameElement
    expect(frame.src).toBe('data:application/pdf;base64,' + btoa('%PDF'))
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
