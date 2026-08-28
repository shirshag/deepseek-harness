// @vitest-environment jsdom
/** Browser-side OAuth callback addresses used by the MCP Settings editor. */

import { describe, expect, it } from 'vitest'
import { mcpOAuthCallbackOrigin, mcpOAuthRedirectUri } from '../src/client/McpServersTab.tsx'

describe('MCP OAuth callback addresses', () => {
  it('shows the exact localhost URI the Web host registers', () => {
    expect(mcpOAuthRedirectUri('4312')).toBe('http://localhost:4312/mcp/oauth/callback')
  })

  it('accepts the localhost callback origin while the app uses 127.0.0.1', () => {
    expect(mcpOAuthCallbackOrigin('4312')).toBe('http://localhost:4312')
    expect(mcpOAuthCallbackOrigin('4312')).not.toBe('http://127.0.0.1:4312')
  })
})
