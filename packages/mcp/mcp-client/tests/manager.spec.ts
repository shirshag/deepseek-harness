/** Tests for the durable Web MCP server definition schema. */

import { describe, expect, it } from 'vitest'
import {
  McpSettingsSchema, McpWorkflowsSettingsSchema, mcpOAuthAppOrigin, mcpOAuthRedirectUri, oauthResultPage,
  validateMcpDefinitions, validateMcpWorkflowDefinitions, workflowPrompt,
} from '../src/manager.ts'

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
    const success = oauthResultPage(true, mcpOAuthAppOrigin(4312))
    expect(success).toContain('postMessage({type:"dsh-mcp-oauth-complete"}, "http://127.0.0.1:4312")')
    expect(success).not.toContain('authorizationCode')
    expect(success).not.toContain('access_token')
    expect(oauthResultPage(false, mcpOAuthAppOrigin(4312))).not.toContain('postMessage')
  })

  it('permits Notion through its catalog definition without browser OAuth registration values', () => {
    expect(() => validateMcpDefinitions(McpSettingsSchema({ servers: [{
      transport: 'streamable-http', serverName: 'notion', label: 'Notion', enabled: true,
      url: 'https://mcp.notion.com/mcp', credentialHeaders: {}, oauth: { scopes: [] }, catalogId: 'notion',
    }] } as never))).not.toThrow()
  })

  it('rejects a browser change to a catalog endpoint or administrator registration', () => {
    const settings = McpSettingsSchema({ servers: [{
      transport: 'streamable-http', serverName: 'slack', label: 'Slack', enabled: true,
      url: 'https://untrusted.example/mcp', credentialHeaders: {}, oauth: { clientIdRef: 'BROWSER_CLIENT' }, catalogId: 'slack',
    }] } as never)
    expect(() => validateMcpDefinitions(settings, { catalog: {
      slack: { url: 'https://mcp.example.test/slack', clientIdRef: 'SLACK_CLIENT' },
    } })).toThrow('must use its administrator configuration')
  })

  it('requires an answer before an approval-gated external MCP action', () => {
    const workflows = McpWorkflowsSettingsSchema({
      workflows: [{
        id: 'issue-triage', name: 'Issue triage', enabled: true,
        trigger: { manual: true, automatic: true, rule: 'The user reports an issue.' },
        steps: [{
          kind: 'mcp-tool', serverName: 'linear', toolName: 'mcp__linear__create_issue',
          instruction: 'Create a ticket.', requireApproval: true,
        }],
      }],
    } as never)
    const servers = McpSettingsSchema({
      servers: [{ transport: 'stdio', serverName: 'linear', command: 'node' }],
    } as never)

    expect(() => { validateMcpWorkflowDefinitions(workflows, servers) }).toThrow('must answer before')
  })

  it('renders automatic matching, Knowledge Base, and approval guidance for enabled workflows', () => {
    const prompt = workflowPrompt([{
      id: 'issue-triage', name: 'Issue triage', enabled: true,
      trigger: { manual: true, automatic: true, rule: 'The user reports an issue.' },
      steps: [
        { kind: 'knowledge-base' },
        { kind: 'answer' },
        {
          kind: 'mcp-tool', serverName: 'linear', toolName: 'mcp__linear__create_issue',
          instruction: 'Create a ticket from the report.', requireApproval: true,
        },
      ],
    }])

    expect(prompt).toContain('[Automation: issue-triage]')
    expect(prompt).toContain('Search the Knowledge Base first')
    expect(prompt).toContain('Give the user a clear answer before any external action')
    expect(prompt).toContain('approval prompt')
  })
})
