import { describe, expect, it } from 'vitest'
import { parseListBlobsResponse, unescapeXml } from '../src/xml.ts'

const LISTING = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<EnumerationResults>',
  '<Blobs>',
  '<Blob><Name>docs/read&amp;me.txt</Name><Properties>',
  '<Content-Length>128</Content-Length><Etag>&quot;0x8D1&quot;</Etag>',
  '<Last-Modified>Tue, 25 Aug 2026 10:00:00 GMT</Last-Modified>',
  '</Properties></Blob>',
  '<Blob><Name>docs/plain.txt</Name><Properties></Properties></Blob>',
  '<BlobPrefix>docs/sub/</BlobPrefix>',
  '</Blobs>',
  '<NextMarker>marker%2F1</NextMarker>',
  '</EnumerationResults>',
].join('\n')

describe('unescapeXml', () => {
  it('decodes the five predefined entities with &amp; last', () => {
    expect(unescapeXml('&lt;a&gt; &quot;b&quot; &apos;c&apos; &amp;&lt;')).toBe('<a> "b" \'c\' &<')
  })
})

describe('parseListBlobsResponse', () => {
  it('extracts blobs with metadata, prefixes, and the continuation marker', () => {
    const page = parseListBlobsResponse(LISTING)
    expect(page.blobs).toEqual([
      {
        name: 'docs/read&me.txt',
        contentLength: 128,
        etag: '"0x8D1"',
        lastModified: 'Tue, 25 Aug 2026 10:00:00 GMT',
      },
      { name: 'docs/plain.txt' },
    ])
    expect(page.prefixes).toEqual(['docs/sub/'])
    expect(page.nextMarker).toBe('marker%2F1')
  })

  it('omits the continuation marker when absent or empty', () => {
    const noMarker = LISTING.replace(/<NextMarker>[^<]*<\/NextMarker>/, '')
    expect(parseListBlobsResponse(noMarker).nextMarker).toBeUndefined()
    expect(parseListBlobsResponse('<EnumerationResults><Blobs></Blobs><NextMarker></NextMarker></EnumerationResults>').nextMarker)
      .toBeUndefined()
  })

  it('ignores non-finite content lengths', () => {
    const page = parseListBlobsResponse(
      '<Blobs><Blob><Name>x</Name><Properties><Content-Length>abc</Content-Length></Properties></Blob></Blobs>',
    )
    expect(page.blobs[0]).toEqual({ name: 'x' })
  })

  it('normalizes prefixes that lack a trailing slash', () => {
    const page = parseListBlobsResponse('<Blobs><BlobPrefix>docs/sub</BlobPrefix></Blobs>')
    expect(page.prefixes).toEqual(['docs/sub/'])
  })

  it('reads the Name element of a hierarchical-namespace BlobPrefix block', () => {
    const page = parseListBlobsResponse(
      '<Blobs><BlobPrefix><Name>docs/</Name><Properties><ResourceType>directory</ResourceType>'
      + '<Content-Length>0</Content-Length></Properties></BlobPrefix></Blobs>',
    )
    expect(page.prefixes).toEqual(['docs/'])
  })

  it('throws when a Blob block lacks a Name element', () => {
    expect(() => parseListBlobsResponse('<Blobs><Blob><Properties></Properties></Blob></Blobs>')).toThrow(/<Name> element is missing/)
  })
})
