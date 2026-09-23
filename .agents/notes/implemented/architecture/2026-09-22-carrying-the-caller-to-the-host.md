# Agent Note: Carrying the caller to the Host

Status: implemented

English | [中文](2026-09-22-carrying-the-caller-to-the-host.zh.md)

## Problem

The identity seam can verify a credential, but nothing presents one.

The browser holds the Workbench bearer and attaches it only to Admin API calls; the harness carrier sets exactly one header, `content-type`. So the Host has a verifier and no input. Three gaps sit between them, and each has a wrong answer that is easy to reach.

A WebSocket open cannot carry a header. The two event downlinks are where a user's whole live session flows, and script cannot set `Authorization` on `new WebSocket(...)` — the handshake exposes one field a client controls.

A verified principal has to reach the code that will scope by it, and the obvious mechanism is ambient. An `AsyncLocalStorage` scope would make the principal readable anywhere below the call, including from asynchronous descendants that outlive it.

And a refusal has to mean something specific to the browser. "Your credential was refused" and "the identity server is down" demand opposite responses — sign in again, versus retry — and the carrier has exactly one place to express the difference.

## Decision

The credential travels as headers on the HTTP legs and as subprotocol tokens on the downlinks; the verified principal travels as an explicit call-context parameter; and refusals travel as two distinct RPC error codes.

**One overridable hook, not a stashed header map.** `AbstractApiClient.callerHeaders()` returns headers per call, because a bearer expires: a subclass that carries one refreshes it on the call that needs it. The base returns none, so the in-process, fixture and IPC carriers send no identity and need no change. Protocol headers are applied *after* the hook's, so an override can never displace `content-type` and turn a JSON POST into one the cross-site media-type fence would have to judge again.

**The subprotocol field carries what the header cannot.** The browser offers `dsh.v1` — this wire's framing — followed by `dsh.bearer.<base64url>` and `dsh.org.<base64url>`. base64url rather than base64 is load-bearing: `=` is not a legal RFC 6455 token character, so padding fails at the browser's own header serializer rather than at the Host. The server accepts and echoes `dsh.v1` and nothing else. Echoing an offered token would repeat the caller's own bearer in a response header, where proxies and logs see it; accepting an unknown one would let a future client believe in a framing this server does not speak. A token that does not survive a round trip is read as absent, never as some other caller's identity — `Buffer`'s base64url decoder ignores characters outside the alphabet, so a mangled token decodes to *something*, and accepting that something is how one caller's damaged credential resolves to another string.

**Verification completes before the upgrade.** A refused socket is refused at the handshake. Upgrading first and closing after is indistinguishable from a transport blip, and the client would retry it forever.

**The principal is a parameter.** `RpcCallContext` carries the signal and the principal together, and `UnaryRoutes[K].invoke` takes it. The cancellation ADR already states the rule this follows: a stale asynchronous descendant must not appear to retain authority, and a principal is exactly that class of value. An ambient scope would grant it that appearance for free. The cost is one parameter per route row, and the compiler enumerates every row.

**Two error codes, not one.** `unauthenticated` (with a reason) means sign in again; `identity-unavailable` means retry. Collapsing them turns one identity-server outage into a mass sign-out. `rejected` covers both a refused token and a declared organization the caller does not hold, because separating those would let a caller probe which organizations exist.

**An enveloped refusal is answered in the envelope's vocabulary.** A bare 401 reaches `AbstractApiClient` as `transport failure … HTTP 401` — an opaque throw that loses the code, and with it the distinction the two codes exist to carry. So the gate answers `200` plus a `ServerResponse` carrying the error and the request's own rpcId, salvaged from a *clone* of the body so the handler behind it can still read the original. The event streams and the export download carry no envelope and answer `401`/`503` instead.

**Authentication runs before the loopback pin, and does not replace it.** A page rebound inside an authenticated user's browser carries that user's valid token, so authentication alone does not close the confused-deputy hole. Both fences stay. Running authentication first also means an unauthenticated caller learns nothing about which methods are privileged.

**`requireAuthenticated` fails the load when nothing can perform it.** The two ways to absorb that at request time are both wrong: refusing everything is an outage, and serving everything is the hole the setting closes. The plugin throws at load instead, following the existing `web carrier requires webServer` precedent. The request path still fails closed, for the window where a provider is disposed under a live request.

## The wire may not navigate the page

`requestProtected` redirects to the login route when a session is lost, and must keep doing so: a user is waiting on that call. The wire may not. It runs on every unary call and every stream open, so one of them redirecting would throw the page away mid-prompt.

So the freshness rule was factored into `freshTokenSilently`, which refreshes and reports a lost session by returning `undefined`, and `ensureFreshToken` became a four-line wrapper that adds the redirect for the callers that want it. `callerBearer()` uses the silent one. The Host's own refusal is what drives the user back to the login route — one place decides, rather than every call site.

The same split produced `whenSettled()`, which the connect loop awaits before *every* generation. Without it a browser whose sign-in state is still unknown spends its whole backoff schedule opening connections the Host is bound to refuse, and the user sees a reconnect spinner where the login route belongs. The gate waits for an answer, not for a particular answer: a settled signed-out tab proceeds and is refused once, which is the signal the shell acts on.

## Alternatives considered

- **A query parameter or cookie for the WebSocket credential.** A query string lands in access logs and `Referer`; a cookie would be sent automatically on every same-origin request, which is precisely the ambient authority the Host/Origin fence exists to survive. The subprotocol field is script-set, per-open, and never logged as a URL.
- **A short-lived ticket minted over HTTP and redeemed on the socket.** Strictly better if TLS terminates at a logging proxy, and recorded as deferred — it costs a round trip and a server-side ticket store, which is not yet earned.
- **`AsyncLocalStorage` for the principal.** Rejected above. The repo's only ALS is the agent-registry initiator scope, and the cancellation ADR is directly on point.
- **Plain HTTP status codes for refusals.** Rejected: the client's existing carrier turns every non-2xx into one opaque throw, so the sign-out/retry distinction would not survive the trip.
- **Reading the `authorization` header inside `toFetchHandler`.** Rejected: it would put credential parsing in the contract layer the browser also imports. The principal is a constructor parameter there, so nothing in apiproxy reads a header and no route can be reached with an unverified identity.
- **Widening every `ApiProxy` method to take the call context now.** Rejected as premature: ~58 signatures for a value nothing reads yet. `session.list` takes it, as the first method whose answer will depend on who is asking, which keeps the threading exercised rather than nominal.

## Consequences

Nothing composes the identity provider yet, so this change is inert in every shipped bundle: `requireAuthenticated` defaults to false, no provider is mounted, and every caller is served anonymously exactly as before. The mechanism is complete and the deployment decision is the next PR's, because enabling authentication before sessions have owners would refuse callers without giving them anything.

`callerHeaders()` is now part of the carrier contract. A future platform subclass that needs to name its caller overrides one method; one that does not, inherits the empty default.

The `dsh.v1` subprotocol is a wire commitment. A client offering it gets it echoed; a client offering only something else is refused. Pre-credential clients offer nothing and negotiate nothing, so the change is backward-compatible at the handshake.

`VerificationCache` is now reached on the request path, so its TTL is what bounds how long a revoked credential keeps working on the harness wire, not just on the Admin API.
