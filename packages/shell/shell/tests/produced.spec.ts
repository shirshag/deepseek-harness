import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { producedBetween, snapshotWorkspace } from '../src/produced.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-produced-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Stamps are size+mtime, so a rewrite needs a distinguishable mtime. */
async function rewrite(path: string, text: string): Promise<void> {
  await writeFile(path, text)
}

describe('produced-file census', () => {
  it('reports the files a run created or changed, and nothing it merely left alone', async () => {
    await writeFile(join(root, 'untouched.txt'), 'same')
    await writeFile(join(root, 'edited.txt'), 'before')
    const before = await snapshotWorkspace(root)

    await writeFile(join(root, 'report.xlsx'), 'new')
    await rewrite(join(root, 'edited.txt'), 'after the run')

    const produced = producedBetween(before, await snapshotWorkspace(root))
    expect(produced).toContain('report.xlsx')
    expect(produced).toContain('edited.txt')
    expect(produced).not.toContain('untouched.txt')
  })

  it('descends into subdirectories but skips build and VCS trees', async () => {
    const before = await snapshotWorkspace(root)
    for (const dir of ['out', 'node_modules', '.git', '__pycache__']) {
      await mkdir(join(root, dir), { recursive: true })
      await writeFile(join(root, dir, 'deck.pptx'), 'x')
    }

    // Paths are reported slash-separated, so a Windows census matches the
    // model-facing spelling the rest of the UI uses.
    expect(producedBetween(before, await snapshotWorkspace(root))).toEqual(['out/deck.pptx'])
  })

  it('censuses nothing when there is no resolvable working directory', async () => {
    expect(producedBetween(await snapshotWorkspace(undefined), await snapshotWorkspace(root))).toEqual([])
    expect(await snapshotWorkspace(join(root, 'absent'))).toEqual(new Map())
  })

  it('orders the shallowest paths first, the ones a user recognizes', async () => {
    const before = await snapshotWorkspace(root)
    await mkdir(join(root, 'a', 'b'), { recursive: true })
    await writeFile(join(root, 'a', 'b', 'deep.docx'), 'x')
    await writeFile(join(root, 'a', 'mid.docx'), 'x')
    await writeFile(join(root, 'top.docx'), 'x')

    expect(producedBetween(before, await snapshotWorkspace(root)))
      .toEqual(['top.docx', 'a/mid.docx', 'a/b/deep.docx'])
  })
})
