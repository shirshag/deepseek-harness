# `@gyaani/dsh-web-app`

English | [中文](README.zh.md)

The dsh browser-surface bundle. [`cordis.patch.yml`](cordis.patch.yml) rides over [`dsh-base`](../base/README.md): it sets the coding persona, inserts the Web host rows (webserver, API gateway, workspace, projection cache, storage) and the browser plugin roster, the always-on client-plugin reload chain ([`dsh-client-hmr`](../../client/hmr/README.md), idle until a rebuild watcher rewrites client bundles), and mounts this package's `web-runtime` glue plugin (config `{printUrl, surfaceContext, trustedHosts}`). That plugin resolves the built frontend dist through `@gyaani/dsh-web-frontend`'s exports, samples bind-dependent LAN trust once, provides it as `webRuntime` to the browser-trust fence and client roster, mounts the [`frontend-static`](../../host/frontend-static/README.md) fallback owner, registers the harness-source and web-surface prompt sections plus the bash-visible `DSH_WEB_URL` runtime variable when `surfaceContext` is true, and prints the `dsh web:` URL line when `printUrl` is true, after its Loader tree settles so a sibling failure cannot announce a dead app. This bundle also owns the app command line: the ordinary `web-startup` provider ([`src/startup.ts`](src/startup.ts)) injects `ctx.cmdlineArgs` ([`dsh-cmdline`](../../boot/cmdline/README.md)), parses `--host`, `--port`, repeatable `--trusted-host`, and the app's `--help`, then provides `webStartup`. It rejects `--host 0.0.0.0` before publishing that service because the CLI intentionally does not support all-interfaces binding yet. Flag-configured rows inject the service and read it directly from lazy config, so nothing binds a port before argument resolution and `dsh --profile web --help` starts no server. [`dsh-headless`](../headless/README.md) is a sibling surface over the same base and does not mount this bundle.

## Tenant deployment: admin-supplied models

Two environment variables gate rows in this bundle. They are separate because they answer separate questions.

| Variable | What it does |
|---|---|
| `MODEL_CONNECTION_SHARED_SECRET` | Mounts [`llm-managed`](../../llm/llm-managed/README.md) and its browser half [`client-managed-models`](../../client/managed-models/README.md). Absent, both rows stay disabled and the bundle behaves as it always did. Its value is the secret that opens a published route's sealed connection, so a build without it could open no route. |
| `MANAGED_MODELS_ONLY` | Any non-empty value — **including `0` and `false`** — unmounts [`llm-deepseek`](../../llm/llm-deepseek/README.md), [`llm-pi-ai`](../../llm/llm-pi-ai/README.md) and the [Models settings page](../../client/ui-settings-models/README.md), and turns on `repairDefaultModel`. The picker then offers the admin's routes and nothing else, and there is no surface for a user's own API key. |

Setting the secret alone runs admin routes **beside** a developer's own keys, which is the intended arrangement for a workstation.

Both are ordinary deployment values and may sit in `.env`, which `app-boot` loads as inherited > invoking-directory `.env` > Harness-home `.env`. Neither carries the `DSH_` prefix, which the launcher reserves for names only the launching environment may set and refuses to read from any `.env` file.

```sh
# .env, beside the composition
MODEL_CONNECTION_SHARED_SECRET=…
MANAGED_MODELS_ONLY=1
```

Only an absent or empty value turns the mode off, so comment the line out rather than setting `MANAGED_MODELS_ONLY=0`. That follows `DSH_TELEMETRY_DISABLED` ([profile-boot.ts](../../../apps/cli/src/profile-boot.ts)): a switch that restricts prefers restricted-by-mistake over unrestricted-by-mistake, and two restriction switches in one codebase reading `0` oppositely would be worse than either rule alone.

**A packaged tenant deployment should export `MANAGED_MODELS_ONLY` rather than rely on `.env` alone.** `.env` values never replace inherited ones, so an exported value cannot be removed by a user editing `$DSH_HOME/.env` — whereas a deployment that ships the switch only in a file the user can edit has handed them the off switch.

The picker is filtered by not mounting, because `ctx.llm` has no visibility flag: a model is selectable exactly when its route is in the adapter map. Removing the adapters rather than only hiding the page also removes their settings sections, so a hand-written `llm-pi-ai:` block in `settings.yaml` registers nothing and `settings.mutate` refuses the namespace. A stored credential survives but no adapter reads it.

`agent-default-model` composes `deepseek-official` as the default selection. In exclusive mode that route is unmounted, so `llm-managed` repoints the default at the first published route — see its README for why it repairs rather than pins.

## Model Experience

### Harness-source and Web-surface context

#### What the model sees

When `surfaceContext` is true, the `harness:source` section identifies the on-disk Harness implementation without claiming it is the working directory, and the `app:web-surface` global section (order −98) orients the model to the GUI: the canonical local URL, the "this page" referent, the update contract (the reload receiver is always on; no-refresh reloads additionally need the `pnpm run dev:web` watcher), and the instruction not to start replacement servers. `DSH_WEB_URL` additionally appears in the managed bash environment with its description, resolved per invocation from the live server. When it is false, neither section nor the variable is registered.

#### Token effect

One source line and one prompt paragraph per session plus two managed-environment variable lines; constant per process.

#### KV Cache effect

The prompt section sits near the system prompt's head and is stable for the life of the process (the port is a boot fact), so it does not invalidate the cache across turns.

## Known Limitations and Deferred Work

- **The frontend dist must be built** — `require.resolve` of the dist fails loud at activation with a build hint; there is no source-serving fallback.
- **`lanAddresses` is a boot-time snapshot** — interface changes after boot are not re-advertised; the printed LAN URL always matches the configured trust fence.
