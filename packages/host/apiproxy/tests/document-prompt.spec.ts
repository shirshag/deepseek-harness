import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AttachmentError } from '@gyaani/dsh-attachment'
import {
  isDocumentFileName, savePromptDocuments, skillHint,
} from '../src/document-prompt.ts'

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

describe('document prompt admission', () => {
  it('classifies office and csv names and picks the owning skill', () => {
    expect(isDocumentFileName('a.docx')).toBe(true)
    expect(isDocumentFileName('dir/b.XLSX')).toBe(true)
    expect(isDocumentFileName('notes.pdf')).toBe(false)
    expect(skillHint('slides.pptx')).toBe('pptx')
    expect(skillHint('table.csv')).toBe('xlsx')
  })

  it('writes unique files under uploads and describes the workspace path', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-doc-prompt-'))
    const first = await savePromptDocuments(cwd, [{
      type: 'file', name: 'Report.csv', mediaType: 'text/csv', data: b64('a,b\n1,2\n'),
    }])
    expect(first).toEqual([{
      type: 'text',
      text: 'Attached file saved at uploads/Report.csv (8 bytes). Load the xlsx skill and analyze that workspace path.',
    }])
    expect(await readFile(join(cwd, 'uploads', 'Report.csv'), 'utf8')).toBe('a,b\n1,2\n')

    const second = await savePromptDocuments(cwd, [{
      type: 'file', name: 'Report.csv', mediaType: 'text/csv', data: b64('x'),
    }])
    expect(second[0]).toMatchObject({
      type: 'text',
      text: 'Attached file saved at uploads/Report-1.csv (1 bytes). Load the xlsx skill and analyze that workspace path.',
    })
  })

  it('refuses a non-office name and a missing workspace write is not attempted', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-doc-prompt-'))
    await writeFile(join(cwd, 'keep.txt'), 'ok')
    await expect(savePromptDocuments(cwd, [{
      type: 'file', name: 'secret.exe', mediaType: 'application/octet-stream', data: b64('x'),
    }])).rejects.toBeInstanceOf(AttachmentError)
  })
})
