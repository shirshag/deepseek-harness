/**
 * Parser for the Azure Blob service `List Blobs` XML response. The listing
 * payload is a small fixed vocabulary (blob blocks, prefix blocks, and the
 * continuation marker), so targeted extraction with entity unescaping replaces
 * a general XML dependency.
 * @module @gyaani/dsh-blob-store-azure/xml
 */

/** One `<Blob>` element of a listing response, with backend-reported metadata. */
export interface RawBlob {
  readonly name: string
  readonly contentLength?: number
  readonly etag?: string
  readonly lastModified?: string
}

/** Parsed `List Blobs` response body. */
export interface RawListPage {
  /** Concrete blobs at the listed level. */
  readonly blobs: readonly RawBlob[]
  /** One-level common prefixes ("directories"), each ending with `/`. */
  readonly prefixes: readonly string[]
  /** Continuation marker for the next page; absent when this is the last page. */
  readonly nextMarker?: string
}

/** Decode the five predefined XML entities Azure's responses use. */
export function unescapeXml(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
}

/**
 * Parse one `List Blobs` response body.
 * @param xml - the raw response text.
 * @returns the blob entries, prefixes, and continuation marker.
 */
export function parseListBlobsResponse(xml: string): RawListPage {
  const blobs = [...xml.matchAll(/<Blob>[\s\S]*?<\/Blob>/g)]
    .map(match => rawBlob(match[0].slice('<Blob>'.length, -'</Blob>'.length)))
  const prefixes = [...xml.matchAll(/<BlobPrefix>[\s\S]*?<\/BlobPrefix>/g)]
    .map(match => withTrailingSlash(prefixName(match[0].slice('<BlobPrefix>'.length, -'</BlobPrefix>'.length))))
  const markerMatch = /<NextMarker>[\s\S]*?<\/NextMarker>/.exec(xml)
  const nextMarker = markerMatch === null
    ? undefined
    : unescapeXml(markerMatch[0].slice('<NextMarker>'.length, -'</NextMarker>'.length))
  return {
    blobs,
    prefixes,
    ...(nextMarker !== undefined && nextMarker !== '' ? { nextMarker } : {}),
  }
}

/**
 * Read a `<BlobPrefix>` name. Hierarchical-namespace accounts wrap the name in
 * a `<Name>` element alongside a `<Properties>` block, while flat accounts may
 * carry the bare text, so the element wins whenever it is present.
 */
function prefixName(block: string): string {
  return text(block, 'Name') ?? unescapeXml(block)
}

/** Normalize a prefix name to exactly one trailing slash. */
function withTrailingSlash(name: string): string {
  return name.endsWith('/') ? name : `${name}/`
}

/** Project one `<Blob>` block onto its metadata, dropping absent fields. */
function rawBlob(block: string): RawBlob {
  const name = requiredText(block, 'Name')
  const length = numberText(block, 'Content-Length')
  const etag = text(block, 'Etag')
  const lastModified = text(block, 'Last-Modified')
  return {
    name,
    ...(length === undefined ? {} : { contentLength: length }),
    ...(etag === undefined ? {} : { etag }),
    ...(lastModified === undefined ? {} : { lastModified }),
  }
}

/** Extract one optional element's unescaped text. */
function text(block: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block)
  const value = match?.[1]
  return value === undefined ? undefined : unescapeXml(value)
}

/** Extract one optional numeric element. */
function numberText(block: string, tag: string): number | undefined {
  const value = text(block, tag)
  if (value === undefined) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Extract one required element's unescaped text; a missing Name is a provider defect. */
function requiredText(block: string, tag: string): string {
  const value = text(block, tag)
  if (value === undefined) throw new Error(`Azure Blob listing: <${tag}> element is missing.`)
  return value
}
