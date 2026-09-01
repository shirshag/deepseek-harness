/** Configurable, approval-gated MCP workflow editor. */

import { useEffect, useMemo, useState } from 'react'
import type { IApiClient, SettingsNamespaceView } from '@gyaani/dsh-api-remotes/client'
import type { InjectFace, PropsRuntime } from '@gyaani/dsh-client-ui-slots'
import css from './McpWorkflowsTab.module.css'

type Step = KnowledgeBaseStep | AnswerStep | ToolStep

interface KnowledgeBaseStep {
  kind: 'knowledge-base'
}

interface AnswerStep {
  kind: 'answer'
}

interface ToolStep {
  kind: 'mcp-tool'
  serverName: string
  toolName: string
  instruction: string
  requireApproval: true
}

interface Workflow {
  id: string
  name: string
  enabled: boolean
  trigger: {
    manual: boolean
    automatic: boolean
    rule: string
  }
  steps: Step[]
}

interface Server {
  serverName: string
  label: string
  enabled: boolean
  status: 'disabled' | 'connecting' | 'connected' | 'failed'
  tools: string[]
}

interface Tool {
  serverName: string
  name: string
  description: string
  parameters: unknown
}

interface Inventory {
  servers: Server[]
  tools: Tool[]
  workflows: Workflow[]
}

/** Dependencies provided by the Settings registration. */
export interface McpWorkflowsTabInjected {
  api: Pick<IApiClient, 'settings'>
}

/** Props for the workflows settings tab. */
export type McpWorkflowsTabProps = PropsRuntime<'settings.plugins.tab'> & InjectFace<McpWorkflowsTabInjected>

const KNOWLEDGE_BASE: KnowledgeBaseStep = { kind: 'knowledge-base' }
const ANSWER: AnswerStep = { kind: 'answer' }

