// @vitest-environment jsdom
/** Browser-side OAuth callback addresses used by the MCP Settings editor. */

import { describe, expect, it, vi } from 'vitest'
import { mcpOAuthCallbackOrigin, mcpOAuthRedirectUri, openMcpOAuthPopup } from '../src/client/McpServersTab.tsx'

describe('MCP OAuth callback addresses', () => {
  it('shows the exact localhost URI the Web host registers', () => {
    expect(mcpOAuthRedirectUri('4312')).toBe('http://localhost:4312/mcp/oauth/callback')
  })

  it('accepts the localhost callback origin while the app uses 127.0.0.1', () => {
    expect(mcpOAuthCallbackOrigin('4312')).toBe('http://localhost:4312')
    expect(mcpOAuthCallbackOrigin('4312')).not.toBe('http://127.0.0.1:4312')
  })

  it('opens an OAuth popup before asynchronous authorization discovery', () => {
    const popup = { location: { assign: () => {} }, close: () => {} } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValue(popup)
    expect(openMcpOAuthPopup()).toBe(popup)
    expect(open).toHaveBeenCalledWith('', 'dsh-mcp-oauth', 'popup,width=640,height=720')
    open.mockRestore()
  })
})
