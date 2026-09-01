/** Composer control that turns a named manual workflow into an ordinary draft instruction. */

import { useEffect, useState } from 'react'
import type { PropsRuntime } from '@gyaani/dsh-client-ui-slots'
import css from './AutomationMenu.module.css'

interface WorkflowMenuItem {
  id: string
  name: string
  enabled: boolean
  trigger: { manual: boolean }
}

interface WorkflowMenuResponse {
  workflows: WorkflowMenuItem[]
}

/** Build the logged, model-visible manual activation instruction without replacing a user draft. */
export function automationDraft(workflow: Pick<WorkflowMenuItem, 'id' | 'name'>, draft: string): string {
  const prefix = `[Automation: ${workflow.id}] Run the ${JSON.stringify(workflow.name)} workflow for the following request.`
  return draft.trim() === '' ? `${prefix}\n` : `${prefix}\n\n${draft}`
}

/** Small composer-menu entry for the manual trigger of enabled MCP workflows. */
export function AutomationMenu({ input, inputActions }: PropsRuntime<'conversation.input.left'>) {
  const [workflows, setWorkflows] = useState<readonly WorkflowMenuItem[]>([])

  useEffect(() => {
    let active = true
    void fetch('/mcp/workflows', { credentials: 'same-origin' })
      .then(async response => response.ok ? await response.json() as WorkflowMenuResponse : { workflows: [] })
      .then((response) => { if (active) setWorkflows(response.workflows.filter(workflow => workflow.enabled && workflow.trigger.manual)) })
      .catch(() => { if (active) setWorkflows([]) })
    return () => { active = false }
  }, [])

  if (workflows.length === 0) return null
  return (
    <label className={css.control}>
      <span className={css.label}>Automations</span>
      <select
        aria-label="Automations"
        defaultValue=""
        onChange={(event) => {
          const workflow = workflows.find(candidate => candidate.id === event.currentTarget.value)
          if (workflow === undefined) return
          inputActions.setDraft(automationDraft(workflow, input.draft))
          event.currentTarget.value = ''
        }}
      >
        <option value="">Run automation</option>
        {workflows.map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}
      </select>
    </label>
  )
}
