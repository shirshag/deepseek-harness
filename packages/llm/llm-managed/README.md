# @gyaani/dsh-llm-managed

English | [中文](README.zh.md)

Admin-supplied LLM model routes. A tenant deployment publishes the models a user may use; this package opens each route's sealed connection and registers it on `ctx.llm`. The user picks a model by name and can see nothing else — no endpoint, no credential, no settings address.

It provides `ctx.managedModels` (`ManagedModelRegistry`), and owns no user-facing configuration surface at all.

## Where the work happens, and why it is split

The Workbench bearer token lives only in the browser, and the desktop transport actively prevents it reaching the host: renderer request headers are rebuilt from an allowlist of `accept` and `content-type`, with the target origin pinned to the internal `/api/` prefix. So the admin model list is fetched by the **browser**, which forwards each row — including the sealed `connection` blob it cannot open — to the host over the privileged `models.publish` RPC. The host holds the decryption secret and registers the adapter.

That is why the admin backend seals endpoint *and* token into one blob rather than encrypting the credential alone. The browser must hold the rows in order to fetch them, and a browser response body is visible in devtools; anything left in the clear there is visible to the user however well the token is protected. With both sealed, the renderer sees a display name and an opaque string.

**This is obfuscation, not a security boundary.** The harness ships with the decryption secret, so whoever holds the application can recover a token. What the seal defeats is casual inspection and anything that captures a response body. Bound the residual exposure with a short token TTL and provider-side spend caps, never with a stronger client-side cipher. For a route pointing at the admin's own gateway the recovered token is a per-user credential the backend can revoke, so extraction gains the user nothing they did not already have — prefer gateway routes wherever the choice exists.

## Sealed-connection envelope

```
connection = base64( version(1 byte) ‖ iv(12 bytes) ‖ ciphertext ‖ tag(16 bytes) )
```

AES-256-GCM, `version` currently `1`. The plaintext is exactly:

```json
{ "endpoint": "https://gateway.example/v1", "api": "openai-completions", "model": "upstream-chat", "token": "…" }
```

`endpoint` is the **API root**. The protocol named by `api` appends its own request path, so publishing `https://gateway.example/v1/responses` for `openai-responses` builds a request to `/v1/responses/responses`; the adapter refuses such a row at publish time naming the route, because the provider's own answer — an invalid `response_id` of `responses` — points at neither the route nor the endpoint.

An unknown version byte is a loud error and never a fallback: a format change rotates in by publishing version `2` once a build that reads both is deployed. Guessing instead would turn that rollout into silent misreads.

`keyDerivation` says how the shared secret becomes the AES-256 key, and must match the admin backend exactly.

| Value | The key is |
|---|---|
| `raw` | the base64-decoded secret, used directly; must be exactly 32 bytes |
| `sha256` | SHA-256 over those decoded bytes; any secret width |
| `sha256-text` | SHA-256 over the secret **as written** — its base64 text hashed as UTF-8, never decoded |

**The reference Gyaani Admin backend uses `sha256-text`.** It stores the secret as an opaque string and hashes the string, which is a common way to reach a 32-byte key without thinking about the encoding. For a base64 secret, `sha256` and `sha256-text` hash different bytes and produce unrelated keys, so the distinction is not cosmetic.

It is configured rather than detected because a mismatch surfaces only as an authentication-tag failure, which AES-GCM cannot distinguish from a tampered blob. To find the right value for a backend nobody documented, decrypt one published blob offline against each candidate: exactly one opens it, and the plaintext must carry `endpoint`, `api`, `model` and `token`.

## Config

| Key | Type | Notes |
|---|---|---|
| `secret` | `string` (required) | The shared secret, base64, as the admin backend publishes it. **No default** — a build with no secret could open no route, so an absent value fails at load rather than at first sign-in. Source it from the packaged deployment configuration, never from a `VITE_` variable, which would bake it into the public browser bundle. |
| `keyDerivation` | `'raw' \| 'sha256' \| 'sha256-text'` (default `'raw'`) | How the secret becomes the key — see below. Must match the admin backend exactly. |
| `repairDefaultModel` | `boolean` (default `false`) | Repoint the Agent default model at a published route when the stored default names a route nobody serves. Off by default: a deployment running admin routes beside a developer's own keys must never have its stored selection rewritten. |

## Exclusive mode

A tenant deployment that serves admin routes *only* also unmounts the adapters that would otherwise contribute models, and the page that would add more. That is composition, not this package — `MANAGED_MODELS_ONLY` in [`dsh-web-app`](../../bundle/web-app/README.md) gates `llm-deepseek`, `llm-pi-ai` and `ui-settings-models`, and turns `repairDefaultModel` on here. It may sit in `.env` beside the secret. Any non-empty value turns the mode on, **`0` and `false` included** — only an absent or empty value turns it off — which follows `DSH_TELEMETRY_DISABLED`: a switch that restricts prefers restricted-by-mistake over unrestricted-by-mistake. A packaged tenant deployment should export it: `.env` values never replace inherited ones, so an exported switch cannot be removed by a user editing `$DSH_HOME/.env`.

Filtering works by not mounting because `ctx.llm` has no visibility flag: a model is in the picker exactly when its route is in the adapter map. Taking the adapter out rather than only hiding the page is the stronger move — it removes that adapter's settings section too, so a hand-written `llm-pi-ai:` block in `settings.yaml` registers nothing and `settings.mutate` refuses the namespace outright. A credential the user already stored survives, but nothing reads it.

The honest residual: on a loopback install the operator can edit the composition. They own the process, so no arrangement inside it changes that.

### Repairing the default model

`agent-default-model` composes `deepseek-official` / `deepseek-v4-flash`. With that adapter unmounted the selection names no registered route and every new Agent fails with `model-unavailable` before the user can pick anything.

