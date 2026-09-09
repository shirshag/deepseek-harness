# Agent Note: Workbench tenant login route

Status: implemented

English | [中文](2026-09-08-workbench-tenant-login-route.zh.md)

## Problem

The Workbench needs its own tenant-branded entry screen. An unauthenticated visitor reaches the access gate, which finds no token in same-origin storage and redirects to the main application, so the standalone shell cannot present its own sign-in without a route outside that gate. That redirect also sends a local development build to the deployed main application, so the shell could not be exercised end to end. Password login must establish the token snapshot that the existing effective-access service reads on return to the application root.

## Decision

`<app-base>/login` is a dedicated route inside the existing Web shell. `app-shell` compares `location.pathname` against `workbenchLoginPath(appBasePath)` and renders `LoginRoute` instead of the access-gated application. It does not inject `workbenchAccess` for this branch. On the same path the access plugin starts no browser session and provides `signedOutService` instead: an `unauthorized` state that denies every policy, issues no request, and never redirects. Boot requires every graph entry to activate and shipped plugins such as `dsh-client-ui-nav` inject `workbenchAccess`, so providing nothing left them pending and failed the whole boot on the login page. A denying service satisfies the injection without standing in for a session — unlike the query-string fixture, it authorizes nothing.

An unauthenticated or unrecoverable session now redirects to that route rather than to `mainAppUrl`. `WorkbenchAccess` resolves the destination with `workbenchLoginPath(config.appBasePath)`, so a build running on `127.0.0.1:3080` lands on its own `/login` instead of the deployed main application, and the shell is exercisable end to end. The plugin installs no service on the login path, so the redirect cannot loop.

The route is two steps. Step one takes a required Sub-tenant Code and calls `GET /v1/organization_logo?organisation_code=<code>`. The response carries `organisation_code`, `organisation_name`, and a `logo_url` that is an empty string when the organization has no logo, so the second step heads itself with the name and shows the logo only when it is non-empty. Step two takes Email, Password, and a Google reCAPTCHA completion before calling `POST /v1/auth/login/password` with exactly `{ login_name, password, org_code }` — the tenant code from step one is part of the credential, not just a lookup key. Returning to step one clears the password and CAPTCHA token. A submission in flight disables the form and blocks a duplicate submit. The published password-login request has no CAPTCHA field, so the widget token is a client-side prerequisite until the backend accepts it.

A successful password login persists `access_token`, `refresh_token`, and an `expires_in`-derived millisecond `token_expires_at` to same-origin `localStorage`, then navigates to the application root. From there the access plugin's existing bootstrap hydrates the session and calls `GET /v1/access/effective` with `Authorization: Bearer <access_token>`; refresh, `401` handling, and protected-request behavior are untouched. `packages/client/web/src/password-session.ts` owns those three keys on the writing side because the shell and the access plugin are bundled separately — the same arrangement the plugin already lives with for tokens written by the main application.

Both endpoints resolve through the configured `apiRoot`, and both accept a root configured with or without the trailing `/v1` segment: a request path beginning `/v1/` drops its own prefix when the root already ends in `/v1`. `resolveApiPath` in the access plugin does the same, so `https://staging.gyaaniworkbot.com/api/gyaani` and `.../api/gyaani/v1` name one deployment. Paths are still required to be root-relative and to stay below the configured root; a path that escapes it throws rather than issuing the request.

`LoginApi` is the browser-facing adapter for both calls, injectable through `LoginRouteProps`. `createPasswordLoginApi` is the default provider and validates a non-empty `organisation_code`, a string `logo_url` when present, non-empty tokens, and a positive integer `expires_in`; it treats an empty `logo_url` as no logo and falls back to the code when `organisation_name` is absent. It surfaces the API's `message` for a failed envelope, so `Invalid email or password` reaches the form. `mockLoginApi` remains injectable for deterministic UI tests and is not the production default.

