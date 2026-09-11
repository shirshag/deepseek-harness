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
import type {} from '@gyaani/dsh-tools'
import {
  Config as ClientConfig,
  type Config as ClientConfigType,
  type StdioConfig,
  type StreamableHttpConfig,
  type SseConfig,
} from './index.ts'

/** Settings namespace holding the Web MCP directory. */
export const MCP_SETTINGS_NAMESPACE = settingsNamespace('mcp')

const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const MCP_OAUTH_CALLBACK_PATH = '/mcp/oauth/callback'

/** Build the fixed loopback callback URI that OAuth providers must register. */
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

/** Durable settings document owned by {@link McpServerManager}. */
export interface McpSettings {
  /** Every Web-managed MCP server. */
  servers: McpServerDefinition[]
}

/** Safe state shown by the management API. */
export type McpServerView = McpServerDefinition & {
  /** Loader lifecycle state, or disabled when the definition is off. */
  status: 'disabled' | 'connecting' | 'connected' | 'failed'
  /** Public MCP tool names currently visible to agents. */
  tools: string[]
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
    toolCallTimeoutMs: z.number().default(60_000),
    failOnStartupError: z.boolean().default(false),
    reconnect: Reconnect,
  }),
])

/** Settings schema for the managed server directory. */
export const McpSettingsSchema: z<McpSettings> = z.object({
  servers: z.array(Definition).default([]),
})

declare module '@gyaani/cordis' {
  interface Context {
    /** Persisted Web MCP directory and live Loader reconciler. */
    mcpServers: McpServerManager
  }
}

/** Host service that projects the saved directory into mcp-client Loader entries. */
export class McpServerManager extends Service {
  // `webServer` is deliberately absent: it carries only the MCP OAuth redirect
  // routes, a Web-host affordance. The desktop surface disables the HTTP
  // server outright and carries requests over IPC, so a hard inject would
  // leave this row pending forever and fail the whole tree — while stdio MCP
  // servers, the reconciler, and every non-OAuth path work without it. The
  // routes attach through `ctx.inject` below, which waits for the service on
  // the hosts that do provide it and never fires on the ones that do not.
  static inject = ['settings', 'loader', 'tools']

  private source: () => McpSettings = () => ({ servers: [] })
  private readonly entries = new Map<string, string>()
  private readonly applied = new Map<string, string>()
  private chain: Promise<void> = Promise.resolve()

  constructor(ctx: Context) {
    super(ctx, 'mcpServers')
    installSettingsSection(ctx, MCP_SETTINGS_NAMESPACE, McpSettingsSchema, { servers: [] }, {
      validate: validateMcpDefinitions,
      setSource: (source) => { this.source = source },
      onChange: () => { void this.enqueueReconcile() },
    })
    ctx.effect(() => () => this.disposeEntries(), 'mcp-server-manager.entries')
    ctx.inject(['webServer'], (webCtx) => {
      const webServer = webCtx.get('webServer') as WebServerLike
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: '/mcp/oauth/authorize',
        handler: (request, response) => this.handleAuthorize(request, response),
      }), 'mcp-server-manager.oauth-authorize-route')
      webCtx.effect(() => webServer.register({
        kind: 'exact',
        path: MCP_OAUTH_CALLBACK_PATH,
        handler: (request, response) => this.handleCallback(request, response),
      }), 'mcp-server-manager.oauth-callback-route')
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
    const { label: _label, enabled: _enabled, oauth, ...config } = server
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
    if (providerError !== null || code === null || state === null) {
      response.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(oauthResultPage(false))
      return
    }
    try {
      await this.finishAuthorization(code, state)
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(oauthResultPage(true))
    } catch (error) {
      this.ctx.logger.warn(error)
      response.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(oauthResultPage(false))
    }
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
    return new ManagedOAuthProvider(credentials, this.oauthRefs(server.serverName), redirectUrl, server.oauth)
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

/** Fixed callback HTML never reflects identity-provider values into the browser. */
export function oauthResultPage(success: boolean): string {
  const message = success ? 'MCP authentication completed. You can close this window.' : 'MCP authentication could not be completed. Return to Settings and try again.'
  // The Web app is served at 127.0.0.1 while providers redirect to localhost.
  // The settings tab accepts only the fixed localhost origin and this message
  // has no privileged effect beyond refreshing its read-only projection.
  const event = success ? '<script>window.opener?.postMessage({type:"dsh-mcp-oauth-complete"}, "*");window.close()</script>' : ''
  return `<!doctype html><meta charset="utf-8"><title>MCP authentication</title><p>${message}</p>${event}`
}

/**
 * Reject duplicate names and malformed connection configuration before persistence.
 * @param settings - Durable directory candidate to validate.
 * @returns Nothing when every definition is valid.
 */
export function validateMcpDefinitions(settings: McpSettings): void {
  const names = new Set<string>()
  for (const server of settings.servers) {
    if (Object.hasOwn(server, 'env') || Object.hasOwn(server, 'headers')) {
      throw new Error(`mcp server ${JSON.stringify(server.serverName)} must use credential references instead of literal env or headers`)
    }
    if (names.has(server.serverName)) throw new Error(`mcp serverName ${JSON.stringify(server.serverName)} is duplicated`)
    names.add(server.serverName)
    const clientConfig: ClientConfigType = server.transport === 'stdio'
      ? { ...server, env: {} }
      : { ...server, headers: {} }
    ClientConfig(clientConfig)
  }
}

export default McpServerManager
