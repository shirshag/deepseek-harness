/** Tests for the durable Web MCP server definition schema. */

import { describe, expect, it } from 'vitest'
import { McpSettingsSchema, mcpOAuthRedirectUri, oauthResultPage, validateMcpDefinitions } from '../src/manager.ts'

describe('McpServerManager settings', () => {
  it('rejects a literal environment instead of accepting a secret in settings', () => {
    const settings = McpSettingsSchema({
      servers: [{
        transport: 'stdio', serverName: 'filesystem', label: 'Filesystem', command: 'node',
        credentialEnv: { API_TOKEN: 'FILESYSTEM_TOKEN' }, env: { API_TOKEN: 'not-a-secret-store' },
      }],
    } as never)
    expect(() => { validateMcpDefinitions(settings) }).toThrow('must use credential references')
  })

  it('rejects duplicate model-visible server namespaces', () => {
    expect(() => { validateMcpDefinitions({
      servers: [
        McpSettingsSchema({ servers: [{ transport: 'stdio', serverName: 'same', command: 'node' }] } as never).servers[0]!,
        McpSettingsSchema({ servers: [{ transport: 'streamable-http', serverName: 'same', url: 'http://localhost/mcp' }] } as never).servers[0]!,
      ],
    }) }).toThrow('is duplicated')
  })

  it('uses a fixed localhost OAuth callback URI for the active Web port', () => {
    expect(mcpOAuthRedirectUri(4312)).toBe('http://localhost:4312/mcp/oauth/callback')
  })

  it('notifies an opener after OAuth completion without reflecting provider values', () => {
    const success = oauthResultPage(true)
    expect(success).toContain('postMessage({type:"dsh-mcp-oauth-complete"}, "*")')
    expect(success).not.toContain('authorizationCode')
    expect(success).not.toContain('access_token')
    expect(oauthResultPage(false)).not.toContain('postMessage')
  })
})
