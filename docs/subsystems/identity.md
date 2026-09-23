# Caller Identity

English | [中文](identity.zh.md)

The identity seam of [dsh-workbench-identity](../../packages/identity/workbench-identity) answers one question for the Host: who is making this call? A Workbench access token is opaque — nothing in this repository decodes a claim from it, and there is no signing key to check — so identity is established by presenting the credential to the identity server and reading the answer. [dsh-workbench-identity-admin-api](../../packages/identity/workbench-identity-admin-api) does that against `GET /v1/access/effective`.

This is distinct from [User Credentials](credentials.md), which keeps *our* secrets out of configuration. That seam answers "what is the API key for this provider"; this one answers "which user is calling us, and may they be trusted to say so". Confusing the two is how a configuration value becomes an authentication decision.

Source: [`packages/identity/workbench-identity/src/index.ts`](../../packages/identity/workbench-identity/src/index.ts)

## What a caller presents

A credential is valid only for the duration of the `verify` call it is passed to. `bearer` is the caller's live access token; nothing downstream may retain, log, retransmit, or place it in an error's details, and a provider needing a cache key derives one by hashing it.

`declaredOrganizationId` is a *request*, not a grant. The browser's active organization lives in same-origin storage the Host cannot read, so the caller declares one and the provider resolves it against the memberships the server returned. One outside that list is refused — otherwise a request header would widen its own scope.

```ts type-equiv
/**
 * One caller's presented credential, valid only for the duration of the
 * `verify` call it is passed to.
 *
 * `bearer` is the caller's live access token. Nothing downstream of `verify`
 * may retain, log, retransmit, or place it in an error's details: a provider
 * that needs a cache key derives one by hashing it.
 */
interface WorkbenchCredential {
  /** The caller's bearer token, without the `Bearer ` scheme prefix. */
  readonly bearer: string
  /**
   * Organization the caller declares it is acting in. A declared value is a
   * *request*, never a grant: the provider resolves it against the
   * memberships the server returns, and an organization the caller is not a
   * member of is refused rather than honoured.
   */
  readonly declaredOrganizationId?: string
}
```

## What verification yields

`verify` **returns** a failure rather than throwing. A wire layer owes a caller a different answer for "your credential was refused" than for "the identity server is down": the first means sign in again, the second means retry. An exception channel collapses both into one `catch`, and the collapse defaults to the wrong one — an outage would sign every user out. A thrown error from `verify` therefore means a programming fault, never a rejected caller.

`organizationId` is required on the principal. An organization-less token has no scope, so it is refused at verification rather than reaching a consumer as a partial principal that every downstream check would have to re-examine.

```ts type-equiv
/** Outcome of one verification. */
type WorkbenchIdentityResult =
  | { readonly ok: true; readonly principal: WorkbenchPrincipal }
  | { readonly ok: false; readonly failure: WorkbenchIdentityFailure }
```

## Freshness

Providers may serve a result from a bounded cache; consumers must not cache across operations, so a revoked credential stops working within the provider's bound rather than a consumer's. Because the provider cannot see an opaque token's expiry, that bound — not the token's own lifetime — is what makes revocation take effect, which makes it a security-relevant setting rather than a performance knob.

Verifications are single-flight: one page load fires several independent calls carrying the same token, and without de-duplication the identity server's load would track our internal call graph rather than our users. A caller that aborts abandons its own wait without cancelling the shared round trip. An `unavailable` outcome is never cached, so one transient outage cannot pin every caller into failure for the rest of the positive TTL.

## Shared envelope

[dsh-access-envelope](../../packages/identity/access-envelope) holds the effective-access protocol itself — path resolution, response normalization, organization selection, and the identity brands. It is free of the DOM, `node:`, and any Cordis `Context` merge, because the Host and Client typecheck programs merge `Context` under the same keys; a module reachable from both faces must contribute no merge of its own. That is what lets the browser access plugin, the Web shell's login adapter, and the Host provider share one definition of the protocol instead of three.
