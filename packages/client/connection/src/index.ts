/** Host HTTP bridge for browser-client RPC. */
import type { Context } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import type { IncomingMessage } from 'node:http'
import type {} from '@gyaani/dsh-attachment'
// Activates the `workbenchIdentity` Context merge; the provider is optional,
// so it is read with ctx.get rather than injected.
import type {} from '@gyaani/dsh-workbench-identity'
// Activates the webServer Context merge used below.
import type { WebRoute, WebUpgradeRoute } from '@gyaani/dsh-host-webserver'
import { API_PATH, HOST_EVENTS_PATH, MUX_EVENTS_PATH } from './api-path.ts'
import { bridge, DEFAULT_MAX_REQUEST_BODY_BYTES } from './http-bridge.ts'
import { assertTrustedAuthority, isTrustedApiRequest } from './api-request-trust.ts'
import { HostConnectionService } from './rpc-host.ts'
import type { ConnectionCarrier } from './rpc.ts'
import { rejectWebSocketUpgrade, WebSocketDownlinks, type UpgradeRefusal } from './websocket-downlink.ts'
import { credentialFromUpgrade } from './caller-identity.ts'

export type {
  ConnectionCarrier,
  ConnectionRpcAuthority,
  ConnectionRpcEndpointMatcher,
  ConnectionRpcHandler,
  ConnectionRpcHandlerOptions,
  HostConnectionHandle,
  HostConnectionRpc,
} from './rpc.ts'
export { HostConnectionService } from './rpc-host.ts'

export { API_PATH, HOST_EVENTS_PATH, MUX_EVENTS_PATH } from './api-path.ts'

/** Stable Cordis plugin name. */
export const name = 'client-connection'

/** Headroom for RPC JSON fields around aggregate base64 image payloads. */
const REQUEST_ENVELOPE_HEADROOM_BYTES = 1024 * 1024

function assertImageBodyCapacity(ctx: Context, maxRequestBodyBytes: number): void {
  const attachments = ctx.get('attachments')
  if (attachments === undefined) return
  const requiredImageBodyBytes = Math.ceil(
    attachments.imageLimits.maxMessageImageBytes * 4 / 3,
  ) + REQUEST_ENVELOPE_HEADROOM_BYTES
  if (maxRequestBodyBytes < requiredImageBodyBytes) {
    throw new Error(
      `client-connection maxRequestBodyBytes (${String(maxRequestBodyBytes)}) must be at least `
      + `${String(requiredImageBodyBytes)} for the configured aggregate image limit`,
    )
  }
}

/** Services required before providing Connection; the selected carrier supplies its own transport. */
export const inject: string[] = []

/**
 * Decide whether one WebSocket upgrade may proceed.
 * @param ctx - context reading the optional identity provider.
 * @param req - the upgrade request, whose subprotocol field carries any credential.
 * @param requireAuthenticated - whether an anonymous upgrade is refused.
 * @returns the refusal to send, or undefined when the upgrade may proceed.
 */
async function authorizeUpgrade(
  ctx: Context,
  req: IncomingMessage,
  requireAuthenticated: boolean,
): Promise<UpgradeRefusal | undefined> {
  const identity = ctx.get('workbenchIdentity')
  if (identity === undefined) return requireAuthenticated ? 'unavailable' : undefined
  const { credential } = credentialFromUpgrade(req.headers)
  if (credential === undefined) return requireAuthenticated ? 'unauthorized' : undefined
  const verified = await identity.verify(credential)
  if (verified.ok) return undefined
  return verified.failure.kind === 'unavailable' ? 'unavailable' : 'unauthorized'
}

