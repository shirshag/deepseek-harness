# Agent Note: Admin-supplied model routes

Status: implemented

## Problem

A tenant deployment decides which models its users may use, and pays for them. The harness had no way to express that. Every model came from an adapter the composition mounted with a key the user supplied, through a settings page built for exactly that: paste your key, declare your provider, discover its models. A tenant install could neither publish a roster centrally nor stop a user adding their own.

Two constraints shaped the answer, and they pull in opposite directions.

The Workbench bearer token lives **only in the browser**. The desktop transport actively prevents it reaching the host: renderer request headers are rebuilt from an allowlist of `accept` and `content-type`, with the target origin pinned to the internal `/api/` prefix. So only the browser can call `GET /v1/model-list`.

But a browser response body is readable in devtools. Whatever the admin backend returns is visible to the user however carefully the credential itself is handled — and an endpoint plus a token is exactly what a route needs to be usable.

## Decision

The route list is fetched by the browser and opened by the host.

`@gyaani/dsh-client-managed-models` reads `/v1/model-list` through `ctx.workbenchAccess` and forwards every row over the privileged `models.publish` RPC, including a sealed `connection` blob it cannot open. `@gyaani/dsh-llm-managed` holds the secret, opens each blob, maps the row to a pi-ai provider profile carrying exactly one model, and registers the set on `ctx.llm`.

The backend seals endpoint *and* token into one AES-256-GCM envelope — `base64(version(1) ‖ iv(12) ‖ ciphertext ‖ tag(16))` — rather than encrypting the credential alone, because the browser must hold the whole row to forward it. With both sealed the renderer sees a display name and an opaque string.

**This is obfuscation, not a security boundary**, and the READMEs say so. The application ships with the decryption secret, so whoever holds the application can recover a token. What the seal defeats is casual inspection and anything that captures a response body. The residual is bounded by a short token TTL (the reference backend uses ~300 s) and provider-side spend caps, never by a stronger client-side cipher.

### Exclusive mode filters by not mounting

`ctx.llm` has no visibility flag, and none was added. A model is in the picker exactly when its route is in the adapter map — `listProviders()` → `listModels()` → `resolveModelInfo()`, empty groups dropped, in `buildModelCatalog`.

So `MANAGED_MODELS_ONLY` in the `dsh-web-app` bundle unmounts `llm-deepseek`, `llm-pi-ai` and the `ui-settings-models` page. Removing the **adapters**, not only the page, is what makes this hold: each adapter owns its settings section, so with them unmounted a hand-written `llm-pi-ai:` block in `settings.yaml` registers nothing, and `settings.mutate` refuses the namespace because the configurable-provider directory it validates against is empty. A credential the user already stored survives and nothing reads it.

The switch is deliberately separate from `MODEL_CONNECTION_SHARED_SECRET`, which only says this build can open a sealed route. Setting the secret alone runs admin routes beside a developer's own keys, which is the right arrangement on a workstation.

The name is deliberately **unprefixed**. `app-boot` reserves `DSH_` for names only the launching environment may set and rejects them outright in a `.env` file, and an early draft used `DSH_MANAGED_MODELS_ONLY` and hit exactly that. The unprefixed name is the right one: `MODEL_CONNECTION_SHARED_SECRET` already decides whether these two plugins mount at all and has always been an ordinary `.env` value, so the switch that decides how far the mode extends belongs in the same place.

The switch reads as "any non-empty value", so `MANAGED_MODELS_ONLY=0` turns the mode **on**. That is the `DSH_TELEMETRY_DISABLED` rule ([profile-boot.ts](../../../../apps/cli/src/profile-boot.ts)) applied to a second restriction switch: it prefers restricted-by-mistake over unrestricted-by-mistake. Honouring `0` here was considered and rejected — it would leave two restriction switches in one codebase disagreeing about the same value, which is a worse trap than either rule alone. It cost a real confusion during integration, so the `.env` comment and both READMEs now name `0` and `false` explicitly instead of saying "non-empty".

The security property that makes this safe is layering, not the prefix: `.env` values never replace inherited ones. A packaged tenant deployment exports the switch, and a user editing `$DSH_HOME/.env` cannot then remove it. A deployment that ships the switch only in a user-writable file has handed over the off switch, and the READMEs say so.

### The default model is repaired, not pinned

