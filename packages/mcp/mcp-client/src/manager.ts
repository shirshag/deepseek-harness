/** Durable Web-managed MCP server definitions and their live Loader entries. */

import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@gyaani/cordis'
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { credentialRef } from '@gyaani/dsh-credentials'
import { installSettingsSection, settingsNamespace } from '@gyaani/dsh-settings'
import z from '@gyaani/schemastery'
import type {} from '@gyaani/cordis-plugin-loader'
import type {} from '@gyaani/dsh-credentials/types'
import type {} from '@gyaani/dsh-system-prompt'
import type {} from '@gyaani/dsh-tools'
import { mcpCatalogEntry, MCP_CATALOG, type McpCatalogId } from './catalog.ts'
import {
  Config as ClientConfig,
  type Config as ClientConfigType,
  type StdioConfig,
  type StreamableHttpConfig,
  type SseConfig,
} from './index.ts'

/** Settings namespace holding the Web MCP directory. */
export const MCP_SETTINGS_NAMESPACE = settingsNamespace('mcp')

/** Settings namespace holding user-configured, MCP-backed automations. */
export const MCP_WORKFLOWS_SETTINGS_NAMESPACE = settingsNamespace('mcp-workflows')

const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const WORKFLOW_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const MCP_OAUTH_CALLBACK_PATH = '/mcp/oauth/callback'
const MCP_WORKFLOWS_PATH = '/mcp/workflows'

/**
 * Build the fixed loopback callback URI that OAuth providers must register.
 * @param port - Web host port serving the local callback route.
 * @returns Callback URI for the active Web host.
 */
export function mcpOAuthRedirectUri(port: number): string {
  return `http://localhost:${String(port)}${MCP_OAUTH_CALLBACK_PATH}`
}

/** Saved configuration for one Web-managed MCP server. */
export type McpServerDefinition = (Omit<StdioConfig, 'env'> | Omit<StreamableHttpConfig, 'headers'> | Omit<SseConfig, 'headers'>) & {
  /** Human-readable label shown in Settings. */
  label: string
  /** Whether this definition currently contributes tools. */
  enabled: boolean
  /** OAuth client references and scopes for a remote HTTP transport. */
  oauth?: McpOAuthConfig
  /** Built-in integration that created this definition, when any. */
  catalogId?: McpCatalogId
}

/** Value-free OAuth configuration held in the MCP settings document. */
export interface McpOAuthConfig {
  /** Credential reference holding the registered OAuth client id. */
  clientIdRef?: string
  /** Credential reference holding the registered OAuth client secret. */
  clientSecretRef?: string
  /** Optional provider scopes requested during authorization. */
  scopes?: string[]
}

/** Administrator-owned configuration for one built-in remote integration. */
export interface McpCatalogProviderConfig {
  /** Official remote endpoint supplied by the deployment administrator. */
  url?: string
  /** OAuth client id held by the credentials provider. */
  clientIdRef?: string
  /** OAuth client secret held by the credentials provider. */
  clientSecretRef?: string
  /** Provider scopes replacing the catalog default. */
  scopes?: string[]
}

/** Host configuration for the Web-managed MCP catalog. */
export interface Config {
  /** One-time administrator configuration, keyed by built-in integration id. */
  catalog?: Partial<Record<McpCatalogId, McpCatalogProviderConfig>>
}

/** Safe integration state returned to the Settings browser. */
export interface McpCatalogView {
  /** Stable built-in integration identifier. */
  id: McpCatalogId
  /** Product label shown by the Settings browser. */
  label: string
  /** Product capability shown by the Settings browser. */
  description: string
  /** Whether the deployment has supplied enough configuration to add it. */
  available: boolean
  /** Whether a durable connection already exists. */
  connected: boolean
}

/** Durable settings document owned by {@link McpServerManager}. */
export interface McpSettings {
  /** Every Web-managed MCP server. */
  servers: McpServerDefinition[]
}

/** One model-mediated step in a configured MCP workflow. */
export type McpWorkflowStep = McpWorkflowKnowledgeBaseStep | McpWorkflowAnswerStep | McpWorkflowToolStep

/** Direct the agent to search mounted cloud storage before it answers. */
export interface McpWorkflowKnowledgeBaseStep {
  kind: 'knowledge-base'
}

/** Direct the agent to present its answer before any configured external action. */
export interface McpWorkflowAnswerStep {
  kind: 'answer'
}

/** One selected external MCP action whose arguments the agent derives from the workflow context. */
export interface McpWorkflowToolStep {
  kind: 'mcp-tool'
  /** Server namespace selected from the Web-managed MCP directory. */
  serverName: string
  /** Server-qualified public tool name currently exposed to the model. */
  toolName: string
  /** Extra instruction that tells the agent how to derive this tool's arguments. */
  instruction: string
  /** Every configured external MCP action is confirmation-gated in this release. */
  requireApproval: true
}

/** Manual and model-evaluated automatic trigger configuration. */
export interface McpWorkflowTrigger {
  /** Offer the workflow from the composer's Automations menu. */
  manual: boolean
  /** Let the model evaluate the natural-language rule against a user message. */
  automatic: boolean
  /** Natural-language condition used only for automatic runs. */
  rule: string
}

