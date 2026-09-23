# Agent Note: Host-verified Workbench identity

Status: implemented

English | [中文](2026-09-22-host-verified-workbench-identity.zh.md)

## Problem

The Host has no idea who is calling it.

The Workbench bearer lives only in the browser: `WorkbenchAccess` attaches it to Admin API calls and nowhere else, and the apiproxy carrier sets exactly one header, `content-type`. Real identity — `user_id`, `client_id`, organization memberships — comes from `GET /v1/access/effective`, and the token is **opaque**: nothing in this repository decodes a claim from it, and there is no signing key to check. The Host's `/api` is fenced only by `isTrustedApiRequest`, a confused-deputy Host/Origin check whose own ADR defers remote authentication.

That gap blocks per-user chat persistence. Sessions are stored unowned, so scoping them to a user first requires the Host to know, for each call, which user is making it — and to learn that from a credential it can verify rather than from a value the client asserts.

Establishing that requires a round trip to the identity server, which raises three questions a naive implementation gets wrong: what to do with the credential afterwards, how often to ask, and how to tell "you are not allowed" apart from "I could not find out".

## Decision

A capability seam, `ctx.workbenchIdentity`, with a Service Definition (`dsh-workbench-identity`) and one Provider (`dsh-workbench-identity-admin-api`). `verify(credential)` answers with a `WorkbenchPrincipal` — `clientId`, `organizationId`, `userId`, `permissions`, `verifiedUntil` — or with the reason it did not.

Four rules carry the weight.

**Failures are returned, not thrown.** A wire layer owes a caller a different answer for "your credential was refused" than for "the identity server is down": the first means sign in again, the second means retry. An exception channel collapses both into one `catch`, and the collapse defaults to the wrong one — an outage would sign every user out. `WorkbenchIdentityFailure` separates `unauthenticated` from `unavailable`, and a thrown error from `verify` now means a programming fault, never a rejected caller.

**The bearer is transient.** It reaches one `Authorization` header and one SHA-256 hash, and appears in no retained structure, no log line, and no failure detail. The cache is keyed by `sha256(bearer, NUL, declaredOrganizationId)`; the values are principals. Without this rule the cache *is* a credential store, and every diagnostic that dumps it becomes a credential leak.

**`organizationId` is required, and a declared organization is a request rather than a grant.** The browser's active organization lives in same-origin storage the Host cannot read, so the caller declares one in a header. A declared value is resolved against the memberships the server returned and refused when it is not among them — otherwise a header would widen its own scope, which is the whole attack. The refusal names no organization, so it cannot be used to enumerate memberships. An organization-less token is refused at verification rather than reaching a consumer as a partial principal that every downstream check would have to re-examine.

**Freshness belongs to the provider, and `unavailable` is never cached.** One page load fires several RPCs and stream opens at once with the same token, so verifications are single-flight: N concurrent callers cause one round trip. A caller that aborts abandons its own wait without cancelling the shared call, because one caller's cancellation is not evidence about the others. Retention is LRU-bounded, since token rotation mints a fresh key every refresh. And a transient outage is never stored, or one blip would pin every caller into failure for the rest of the positive TTL.

## The envelope had to become its own package

The plan put the shared effective-access helpers on a `./access-envelope` subpath of the identity Definition. That is not implementable here. `tsconfig.client.json` splits the Host and Client typecheck programs precisely because both merge cordis `Context` under the same keys, and TypeScript project references are program-wide — so a Client package referencing the identity Definition would drag `ctx.workbenchIdentity` and everything reachable from it into the browser program.

`@gyaani/dsh-access-envelope` is therefore a separate cordis-free leaf, following the documented `dsh-compaction/checkpoint` precedent. It compiles against the web-standard `URL` alone — no DOM beyond that, no `node:`, no `Context` merge — so all three consumers can share it.

This deletes owned code rather than adding it: `resolveApiPath` and `normalizeEffectiveAccess` already existed twice, in `access/service.ts` and `web/login-api.ts`, and a Host copy would have been a third that `pnpm run duplication` would flag. The identity brands move with them, because two nominally distinct `WorkbenchUserId` types are exactly what branding exists to prevent.

`selectOrganization` moved too, as a pure function over a list plus a preference. The browser keeps the storage of its prior choice; the Host supplies the declared header. One rule, two sources — and the Host's refusal of a non-member organization is a direct consequence of the shared rule never honouring a preference outside the list.

## Alternatives considered

- **Decode the token on the Host.** Not possible: the token is opaque, with no claim structure and no key. Even if it became a JWT, verifying signature and expiry locally would not yield organization membership, which is server state.
- **Trust a client-sent user id.** A forgery seam. Any value the client asserts about its own identity is worth exactly nothing, which is why `WorkbenchCredential` carries a bearer and a *declared* organization, and the principal is built only from the server's answer.
- **Throw on refusal.** Rejected above: it makes an outage indistinguishable from a rejection at the one place the distinction decides whether the user keeps working.
- **Cache `unavailable` results.** Rejected: it converts a transient outage into a sustained one.
- **No cache at all.** Rejected: a page load's fan-out would multiply into as many identity round trips as the Workbench has internal calls, coupling the identity server's load to our call graph rather than to our users.

## Consequences

The Host gains one authenticated notion of "who is calling", which the RPC layer can thread and the session store can scope by. Nothing reads it yet: this change adds the seam and deletes a duplication, and is behaviour-neutral by construction — no plugin row composes the provider.

`cacheTtlMs` becomes a security-relevant setting. It, not the token's expiry, is what makes a revoked credential stop working, because the provider cannot see an opaque token's expiry. Its default is 60s against a typical 300s token lifetime; a deployment that raises it above the token lifetime keeps serving principals for credentials the server has already stopped accepting.

`GYAANI_ADMIN_API_ROOT` is a new Host environment value. `VITE_API_ROOT` is a browser build-time constant and cannot serve.
