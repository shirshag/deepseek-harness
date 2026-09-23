/**
 * Carrier-independent `/api` dispatch: the loopback-pinned privileged-method
 * fence and the API proxy fallback behind it. Every carrier composes this same
 * handler, so a physical transport can never reach the proxy around the fence.
 */

import type { Context } from '@gyaani/cordis'
import { toFetchHandler } from '@gyaani/dsh-host-apiproxy'
// Activates the `workbenchIdentity` Context merge read below. Type-only: the
// provider is optional, so this is `ctx.get`, never an `inject`.
import type {} from '@gyaani/dsh-workbench-identity'
import type { WorkbenchPrincipal } from '@gyaani/dsh-workbench-identity/types'
import { API_PATH, HOST_EVENTS_PATH, MUX_EVENTS_PATH } from './api-path.ts'
import { credentialFromHeaders, refusalResponse } from './caller-identity.ts'
import type { FetchHandler } from './rpc.ts'

/**
 * How the composed handler answers the two event-stream endpoints. `upgrade`
 * refuses them with 426 because the web carrier serves those events over a
 * WebSocket downlink; `stream` lets them reach the proxy's SSE responses,
 * which is how a carrier owning its own framing (Electron IPC) reads them.
 */
export type ApiEventDelivery = 'upgrade' | 'stream'

/** Carrier-supplied decision for one privileged call. */
export interface ApiDispatchOptions {
  /** Answer for the two event-stream endpoints. */
  readonly events: ApiEventDelivery
  /**
   * Whether one request may reach a privileged method. The web carrier reads
   * the request authority, since any LAN browser can reach its socket. A
   * carrier with no socket decides from the sender it admits instead: the
   * request never crossed a network, so there is no authority to read.
   */
  readonly privilegedTrust: (request: Request) => boolean
  /**
   * Whether a call that establishes no principal is refused.
   *
   * With this on there is no anonymous path: no `/api` method runs without a
   * verified caller, and none falls back to a default scope. Off, a caller
   * that presents nothing is served anonymously — but one that presents a
   * credential is still refused if it does not verify, because a rejected
   * credential is an authentication failure whatever the deployment's stance
   * on anonymous callers.
   */
  readonly requireAuthenticated: boolean
}

/**
 * Methods gated to loopback even on a trusted-host deployment. Native dialogs
 * act on the host machine; the settings and credential domains mutate the
 * user's configuration and secret store, and READING them is equally
 * privileged — `settings.describe` returns every exposed namespace's
 * configuration and `credentials.describe` reports whether an arbitrary
 * environment-variable name is configured and where from, which is
 * reconnaissance no anonymous caller should have. `trustedHosts` is a
 * DNS-rebinding fence, explicitly not authentication, so the whole
 * configuration plane stays loopback-same-origin until a real authentication
 * layer exists. `llm.discoverModels` belongs to that plane on both counts: it
 * carries a draft credential, and it makes the HOST issue a GET to a URL the
 * caller chose and reports back the status or the parsed body — an anonymous
 * LAN caller would have a probe for whatever the host can reach and the
 * browser cannot.
 *
 * The model catalog (`llm.providers`, `llm.models`) is deliberately NOT here:
 * it carries provider ids, display names, and model lists — no endpoints,
 * keys, or key state — and a LAN client's model picker legitimately needs it.
 */
const PRIVILEGED_METHODS = new Set([
  // A preset composition names the plugins a session runs, so reading one is
  // reconnaissance; copy and remove rearrange what the deployment offers, and
  // openDocument drives the host desktop — all more than the roster beside
  // them. (Authoring is copy-only, so no method here accepts composition text
  // or a path; the pin is about who may manage the roster at all.)
  //
  // CHOOSING one is not pinned, and `agentPreset.list` is not either. Picking a
  // preset looks like escalation — one of them mounts the toolset that edits the
  // live runtime — but `session.create` already takes an `agentPreset`, so
  // pinning only the switch would leave the same capability one method over.
  // The deeper reason is that the capability is not the preset's to grant: the
  // deployment's own default already carries `bash` and the filesystem tools, so
  // any caller that may start a session at all can already run commands as this
  // process. Pinning the switch would be a fence beside an open gate.
  'agentPreset.read',
  'agentPreset.copy',
  'agentPreset.openDocument',
  'agentPreset.remove',
  'host.pickDirectory',
  'host.openPath',
  'host.readFile',
  'settings.describe',
  'settings.openDocument',
  'settings.update',
  'settings.replace',
  'settings.mutate',
  'credentials.describe',
  'credentials.set',
  'credentials.unset',
  'llm.discoverModels',
  // Publishing a route set hands the host an endpoint and a credential to
  // start calling, and `published` reports which routes an install holds.
  // Both belong to the configuration plane, not the picker's roster.
  'models.publish',
  'models.published',
])

/**
 * Compose the `/api` fallback every carrier shares.
 *
 * Two fences, and neither replaces the other. Authentication answers who is
 * calling; the loopback pin below answers from where, and a page rebound
 * inside an authenticated user's browser carries that user's valid token —
 * so authentication alone does not close the confused-deputy hole that pin
 * exists for. The fences are fixed; only their inputs vary by carrier, so no
 * carrier can reach the API proxy without passing both.
 * @param ctx - Host plugin context reading the live `apiProxy` and optional `workbenchIdentity`.
 * @param options - carrier event delivery, privileged trust, and whether anonymous callers are served.
 * @returns handler for endpoints no `/api` interceptor owns.
 */
export function createApiFetchHandler(ctx: Context, options: ApiDispatchOptions): FetchHandler {
  return {
    async fetch(request) {
      const pathname = new URL(request.url).pathname
      // Authentication first, ahead of every other decision here: it is the
      // only fence that answers "who is calling", and the fences below answer
      // "from where", which is a different question. Running it first also
      // means no refusal below can leak that a method exists to a caller who
      // never established an identity.
      const identity = ctx.get('workbenchIdentity')
      let principal: WorkbenchPrincipal | undefined
      if (identity === undefined) {
        // The load asserts a provider is mounted when one is required; this
        // covers the window where one was disposed out from under a live
        // request (HMR, a failed reload) and fails closed rather than
        // silently serving the call unauthenticated.
        if (options.requireAuthenticated) {
          return await refusalResponse(request, { kind: 'unavailable', detail: 'no identity provider is mounted' })
        }
      } else {
        const credential = credentialFromHeaders(request.headers)
        if (credential === undefined) {
          if (options.requireAuthenticated) {
            return await refusalResponse(request, { kind: 'unauthenticated', reason: 'missing' })
          }
        } else {
          const verified = await identity.verify(credential, request.signal)
          if (!verified.ok) return await refusalResponse(request, verified.failure)
          principal = verified.principal
        }
      }
      const method = pathname.startsWith(`${API_PATH}/`)
        ? pathname.slice(API_PATH.length + 1)
        : undefined
      if (method !== undefined
        && PRIVILEGED_METHODS.has(method)
        && !options.privilegedTrust(request)) {
        return new Response('forbidden', { status: 403 })
      }
      if (options.events === 'upgrade'
        && request.method === 'GET'
        && (pathname === MUX_EVENTS_PATH || pathname === HOST_EVENTS_PATH)) {
        return new Response('upgrade required', {
          status: 426,
          headers: { connection: 'Upgrade', upgrade: 'websocket' },
        })
      }
      const apiProxy = ctx.get('apiProxy')
      if (apiProxy === undefined) return new Response('not found', { status: 404 })
      return toFetchHandler(apiProxy, principal).fetch(request)
    },
  }
}
