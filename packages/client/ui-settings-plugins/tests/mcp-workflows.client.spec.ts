/** Workflow-editor and composer handoff behavior. */

import { describe, expect, it } from 'vitest'
import { automationDraft } from '../src/client/AutomationMenu.tsx'
import { actionAvailable, issueTriageTemplate, workflowId } from '../src/client/McpWorkflowsTab.tsx'

describe('MCP workflow helpers', () => {
  it('creates a distinct durable id when a workflow is duplicated', () => {
    const first = issueTriageTemplate([])

    expect(first.id).toBe('issue-triage')
    expect(workflowId('Issue triage', [first])).toBe('issue-triage-2')
  })

  it('makes a selected MCP action unavailable until its server is connected and exposes that tool', () => {
    const action = {
      kind: 'mcp-tool' as const,
      serverName: 'linear',
      toolName: 'mcp__linear__create_issue',
      instruction: 'Create a ticket.',
      requireApproval: true as const,
    }
    const inventory: Parameters<typeof actionAvailable>[1] = {
      servers: [{ serverName: 'linear', label: 'Linear', enabled: true, status: 'connecting', tools: [] }],
      tools: [{ serverName: 'linear', name: 'mcp__linear__create_issue', description: 'Create an issue.', parameters: {} }],
    }

    expect(actionAvailable(action, inventory)).toBe(false)
    inventory.servers[0]!.status = 'connected'
    expect(actionAvailable(action, inventory)).toBe(true)
  })

  it('adds a manual workflow marker while retaining the user draft', () => {
    expect(automationDraft({ id: 'issue-triage', name: 'Issue triage' }, 'The sign-in page returns 500.'))
      .toBe('[Automation: issue-triage] Run the "Issue triage" workflow for the following request.\n\nThe sign-in page returns 500.')
  })
})
