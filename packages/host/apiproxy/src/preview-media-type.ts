/**
 * Suffix → media type for in-app preview blobs. Only `host.readFile` consumes
 * this: the browser routes the preview pane by the media type it gets back, so
 * a suffix missing here renders as an undifferentiated download rather than as
 * the document it is. Nothing else in the harness infers content type from a
 * name — reads that matter to the model go through the real tools.
 * @module @gyaani/dsh-host-apiproxy/preview-media-type
 */

import { extname } from 'node:path'

/**
 * Text-ish suffixes the preview pane renders as source, keyed to the media
 * type the browser should see. Everything landing on `text/plain` is code or
 * config: the pane shows the bytes verbatim rather than refusing them.
 */
const PREVIEW_MEDIA_TYPES = new Map<string, string>([
  // Markup and documents the pane renders specially.
  ['.md', 'text/markdown'],
  ['.markdown', 'text/markdown'],
  ['.mdx', 'text/markdown'],
  ['.html', 'text/html'],
  ['.htm', 'text/html'],
  ['.xhtml', 'text/html'],
  ['.css', 'text/css'],
  ['.js', 'text/javascript'],
  ['.mjs', 'text/javascript'],
  ['.cjs', 'text/javascript'],
  ['.json', 'application/json'],
  ['.jsonc', 'application/json'],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
  ['.xml', 'application/xml'],
  ['.pdf', 'application/pdf'],

  // Raster and vector images.
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],

  // Office Open XML: the pane unzips these and renders the document itself.
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.dotx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.template'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.ppsx', 'application/vnd.openxmlformats-officedocument.presentationml.slideshow'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],

  // Legacy binary Office and OpenDocument: no in-app renderer, but a correct
  // type still gives the download the right name and handler.
  ['.doc', 'application/msword'],
  ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.odt', 'application/vnd.oasis.opendocument.text'],
  ['.odp', 'application/vnd.oasis.opendocument.presentation'],
  ['.ods', 'application/vnd.oasis.opendocument.spreadsheet'],
  ['.rtf', 'application/rtf'],
  ['.zip', 'application/zip'],

  // Source and configuration: previewed as plain text.
  ['.txt', 'text/plain'],
  ['.log', 'text/plain'],
  ['.text', 'text/plain'],
  ['.ts', 'text/plain'],
  ['.tsx', 'text/plain'],
  ['.jsx', 'text/plain'],
  ['.py', 'text/plain'],
  ['.rb', 'text/plain'],
  ['.go', 'text/plain'],
  ['.rs', 'text/plain'],
  ['.java', 'text/plain'],
  ['.kt', 'text/plain'],
  ['.swift', 'text/plain'],
  ['.c', 'text/plain'],
  ['.h', 'text/plain'],
  ['.cc', 'text/plain'],
  ['.cpp', 'text/plain'],
  ['.hpp', 'text/plain'],
  ['.cs', 'text/plain'],
  ['.php', 'text/plain'],
  ['.sh', 'text/plain'],
  ['.bash', 'text/plain'],
  ['.zsh', 'text/plain'],
  ['.ps1', 'text/plain'],
  ['.sql', 'text/plain'],
  ['.yml', 'text/plain'],
  ['.yaml', 'text/plain'],
  ['.toml', 'text/plain'],
  ['.ini', 'text/plain'],
  ['.cfg', 'text/plain'],
  ['.conf', 'text/plain'],
  ['.env', 'text/plain'],
  ['.patch', 'text/plain'],
  ['.diff', 'text/plain'],
])

/**
 * Best-effort media type from a path suffix, used only for preview blobs.
 * @param path - the host path being previewed.
 * @returns the mapped media type, or `application/octet-stream` when the
 * suffix is unknown — the pane then offers the download without a renderer.
 */
export function previewMediaType(path: string): string {
  return PREVIEW_MEDIA_TYPES.get(extname(path).toLowerCase()) ?? 'application/octet-stream'
}