`agent-default-model` composes `deepseek-official` / `deepseek-v4-flash`. In exclusive mode that route is unmounted, and every new Agent would fail with `model-unavailable` before the user could pick anything.

`repairDefaultModel` rewrites the stored default **only when it names none of the routes just published**, to the first enabled route in `sort_order`. Pinning it to the first route on every publish would silently undo a user's deliberate choice at each sign-in. The write is fire-and-forget with its rejection logged: it persists through the settings document, while `publish` is synchronous and its throw is the RPC's `models-rejected` — a failed settings write must not fail a route publish that has already committed and is serving.

### `keyDerivation` is configured, not detected

How the shared secret becomes the AES-256 key is a validated `Config` field: `'raw'` (decoded bytes used directly), `'sha256'` (hash of those bytes), or `'sha256-text'` (hash of the secret as written, its base64 text, never decoded).

It cannot be probed at runtime: AES-GCM authentication failure is indistinguishable from a tampered blob, so a detection loop would report "tampered" for a wrong key and silently accept whichever derivation happened to match. A mismatch is reported naming both possible causes.

`sha256-text` was added after the reference Gyaani Admin backend turned out to use it — it stores the secret as an opaque string and hashes the string. The first integration ran `raw`, then `sha256`, and failed both with the tag error. The value was settled by decrypting one published blob offline against each candidate: exactly one opened, and the plaintext carried the expected `endpoint`, `api`, `model`, `token`. That offline check is the documented procedure for any backend whose derivation nobody wrote down, and it is why the three names are spelled out in the type's own doc comment: for a base64 secret, `sha256` and `sha256-text` hash different bytes and produce unrelated keys.

### An empty reasoning block means "does not reason"

Every check in `rows.ts` is loud, on the reasoning that a published route the harness cannot express is an admin-side misconfiguration whose only other symptom is a model silently missing from the picker. That rule was applied once too widely: an empty `efforts` list was refused as a truncated block, and `default_effort` carried a `min(1)` in the wire schema.

The reference backend publishes `{ "efforts": [], "default_effort": "" }` for every non-reasoning model rather than omitting the block. Because `publish` stages the whole route set before committing anything, one such row failed the entire publish — a three-model roster became an empty picker, and the schema rejection happened at the wire boundary before the registry could report which route was at fault.

Both now read as "does not reason". An empty list is not ambiguous about what it means, so the loud-failure rule does not apply: it is for routes the harness *cannot* express, not for ones it can express as non-reasoning. An empty `default_effort` beside real efforts nominates no default, for the same reason — `''` is never a valid thinking level, so accepting it costs no real default.

Route ids are deliberately not constrained beyond non-empty and 200 characters. `Grok-4.6` publishes fine: `resolveProfiles` requires only a non-empty key, and the lowercase rule the Models page advertises belongs to the settings namespace a hand-declared custom provider is written into — which a published route never touches.

### The endpoint is the API root, and that is now enforced

`baseURL` is a prefix, not a URL to resolve against — which is what lets a deployment path like `https://gateway.example/openai/v1` keep its segments, and also what makes publishing the *operation* URL silent. An `endpoint` of `https://…/v1/responses` under `openai-responses` builds a request to `/v1/responses/responses`, and the provider answers with a complaint about the duplicated segment (`Invalid 'response_id': 'responses'`) that names neither the endpoint nor the route.

The check lives in `llm-pi-ai`'s `resolveRouteModels`, not here. Which protocol appends which path is the adapter's knowledge, a table in `llm-managed` would be a second copy to drift, and the same mistake is available on the Models page's Base URL field — which the check now covers for free, since a hand-declared profile resolves through the same function. It also joins an existing class there: that function already refuses an empty `baseURL`, a missing `api` and a non-positive `contextWindow`.

It is api-aware rather than a blanket suffix list, and each appended path was read out of the shipped SDK rather than recalled. Protocols whose URL is not a plain concatenation are deliberately absent: `google-generative-ai` clears its `apiVersion` *because* the endpoint carries the version path, and Codex resolves its URL. An unlisted protocol is not checked, because a guess would refuse a working route. All 37 shipped catalog providers were checked for false positives; none carries an operation path, including the ones with real path segments like `gateway.ai.cloudflare.com/v1/{…}/openai`.

Refusing rather than stripping the suffix follows the same rule as the unknown version byte: the harness does not rewrite what the admin published on a guess about what they meant.

