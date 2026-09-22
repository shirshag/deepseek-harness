// @vitest-environment jsdom
/**
 * CloudFilesDialog navigation contract: the Knowledge Base browser has exactly
 * two levels, so the trail is the root plus at most the open knowledge base,
 * and paging appends rather than replaces.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { IApiClient } from '@gyaani/dsh-client-connection/client'
import type {
  KnowledgeBaseId,
  KnowledgeBaseService,
  KnowledgeBaseSummary,
  KnowledgeDocument,
  KnowledgeDocumentId,
} from '@gyaani/dsh-client-knowledge-base/client'
import { CloudFilesDialog } from '../src/client/CloudFilesDialog.tsx'

afterEach(cleanup)

/** One listed knowledge base. */
function base(id: string, name: string, ingested = 1, total = 1): KnowledgeBaseSummary {
  return { id: id as KnowledgeBaseId, name, ingestedDocuments: ingested, totalDocuments: total }
}

/** One listed document inside `kbId`. */
function document(id: string, fileName: string, kbId = 'kb1'): KnowledgeDocument {
  return {
    id: id as KnowledgeDocumentId,
    knowledgeBaseId: kbId as KnowledgeBaseId,
    fileName,
    fileType: '.pdf',
    blobUrl: `https://store.example.com/c/${id}_${fileName}`,
    createdAt: '2026-09-01T00:00:00Z',
    ingestionStatus: 'ingested',
  }
}

/** A Knowledge Base service answering with one base holding one document. */
function knowledgeBase(overrides: Partial<KnowledgeBaseService> = {}): KnowledgeBaseService {
  return {
    tenant: () => ({ clientId: 'c1', orgId: 'o1' }),
    subscribe: () => () => {},
    listBases: async () => ({ items: [base('kb1', 'Policies')] }),
    listDocuments: async () => ({ items: [document('d1', 'handbook.pdf')] }),
    signedUrl: async () => 'https://store.example.com/c/d1?sig=s&sp=r&se=2099-01-01T00:00:00Z',
    ...overrides,
  }
}

/** A host API whose staging always succeeds. */
function api(): Pick<IApiClient, 'cloud'> {
  return {
    cloud: {
      staged: async () => ({ result: { ok: true as const, value: { files: [] } } }),
      stageSignedUrl: async () => ({
        result: { ok: true as const, value: { files: [{ source: 's', destination: 'kb/kb1/d1/handbook.pdf' }], totalBytes: 1 } },
      }),
    },
  } as unknown as Pick<IApiClient, 'cloud'>
}

/** Names of the breadcrumb buttons currently rendered, in trail order. */
function trail(): string[] {
  return [...screen.getByLabelText('Knowledge Base path').querySelectorAll('button')].map(button => button.textContent ?? '')
}

/** A host API whose staged read refuses, as a session with no staging seam does. */
function apiWithoutStaging(): Pick<IApiClient, 'cloud'> {
  return {
    cloud: {
      // Deferred on purpose. In the reported failure the listing effect
      // cleared the dialog error synchronously as it started, and the staged
      // refusal landed afterwards — which is why the banner won and stayed.
      // Resolving this immediately would let the clear happen last and hide
      // the very ordering the fix is about.
      staged: async () => {
        await new Promise((resolve) => { setTimeout(resolve, 0) })
        return {
          result: {
            ok: false as const,
            error: { code: 'internal', message: 'Workspace staging is not mounted for this session', details: {} },
          },
        }
      },
      stageSignedUrl: async () => ({
        result: { ok: false as const, error: { code: 'internal', message: 'no staging', details: {} } },
      }),
    },
  } as unknown as Pick<IApiClient, 'cloud'>
}

/** Render the dialog with the supplied Knowledge Base service. */
function mount(service: KnowledgeBaseService = knowledgeBase(), host: Pick<IApiClient, 'cloud'> = api()) {
  return render(
    <CloudFilesDialog
      open
      onClose={() => {}}
      sessionId={'s1' as never}
      api={host}
      knowledgeBase={service}
      onAddToMessage={() => true}
    />,
  )
}

