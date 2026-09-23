# @gyaani/dsh-workbench-identity-admin-api

English | [中文](README.zh.md)

Workbench identity provider backed by the Gyaani Admin API. It presents the caller's bearer to `GET <apiRoot>/v1/access/effective`, reads `user_id`, `client_id`, and the organization memberships from the answer, and returns a `WorkbenchPrincipal`. Verifications are de-duplicated and retained under configured freshness bounds.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `apiRoot` | *required* | Absolute `http(s)` root of the Gyaani Admin API. Rejected at load if it carries userinfo, a query, or a fragment. |
| `cacheTtlMs` | `60000` | How long a verified principal may be reused. |
| `negativeCacheTtlMs` | `5000` | How long a refusal may be reused. |
| `requestTimeoutMs` | `5000` | Deadline for one verification round trip. |
| `maxCacheEntries` | `1000` | Retained-verification ceiling. |

`apiRoot` is a Host value. `VITE_API_ROOT` is a browser build-time constant the Host cannot read, so deployments supply `GYAANI_ADMIN_API_ROOT` instead.

**`cacheTtlMs` must stay below the deployment's access-token lifetime.** This bound, not the token's expiry, is what makes a revoked credential stop working: the provider cannot see an opaque token's expiry, so a bound above it would keep serving a principal for a credential the server has already stopped accepting.

## Contracts

**The bearer is never retained.** It reaches one `Authorization` header and one SHA-256 hash. The cache key is `sha256(bearer, NUL, declaredOrganizationId)` — the NUL separator cannot appear in either component, so no two distinct inputs collide by concatenation — and the stored values are principals. A test walks the provider's retained state and asserts the raw token appears nowhere.

**A declared organization is a request, not a grant.** The browser's active organization lives in same-origin storage the Host cannot read, so the caller declares one and this provider resolves it against the memberships the server returned. One outside that list is refused, and the refusal names no organization at all, so the response cannot become a directory of the caller's other memberships.

**Verifications are single-flight.** One page load fires several independent RPCs and stream opens at once, each carrying the same token; without de-duplication the identity server would see a burst proportional to the Workbench's internal call graph rather than to its users. A caller that aborts abandons its own wait without cancelling the shared round trip, so one abort never fails the others.

**`unavailable` is never cached.** An unreachable server, a 5xx, or a timeout must not pin every caller into a failing state for the rest of the positive TTL. A malformed envelope is classified the same way: it is the server answering something the Host cannot read, which is unusable but is not evidence about the caller.

**Retention is bounded.** Token rotation mints a fresh cache key every refresh, so entries evict least-recently-used beyond `maxCacheEntries`.

## Model Experience

None, as identity verification is host-side authentication that never reaches a prompt, a tool schema, or model-visible content.

#### KV Cache effect

None; nothing here enters the model-visible prefix.

## Known Limitations and Deferred Work

- **`forget` clears the whole cache** — the declared organization is part of the key and is not known at sign-out, so precise eviction would require a scan. Sign-out is rare, and rebuilding another caller's entry costs one round trip, while a missed eviction keeps a signed-out session working until the bound expires.
- **No revocation push** — a credential revoked server-side keeps working until `cacheTtlMs` expires.
- **Permissions are returned, not interpreted** — the principal carries the server's permission strings; no policy evaluation happens here.
- **One identity server per composition** — a deployment federating several Admin API roots would need one provider instance per root and a routing rule this package does not define.
