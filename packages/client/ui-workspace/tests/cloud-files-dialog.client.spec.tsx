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

/** Render the dialog with the supplied Knowledge Base service. */
function mount(service: KnowledgeBaseService = knowledgeBase()) {
  return render(
    <CloudFilesDialog
      open
      onClose={() => {}}
      sessionId={'s1' as never}
      api={api()}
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

    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    await screen.findByText('Available in this workspace')
    expect(signedUrl).toHaveBeenCalledWith({ blobUrl: 'https://store.example.com/c/d1_handbook.pdf' })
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