With `repairDefaultModel` on, each publish checks the stored default against the routes it just registered and rewrites it **only when the default names none of them** — to the first enabled route in `sort_order`, carrying the upstream model id from inside its sealed blob. A default already naming a published route is left alone, so a user who deliberately picked the second route keeps it across sign-ins.

The write is fire-and-forget: it persists through the settings document, while `publish` is synchronous and its throw is the RPC's `models-rejected`. A failed settings write is logged and must not fail a route publish that has already committed and is serving.

## Route mapping

One published row becomes one pi-ai provider profile carrying exactly one model.

- **`id`** is the route key. The harness registers it and the session log records it, so a session's logged selection is replayed against it — it must never change for a given model, however much `display_name` does.
- The model's **wire id** is the `model` from inside the blob, because that is the id pi-ai puts on the request. The route key stays the admin's `id`, so the session log records the admin's identifier rather than the upstream one. Note that the upstream model id is therefore visible in `llm.models` and in the session log's `request/context`; sealing it hides it in transit, not from the user.
- **`context_window`** and **`max_output_tokens`** are required. Nothing else sizes an admin-supplied route: there is no installed catalog entry to fall back to.
- **`reasoning.efforts[].id`** must be one of pi-ai's levels (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`). `off` maps to pi-ai's `null`, the spelling for "this level is the absence of a reasoning parameter"; every other level sends its own id as the wire value. An unknown id is refused rather than dropped, because silently discarding an effort presents the user a model that reasons less than the admin configured.
- An **absent or empty** reasoning block declares a non-reasoning model outright, rather than inheriting whatever an installed catalog says about a same-named model. The reference backend publishes `{ "efforts": [], "default_effort": "" }` rather than omitting the block, and an empty `default_effort` beside real efforts nominates no default. An earlier revision refused an empty block as a truncated one; because `publish` stages the whole route set before committing, a single such row failed the entire publish and the picker showed nothing.
- **Omitting a row revokes access**; `enabled: false` publishes it as present but unselectable. A disabled row's blob is never opened, so a deliberately parked route cannot fail the swap.

## Reconcile

`publish` stages the entire route set — decrypting and validating every row — before committing anything, so a malformed row cannot leave the registry half-updated. The route-set change itself goes through the registration handle's `replace`, one atomic registry section: disposing and re-registering would publish an empty route set in between, and an observer reacting to it would see every model disappear and come back.

Before the first publish carrying a route, nothing is registered — `registerAdapter` refuses an empty set. `session.prompt` then refuses with `model-unavailable`, which is already the behaviour for an unserved route.

## The token never leaves memory

`resolveApiKey` is a closure over an in-memory `Map<route, token>`. It is deliberately **not** routed through `ctx.credentials`: there is no in-memory credential provider in this repo, and the only production one writes `$DSH_HOME/.credentials.yaml` to disk. The precedent for holding a key this way is `llm.discoverModels`, which accepts a plaintext key, uses it for exactly one request, and never stores or echoes it.

The published surfaces are structurally secret-free — `ManagedModelSummary` has no slot for an endpoint or a token — so no future field can leak one by accident.

## Over-limit behaviour

Enforcement is not this package's job. An over-limit request fails at the model endpoint, and the harness surfaces that error. The classification is **text-based, not status-based**: `isQuotaExceededError` matches wording like *insufficient quota*, *quota exceeded*, *usage limit exceeded*, and never inspects the HTTP status.

So an admin backend must answer HTTP 429 (or 402) with a body whose message carries explicit quota wording. Two failure modes to avoid:

- **Never answer 401 or 403.** Those classify as `AUTH`, and the client *replaces* the message with the fixed string "API key is invalid" before display — credential-echo protection. A user over their limit would be told their key is broken.
- **A bare 429 with no quota wording is retried twice**, because `RATE_LIMIT` is in the default retryable set. That costs three upstream requests and delays the error.

## Model Experience

### Request context and condition

#### What the model sees

Nothing. This package contributes no prompt text, no tool, and no schema. It decides which provider routes exist and what each one's endpoint, credential, capacity and reasoning efforts are — all of which shape the request envelope the loop composes, none of which appears in it as content.

#### Token effect

Zero live-request tokens. The published `context_window` and `max_output_tokens` size compaction and the per-request output cap, so they change how many tokens a turn may spend without adding any.

#### KV Cache effect

Publishing a new route set does not mutate a live request prefix. A turn already in flight holds the key and profile it started with — `resolveApiKey` is resolved per stream call and frozen for that call — so a mid-turn refresh cannot repoint a stream already reading. Switching between routes changes the provider and endpoint, so cache reuse across them is a provider matter, not a harness one.

## Known Limitations and Deferred Work

- **No refresh scheduler.** `earliestExpiry()` reports when the soonest sealed connection dies, but nothing here acts on it; the browser half decides when to refetch. A deployment whose token TTL is short (the reference backend uses 300 s) must refetch on its own cadence, and a turn longer than the TTL runs to completion on the key it started with.
- **`keyDerivation` cannot be detected.** A mismatch with the backend is reported as an authentication failure naming both possible causes, because AES-GCM cannot distinguish a wrong key from a tampered blob.
- **The upstream model id is user-visible** through `llm.models` and the session log, even though it travels inside the sealed blob. Sealing hides it from a captured response body, not from the person running the application.
- **No usage or quota surface.** Allowances are read and displayed by the browser half; nothing in the host joins them, and nothing gates on them.
- **The repaired default is machine-local.** It is written to `$DSH_HOME/settings.yaml`, so a user who signs into a different tenant on the same install carries the previous tenant's route id in that file until the next publish repairs it. Nothing reads a stale value — an unserved route fails with `model-unavailable` — but the file does show it.