The cost is that this joins the all-or-nothing publish. On a republish that is harmless — the previous route set stays registered. On a **first** publish it is not, and one bad row leaves the picker empty. That is a property of the batch contract rather than of this check, and it is the same trap the empty-reasoning-block revision fell into; whether `publish` should quarantine bad rows and register the rest is left open deliberately rather than settled in passing. Worth knowing before that decision: the repo's house pattern for partial acceptance is a `{ accepted, skipped: Reason[] }` pair (`hooks-codex`, `hooks-claude-code`) or a `broken?: string` carried on the row itself (`agent-presets`), and `ModelCatalogFailure { id, name, message }` already crosses this exact RPC boundary for per-provider catalog failures.

### The token never reaches `ctx.credentials`

`resolveApiKey` closes over an in-memory `Map<route, token>`. Routing it through `ctx.credentials` would write it to `$DSH_HOME/.credentials.yaml`, which is what that seam's only production provider does. The precedent for holding a key this way is `llm.discoverModels`: it accepts a plaintext key, uses it for one request, and never stores or echoes it. The published surfaces are structurally secret-free — `ManagedModelSummary` and `PublishedModelView` have no slot for an endpoint or a token — so no future field can leak one by accident.

## Alternatives considered

**Fetch the model list from the host.** Rejected: the host does not have the Workbench bearer token, and the desktop transport exists precisely to keep it from getting one. Relaying the token to the host to make this work would undo that.

**Encrypt only the token, publish the endpoint in the clear.** Rejected: the endpoint is the half that says which gateway and which upstream model a route fronts. Leaving it readable in a devtools response body gives away most of what sealing was for.

**A visibility flag on `ctx.llm`.** Rejected: it would add a second source of truth for "is this model selectable" beside route registration, and every consumer would have to honour it. Not mounting the adapter is the existing mechanism, and it takes the adapter's settings section with it — which a flag would not.

**Hide the Models page only, leaving the adapters mounted.** Rejected as too weak: DeepSeek registers its route at load whether or not a key is present, so its models would still fill the picker. A missing key surfaces as a dispatch failure, not as an absent model.

**An access policy (`workbenchAccess.can`) for the Models page.** Deferred, not rejected. It is the right shape for per-user control and `WORKBENCH_POLICIES` is where it would go, but it is blocked on the admin backend publishing the permission. The env var is self-contained and ships now.

**Pin the default model to the first published route on every publish.** Rejected: it resets a user's deliberate selection at each sign-in.

## Testing

Unit suites cover the codec against locally sealed fixtures (no real secret or token appears in any test), the row-to-profile mapping including every loud-failure branch, the registry's stage-then-swap, and the browser half's two failure asymmetries — a refused publish throws, a failed usage read does not.

The composition assertion the user-visible complaint maps to is `packages/llm/llm-managed/tests/exclusive-composition.spec.ts`: it boots a real Loader tree with the same guard expression the bundle uses and asserts `ctx.llm.listProviders()` carries only the published route ids. Rows delegate to source plugins through file-URL shims, because the Loader imports through Node's resolver and would otherwise make the test a gate over the built `lib/`.

## Consequences

**Bought:** a tenant can publish a roster centrally, revoke it by omitting a row, and park one with `enabled: false`. A route set swap goes through `AdapterRegistrationHandle.replace`, one atomic registry section, so no observer sees the picker empty and refill. In exclusive mode there is no surface for a user's own key and no settings address for a published route.

**Cost:** the upstream model id is user-visible through `llm.models` and the session log even though it travels sealed — pi-ai puts `model.id` on the wire, so sealing hides it from a captured response body, not from the person running the application. An earlier draft claimed otherwise; it was wrong.

Nothing schedules a refetch. `earliestExpiry()` reports when the soonest connection dies and the browser half is expected to act on it, but does not yet; with a ~300 s TTL, mid-turn expiry is the normal case. It is tolerated because `resolveApiKey` is resolved per stream call and frozen for that call, so a turn runs to completion on the key it started with.

`resolveProfiles` became a public export of `@gyaani/dsh-llm-pi-ai`. A test asserted it stayed off that package's root barrel alongside six internal helpers; it was amended with the reason recorded, because `llm-managed` builds profiles programmatically rather than from a settings document. The other six remain unexported.

On a loopback install the operator can still edit the composition. They own the process, so nothing arranged inside it changes that.