/** Plugin config: the deployment's non-loopback serving authorities. */
export interface ConnectionConfig {
  /** Physical carrier for the composed client. */
  carrier?: ConnectionCarrier
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The /api trust fence refuses any
   * request whose Host is neither loopback nor listed here, so a
   * non-loopback (`0.0.0.0`) deployment must declare the names it is reached
   * by (the dsh CLI derives the machine's LAN IP literals itself). An entry
   * that is not a bare, canonical authority fails the plugin load.
   */
  trustedHosts?: string[]
  /** Maximum buffered JSON body for every `/api` request. */
  maxRequestBodyBytes?: number
  /**
   * Whether every `/api` call and event stream must carry a verified caller.
   *
   * On, there is no anonymous path and no default scope: a deployment that
   * turns this on and mounts no identity provider fails the load rather than
   * serving every caller as nobody. Off is the loopback and desktop stance,
   * where the transport itself is the boundary.
   */
  requireAuthenticated?: boolean
}

export const Config: z<ConnectionConfig> = z.object({
  carrier: z.union([z.const('web'), z.const('ipc')]).default('web'),
  trustedHosts: z.array(String).default([]),
  maxRequestBodyBytes: z.natural().min(1).default(DEFAULT_MAX_REQUEST_BODY_BYTES),
  requireAuthenticated: z.boolean().default(false),
})

/**
 * Mounts the API gateway under the transport prefix the configured carrier
 * owns. The web carrier registers the `/api` route, where every request passes
 * the browser-trust fence first (DNS-rebinding and cross-site defense —
 * [api-request-trust](./api-request-trust.ts)). The `ipc` carrier registers no
 * route and dispatches through `ctx.connection.apiFetchHandler()` instead.
 * Both reach the API proxy only behind the shared privileged-method fence in
 * [api-dispatch](./api-dispatch.ts).
 * @param ctx - Host plugin context.
 * @param config - resolved plugin config (schema defaults applied).
 */
export function apply(ctx: Context, config?: ConnectionConfig): void {
  // The Loader resolves schema defaults; hand-built test contexts may pass none.
  const trustedHosts = config?.trustedHosts ?? []
  const maxRequestBodyBytes = config?.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES
  const carrier = config?.carrier ?? 'web'
  const requireAuthenticated = config?.requireAuthenticated ?? false
  // Config boundary: a malformed entry fails the load loudly here rather than
  // silently authorizing its hostname prefix at request time.
  for (const entry of trustedHosts) assertTrustedAuthority(entry)
  // A deployment asking for authentication with nothing able to perform it is
  // a composition mistake, and the only two ways to absorb it at request time
  // are both wrong: refusing everything is an outage, and serving everything
  // is the hole the setting was meant to close. Fail the load instead, where
  // the operator can still see why.
  if (requireAuthenticated && ctx.get('workbenchIdentity') === undefined) {
    throw new Error(
      'client-connection: requireAuthenticated needs a workbenchIdentity provider '
      + '(compose @gyaani/dsh-workbench-identity-admin-api before this plugin)',
    )
  }
  if (ctx.get('apiProxy') !== undefined) assertImageBodyCapacity(ctx, maxRequestBodyBytes)
  const connection = new HostConnectionService(ctx, trustedHosts, carrier, maxRequestBodyBytes, requireAuthenticated)
  if (carrier === 'ipc') {
    // The carrier owns its own transport and reads `ctx.connection` for the
    // composed handler; nothing physical is registered here.
    ctx.inject(['apiProxy'], (apiCtx) => {
      assertImageBodyCapacity(apiCtx, maxRequestBodyBytes)
    })
    return
  }
  const webServer = ctx.get('webServer')
  if (webServer === undefined) throw new Error('client-connection: web carrier requires webServer')
  const fetchHandler = connection.apiFetchHandler()
  const route: WebRoute = {
    kind: 'prefix',
    path: API_PATH,
    handler: async (req, res) => {
      if (!isTrustedApiRequest(req, trustedHosts)) {
        res.writeHead(403)
        res.end('forbidden')
        return
      }
      await bridge(req, res, fetchHandler, maxRequestBodyBytes)
    },
  }
  ctx.effect(() => webServer.register(route), 'client-connection: /api route')
  ctx.inject(['apiProxy'], (apiCtx) => {
    assertImageBodyCapacity(apiCtx, maxRequestBodyBytes)
    const downlinks = new WebSocketDownlinks(apiCtx.apiProxy)
    const registerDownlink = (
      path: string,
      handle: WebUpgradeRoute['handler'],
    ): void => {
      // The `webServer` resolved above through `ctx.get`, not
      // `apiCtx.webServer`. This plugin declares no injections, so the
      // property proxy is topology-sensitive and reads undefined inside this
      // injected fiber: the access threw, the effect died, and both WebSocket
      // downlinks went unregistered while `/api` kept answering over HTTP.
      // The webserver then destroys every upgrade socket as an unknown route,
      // which the browser reports only as a failed connection.
      apiCtx.effect(() => webServer.registerUpgrade({
        path,
        handler: (req, socket, head) => {
          if (!isTrustedApiRequest(req, trustedHosts)) {
            rejectWebSocketUpgrade(socket)
            return
          }
          // The downlink carries a user's whole live session, so it passes the
          // same identity gate as the unary leg. Verification is a round trip
          // and the upgrade handler is synchronous, so the socket is held
          // un-upgraded until the answer arrives and refused outright on
          // failure — never upgraded first and closed after, which a client
          // cannot tell from a transport blip and would retry forever.
          void authorizeUpgrade(apiCtx, req, requireAuthenticated).then((refusal) => {
            if (refusal !== undefined) {
              rejectWebSocketUpgrade(socket, refusal)
              return
            }
            void handle(req, socket, head)
          }, (error: unknown) => {
            console.error('[client-connection] WebSocket identity gate failed:', error)
            rejectWebSocketUpgrade(socket, 'unavailable')
          })
        },
      }), `client-connection: ${path} WebSocket`)
    }
    apiCtx.effect(() => () => downlinks.close(), 'client-connection: WebSocket downlinks')
    registerDownlink(MUX_EVENTS_PATH, (req, socket, head) => { downlinks.handleMux(req, socket, head) })
    registerDownlink(HOST_EVENTS_PATH, (req, socket, head) => { downlinks.handleHost(req, socket, head) })
  })
}
