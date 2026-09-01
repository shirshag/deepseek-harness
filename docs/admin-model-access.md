# Admin-Controlled Model Access

This implementation reference defines an admin-owned model catalog and a finite token allowance for each user and exact model route. The web harness displays only the models assigned by the admin application, lets the user select one for the current session, and sends every model call through the admin backend.

## Responsibilities

The admin backend owns model-route configuration, provider credentials, user assignments, quota accounting, and provider streaming. The portal supplies the authenticated user's current access token. The harness owns conversation assembly, model selection UI, and rendering the assignment and balance returned by the admin backend.

The harness does not store provider credentials, user access tokens, reservations, or quota balances as durable session data. A session identifier lets the backend associate a session with its authenticated owner without putting identity data in the session log.

## Admin data and controls

A model route is the exact `{ provider, model }` pair accepted by the backend. It stores display metadata, model capabilities, provider-specific capacity, and the credential reference used only by the backend.

An entitlement belongs to one authenticated user and one model route. It stores `tokenLimit`, `usedTokens`, `reservedTokens`, `remainingTokens`, an enabled state, and whether the route is that user's default. `remainingTokens` is the allowance left after both completed usage and live reservations. Each user can have at most one default enabled route.

A reservation belongs to one entitlement and one stable request id. It records the reserved maximum charge, settlement status, actual token buckets, and any released amount. The unique request id makes retries idempotent.

The admin application must let an administrator:

- Create, disable, and update model routes without exposing provider credentials to users.
- Assign or remove a route for a user.
- Set, top up, or reset that route's finite token allowance.
- Select the user's default route.
- Inspect completed usage, active reservations, failures, and the current balance for each assigned route.

There is no automatic refill period in the first release. An administrator changes the allowance when more usage is granted.

## Admin HTTP API

Every endpoint verifies the portal bearer token and derives the user identity from it. The client never submits a user id or an allowance value.

`GET /v1/ai/assignments?sessionId=<sessionId>` returns the authenticated user's assigned routes and establishes or validates the backend-side owner of that session. Its response includes an assignment revision, the optional default route, and one entry per route with its provider, model, display metadata, accepted reasoning efforts, input capabilities, `tokenLimit`, and `remainingTokens`.

`POST /v1/ai/streams` accepts the authenticated session id, a stable request id, the selected provider and model, and the complete provider-neutral model request. The endpoint verifies that the session belongs to the caller, that the route remains assigned and enabled, and that its remaining allowance can fund the request. It returns the standard model stream, including its final provider-reported usage chunk and terminal finish.

The stream endpoint is the only model-provider path for portal sessions. It does not return provider API keys, internal reservation ids, or another user's assignment data.

## Quota lifecycle

The backend counts uncached input, output, cache-read, and cache-write tokens against the entitlement for the requested route only. Usage on one route never reduces another route's allowance.

Before dispatch, the backend computes a provider-specific worst-case charge from the fully serialized request, the permitted output cap, and any billable cache allowance. It atomically creates or reuses the request's reservation only when that maximum charge fits in `remainingTokens`. It passes the resulting output cap to the provider so a successful request cannot exceed the reservation.

After the provider finishes, errors, or is cancelled, the backend records the exact reported usage and releases any unused reservation. A provider failure with no billable usage releases the whole reservation. Retrying the same request id returns the existing reservation outcome instead of reserving the allowance again.

When a request cannot be funded, the backend rejects it before provider dispatch with `model-quota-exhausted` and the current balance. A revoked or unassigned route fails with `model-not-assigned`. An invalid or expired portal credential fails with `auth-required`.

## Portal and harness integration

The portal injects an asynchronous `getAccessToken()` callback into the browser application. The browser obtains a current token for policy reads and prompt submission. The host keeps the token only in memory for the active session and sends it to the admin backend for later model steps in that live turn. It never writes the token to a session event, settings document, export, telemetry record, browser event frame, or diagnostic.

The host replaces the existing local model directory with the assignments response. `session.models` returns only assigned routes and their balances. `session.selectModel` accepts only a listed route with a positive balance. A selected route remains the session selection until the user changes it. A new session starts with the backend-provided default route.

A global LLM stream listener forwards every session-scoped model call to `POST /v1/ai/streams` and never falls through to a locally configured provider. This includes ordinary conversation requests, later tool-driven steps, subagents, compaction, and session-title calls. A session-scoped call without a live portal credential fails before dispatch and requires the user to authenticate again.

The web bundle removes the editable Models and provider-configuration page. The composer model picker groups only assigned routes, shows each route's remaining balance, disables exhausted routes, and refreshes its directory after a completed stream and whenever the picker opens.

## Acceptance criteria

- An administrator can independently assign two models with different finite allowances to one user.
- The user can choose either funded assigned model in a session, and the choice remains active until changed.
- The user cannot select or invoke an unassigned, revoked, disabled, or exhausted model.
- Concurrent calls and retries cannot spend more than one route's remaining allowance.
- Input, output, cache-read, and cache-write usage settle against only the selected route.
- Model calls made by subagents, compaction, and title generation follow the same gateway and quota rules.
- Provider credentials and portal access tokens never appear in browser-visible data, logs, exports, or durable session records.
