// @vitest-environment jsdom
/**
 * CloudFilesDialog breadcrumb contract: a deep Knowledge Base path collapses
 * its trail to the root, one marker, and the two nearest locations instead of
 * wrapping into extra rows.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CloudEntry, IApiClient } from '@gyaani/dsh-client-connection/client'
import { CloudFilesDialog } from '../src/client/CloudFilesDialog.tsx'

afterEach(cleanup)

/** One folder entry under `parent`, named for its depth. */
function folder(parent: string, name: string): CloudEntry {
  return { kind: 'prefix', path: parent === '' ? `${name}/` : `${parent}/${name}/` } as CloudEntry
}

/** A cloud client that always answers with one child folder named for the next depth. */
function api(): Pick<IApiClient, 'cloud'> {
  const cloud = {
    list: async ({ path }: { path?: string }) => ({
      result: {
        ok: true as const,
        value: { entries: [folder(path ?? '', `level${String((path ?? '').split('/').filter(Boolean).length + 1)}`)] },
      },
    }),
    staged: async () => ({ result: { ok: true as const, value: { files: [] } } }),
  }
  return { cloud } as unknown as Pick<IApiClient, 'cloud'>
}

/** Names of the breadcrumb buttons currently rendered, in trail order. */
function trail(): string[] {
  return [...screen.getByLabelText('Knowledge Base path').querySelectorAll('button')].map(button => button.textContent ?? '')
}

describe('CloudFilesDialog breadcrumbs', () => {
  it('collapses a deep path to the root, a marker, and the two nearest locations', async () => {
    render(<CloudFilesDialog open onClose={() => {}} sessionId={'s1' as never} api={api()} onAddToMessage={() => true} />)
    await waitFor(() => { expect(screen.getByText('level1')).toBeTruthy() })

    for (const depth of [1, 2, 3, 4]) {
      fireEvent.click(screen.getByText(`level${String(depth)}`))
      await waitFor(() => { expect(screen.getByText(`level${String(depth + 1)}`)).toBeTruthy() })
    }

    expect(trail()).toEqual(['Knowledge Base', '…', 'level3', 'level4'])
  })

  it('keeps every location visible while the path is shallow', async () => {
    render(<CloudFilesDialog open onClose={() => {}} sessionId={'s1' as never} api={api()} onAddToMessage={() => true} />)
    await waitFor(() => { expect(screen.getByText('level1')).toBeTruthy() })
    fireEvent.click(screen.getByText('level1'))
    await waitFor(() => { expect(screen.getByText('level2')).toBeTruthy() })

    expect(trail()).toEqual(['Knowledge Base', 'level1'])
  })
})