/** Durable definition of one generic MCP workflow. */
export interface McpWorkflowDefinition {
  /** Stable user-owned identifier. */
  id: string
  /** Friendly name shown in Settings and the composer. */
  name: string
  /** Whether the workflow contributes prompt guidance and may be manually run. */
  enabled: boolean
  /** How the workflow starts. */
  trigger: McpWorkflowTrigger
  /** Ordered steps performed by the model. */
  steps: McpWorkflowStep[]
}

/** Durable settings document owned by {@link McpServerManager}. */
export interface McpWorkflowsSettings {
  /** Every configured workflow. */
  workflows: McpWorkflowDefinition[]
}

/** Safe state shown by the management API. */
export type McpServerView = McpServerDefinition & {
  /** Loader lifecycle state, or disabled when the definition is off. */
  status: 'disabled' | 'connecting' | 'connected' | 'failed'
  /** Public MCP tool names currently visible to agents. */
  tools: string[]
}

/** One live MCP tool exposed to the workflow editor. */
export interface McpWorkflowToolView {
  /** Hosting MCP server namespace. */
  serverName: string
  /** Model-facing tool name selected by workflow definitions. */
  name: string
  /** MCP-provided tool description. */
  description: string
  /** MCP-provided JSON input schema. */
  parameters: unknown
}

/** Safe live inventory for the workflow editor and composer menu. */
export interface McpWorkflowsView {
  /** Managed servers and their current connection/tool state. */
  servers: McpServerView[]
  /** Currently callable MCP tools, with the metadata needed to choose one. */
  tools: McpWorkflowToolView[]
  /** User-owned workflow definitions. */
  workflows: McpWorkflowDefinition[]
}

const Reconnect = z.object({
  enabled: z.boolean().default(true),
  initialDelayMs: z.number().min(1).default(500),
  maxDelayMs: z.number().min(1).default(30_000),
  maxAttempts: z.number().step(1).min(1).default(10),
})

const OAuth = z.object({
  clientIdRef: z.string().default(undefined as unknown as string),
  clientSecretRef: z.string().default(undefined as unknown as string),
  scopes: z.array(String).default([]),
}).default(undefined as unknown as { clientIdRef: string; clientSecretRef: string; scopes: string[] })

const Catalog = z.object({
  url: z.string().default(undefined as unknown as string),
  clientIdRef: z.string().default(undefined as unknown as string),
  clientSecretRef: z.string().default(undefined as unknown as string),
  scopes: z.array(String).default([]),
})