/** Create a stable, readable identifier for a browser-created workflow. */
export function workflowId(name: string, existing: readonly Workflow[]): string {
  const base = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'workflow'
  const ids = new Set(existing.map(workflow => workflow.id))
  if (!ids.has(base)) return base
  let suffix = 2
  while (ids.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

/** Default issue-triage template, intentionally without a selected external tool. */
export function issueTriageTemplate(existing: readonly Workflow[]): Workflow {
  const name = 'Issue triage'
  return {
    id: workflowId(name, existing),
    name,
    enabled: true,
    trigger: {
      manual: true,
      automatic: true,
      rule: 'The user reports a product issue, error, incident, or support request that may need a follow-up ticket.',
    },
    steps: [KNOWLEDGE_BASE, ANSWER],
  }
}

/** Create an empty manual-and-automatic workflow without presuming a ticket destination. */
export function newWorkflow(existing: readonly Workflow[]): Workflow {
  const name = 'New workflow'
  return {
    id: workflowId(name, existing),
    name,
    enabled: true,
    trigger: { manual: true, automatic: false, rule: '' },
    steps: [KNOWLEDGE_BASE, ANSWER],
  }
}

/** Whether an action still names a live tool on a connected server. */
export function actionAvailable(action: ToolStep, inventory: Pick<Inventory, 'servers' | 'tools'>): boolean {
  return inventory.servers.some(server => server.serverName === action.serverName && server.status === 'connected')
    && inventory.tools.some(tool => tool.serverName === action.serverName && tool.name === action.toolName)
}

function isToolStep(step: Step): step is ToolStep {
  return step.kind === 'mcp-tool'
}

function hasKnowledgeBase(workflow: Workflow): boolean {
  return workflow.steps.some(step => step.kind === 'knowledge-base')
}

function labelForServer(server: Server): string {
  return server.label.trim() === '' ? server.serverName : server.label
}

function summary(step: Step): string {
  switch (step.kind) {
    case 'knowledge-base': return 'Search Knowledge Base'
    case 'answer': return 'Answer user'
    case 'mcp-tool': return `Run ${step.toolName}`
  }
}

/** Workflow inventory editor backed by the durable `mcp-workflows` settings section. */
export function McpWorkflowsTab({ api }: McpWorkflowsTabProps) {
  const [view, setView] = useState<SettingsNamespaceView | undefined>()
  const [inventory, setInventory] = useState<Inventory>({ servers: [], tools: [], workflows: [] })
  const [draft, setDraft] = useState<Workflow | undefined>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const refresh = async (): Promise<void> => {
    const [settingsResponse, catalogResponse] = await Promise.all([
      api.settings.describe({}),
      fetch('/mcp/workflows', { credentials: 'same-origin' }),
    ])
    if (!settingsResponse.result.ok) throw new Error(settingsResponse.result.error.message)
    if (!catalogResponse.ok) throw new Error('MCP workflow inventory is unavailable. Reconnect the server and try again.')
    const catalog = await catalogResponse.json() as Inventory
    setView(settingsResponse.result.value.namespaces.find(namespace => namespace.ns === 'mcp-workflows'))
    setInventory(catalog)
  }

  useEffect(() => { void refresh().catch((reason) => { setError(reason instanceof Error ? reason.message : String(reason)) }) }, [])

  const workflows = useMemo(() => {
    const configured = view?.value as { workflows?: unknown } | undefined
    return Array.isArray(configured?.workflows) ? configured.workflows as Workflow[] : inventory.workflows
  }, [inventory.workflows, view])
  const actions = draft?.steps.filter(isToolStep) ?? []
  const unavailableAction = actions.some(action => !actionAvailable(action, inventory))
  const canSave = draft !== undefined
    && draft.name.trim() !== ''
    && (draft.trigger.manual || (draft.trigger.automatic && draft.trigger.rule.trim() !== ''))
    && !unavailableAction

  const save = async (): Promise<void> => {
    if (draft === undefined || view === undefined || !canSave) return
    const existing = workflows.find(workflow => workflow.id === draft.id)
    const next = existing === undefined
      ? [...workflows, draft]
      : workflows.map(workflow => workflow.id === draft.id ? draft : workflow)
    setSaving(true)
    setError(undefined)
    try {
      const response = await api.settings.replace({
        ns: 'mcp-workflows', section: { workflows: next }, expectedRevision: view.revision,
      })
      if (!response.result.ok) throw new Error(response.result.error.message)
      setView(response.result.value)
      setDraft(undefined)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  const replace = async (next: Workflow[]): Promise<void> => {
    if (view === undefined) return
    setSaving(true)
    setError(undefined)
    try {
      const response = await api.settings.replace({
        ns: 'mcp-workflows', section: { workflows: next }, expectedRevision: view.revision,
      })
      if (!response.result.ok) throw new Error(response.result.error.message)
      setView(response.result.value)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  const start = (workflow: Workflow): void => {
    setError(undefined)
    setDraft({ ...workflow, trigger: { ...workflow.trigger }, steps: workflow.steps.map(step => ({ ...step })) as Step[] })
  }

  const update = (patch: Partial<Workflow>): void => {
    setDraft(current => current === undefined ? current : { ...current, ...patch })
  }

  const updateTrigger = (patch: Partial<Workflow['trigger']>): void => {
    setDraft(current => current === undefined ? current : { ...current, trigger: { ...current.trigger, ...patch } })
  }

  const setKnowledgeBase = (selected: boolean): void => {
    setDraft((current) => {
      if (current === undefined) return current
      const without = current.steps.filter(step => step.kind !== 'knowledge-base')
      return { ...current, steps: selected ? [KNOWLEDGE_BASE, ...without] : without }
    })
  }

  const addAction = (): void => {
    setDraft((current) => {
      if (current === undefined) return current
      const tool = inventory.tools[0]
      const action: ToolStep = {
        kind: 'mcp-tool',
        serverName: tool?.serverName ?? '',
        toolName: tool?.name ?? '',
        instruction: 'Create a ticket with the user report, the Knowledge Base findings, and the answer you gave.',
        requireApproval: true,
      }
      return { ...current, steps: [...current.steps, action] }
    })
  }

  const updateAction = (index: number, patch: Partial<ToolStep>): void => {
    setDraft((current) => {
      if (current === undefined) return current
      let actionIndex = -1
      return {
        ...current,
        steps: current.steps.map((step) => {
          if (!isToolStep(step)) return step
          actionIndex += 1
          return actionIndex === index ? { ...step, ...patch } : step
        }),
      }
    })
  }

  const removeAction = (index: number): void => {
    setDraft((current) => {
      if (current === undefined) return current
      let actionIndex = -1
      return {
        ...current,
        steps: current.steps.filter((step) => {
          if (!isToolStep(step)) return true
          actionIndex += 1
          return actionIndex !== index
        }),
      }
    })
  }

  return (
    <section className={css.section} aria-busy={saving}>
      <div className={css.heading}>
        <div>
          <p className={css.eyebrow}>Automation</p>
          <h3>MCP workflows</h3>
          <p>Search the Knowledge Base, answer the user, then run a selected MCP tool only after confirmation.</p>
        </div>
        <div className={css.headingActions}>
          <button type="button" onClick={() => { start(issueTriageTemplate(workflows)) }}>Use issue triage template</button>
          <button type="button" className={css.primary} onClick={() => { start(newWorkflow(workflows)) }}>New workflow</button>
        </div>
      </div>

      {error === undefined ? null : <p className={css.error} role="alert">{error}</p>}
      {workflows.length === 0 && draft === undefined ? <p className={css.empty}>No MCP workflows have been created.</p> : null}

      <ul className={css.list}>
        {workflows.map(workflow => (
          <li key={workflow.id} className={css.card}>
            <div className={css.cardTop}>
              <div>
                <strong>{workflow.name}</strong>
                <p>{workflow.trigger.automatic ? workflow.trigger.rule : 'Manual automation'}</p>
              </div>
              <span className={workflow.enabled ? css.enabled : css.disabled}>{workflow.enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
            <ol className={css.steps}>{workflow.steps.map((step, index) => <li key={`${step.kind}-${index}`}>{summary(step)}</li>)}</ol>
            <div className={css.actions}>
              <button type="button" onClick={() => { start(workflow) }}>Edit</button>
              <button type="button" disabled={saving} onClick={() => { start({ ...workflow, id: workflowId(`${workflow.id}-copy`, workflows), name: `${workflow.name} copy` }) }}>Duplicate</button>
              <button type="button" disabled={saving} onClick={() => { void replace(workflows.map(item => item.id === workflow.id ? { ...item, enabled: !item.enabled } : item)) }}>{workflow.enabled ? 'Disable' : 'Enable'}</button>
              <button type="button" disabled={saving} onClick={() => { void replace(workflows.filter(item => item.id !== workflow.id)) }}>Delete</button>
            </div>
          </li>
        ))}
      </ul>

      {draft === undefined ? null : (
        <form className={css.form} onSubmit={(event) => { event.preventDefault(); void save() }}>
          <div className={css.formHeading}>
            <div><p className={css.eyebrow}>Workflow editor</p><h4>{draft.name.trim() || 'Untitled workflow'}</h4></div>
            <label className={css.switch}><input type="checkbox" checked={draft.enabled} onChange={(event) => { update({ enabled: event.currentTarget.checked }) }} /> Enabled</label>
          </div>
          <label>Name<input required value={draft.name} onChange={(event) => { update({ name: event.currentTarget.value }) }} /></label>
          <fieldset className={css.trigger}><legend>Triggers</legend>
            <label className={css.check}><input type="checkbox" checked={draft.trigger.manual} onChange={(event) => { updateTrigger({ manual: event.currentTarget.checked }) }} /> Show in Automations menu</label>
            <label className={css.check}><input type="checkbox" checked={draft.trigger.automatic} onChange={(event) => { updateTrigger({ automatic: event.currentTarget.checked }) }} /> Run when an issue matches this rule</label>
            <label>Match rule<textarea disabled={!draft.trigger.automatic} value={draft.trigger.rule} placeholder="Describe when this workflow should apply." onChange={(event) => { updateTrigger({ rule: event.currentTarget.value }) }} /></label>
          </fieldset>
          <fieldset className={css.stepEditor}><legend>Steps</legend>
            <label className={css.check}><input type="checkbox" checked={hasKnowledgeBase(draft)} onChange={(event) => { setKnowledgeBase(event.currentTarget.checked) }} /> Search Knowledge Base before answering</label>
            <div className={css.fixedStep}>
              <span>2</span>
              <div>
                <strong>Answer user</strong>
                <p>The answer is shown before any external MCP action asks for confirmation.</p>
              </div>
            </div>
            {actions.map((action, index) => {
              const serverTools = inventory.tools.filter(tool => tool.serverName === action.serverName)
              const available = actionAvailable(action, inventory)
              return (
                <div className={css.actionEditor} key={`${action.serverName}-${action.toolName}-${index}`}>
                  <div className={css.actionHeading}><strong>External MCP action</strong><button type="button" onClick={() => { removeAction(index) }}>Remove</button></div>
                  <label>Server<select value={action.serverName} onChange={(event) => { updateAction(index, { serverName: event.currentTarget.value, toolName: '' }) }}>
                    <option value="">Choose a connected server</option>
                    {inventory.servers.map(server => <option key={server.serverName} disabled={server.status !== 'connected'} value={server.serverName}>{labelForServer(server)} {server.status === 'connected' ? '' : `(${server.status})`}</option>)}
                  </select></label>
                  <label>Tool<select value={action.toolName} disabled={action.serverName === ''} onChange={(event) => { updateAction(index, { toolName: event.currentTarget.value }) }}>
                    <option value="">Choose a tool</option>
                    {serverTools.map(tool => <option key={tool.name} value={tool.name}>{tool.name}</option>)}
                  </select></label>
                  <label>Action instruction
                    <textarea
                      value={action.instruction}
                      placeholder="Tell the agent what the tool should do with the issue and Knowledge Base findings."
                      onChange={(event) => { updateAction(index, { instruction: event.currentTarget.value }) }}
                    />
                  </label>
                  {available
                    ? <p className={css.approval}>A confirmation prompt appears before this external action runs.</p>
                    : <p className={css.unavailable}>
                      This tool is unavailable. Reconnect or configure the selected MCP server before saving.
                    </p>}
                </div>
              )
            })}
            <button type="button" className={css.addAction} onClick={addAction}>Add MCP action</button>
          </fieldset>
          <div className={css.footer}>
            <button type="button" onClick={() => { setDraft(undefined) }}>Cancel</button>
            <button type="submit" className={css.primary} disabled={saving || !canSave}>{saving ? 'Saving…' : 'Save workflow'}</button>
          </div>
        </form>
      )}
    </section>
  )
}
