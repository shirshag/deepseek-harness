# Agent Note: Workbench owns its effective-access session and navigation grants

Status: implemented

English | [中文](2026-09-01-workbench-effective-access.zh.md)

## Decision

The standalone Workbench starts from same-origin browser storage, not from a copied Super Admin session or shared application state. The shell validates `VITE_API_ROOT`, `VITE_MAIN_APP_URL`, and `VITE_APP_BASE_PATH` at build time, provides the resulting values through Cordis, and mounts under `/workbench/`. The access plugin accepts only root-relative API paths beneath that API root and attaches the access token only as a bearer header on protected requests. It does not construct cookie headers, copy cURL headers, or place tokens in URLs.

The plugin hydrates `access_token`, `refresh_token`, and millisecond `token_expires_at`, then refreshes before an access token is unavailable or within 30 seconds of expiry. Proactive refreshes and reactive `401` retries use one in-flight refresh. Refresh values replace browser storage, retain the existing refresh token when the response omits rotation, and publish value-free `auth:token-refreshed` notifications. Refresh failure or a second `401` clears Workbench state, emits `auth:unauthorized`, and redirects to the configured main application URL.

The bootstrap order is token hydration, required refresh, `GET /v1/access/effective`, then protected application rendering. Only `{ success: true, data }` creates a ready snapshot. Failed envelopes, incomplete data, network errors, and non-auth HTTP errors remain retryable and preserve the session. The snapshot retains branded user, client, and organization identifiers, modules indexed by `module_code`, roles, and permissions as both an array and a set. A selected organization must remain in the returned memberships; otherwise Workbench chooses `primary`, then the first membership, while an empty organization list remains valid.

Tabs synchronize through `BroadcastChannel("auth_channel")` and storage events without token values in messages. Updates rehydrate and refetch behind a generation fence; removal clears protected rendering and redirects immediately.

Dashboard and Knowledge Base navigation share one policy table. Each destination requires module `knowledge_base` and its exact feature permission. The effective-access response accepts role strings or role records with a non-empty `role_code` and retains normalized role codes as descriptive data only: `platform_super_admin` and every other role code have no authorization effect. The initial release hides unavailable menu items while preserving the existing highlight-only behavior; routes, mutations, organization switching, and Super Admin links remain separate work.

## Consequences

The access gate keeps the assembled protected interface off-screen until the effective-access request is ready, including during a cross-tab update. The backend remains the authoritative authorization layer, and Workbench avoids presenting unavailable destinations before it has verified the current session. The configuration provider lets dynamically loaded plugins use deployment configuration without reading `import.meta.env`.

This Workbench-specific browser session is separate from the existing carrier-level API browser-trust protection in [the API browser-trust note](2026-07-28-api-browser-trust-boundary.md) and from the web configuration plane described in [the configuration-plane note](2026-07-30-config-plane-boundaries.md).