const Definition: z<McpServerDefinition> = z.union([
  z.object({
    transport: z.const('stdio'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    label: z.string().default(''),
    enabled: z.boolean().default(true),
    command: z.string().required(),
    args: z.array(String).default([]),
    credentialEnv: z.dict(String).default({}),
    cwd: z.string().default(''),
    toolCallTimeoutMs: z.number().default(60_000),
    failOnStartupError: z.boolean().default(false),
    reconnect: Reconnect,
  }),
  z.object({
    transport: z.const('streamable-http'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    label: z.string().default(''),
    enabled: z.boolean().default(true),
    url: z.string().required(),
    credentialHeaders: z.dict(String).default({}),
    oauth: OAuth,
    catalogId: z.union(['notion', 'linear', 'atlassian', 'slack', 'google-workspace', 'microsoft-365'] as const).default(undefined as unknown as McpCatalogId),
    toolCallTimeoutMs: z.number().default(60_000),
    failOnStartupError: z.boolean().default(false),
    reconnect: Reconnect,
  }),
  z.object({
    transport: z.const('sse'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    label: z.string().default(''),
    enabled: z.boolean().default(true),
    url: z.string().required(),
    credentialHeaders: z.dict(String).default({}),
    oauth: OAuth,
    catalogId: z.union(['notion', 'linear', 'atlassian', 'slack', 'google-workspace', 'microsoft-365'] as const).default(undefined as unknown as McpCatalogId),
    toolCallTimeoutMs: z.number().default(60_000),
    failOnStartupError: z.boolean().default(false),
    reconnect: Reconnect,
  }),
])

const WorkflowStep: z<McpWorkflowStep> = z.union([
  z.object({ kind: z.const('knowledge-base') }),
  z.object({ kind: z.const('answer') }),
  z.object({
    kind: z.const('mcp-tool'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    toolName: z.string().required(),
    instruction: z.string().default(''),
    requireApproval: z.const(true),
  }),
])

const WorkflowDefinition: z<McpWorkflowDefinition> = z.object({
  id: z.string().required().pattern(WORKFLOW_ID_PATTERN),
  name: z.string().required(),
  enabled: z.boolean().default(true),
  trigger: z.object({
    manual: z.boolean().default(true),
    automatic: z.boolean().default(true),
    rule: z.string().default(''),
  }),
  steps: z.array(WorkflowStep).default([]),
})

/** Settings schema for the managed server directory. */
export const McpSettingsSchema: z<McpSettings> = z.object({
  servers: z.array(Definition).default([]),
})

/** Settings schema for configured MCP workflows. */
export const McpWorkflowsSettingsSchema: z<McpWorkflowsSettings> = z.object({
  workflows: z.array(WorkflowDefinition).default([]),
})

declare module '@gyaani/cordis' {
  interface Context {
    /** Persisted Web MCP directory and live Loader reconciler. */
    mcpServers: McpServerManager
  }
}

/** Host service that projects the saved directory into mcp-client Loader entries. */
export class McpServerManager extends Service {
  // `webServer` is deliberately absent: it carries only the MCP OAuth redirect,
  // catalog and workflow routes, all Web-host affordances. The desktop surface
  // disables the HTTP server outright and carries requests over IPC, so a hard
  // inject would leave this row pending forever and fail the whole tree — while
  // stdio MCP servers, the reconciler, and every non-route path work without it.
  // The routes attach through `ctx.inject` below, which waits for the service on
  // the hosts that do provide it and never fires on the ones that do not.
  static inject = ['settings', 'loader', 'tools', 'systemPrompt']
  static Config: z<Config> = z.object({ catalog: z.dict(Catalog).default({}) })

  private readonly config: Config
  private source: () => McpSettings = () => ({ servers: [] })
  private workflowSource: () => McpWorkflowsSettings = () => ({ workflows: [] })
  private readonly entries = new Map<string, string>()
  private readonly applied = new Map<string, string>()
  private chain: Promise<void> = Promise.resolve()

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'mcpServers')
    validateCatalogConfig(config)
    this.config = config
    installSettingsSection(ctx, MCP_SETTINGS_NAMESPACE, McpSettingsSchema, { servers: [] }, {
      validate: settings => validateMcpDefinitions(settings, this.config),
      setSource: (source) => { this.source = source },
      onChange: () => { void this.enqueueReconcile() },
    })
    installSettingsSection(ctx, MCP_WORKFLOWS_SETTINGS_NAMESPACE, McpWorkflowsSettingsSchema, { workflows: [] }, {
      validate: value => validateMcpWorkflowDefinitions(value, this.source()),
      setSource: (source) => { this.workflowSource = source },
      onChange: () => {},
    })
    ctx.effect(() => () => this.disposeEntries(), 'mcp-server-manager.entries')
    ctx.effect(() => ctx.systemPrompt.section({
      name: 'mcp-workflows',
      order: 114,
      text: () => workflowPrompt(this.workflowSource().workflows),
    }), 'mcp-server-manager.workflow-prompt')
    ctx.effect(() => ctx.on('tools/pre-execute', async (execution, next) => {
      const workflow = this.workflowRequiringApproval(execution.name)
      if (workflow === undefined) return await next()
      return {
        kind: 'ask',
        reason: `Workflow ${JSON.stringify(workflow.name)} requires confirmation before it can run ${JSON.stringify(execution.name)}.`,
      }
    }), 'mcp-server-manager.workflow-approval')
    ctx.inject(['webServer'], (webCtx) => {
      const webServer = webCtx.get('webServer') as WebServerLike
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: '/mcp/oauth/authorize',
        handler: (request, response) => this.handleAuthorize(request, response),
      }), 'mcp-server-manager.oauth-authorize-route')
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: '/mcp/catalog',
        handler: (request, response) => this.handleCatalog(request, response),
      }), 'mcp-server-manager.catalog-route')
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: '/mcp/catalog/add',
        handler: (request, response) => this.handleCatalogAdd(request, response),
      }), 'mcp-server-manager.catalog-add-route')
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: MCP_OAUTH_CALLBACK_PATH,
        handler: (request, response) => this.handleCallback(request, response),
      }), 'mcp-server-manager.oauth-callback-route')
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: MCP_WORKFLOWS_PATH,
        handler: (request, response) => this.handleWorkflows(request, response),
      }), 'mcp-server-manager.workflows-route')
    })
    void this.enqueueReconcile()
  }

  /**
   * Read the saved directory together with the live tool projection.
   * @returns Definitions with current Loader and tool-registry state.
   */
  list(): McpServerView[] {
    return this.source().servers.map((definition) => {
      const entryId = this.entries.get(definition.serverName)
      const entry = entryId === undefined ? undefined : this.ctx.loader.resolve(entryId)
      const tools = this.ctx.tools.schemas()
        .map(tool => tool.name)
        .filter(name => name.startsWith(`mcp__${definition.serverName}__`))
      return {
        ...definition,
        status: !definition.enabled
          ? 'disabled'
          : entry?.fiber === undefined ? 'connecting'
            : 'connected',
        tools,
      }
    })
  }

  /**
   * Read the safe built-in integration catalog for the local Settings browser.
   * @returns Browser-safe availability and connection state for every integration.
   */
  catalog(): McpCatalogView[] {
    return MCP_CATALOG.map(entry => ({
      id: entry.id,
      label: entry.label,
      description: entry.description,
      available: this.catalogDefinition(entry.id) !== undefined,
      connected: this.source().servers.some(server => server.catalogId === entry.id),
    }))
  }

  /**
   * Add one built-in integration using only deployment-owned configuration.
   * @param id - Stable integration identifier chosen by the Settings browser.
   * @returns Nothing after persisting and reconciling the catalog definition.
   */
  async addCatalogIntegration(id: string): Promise<void> {
    const entry = mcpCatalogEntry(id)
    if (entry === undefined) throw new Error(`unknown MCP integration ${JSON.stringify(id)}`)
    if (this.source().servers.some(server => server.catalogId === entry.id)) {
      throw new Error(`MCP integration ${JSON.stringify(entry.id)} is already connected`)
    }
    const definition = this.catalogDefinition(entry.id)
    if (definition === undefined) throw new Error(`MCP integration ${JSON.stringify(entry.id)} requires administrator configuration`)
    const servers = [...this.source().servers, definition]
    validateMcpDefinitions({ servers }, this.config)
    await this.ctx.settings.replace(MCP_SETTINGS_NAMESPACE, { servers })
    await this.enqueueReconcile()
  }

  /**
   * Read the live workflow editor inventory.
   * @returns Managed server state, current MCP schemas, and saved workflows.
   */
  workflows(): McpWorkflowsView {
    const servers = this.list()
    const tools = this.ctx.tools.schemas().flatMap((schema) => {
      const server = servers.find(candidate => schema.name.startsWith(`mcp__${candidate.serverName}__`))
      return server === undefined ? [] : [{
        serverName: server.serverName,
        name: schema.name,
        description: schema.description,
        parameters: schema.parameters,
      }]
    })
    return { servers, tools, workflows: this.workflowSource().workflows }
  }

  /**
   * Replace the user-owned directory, fencing a stale browser write by revision.
   * @param servers - Complete next directory.
   * @param expectedRevision - Revision observed by the caller before its write.
   * @returns Nothing after persistence and reconciliation complete.
   */
  async replace(servers: McpServerDefinition[], expectedRevision?: number): Promise<void> {
    validateMcpDefinitions({ servers })
    await this.ctx.settings.replace(MCP_SETTINGS_NAMESPACE, { servers }, expectedRevision)
    await this.enqueueReconcile()
  }

  /**
   * Replace the user-owned workflow directory.
   * @param workflows - Complete next set of workflow definitions.
   * @param expectedRevision - Revision observed by the caller before its write.
   * @returns Nothing after persistence completes.
   */
  async replaceWorkflows(workflows: McpWorkflowDefinition[], expectedRevision?: number): Promise<void> {
    validateMcpWorkflowDefinitions({ workflows }, this.source())
    await this.ctx.settings.replace(MCP_WORKFLOWS_SETTINGS_NAMESPACE, { workflows }, expectedRevision)
  }

  /**
   * Recreate one active server without changing its durable definition.
   * @param serverName - Managed server namespace to reconnect.
   * @returns Nothing after the new Loader entry has started.
   */
  async reconnect(serverName: string): Promise<void> {
    if (!this.source().servers.some(server => server.serverName === serverName && server.enabled)) {
      throw new Error(`mcp server ${JSON.stringify(serverName)} is not enabled`)
    }
    await this.enqueue(async () => {
      await this.removeEntry(serverName)
      const server = this.source().servers.find(item => item.serverName === serverName)
      if (server === undefined) throw new Error(`mcp server ${JSON.stringify(serverName)} disappeared before reconnect`)
      await this.createEntry(server)
    })
  }

  private enqueueReconcile(): Promise<void> {
    return this.enqueue(async () => {
      const desired = new Map(this.source().servers.filter(server => server.enabled).map(server => [server.serverName, server]))
      for (const serverName of [...this.entries.keys()]) {
        if (!desired.has(serverName)) await this.removeEntry(serverName)
      }
      for (const server of desired.values()) {
        if (this.applied.get(server.serverName) === JSON.stringify(server)) continue
        await this.removeEntry(server.serverName)
        await this.createEntry(server)
      }
    })
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.chain.then(work)
    this.chain = next.catch(() => {})
    return next
  }

  private async createEntry(server: McpServerDefinition): Promise<void> {
    const { label: _label, enabled: _enabled, oauth, catalogId: _catalogId, ...config } = server
    const resolved: ClientConfigType = config.transport === 'stdio'
      ? { ...config, env: {} }
      : {
        ...config,
        headers: {},
        credentialHeaders: oauth !== undefined
          ? { ...config.credentialHeaders, Authorization: this.oauthRefs(server.serverName).header }
          : config.credentialHeaders ?? {},
      }
    const id = await this.ctx.loader.create({
      name: '@gyaani/dsh-mcp-client',
      config: ClientConfig(resolved),
    })
    this.entries.set(server.serverName, id)
    this.applied.set(server.serverName, JSON.stringify(server))
  }

  private async removeEntry(serverName: string): Promise<void> {
    const id = this.entries.get(serverName)
    if (id === undefined) return
    this.entries.delete(serverName)
    this.applied.delete(serverName)
    await this.ctx.loader.remove(id)
  }

  private async disposeEntries(): Promise<void> {
    for (const serverName of [...this.entries.keys()]) await this.removeEntry(serverName)
  }

  /** Begin a local OAuth authorization transaction and return the provider URL. */
  private async beginAuthorization(serverName: string): Promise<string> {
    const server = this.source().servers.find(candidate => candidate.serverName === serverName)
    if (server === undefined) throw new Error(`mcp server ${JSON.stringify(serverName)} is not configured`)
    if (server.transport === 'stdio') throw new Error(`mcp server ${JSON.stringify(serverName)} does not use an HTTP transport`)
    const webServer = this.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) throw new Error('MCP OAuth is available only in the Web host')
    const redirectUrl = mcpOAuthRedirectUri(webServer.port)
    const provider = this.oauthProvider(server, redirectUrl)
    const result = await auth(provider, { serverUrl: server.url })
    if (result !== 'REDIRECT' || provider.authorizationUrl === undefined) {
      throw new Error(`mcp server ${JSON.stringify(serverName)} did not request interactive authorization`)
    }
    return provider.authorizationUrl
  }

  /** Exchange an OAuth callback code, persist the bearer secret, and reconnect the managed entry. */
  private async finishAuthorization(code: string, state: string): Promise<void> {
    const pending = await this.pendingServer(state)
    if (pending === undefined) throw new Error('OAuth authorization state is invalid or expired')
    const server = this.source().servers.find(candidate => candidate.serverName === pending)
    if (server === undefined || server.transport === 'stdio') throw new Error('OAuth server configuration is no longer available')
    const webServer = this.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) throw new Error('MCP OAuth is available only in the Web host')
    const provider = this.oauthProvider(server, mcpOAuthRedirectUri(webServer.port))
    await auth(provider, { serverUrl: server.url, authorizationCode: code })
    await this.clearPending(server.serverName)
    await this.enableOAuth(server.serverName)
  }

  /** Process the same-origin Settings request that opens the external authorization page. */
  private async handleAuthorize(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST' || !this.isLoopbackRequest(request) || !this.isSameOriginRequest(request)) {
      response.writeHead(403)
      response.end()
      return
    }
    const serverName = await readAuthorizationRequest(request)
    try {
      const authorizationUrl = await this.beginAuthorization(serverName)
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ authorizationUrl }))
    } catch (error) {
      this.ctx.logger.warn(error)
      response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ error: 'Unable to start MCP authorization.' }))
    }
  }

  /** Return the integrations this deployment exposes to its local Settings browser. */
  private handleCatalog(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== 'GET' || !this.isLoopbackRequest(request)) {
      response.writeHead(403)
      response.end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify({ integrations: this.catalog() }))
  }

  /** Add a configured integration without accepting endpoint or OAuth values from the browser. */
  private async handleCatalogAdd(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST' || !this.isLoopbackRequest(request) || !this.isSameOriginRequest(request)) {
      response.writeHead(403)
      response.end()
      return
    }
    try {
      await this.addCatalogIntegration(await readCatalogAddRequest(request))
      response.writeHead(204, { 'cache-control': 'no-store' })
      response.end()
    } catch (error) {
      this.ctx.logger.warn(error)
      response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Unable to add MCP integration.' }))
    }
  }

  /** Process the identity-provider redirect without exposing the code or token to the browser application. */
  private async handleCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'GET' || !this.isLoopbackRequest(request)) {
      response.writeHead(403)
      response.end()
      return
    }
    const url = new URL(request.url ?? '/', 'http://localhost')
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const providerError = url.searchParams.get('error')
    const webServer = this.ctx.get('webServer') as WebServerLike | undefined
    const appOrigin = webServer === undefined ? undefined : mcpOAuthAppOrigin(webServer.port)
    if (providerError !== null || code === null || state === null || appOrigin === undefined) {
      response.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(oauthResultPage(false, appOrigin))
      return
    }
    try {
      await this.finishAuthorization(code, state)
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(oauthResultPage(true, appOrigin))
    } catch (error) {
      this.ctx.logger.warn(error)
      response.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(oauthResultPage(false, appOrigin))
    }
  }

  /** Serve the editor and composer a loopback-only projection with no credentials. */
  private handleWorkflows(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== 'GET' || !this.isLoopbackRequest(request)) {
      response.writeHead(403)
      response.end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify(this.workflows()))
  }

  /** Return the enabled workflow that owns a selected external MCP action. */
  private workflowRequiringApproval(toolName: string): McpWorkflowDefinition | undefined {
    return this.workflowSource().workflows.find(workflow => workflow.enabled
      && workflow.steps.some(step => step.kind === 'mcp-tool'
        && step.requireApproval
        && step.toolName === toolName))
  }

  /** Web MCP administration is deliberately unavailable to non-loopback peers. */
  private isLoopbackRequest(request: IncomingMessage): boolean {
    const address = request.socket.remoteAddress
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
  }

  /** Require a same-origin browser POST before beginning an authorization transaction. */
  private isSameOriginRequest(request: IncomingMessage): boolean {
    const origin = request.headers.origin
    const webServer = this.ctx.get('webServer') as WebServerLike | undefined
    if (origin === undefined || webServer === undefined) return false
    try {
      const url = new URL(origin)
      return (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && url.port === String(webServer.port)
    } catch {
      return false
    }
  }

  /** Create a credential-backed SDK OAuth provider for one managed server. */
  private oauthProvider(server: Exclude<McpServerDefinition, StdioConfig>, redirectUrl: string): ManagedOAuthProvider {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) throw new Error('MCP OAuth requires the credentials service')
    return new ManagedOAuthProvider(credentials, this.oauthRefs(server.serverName), redirectUrl, this.effectiveOAuth(server))
  }

  /** Merge the protected administrator OAuth registration into a catalog connection. */
  private effectiveOAuth(server: Exclude<McpServerDefinition, StdioConfig>): McpOAuthConfig | undefined {
    if (server.catalogId === undefined) return server.oauth
    const provider = this.config.catalog?.[server.catalogId]
    return {
      scopes: provider?.scopes ?? server.oauth?.scopes ?? [],
      ...(provider?.clientIdRef === undefined ? {} : { clientIdRef: provider.clientIdRef }),
      ...(provider?.clientSecretRef === undefined ? {} : { clientSecretRef: provider.clientSecretRef }),
    }
  }

  /** Create a durable server definition only when the deployment enables a catalog entry. */
  private catalogDefinition(id: McpCatalogId): McpServerDefinition | undefined {
    const entry = mcpCatalogEntry(id)
    if (entry === undefined) return undefined
    const provider = this.config.catalog?.[id]
    const url = provider?.url ?? entry.defaultUrl
    if (url === undefined) return undefined
    if (entry.auth === 'admin' && provider?.clientIdRef === undefined) return undefined
    const oauth: McpOAuthConfig = { scopes: provider?.scopes ?? [] }
    return {
      transport: entry.transport,
      serverName: entry.serverName,
      label: entry.label,
      enabled: true,
      url,
      credentialHeaders: {},
      oauth,
      catalogId: id,
      toolCallTimeoutMs: 60_000,
      failOnStartupError: false,
      reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30_000, maxAttempts: 10 },
    }
  }

  /** References are deterministic, per-server, and never include an OAuth value in settings or Loader records. */
  private oauthRefs(serverName: string): OAuthCredentialRefs {
    const id = Buffer.from(serverName).toString('hex').toUpperCase()
    return {
      client: `DSH_MCP_OAUTH_${id}_CLIENT`,
      tokens: `DSH_MCP_OAUTH_${id}_TOKENS`,
      verifier: `DSH_MCP_OAUTH_${id}_VERIFIER`,
      discovery: `DSH_MCP_OAUTH_${id}_DISCOVERY`,
      pending: `DSH_MCP_OAUTH_${id}_PENDING`,
      header: `DSH_MCP_OAUTH_${id}_HEADER`,
    }
  }

  /** Locate the one server whose persisted OAuth state matches this callback. */
  private async pendingServer(state: string): Promise<string | undefined> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return undefined
    for (const server of this.source().servers) {
      if (server.transport === 'stdio') continue
      const value = await credentials.resolve(credentialRef(this.oauthRefs(server.serverName).pending))
      if (value?.value === state) return server.serverName
    }
    return undefined
  }

  /** Remove the single-use callback state after a successful exchange. */
  private async clearPending(serverName: string): Promise<void> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return
    await credentials.unset(credentialRef(this.oauthRefs(serverName).pending))
  }

  /** Persist OAuth mode, replace any manual Authorization reference, and reconcile the live loader entry. */
  private async enableOAuth(serverName: string): Promise<void> {
    const current = this.source().servers
    const next = current.map((server) => {
      if (server.serverName !== serverName || server.transport === 'stdio') return server
      const { Authorization: _manualAuthorization, ...credentialHeaders } = server.credentialHeaders ?? {}
      return { ...server, oauth: server.oauth ?? {}, credentialHeaders }
    })
    await this.ctx.settings.replace(MCP_SETTINGS_NAMESPACE, { servers: next })
    await this.enqueueReconcile()
  }
}

