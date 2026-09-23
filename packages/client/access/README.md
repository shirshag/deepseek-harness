# @gyaani/dsh-client-access

English | [中文](README.zh.md)

Workbench browser authentication and effective-access plugin. The Web shell validates deployment configuration and provides it as `workbenchConfig`; this immediately loaded plugin owns local token hydration, refresh, effective-access retrieval, selected-organization persistence, and the observable access state that gates protected UI.

Tokens are read only from same-origin `localStorage`: `access_token`, `refresh_token`, and millisecond `token_expires_at`. Protected requests accept only root-relative paths below the configured API root and attach one `Authorization: Bearer` header. An API root that already ends in `/v1` is not doubled: a `/v1/` request path drops its own prefix so both `.../api/gyaani` and `.../api/gyaani/v1` resolve to the same endpoint. The service never adds cookie headers, copied request headers, or tokens to URLs. Missing access tokens recover only through a refresh token. Refresh begins when expiry is within 30 seconds, persists replacement values while retaining an unrotated refresh token, and is single-flight for proactive requests and queued `401` retries. An unrecoverable refresh or a second `401` clears local state, emits `auth:unauthorized`, and redirects to the Workbench login route at `<app-base>/login`, which the shell owns. `signOut()` ends the session on request and runs that same teardown — clearing the tokens, broadcasting the removal to the other tabs on this origin, and redirecting — because a deliberate sign-out and an expired one leave the browser in the same place.

`GET /v1/access/effective` creates an authenticated snapshot only for `{ success: true, data }`. Network failures, non-auth HTTP errors, unsuccessful envelopes, and incomplete data retain the token storage and expose a retryable error. Returned memberships select a persisted valid `org_id`, then a `primary` membership, then the first membership; an empty organization list remains valid. `BroadcastChannel("auth_channel")` and `storage` events contain only change kinds. A token update reloads effective access behind a generation fence; token removal clears protected state and redirects.

`WORKBENCH_POLICIES` centralizes the first release's Dashboard and Knowledge Base rules. Each requires module `knowledge_base` and its named permission. `roles` accepts role strings or role records with a non-empty `role_code`, retains normalized role codes for presentation, and never authorizes access, including `platform_super_admin`.

On `/login` this plugin starts no browser session and installs a denying service instead: `unauthorized`, refusing every policy and every protected request, so entries that inject `workbenchAccess` still activate while the form itself receives no authorization and no redirect. A completed password login writes `access_token`, `refresh_token`, and `token_expires_at` to same-origin `localStorage`; on return to the application root, this plugin hydrates the real session through the paths described above. Query-string fixtures remain test support only and are never created by the login route.

The harness wire reads this service too, through three members it does not share with `requestProtected`. `callerBearer()` refreshes a stale token and returns it, but reports a lost session by returning `undefined` instead of navigating: it runs on every unary call and stream open, and one of those redirecting would throw the page away mid-prompt. `activeOrgId()` reports the selected membership as a declaration the Host resolves against real memberships. `whenSettled()` resolves once this tab knows whether it has a session, in either direction, so a signed-out browser shows the login route rather than reconnect-looping behind it.

## Model Experience

None. This package reads browser session state and calls Workbench HTTP endpoints; it does not assemble or send a model request.

#### KV Cache effect

None. This package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **No route or mutation enforcement** — this release supplies central Dashboard and Knowledge Base navigation policies only; route guards, CRUD controls, and the remaining product permissions are deferred.
- **No organization switcher** — the selected organization follows the returned memberships and persisted `org_id`; users cannot change it from this plugin.
- **No Super Admin navigation integration** — the redirect destination is configuration only; the plugin neither embeds nor shares state with the other application.
