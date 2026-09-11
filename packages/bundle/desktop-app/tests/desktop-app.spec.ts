/**
 * The bundle's substance is its patch file: it must remove every browser
 * carrier row and select the IPC carrier, because the desktop shell starts no
 * listener and the renderer has no HTTP origin to reach one on.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as yaml from 'js-yaml'
import { Context } from '@gyaani/cordis'
import { entryListSchema } from '@gyaani/cordis-plugin-include'
import { apply, inject, name } from '../src/invariant.ts'

const root = fileURLToPath(new URL('..', import.meta.url))

/** Every row the patch names, whether it edits one or inserts one. */
function patchRows(): Record<string, unknown>[] {
  const parsed = yaml.load(readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8'), { schema: entryListSchema })
  if (!Array.isArray(parsed)) throw new TypeError('desktop patch must parse to a patch list')
  return parsed.flatMap((patch): Record<string, unknown>[] => {
    const row = patch as Record<string, unknown>
    const inserted = row.insert
    return Array.isArray(inserted) ? inserted as Record<string, unknown>[] : [row]
  })
}

describe('dsh-desktop-app bundle', () => {
  it('declares a parseable patch list through the dsh.bundle.patch manifest field', () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(patchRows().length).toBeGreaterThan(0)
  })

  it('disables every browser carrier row and selects the IPC carrier with no trusted authority', () => {
    const rows = patchRows()
    const disabled = rows.filter(row => row.disabled === true).map(row => row.id)
    // Each of these serves or announces an HTTP origin the desktop has none of.
    expect(disabled).toEqual(expect.arrayContaining(['webserver', 'web-runtime', 'web-startup', 'client-hmr']))
    const connection = rows.find(row => row.id === 'connection')
    expect(connection?.config).toMatchObject({ carrier: 'ipc', trustedHosts: [] })
    // The native picker replaces the automatic one, which resolves to a
    // browser download prompt without a page origin to prompt from.
    expect(rows.find(row => row.name === '@gyaani/dsh-host-directory-picker-native')).toBeDefined()
  })

  it('registers the package invariant companion', async () => {
    const ctx = new Context()
    const installed: string[] = []
    let install: ((target: Context) => void) | undefined
    ctx.provide('invariants', {
      register: (packageName: string, installer: (target: Context) => void) => {
        installed.push(packageName)
        install = installer
        return () => {}
      },
    } as never)
    expect(name).toBe('desktop-app-bundle-invariant')
    expect(inject).toEqual(['invariants'])
    await expect(apply(ctx)).resolves.toBeTypeOf('function')
    expect(installed).toEqual(['@gyaani/dsh-desktop-app'])
    // The bundle only rewrites Loader rows, so its installer asserts nothing;
    // each mounted package owns the relationships those rows create.
    expect(() => { install?.(ctx) }).not.toThrow()
    await ctx.fiber.dispose()
  })
})