interface OAuthCredentialRefs {
  client: string
  tokens: string
  verifier: string
  discovery: string
  pending: string
  header: string
}

/** The narrow route-registration capability required from the Web host. */
interface WebServerLike {
  port: number
  register(route: {
    kind: 'exact'
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
  }): () => void
}

/** Credential-backed persistence implementation for the MCP SDK's OAuth provider contract. */
class ManagedOAuthProvider implements OAuthClientProvider {
  authorizationUrl: string | undefined

  constructor(
    private readonly credentials: NonNullable<Context['credentials']>,
    private readonly refs: OAuthCredentialRefs,
    readonly redirectUrl: string,
    private readonly configuredClient: McpOAuthConfig | undefined,
  ) {}

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Gyaani MCP',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...this.configuredClient?.scopes === undefined || this.configuredClient.scopes.length === 0
        ? {}
        : { scope: this.configuredClient.scopes.join(' ') },
    }
  }

  async state(): Promise<string> {
    const state = randomBytes(32).toString('base64url')
    await this.credentials.set(credentialRef(this.refs.pending), state)
    return state
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    if (this.configuredClient?.clientIdRef !== undefined) {
      const clientId = await this.credentials.resolve(credentialRef(this.configuredClient.clientIdRef))
      if (clientId === undefined) throw new Error('MCP OAuth client id is not configured')
      const clientSecret = this.configuredClient.clientSecretRef === undefined
        ? undefined
        : await this.credentials.resolve(credentialRef(this.configuredClient.clientSecretRef))
      if (this.configuredClient.clientSecretRef !== undefined && clientSecret === undefined) {
        throw new Error('MCP OAuth client secret is not configured')
      }
      return clientSecret === undefined
        ? { client_id: clientId.value }
        : { client_id: clientId.value, client_secret: clientSecret.value }
    }
    return this.readJson(this.refs.client)
  }

  async saveClientInformation(value: OAuthClientInformationMixed): Promise<void> {
    await this.writeJson(this.refs.client, value)
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return this.readJson(this.refs.tokens)
  }

  async saveTokens(value: OAuthTokens): Promise<void> {
    await this.writeJson(this.refs.tokens, value)
    await this.credentials.set(credentialRef(this.refs.header), `Bearer ${value.access_token}`)
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    this.authorizationUrl = authorizationUrl.toString()
  }

  async saveCodeVerifier(value: string): Promise<void> {
    await this.credentials.set(credentialRef(this.refs.verifier), value)
  }

  async codeVerifier(): Promise<string> {
    const value = await this.credentials.resolve(credentialRef(this.refs.verifier))
    if (value === undefined) throw new Error('MCP OAuth authorization verifier is unavailable')
    return value.value
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return this.readJson(this.refs.discovery)
  }

  async saveDiscoveryState(value: OAuthDiscoveryState): Promise<void> {
    await this.writeJson(this.refs.discovery, value)
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    const refs = scope === 'all'
      ? [this.refs.client, this.refs.tokens, this.refs.verifier, this.refs.discovery, this.refs.header, this.refs.pending]
      : scope === 'client' ? [this.refs.client]
        : scope === 'tokens' ? [this.refs.tokens, this.refs.header]
          : scope === 'verifier' ? [this.refs.verifier]
            : [this.refs.discovery]
    await Promise.all(refs.map(ref => this.credentials.unset(credentialRef(ref))))
  }

  private async readJson<T>(ref: string): Promise<T | undefined> {
    const value = await this.credentials.resolve(credentialRef(ref))
    if (value === undefined) return undefined
    try {
      return JSON.parse(value.value) as T
    } catch {
      throw new Error(`MCP OAuth credential ${JSON.stringify(ref)} has invalid stored data`)
    }
  }

  private async writeJson(ref: string, value: object): Promise<void> {
    await this.credentials.set(credentialRef(ref), JSON.stringify(value))
  }
}

