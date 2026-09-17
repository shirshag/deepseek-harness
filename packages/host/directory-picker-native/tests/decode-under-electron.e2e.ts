/**
 * Electron-runtime guard for the UTF-16 result reader. The folder dialog runs
 * in a child of the packaged Electron binary, and the reader it uses is the
 * one piece of this package whose failure mode is a PROCESS ABORT rather than
 * an exception: `koffi.view` builds an external ArrayBuffer over foreign
 * memory, which Electron forbids, so it kills the child (exit 134) after the
 * user has already chosen a folder. Every mocked-koffi test in this package
 * passes against that bug, so only a real out-of-process run can hold the
 * line. Skips where the Electron binary is unavailable.
 */

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const fixture = fileURLToPath(new URL('./fixtures/decode-under-electron.cjs', import.meta.url))

/** The cases the fixture decodes, in order — kept in step with it by assertion. */
const EXPECTED = [
  'C:\\Users\\shirs\\projects',
  'C:\\Program Files\\Gyaani Workspace',
  'C:\\选中\\directory',
  'C:\\Ā\\work',
  'C:\\emoji\\🚀\\repo',
  `C:\\${'segment\\'.repeat(400)}end`,
]

/**
 * Resolve the Electron binary through the desktop app that depends on it, so
 * this package needs no dependency of its own on Electron.
 * @returns the binary path, or undefined when it is not installed.
 */
function electronBinary(): string | undefined {
  try {
    const desktop = createRequire(fileURLToPath(new URL('../../../../apps/desktop/package.json', import.meta.url)))
    const binary = desktop('electron') as unknown
    return typeof binary === 'string' && existsSync(binary) ? binary : undefined
  } catch {
    // Electron is not installed in this checkout; the suite self-skips below.
    return undefined
  }
}

const electron = electronBinary()

describe.skipIf(electron === undefined)('the result reader under the Electron runtime', () => {
  it('decodes every path shape the dialog can return', () => {
    const stdout = execFileSync(electron as string, [fixture, 'string16'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 30_000,
    })
    expect(JSON.parse(stdout)).toEqual(EXPECTED)
  }, 60_000)

  // Pins the reason the shipped reader cannot go back to `koffi.view`: under
  // Electron that call does not throw, it takes the process down, which is
  // exactly why the failure reached users as a worker that "exited before
  // reporting a result".
  it('proves the removed reader aborts the runtime instead of throwing', () => {
    let status: number | undefined
    try {
      execFileSync(electron as string, [fixture, 'view'], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    } catch (error: unknown) {
      status = (error as { status?: number }).status
    }
    expect(status).not.toBe(0)
    expect(status).toBeDefined()
  }, 60_000)
})
