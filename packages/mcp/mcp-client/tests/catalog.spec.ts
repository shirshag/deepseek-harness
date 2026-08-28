/** Tests for the fixed business MCP integration catalog. */

import { describe, expect, it } from 'vitest'
import { MCP_CATALOG, mcpCatalogEntry } from '../src/catalog.ts'

describe('MCP business integration catalog', () => {
  it('keeps the selected business integrations available through stable identifiers', () => {
    expect(MCP_CATALOG.map(entry => entry.id)).toEqual([
      'notion', 'linear', 'atlassian', 'slack', 'google-workspace', 'microsoft-365',
    ])
    expect(mcpCatalogEntry('notion')?.defaultUrl).toBe('https://mcp.notion.com/mcp')
    expect(mcpCatalogEntry('unknown')).toBeUndefined()
  })
})