/** Decode the small same-origin authorization request without retaining its body. */
async function readAuthorizationRequest(request: IncomingMessage): Promise<string> {
  const body = await new Promise<string>((resolve, reject) => {
    let text = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { text += chunk })
    request.once('end', () => resolve(text))
    request.once('error', reject)
  })
  const parsed: unknown = JSON.parse(body)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || typeof (parsed as { serverName?: unknown }).serverName !== 'string') {
    throw new Error('invalid MCP OAuth authorization request')
  }
  const serverName = (parsed as { serverName: string }).serverName
  if (!SERVER_NAME_PATTERN.test(serverName)) throw new Error('invalid MCP OAuth server name')
  return serverName
}

/** Decode the small same-origin catalog request without accepting connection details. */
async function readCatalogAddRequest(request: IncomingMessage): Promise<string> {
  const body = await new Promise<string>((resolve, reject) => {
    let text = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { text += chunk })
    request.once('end', () => resolve(text))
    request.once('error', reject)
  })
  const parsed: unknown = JSON.parse(body)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || typeof (parsed as { id?: unknown }).id !== 'string') {
    throw new Error('invalid MCP catalog request')
  }
  return (parsed as { id: string }).id
}

/**
 * Origin of the Web application that receives the OAuth-completion message.
 * @param port - Web host port serving the browser application.
 * @returns Exact origin accepted by the Settings browser.
 */
