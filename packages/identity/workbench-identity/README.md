# @gyaani/dsh-workbench-identity

English | [中文](README.zh.md)

Service Definition for the Workbench identity seam (`ctx.workbenchIdentity`): turning a credential a caller presented into a verified principal. `verify(credential, signal)` answers with a `WorkbenchPrincipal` — `clientId`, `organizationId`, `userId`, `permissions`, `verifiedUntil` — or with the reason it did not. `forget(bearer)` drops any retained verification at sign-out.

A Workbench access token is opaque to the Host: nothing in this repository decodes a claim from it, and there is no signing key to check. Identity is therefore established by *asking* the identity server, and this seam is the one place that happens. Providers own which server, how long an answer may be reused, and how failures are classified.

## Composition

Compose exactly one provider. `@gyaani/dsh-workbench-identity-admin-api` verifies against the Gyaani Admin API. Consumers declare `inject: ['workbenchIdentity']`, or read it with `ctx.get('workbenchIdentity')` where a deployment may legitimately mount none.

## Contracts

**Failures are returned, not thrown.** A wire layer owes a caller a different answer for "your credential was refused" than for "the identity server is down", and an exception channel collapses the two into one `catch`. A thrown error from `verify` therefore means a programming fault, never a rejected caller. `WorkbenchIdentityFailure` separates `unauthenticated` — with reason `missing`, `expired`, `rejected`, or `no-organization` — from `unavailable`, which the caller retries rather than signing out.

**The bearer is transient.** It may be sent to the identity server and hashed for a cache key, and must appear in no retained structure, no log line, and no returned failure detail. A provider that leaks it turns every diagnostic surface into a credential store.

**`organizationId` is required.** An organization-less token has no scope, so it is refused at verification rather than reaching a consumer as a partial principal that every downstream check would have to re-examine.

**Freshness belongs to the provider.** Providers may serve a result from a bounded cache; consumers must not cache across operations, so that a revoked credential stops working within the provider's bound rather than a consumer's.

## Model Experience

None, as identity verification is host-side authentication that never reaches a prompt, a tool schema, or model-visible content.

#### KV Cache effect

None; nothing here enters the model-visible prefix.

## Known Limitations and Deferred Work

- **No offline verification** — every provider needs a reachable identity server; there is no cryptographic path that avoids the round trip while tokens stay opaque.
- **`forget` takes only the bearer** — a provider keying its cache by more than the credential cannot evict precisely and may clear more than the one entry.
- **No revocation push** — a credential revoked server-side keeps working until the provider's freshness bound expires.
