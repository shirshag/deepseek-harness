/** Composer classification for office and CSV uploads. */

/** Image MIME types the existing raster attachment path already admits. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** Filename suffixes admitted as workspace document uploads. */
const DOCUMENT_EXTENSIONS = new Set(['.docx', '.dotx', '.pptx', '.xlsx', '.csv'])

/** Browser MIME types that map to an admitted document even without a suffix. */
const DOCUMENT_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'application/csv',
])

/** Per-file byte ceiling for one uploaded document (matches the host). */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024

/** Maximum document drafts in one prompt (matches the host). */
export const MAX_DOCUMENTS_PER_MESSAGE = 10

/** Hidden file-input accept list for the composer picker. */
export const COMPOSER_FILE_ACCEPT = [
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.docx', '.dotx', '.pptx', '.xlsx', '.csv',
].join(',')

/** Draft kind the composer rail can hold. */
export type ComposerFileKind = 'image' | 'document'

/**
 * Classify one browser File for composer intake.
 * @param file - the dropped, pasted, or picked file.
 * @returns image, document, or null when the type is refused.
 */
export function classifyComposerFile(file: File): ComposerFileKind | null {
  if (IMAGE_TYPES.has(file.type)) return 'image'
  const ext = extensionOf(file.name)
  if (DOCUMENT_EXTENSIONS.has(ext)) return 'document'
  if (DOCUMENT_TYPES.has(file.type)) return 'document'
  return null
}

/**
 * Build a rail thumbnail for a non-image document.
 * @param name - display filename.
 * @returns a data URL SVG showing the suffix.
 */
export function documentPreviewUrl(name: string): string {
  const ext = extensionOf(name).slice(1).toUpperCase() || 'FILE'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="8" fill="#4D6BFE"/><text x="32" y="38" text-anchor="middle" fill="white" font-size="12" font-family="sans-serif">${escapeXml(ext)}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/**
 * MIME type to send with a document prompt part.
 * @param file - the browser file.
 * @returns a non-empty media type string.
 */
export function documentMediaType(file: File): string {
  if (file.type !== '') return file.type
  switch (extensionOf(file.name)) {
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case '.dotx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.template'
    case '.pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case '.csv':
      return 'text/csv'
    default:
      return 'application/octet-stream'
  }
}

function extensionOf(name: string): string {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
  const base = slash === -1 ? name : name.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot).toLowerCase()
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