export function mcpOAuthAppOrigin(port: number): string {
  return `http://127.0.0.1:${String(port)}`
}

/**
 * Build callback HTML that never reflects identity-provider values into the browser.
 * @param success - Whether the authorization exchange completed successfully.
 * @param appOrigin - Exact local application origin allowed to receive completion.
 * @returns Static callback document for the external authorization window.
 */
export function oauthResultPage(success: boolean, appOrigin: string | undefined): string {
  const message = success ? 'MCP authentication completed. You can close this window.' : 'MCP authentication could not be completed. Return to Settings and try again.'
  const event = success && appOrigin !== undefined
    ? `<script>window.opener?.postMessage({type:"dsh-mcp-oauth-complete"}, ${JSON.stringify(appOrigin)});window.close()</script>`
    : ''
  return `<!doctype html><meta charset="utf-8"><title>MCP authentication</title><p>${message}</p>${event}`
}

/**
 * Reject duplicate names and malformed connection configuration before persistence.
 * @param settings - Durable directory candidate to validate.
 * @param config - Deployment-owned catalog configuration used to validate built-in entries.
 * @returns Nothing when every definition is valid.
 */
export function validateMcpDefinitions(settings: McpSettings, config: Config = {}): void {
  const names = new Set<string>()
  for (const server of settings.servers) {
    if (Object.hasOwn(server, 'env') || Object.hasOwn(server, 'headers')) {
      throw new Error(`mcp server ${JSON.stringify(server.serverName)} must use credential references instead of literal env or headers`)
    }
    if (names.has(server.serverName)) throw new Error(`mcp serverName ${JSON.stringify(server.serverName)} is duplicated`)
    names.add(server.serverName)
    if (server.catalogId !== undefined) validateCatalogDefinition(server, config)
    const clientConfig: ClientConfigType = server.transport === 'stdio'
      ? (() => { const { catalogId: _catalogId, ...config } = server; return { ...config, env: {} } })()
      : (() => { const { catalogId: _catalogId, ...config } = server; return { ...config, headers: {} } })()
    ClientConfig(clientConfig)
  }
}

