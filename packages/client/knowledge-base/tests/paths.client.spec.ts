/**
 * Path contract: every request path stays root-relative so the access service
 * resolves it beneath the deployment's API root and its prefix-escape guard
 * applies.
 */
import { describe, expect, it } from 'vitest'
import { resolveApiPath } from '@gyaani/dsh-client-access/client'
import { documentsPath, knowledgeBasesPath, storageSummaryPath } from '../src/client/paths.ts'
import type { KnowledgeBaseId } from '../src/client/types.ts'

const TENANT = { clientId: 'c1', orgId: 'o1' }
const API_ROOT = 'https://staging.gyaaniworkbot.com/api/gyaani'

describe('knowledge base paths', () => {
  it('lists an organization’s knowledge bases with page bounds', () => {
    expect(knowledgeBasesPath(TENANT, 2, 50))
      .toBe('/v1/clients/c1/organizations/o1/knowledge-bases?page=2&per_page=50')
  })

  it('lists one knowledge base’s documents with page bounds', () => {
    expect(documentsPath(TENANT, 'kb1' as KnowledgeBaseId, 1, 20))
      .toBe('/v1/clients/c1/knowledge-bases/kb1/documents?page=1&per_page=20')
  })

  it('names the only endpoint that mints signed URLs', () => {
    expect(storageSummaryPath()).toBe('/v1/organizations/storage-summary')
  })

  it('escapes identifiers so one cannot reshape the path', () => {
    expect(knowledgeBasesPath({ clientId: '../admin', orgId: 'o1' }, 1, 1))
      .toContain('/clients/..%2Fadmin/')
  })

  it.each([
    knowledgeBasesPath(TENANT, 1, 50),
    documentsPath(TENANT, 'kb1' as KnowledgeBaseId, 1, 50),
    storageSummaryPath(),
  ])('resolves %s beneath the deployment API root', (path) => {
    expect(resolveApiPath(API_ROOT, path).toString())
      .toBe(`https://staging.gyaaniworkbot.com/api/gyaani${path}`)
  })
})
