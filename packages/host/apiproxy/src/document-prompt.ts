/**
 * Admit browser-uploaded office documents into the session workspace.
 * @module @gyaani/dsh-host-apiproxy/document-prompt
 */

import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve, sep } from 'node:path'
import { AttachmentError } from '@gyaani/dsh-attachment'
import type { ContentBlock } from '@gyaani/dsh-llm'

/** Filename suffixes the composer may upload for analysis. */
export const DOCUMENT_EXTENSIONS = ['.docx', '.dotx', '.pptx', '.xlsx', '.csv'] as const

/** Per-file byte ceiling for one uploaded document. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024

/** Maximum document parts in one prompt. */
export const MAX_DOCUMENTS_PER_MESSAGE = 10

/** Workspace-relative directory that receives uploaded documents. */
export const UPLOADS_DIR = 'uploads'

/** One browser-submitted document part after schema validation. */
export interface DocumentPromptPart {
  type: 'file'
  name: string
  mediaType: string
  data: string
}

/**
 * Whether a display name is an admitted office or CSV upload.
 * @param name - browser filename, possibly with a path prefix.
 * @returns true when the suffix is in {@link DOCUMENT_EXTENSIONS}.
 */
export function isDocumentFileName(name: string): boolean {
  const ext = extname(basename(name)).toLowerCase()
  return (DOCUMENT_EXTENSIONS as readonly string[]).includes(ext)
}

/**
 * Decode one canonical base64 payload.
 * @param value - browser-submitted base64.
 * @returns the decoded bytes.
 */
export function decodeDocumentBase64(value: string): Uint8Array {
  const decoded = Buffer.from(value, 'base64')
  if (value.length === 0 || decoded.toString('base64') !== value) {
    throw new AttachmentError('Document upload is not canonical base64.', 'INVALID_DOCUMENT_BASE64')
  }
  return new Uint8Array(decoded)
}

/**
 * Write uploaded documents under `{cwd}/uploads` and describe each path.
 * @param cwd - session workspace root.
 * @param parts - document prompt parts in submit order.
 * @returns one text content block per saved file.
 */
export async function savePromptDocuments(
  cwd: string,
  parts: readonly DocumentPromptPart[],
): Promise<ContentBlock[]> {
  if (parts.length > MAX_DOCUMENTS_PER_MESSAGE) {
    throw new AttachmentError('Prompt exceeds the configured document-count limit.', 'TOO_MANY_DOCUMENTS')
  }
  const root = resolve(cwd)
  const destDir = join(root, UPLOADS_DIR)
  await mkdir(destDir, { recursive: true })
  const blocks: ContentBlock[] = []
  for (const part of parts) {
    if (!isDocumentFileName(part.name)) {
      throw new AttachmentError('Only DOCX, PPTX, XLSX, and CSV uploads are accepted.', 'INVALID_DOCUMENT')
    }
    const bytes = decodeDocumentBase64(part.data)
    if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
      throw new AttachmentError('A document exceeds the configured byte limit.', 'DOCUMENT_TOO_LARGE')
    }
    const saved = await uniqueUploadPath(destDir, part.name)
    await writeFile(saved, bytes)
    const relative = `${UPLOADS_DIR}/${basename(saved)}`.replaceAll('\\', '/')
    const skill = skillHint(part.name)
    blocks.push({
      type: 'text',
      text: `Attached file saved at ${relative} (${bytes.byteLength} bytes). Load the ${skill} skill and analyze that workspace path.`,
    })
  }
  return blocks
}

/**
 * Pick the office skill that owns a saved filename.
 * @param name - original or sanitized filename.
 * @returns a skill catalog name.
 */
export function skillHint(name: string): string {
  switch (extname(basename(name)).toLowerCase()) {
    case '.docx':
    case '.dotx':
      return 'docx'
    case '.pptx':
      return 'pptx'
    default:
      return 'xlsx'
  }
}

async function uniqueUploadPath(destDir: string, rawName: string): Promise<string> {
  const safe = sanitizeUploadName(rawName)
  const dest = join(destDir, safe)
  assertInside(destDir, dest)
  if (!await exists(dest)) return dest
  const ext = extname(safe)
  const stem = safe.slice(0, safe.length - ext.length)
  for (let n = 1; n < 1000; n += 1) {
    const candidate = join(destDir, `${stem}-${n}${ext}`)
    assertInside(destDir, candidate)
    if (!await exists(candidate)) return candidate
  }
  throw new AttachmentError('Could not allocate a unique upload name.', 'INVALID_DOCUMENT')
}

function sanitizeUploadName(name: string): string {
  const base = basename(name).replace(/[^\w.\- ()[\]]+/g, '_')
  const trimmed = base.trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..') {
    throw new AttachmentError('Document name is empty after sanitization.', 'INVALID_DOCUMENT')
  }
  if (!isDocumentFileName(trimmed)) {
    throw new AttachmentError('Only DOCX, PPTX, XLSX, and CSV uploads are accepted.', 'INVALID_DOCUMENT')
  }
  return trimmed
}

function assertInside(root: string, target: string): void {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  if (target !== root && !target.startsWith(prefix)) {
    throw new AttachmentError('Document path escaped the workspace uploads directory.', 'INVALID_DOCUMENT')
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error: unknown) {
    if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}