/** Reject browser-authored alterations to a deployment-owned catalog connection. */
function validateCatalogDefinition(server: McpServerDefinition, config: Config): void {
  const entry = server.catalogId === undefined ? undefined : mcpCatalogEntry(server.catalogId)
  if (entry === undefined || server.transport === 'stdio') throw new Error('invalid MCP catalog integration')
  const provider = config.catalog?.[entry.id]
  const url = provider?.url ?? entry.defaultUrl
  if (url === undefined || (entry.auth === 'admin' && provider?.clientIdRef === undefined)) {
    throw new Error(`MCP integration ${JSON.stringify(entry.id)} requires administrator configuration`)
  }
  if (
    server.serverName !== entry.serverName
    || server.transport !== entry.transport
    || server.url !== url
    || server.oauth?.clientIdRef !== undefined
    || server.oauth?.clientSecretRef !== undefined
  ) {
    throw new Error(`MCP integration ${JSON.stringify(entry.id)} must use its administrator configuration`)
  }
}

/** Reject incomplete or unknown administrator catalog configuration at host load. */
function validateCatalogConfig(config: Config): void {
  for (const [id, provider] of Object.entries(config.catalog ?? {})) {
    const entry = mcpCatalogEntry(id)
    if (entry === undefined) throw new Error(`unknown MCP catalog integration ${JSON.stringify(id)}`)
    const url = provider.url ?? entry.defaultUrl
    if (url === undefined) throw new Error(`MCP integration ${JSON.stringify(entry.id)} requires an endpoint URL`)
    try {
      new URL(url)
    } catch {
      throw new Error(`MCP integration ${JSON.stringify(entry.id)} has an invalid endpoint URL`)
    }
    if (entry.auth === 'admin' && provider.clientIdRef === undefined) {
      throw new Error(`MCP integration ${JSON.stringify(entry.id)} requires an OAuth client id reference`)
    }
    if (provider.clientSecretRef !== undefined && provider.clientIdRef === undefined) {
      throw new Error(`MCP integration ${JSON.stringify(entry.id)} has an OAuth client secret reference without a client id reference`)
    }
  }
}