describe('CloudFilesDialog', () => {
  it('opens on the knowledge base list and shows only the root in the trail', async () => {
    mount()
    await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
    expect(trail()).toEqual(['Knowledge Base'])
    expect(screen.getByText('1/1 ready')).toBeTruthy()
  })

  it('descends into one knowledge base and returns from the root crumb', async () => {
    mount()
    await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
    fireEvent.click(screen.getByText('Policies'))

    await waitFor(() => { expect(screen.getByText('handbook.pdf')).toBeTruthy() })
    expect(trail()).toEqual(['Knowledge Base', 'Policies'])

    const [rootCrumb] = screen.getByLabelText('Knowledge Base path').querySelectorAll('button')
    fireEvent.click(rootCrumb as Element)
    await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
    expect(trail()).toEqual(['Knowledge Base'])
  })

  it('appends the next page instead of replacing the listing', async () => {
    const listBases = vi.fn(async ({ page }: { page: number }) => (page === 1
      ? { items: [base('kb1', 'Policies')], nextPage: 2 }
      : { items: [base('kb2', 'Contracts')] }))
    mount(knowledgeBase({ listBases }))
    await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => { expect(screen.getByText('Contracts')).toBeTruthy() })

    expect(screen.getByText('Policies')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('reports a listing failure without leaving the loading state', async () => {
    mount(knowledgeBase({ listBases: async () => { throw new Error('the request was rejected') } }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('the request was rejected') })
  })

  it('waits for the tenant before listing anything', async () => {
    const listBases = vi.fn(async () => ({ items: [] }))
    mount(knowledgeBase({ tenant: () => undefined, listBases }))
    await waitFor(() => { expect(screen.getByText('Loading Knowledge Base files…')).toBeTruthy() })
    expect(listBases).not.toHaveBeenCalled()
  })

  it('stages a document through the host with the resolved signed URL', async () => {
    const signedUrl = vi.fn(async () => 'https://store.example.com/c/d1?sig=s&sp=r&se=2099-01-01T00:00:00Z')
    mount(knowledgeBase({ signedUrl }))
    await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
    fireEvent.click(screen.getByText('Policies'))
    await waitFor(() => { expect(screen.getByText('handbook.pdf')).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: 'Add to workspace' }))
    await screen.findByText('Available in this workspace')
    expect(signedUrl).toHaveBeenCalledWith({ blobUrl: 'https://store.example.com/c/d1_handbook.pdf' })
  })

  // The reported failure: a colleague opened the Knowledge Base on a packaged
  // build and got a red agent-preset banner. Listing is browser-side HTTP
  // against the admin API and shares nothing with the staged read, so a
  // session that can stage nothing must still browse.
  describe('a session whose preset mounts no workspace staging', () => {
    // Asserted on the opening list, without navigating. Descending re-runs the
    // listing effect, which clears the dialog error as it starts — so a click
    // here would wipe the very banner the test exists to catch.
    it('lists knowledge bases on open with no alert over them', async () => {
      mount(knowledgeBase(), apiWithoutStaging())
      await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
      // Let the deferred staged refusal land before concluding there is none.
      await new Promise((resolve) => { setTimeout(resolve, 5) })

      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByText('Policies')).toBeTruthy()
    })

    it('descends into a knowledge base and lists its documents', async () => {
      mount(knowledgeBase(), apiWithoutStaging())
      await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
      fireEvent.click(screen.getByText('Policies'))

      await waitFor(() => { expect(screen.getByText('handbook.pdf')).toBeTruthy() })
    })

    // Downloading hands the file to the PERSON and never touches the host, so
    // it works under every preset. Staging hands it to the AGENT, which is
    // what actually needs the seam — offering a control that always fails
    // would be worse than not offering it.
    it('offers the browser download but not the workspace copy', async () => {
      mount(knowledgeBase(), apiWithoutStaging())
      await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
      fireEvent.click(screen.getByText('Policies'))
      await waitFor(() => { expect(screen.getByText('handbook.pdf')).toBeTruthy() })

      expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Add to workspace' })).toBeNull()
    })

    it('resolves the signed URL in the browser and opens it, with no host call', async () => {
      const opened = vi.spyOn(window, 'open').mockReturnValue(null)
      const signedUrl = vi.fn(async () => 'https://store.example.com/c/d1?sig=s&sp=r')
      const host = apiWithoutStaging()
      const stage = vi.spyOn(host.cloud, 'stageSignedUrl')
      mount(knowledgeBase({ signedUrl }), host)
      await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
      fireEvent.click(screen.getByText('Policies'))
      await waitFor(() => { expect(screen.getByText('handbook.pdf')).toBeTruthy() })

      fireEvent.click(screen.getByRole('button', { name: 'Download' }))

      await waitFor(() => { expect(opened).toHaveBeenCalled() })
      expect(signedUrl).toHaveBeenCalledWith({ blobUrl: 'https://store.example.com/c/d1_handbook.pdf' })
      // The bytes never reach the host; that is what makes this preset-free.
      expect(stage).not.toHaveBeenCalled()
      opened.mockRestore()
    })

    it('lists what an earlier session already staged', async () => {
      const host = {
        cloud: {
          staged: async () => ({
            result: {
              ok: true as const,
              value: { files: [{ source: 's', destination: '.dsh-cloud/kb/kb1/d1/handbook.pdf' }] },
            },
          }),
          stageSignedUrl: async () => ({ result: { ok: true as const, value: { files: [], totalBytes: 0 } } }),
        },
      } as unknown as Pick<IApiClient, 'cloud'>
      mount(knowledgeBase(), host)

      await screen.findByText('Available in this workspace')
      expect(screen.getByText('handbook.pdf')).toBeTruthy()
    })

    // An unmounted dialog must not write state. The staged read is the one
    // call that can outlive the dialog, because it starts on open.
    it('drops a staged answer that arrives after the dialog closed', async () => {
      const host = apiWithoutStaging()
      const view = mount(knowledgeBase(), host)
      view.unmount()

      await new Promise((resolve) => { setTimeout(resolve, 5) })
      expect(screen.queryByRole('alert')).toBeNull()
    })

    // The rejecting arm of the same race: a staged read that throws after the
    // dialog closed must write no state either.
    it('drops a staged rejection that arrives after the dialog closed', async () => {
      const host = {
        cloud: {
          staged: async () => {
            await new Promise((resolve) => { setTimeout(resolve, 0) })
            throw new Error('transport closed')
          },
          stageSignedUrl: async () => ({ result: { ok: true as const, value: { files: [], totalBytes: 0 } } }),
        },
      } as unknown as Pick<IApiClient, 'cloud'>
      const view = mount(knowledgeBase(), host)
      view.unmount()

      await new Promise((resolve) => { setTimeout(resolve, 5) })
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('reports a non-Error download rejection as text rather than crashing', async () => {
      const opened = vi.spyOn(window, 'open').mockReturnValue(null)
      mount(knowledgeBase({ signedUrl: async () => { throw 'storage refused the request' } }), apiWithoutStaging())
      await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
      fireEvent.click(screen.getByText('Policies'))
      await waitFor(() => { expect(screen.getByText('handbook.pdf')).toBeTruthy() })

      fireEvent.click(screen.getByRole('button', { name: 'Download' }))

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toBe('storage refused the request')
      })
      expect(opened).not.toHaveBeenCalled()
      opened.mockRestore()
    })
  })

  it('surfaces a signed-URL failure as an alert', async () => {
    mount(knowledgeBase({ signedUrl: async () => { throw new Error('this document is not available for download yet') } }))
    await waitFor(() => { expect(screen.getByText('Policies')).toBeTruthy() })
    fireEvent.click(screen.getByText('Policies'))
    await waitFor(() => { expect(screen.getByText('handbook.pdf')).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('this document is not available for download yet')
    })
  })
})
