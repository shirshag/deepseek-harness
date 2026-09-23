# @gyaani/dsh-access-envelope

English | [中文](README.zh.md)

The Workbench effective-access protocol, defined once. `resolveApiPath()` turns a root-relative path into an absolute URL below the configured API root; `normalizeEffectiveAccess()` validates the `GET /v1/access/effective` response into an `EffectiveAccessSnapshot`; `selectOrganization()` picks one membership from the returned list. The identity brands `WorkbenchUserId`, `WorkbenchClientId`, and `WorkbenchOrgId` are declared here too.

Three separately bundled consumers speak this protocol and share no Cordis graph: the browser access plugin (`dsh-client-access`), the Web shell's pre-sign-in login adapter (`dsh-client-web`), and the Host identity provider (`dsh-workbench-identity-admin-api`). Before this package the path rule existed twice, in `access/service.ts` and `login-api.ts`; a Host copy would have been a third.

## Composition

This package is a shared library, not a Cordis plugin. It is deliberately free of the DOM, `node:`, and any Cordis `Context` merge, because the Host and Client typecheck programs merge `Context` under the same keys — a module reachable from both faces must contribute no merge of its own. It compiles against the web-standard `URL` alone, which both Node 22 and every browser provide.

## Contracts

`resolveApiPath` refuses a path that is not root-relative, is protocol-relative, contains a backslash, or escapes the configured prefix, and collapses a duplicated `/v1` segment so callers always write the full path regardless of whether the deployment's root already ends in `/v1`. Its `subject` argument names the calling surface in diagnostics.

`normalizeEffectiveAccess` treats the response as untrusted: the envelope must carry `success: true`, and every identity field must be a non-empty string. It returns frozen data without an organization selection, so the caller supplies its own notion of which organization is active.

`selectOrganization` resolves `preferred` → `primary` → first. A `preferred` value absent from the list never wins. The Host depends on exactly that: an organization a request *declares* is a request, never a grant, and the caller's actual memberships are the only authority.

## Model Experience

None, as this package sits on the authentication path and never reaches a prompt, a tool schema, or model-visible content.

#### KV Cache effect

None; nothing here enters the model-visible prefix.

## Known Limitations and Deferred Work

- **No token parsing** — a Workbench access token is opaque, so identity is established only by asking the server. This package validates the answer; it cannot verify a credential offline.
- **Response shape is server-defined** — the normalizer pins the fields consumers rely on and passes the rest through unread, so a server-side rename fails loudly here rather than at the consumer.