/**
 * Reject malformed workflows and target references that do not name a managed MCP server.
 * @param settings - Candidate workflow directory.
 * @param mcpSettings - Current managed MCP directory used to resolve server selections.
 * @returns Nothing after every workflow is coherent.
 */
export function validateMcpWorkflowDefinitions(settings: McpWorkflowsSettings, mcpSettings: McpSettings): void {
  const ids = new Set<string>()
  const servers = new Map(mcpSettings.servers.map(server => [server.serverName, server]))
  for (const workflow of settings.workflows) {
    if (ids.has(workflow.id)) throw new Error(`MCP workflow id ${JSON.stringify(workflow.id)} is duplicated`)
    ids.add(workflow.id)
    if (workflow.name.trim() === '') throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} needs a name`)
    if (!workflow.trigger.manual && !workflow.trigger.automatic) {
      throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} needs a manual or automatic trigger`)
    }
    if (workflow.trigger.automatic && workflow.trigger.rule.trim() === '') {
      throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} needs a rule for automatic triggering`)
    }
    if (workflow.steps.length === 0) throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} needs at least one step`)
    let answered = false
    for (const step of workflow.steps) {
      switch (step.kind) {
        case 'knowledge-base':
          break
        case 'answer':
          answered = true
          break
        case 'mcp-tool': {
          if (!answered) {
            throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} must answer before calling ${JSON.stringify(step.toolName)}`)
          }
          const server = servers.get(step.serverName)
          if (server === undefined || !server.enabled) {
            throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} selects unavailable server ${JSON.stringify(step.serverName)}`)
          }
          if (!step.toolName.startsWith(`mcp__${step.serverName}__`)) {
            throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} tool ${JSON.stringify(step.toolName)} is outside server ${JSON.stringify(step.serverName)}`)
          }
          if (step.instruction.trim() === '') {
            throw new Error(`MCP workflow ${JSON.stringify(workflow.id)} needs instructions for ${JSON.stringify(step.toolName)}`)
          }
          break
        }
      }
    }
  }
}

/** Render the configured workflow rules as model-facing runtime guidance. */
export function workflowPrompt(workflows: readonly McpWorkflowDefinition[]): string {
  const enabled = workflows.filter(workflow => workflow.enabled)
  if (enabled.length === 0) return ''
  const entries = enabled.map((workflow) => {
    const trigger = [
      workflow.trigger.manual ? `Manual activation arrives as [Automation: ${workflow.id}].` : '',
      workflow.trigger.automatic ? `Automatically use it only when the user's message matches this rule: ${workflow.trigger.rule}` : '',
    ].filter(Boolean).join(' ')
    const steps = workflow.steps.map((step, index) => {
      switch (step.kind) {
        case 'knowledge-base':
          return `${index + 1}. Search the Knowledge Base first. Use cloud_ls and cloud_pull, then inspect the staged files with workspace tools. If cloud tools are unavailable, say so clearly and continue only with what is available.`
        case 'answer':
          return `${index + 1}. Give the user a clear answer before any external action.`
        case 'mcp-tool':
          return `${index + 1}. Prepare ${step.toolName}: ${step.instruction} Explain the proposed external action, then call the tool. The runtime requires an approval prompt before it dispatches; never claim the action completed until the tool result succeeds.`
      }
    }).join('\n')
    return `## ${workflow.name}\n${trigger}\n${steps}`
  })
  return `# Configured MCP workflows\nUse a workflow only when its trigger applies. Keep its steps in order and do not substitute a different MCP tool.\n\n${entries.join('\n\n')}`
}

export default McpServerManager
