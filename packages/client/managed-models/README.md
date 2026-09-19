# @gyaani/dsh-client-managed-models

English | [中文](README.zh.md)

Admin-supplied model routes, browser half. It provides `ctx.managedModels` in the client tier: the route list read from the Gyaani Admin API and published to the host, plus each route's allowance for display.

The host half is [`@gyaani/dsh-llm-managed`](../../llm/llm-managed/), which holds the decryption secret and registers the routes on `ctx.llm`.

## Why this half exists at all

The Workbench session credential lives only in the browser, and the desktop transport deliberately keeps it there: renderer headers are rebuilt from an allowlist and the target origin is pinned to the internal `/api/` prefix, so the host cannot make an authenticated admin call. The knowledge-base feature established the resulting split — *listing in the browser, capability passed to the host* — and this package follows it rather than fighting it.

This plugin never handles the credential itself. Every request goes through `ctx.workbenchAccess`, which owns refresh, the single reactive retry and the unauthorized redirect. It never builds an absolute URL: paths stay root-relative so the access service resolves them beneath the deployment's configured API root and its prefix-escape guard applies.

It also never opens a sealed `connection` blob, and could not — the secret lives only in the host. The blob is forwarded byte for byte.

## Endpoints

| Path | Purpose |
|---|---|
| `GET /v1/model-list` | The routes this user may use, each with its sealed connection. Scoped by the bearer token alone — no tenant segment in the path, so a client cannot ask for another roster by editing one. |
| `GET /v1/model-usage` | This user's per-route allowance and spend. Display only. |

Rows are forwarded to the host in the backend's own snake_case. Translating here would put a second spelling of the contract in the browser, and the host would have to translate back in order to validate what the backend actually sent.

## Two deliberate failure asymmetries

- **A model-list failure aborts without publishing.** Publishing a partial set would revoke every route it omits, so a transient backend error would empty the picker. The reference backend does return `503 MODEL_CONNECTION_UNAVAILABLE` for the whole list when a single route cannot be sealed, which makes this the ordinary case rather than the rare one.
- **A usage failure does not stop the publish.** Usage is display only and nothing gates on it; refusing to publish over it would empty the picker to protect a number that changes nothing. The previous figures are kept, because a display that vanishes on a transient error is worse than one that is briefly stale.

A route with no usage row shows **no figure**, never a zero — a substituted zero reads as "exhausted" on a fully funded route. A usage id with no matching route is ignored: the model list is what says which routes exist.

`remaining_tokens` is taken exactly as published. It is computed server-side and is authoritative; a locally derived figure would disagree with the admin console the moment the backend changes how it counts.

## Model Experience

None, as this plugin contributes no prompt text, tool, or schema to any model request; it selects which provider routes the host registers, and the routes themselves shape requests.

## Known Limitations and Deferred Work

- **No refresh scheduler.** `refresh()` is driven by its caller. `connection_expires_at` reaches the host, but nothing here yet reacts to it or to sign-in, so a deployment must drive the cadence itself — and with the reference backend's ~300 s token TTL, that cadence has to be well under five minutes.
- **No picker or usage panel.** This package provides the data; rendering it beside a model row is a `ui-` package's work and is not built.
- **`signOut()` is not wired to the access service's `auth:unauthorized` event.** A caller must invoke it; nothing here subscribes yet.
- **No user-switch handling.** Routes are process-global on the host, so switching users must clear and re-publish; this half exposes `signOut()` for that but does not detect the switch.