`VITE_RECAPTCHA_SITE_KEY` is an optional deployment variable carried on `WorkbenchConfig` as `captchaSiteKey`. The route loads Google reCAPTCHA v2 once per document and renders the widget explicitly. It waits for the API's own `onload` callback rather than the script element's load event: `window.grecaptcha` is defined before `render` is installed on it, so rendering on the load event fails with `render is not a function` and leaves the form with no way to produce a token. Without a key the form falls back on hostname: a loopback host gets a labelled development bypass checkbox that produces the literal token `development-bypass`, and every other host gets a blocking message instead of a sign-in path. Local development therefore runs without a key, while a deployed build that lost its key cannot sign anyone in — the bypass is derived from the host, not from a flag anyone can set.

A successful injected mock sign-in only navigates in its test; it writes no browser session marker.

## Alternatives considered

**Keeping the unauthenticated redirect to `mainAppUrl`** was rejected. Once the Workbench owns a real password login, sending an unauthenticated visitor to the main application hands the entry point back to a second product and makes a local build unusable without the deployed one. `mainAppUrl` remains validated deployment configuration but no longer has a code path that reads it.

**Sending the CAPTCHA token to the password-login endpoint** was rejected because the published request body has no field for it. Inventing one would have the client assert a contract the API does not document; the token stays a client-side gate until the endpoint accepts it.

**Temporary HTTP endpoints for the UI-first phase** were rejected. In-browser adapters kept the mock inside the package that owns the form, needed no host route, proxy entry, or API-root change, and left one seam to swap when the endpoints arrived.

**Requiring the deployed API root to include `/v1`** was rejected. The access plugin's existing configuration is written both ways across environments, and a mismatch produces a `/v1/v1/...` request that fails as a plain `404` with nothing naming the cause. Normalizing one segment in both packages costs less than the misconfiguration it prevents.

**Keeping the login-path fixture** was rejected. A ready fixture turns `/login` into an authorization bypass and hides whether a real password login established a usable token snapshot.

**Requiring the key in every build** was rejected after it made local work impossible: reCAPTCHA site keys are registered per domain, so a staging key refuses a loopback origin and no key can be obtained for one. Deriving the bypass from an absent key plus a loopback hostname keeps the deployed path single — a deployed host has no bypass to enable — while leaving development able to reach the sign-in call.

**Starting the browser access service on `/login`** was rejected. Its bootstrap finds no token, declares the session unauthorized, and redirects — now to `/login` itself. The route needs a service object for injection, not a session lifecycle, which is why the login branch provides a denying service and returns before `start()`.

## Testing

`packages/client/web/tests/login-api.client.spec.ts` covers the organization-logo request, exact password-login body, token response, and `401` message. `packages/client/web/tests/password-session.client.spec.ts` covers the persisted token snapshot. `packages/client/web/tests/login-route.client.spec.tsx` covers required fields, the Google reCAPTCHA callback, and password visibility. `packages/client/access/tests/index.client.spec.ts` proves the login route installs the denying service, that it refuses every policy and every protected request, and that it issues no `fetch`; `service.client.spec.ts` covers shared root normalization and pins every unauthorized redirect to the login route rather than `mainAppUrl`. `packages/client/web/tests/app-shell.client.spec.tsx` proves that the login route renders the form rather than the access-gated application.

## Consequences

The Workbench presents its own tenant-branded entry and signs a user in against the deployed API without a fixture or mock-session authorization path. Google reCAPTCHA is required in the form, but the published password-login endpoint does not yet accept its token for server-side verification. Password recovery and user-id recovery are presentational placeholders with no behavior. The route reads `location.pathname` directly, matching the shell's existing path handling, so it is not part of a router this shell does not have. The `/v1` normalization is duplicated in `login-api.ts` and the access plugin's `resolveApiPath` because the packages are bundled separately.

The effective access this reaches is the one described in [the effective-access note](../architecture/2026-09-01-workbench-effective-access.md); this change adds an entry point to it, not a second authorization path.
