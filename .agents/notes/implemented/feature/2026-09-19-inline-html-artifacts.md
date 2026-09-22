# Agent Note: inline HTML artifacts in the transcript

Status: implemented

> Scope: an ```` ```html ```` fence in an assistant message rendering as a live, sandboxed document inside the transcript, on both the web app and the desktop shell. Not in scope, by decision: artifact identity or revision across turns, a tool the model calls deliberately, download or side-panel presentation, and any network access from an artifact.

## Problem

The harness could already show a model-authored HTML page, but only through a path that required the model to write a file to disk first: the deliverables row surfaces a chip, the chip opens the details column, and `FilePreview` frames the bytes. That frame carries `sandbox=""`, so scripts never run — a chart, a filter control, or anything else interactive renders as inert markup.

What was missing is the ordinary case: a user asks for an infographic, the model answers with an ```` ```html ```` fence, and the answer should *be* the thing rather than its source.

## Decision

**The fence is the trigger, and the settled render is the only one that qualifies.** `renderCode` in ui-primitives already carried exactly one language special-case (```` ```math ````, gated on `!context.streaming`); the artifact arm is its sibling and uses the same gate. That gate is load-bearing: a fence is still growing mid-stream, so framing it would execute half a script and re-execute it on every chunk.

The gate only works if the streaming pass can actually reach the arm, so `StreamingRenderer` carries the policy flag too. An earlier revision left it unset there, which refused artifacts mid-stream for the wrong reason and left the real gate dead. A mutation check caught it — removing `!context.streaming` broke nothing — and that is why the flag is threaded rather than omitted.

**The isolation is the whole design, and it is one attribute.** The frame's `sandbox` is `allow-scripts` and nothing else. `allow-same-origin` is deliberately absent: the two together are the documented sandbox escape, and here they would hand model-authored code the Workbench `access_token`/`refresh_token` in `localStorage`, the whole 58-route `/api` surface (`credentials.*`, `settings.*`, `host.readFile`, every transcript through `session.history`) and, on desktop, `parent.gyaaniDesktop`. Without it the document has an opaque origin, and two existing fences back that up for free — `api-request-trust.ts` already refuses the literal `null` origin, and the desktop `assertRenderer` already rejects IPC from a frame whose URL is not `gyaani-app://desktop*`.

**`srcdoc`, not `blob:` or `data:`, because of a desktop fence — and it does not trip it.** `will-frame-navigate` blocks every subframe navigation that is not `gyaani-app://desktop*`, which rules out both URL forms there. Measured under Electron 44 before anything was built: a `srcdoc` frame produces **zero** `will-frame-navigate` events, so no desktop change was needed. The same probe confirmed the rest of the model: scripts run, `event.origin` is `null`, `parent.document` throws `SecurityError`, and `localStorage` throws `SecurityError`.

**No network, enforced inside the document.** `ARTIFACT_CSP` is emitted as the first thing in `<head>` and carries `connect-src 'none'`; `img-src` names only `data:` and `blob:`, so there is no pixel beacon. Several policies on one document combine restrictively, so a model that writes its own CSP can only tighten it — and a model that writes a whole document has its `<head>` flattened into the body, where a `<meta>` CSP is ignored outright. Together with the withheld sandbox tokens (`allow-top-navigation`, `allow-popups`, `allow-forms`, `allow-modals`, `allow-downloads`), every egress path an artifact could use is closed.

**A storage shim, because this repo already measured what happens without one.** Opaque-origin `localStorage` throws, and an uncaught throw abandons the rest of that `<script>`. The 2026-07-31 workspace-file-links note records this failing *invisibly* — the page still renders, every listener after the throw silently unbound, two of four artifacts dead and looking fine. So the shim installs in-memory `localStorage`/`sessionStorage` before any model script runs. This is the one part of the design that exists purely because of a previous measurement.

**Composition config, not a Settings row.** The plan called for a Settings toggle following `PermissionRow`. That precedent is gated on `connection.isLoopback`, because `settings.describe` is loopback-only — so a Settings row would give no control to a deployed tenant, exactly the operator most likely to want model-authored script not executing. `htmlArtifacts` is therefore plugin config on ui-conversation, set in `cordis.patch.yml` and drivable from the environment on every topology. The env switch restricts, so it follows the `DSH_TELEMETRY_DISABLED` / `MANAGED_MODELS_ONLY` convention: any non-empty `DSH_HTML_ARTIFACTS_DISABLED` turns artifacts off, including `0` and `false`. A switch governing whether untrusted script runs must fail safe.

**The banner is drawn outside the frame and stays visible.** This is the only control against the residual risk below.

## Alternatives considered

- **A tool the model calls** (`card: 'html'` on the `ToolResultView` union) — gives artifacts identity, deliberate intent, and revision across turns. Rejected for now: it costs a tool slot in every request, requires the model to know the tool exists, and would not work with providers whose adapters the fence route already covers. The union at `core/tools/src/presentation.ts` is where it goes if that changes.
- **`blob:` or `data:` frame URLs** — both blocked by the desktop `will-frame-navigate` fence, and a `blob:` URL is same-origin with its creator, which is the origin this design spends its effort removing.
- **A second origin (separate listener or subdomain)** — the strongest isolation, and it *has existed in this repo*: the 2026-07-31 note records `/f/<sessionId>/…` served from its own port, working, retired for product scope rather than failure. Not revived here because the sandbox attribute reaches the same opaque-origin guarantee without a second socket, a published port, or a URL-shape contract across two packages.
- **`Content-Security-Policy: sandbox` on a same-origin document** — the approach the same note measured as breaking pages invisibly. The iframe `sandbox` attribute is not the same thing: the document is opaque-origin from birth rather than having its origin removed underneath already-running script, and the storage shim covers the `SecurityError` that remains.
- **Allowlisted CDNs for chart libraries** — smaller payloads, but any allowlisted host is an exfiltration channel through path and query string. Artifacts inline what they need.
- **Storing artifacts as blobs** — nothing to store: persistence is re-render-from-transcript, so an artifact's history *is* the conversation's history, with no second place model output is persisted and no lifecycle to garbage-collect.

## Consequences

An ```` ```html ```` fence now behaves differently depending on whether the message has settled, which is visible while a reply streams: the fence shows source, then becomes a document. The Preview/Code toggle keeps the source one click away, and `CodeBlock` renders it, so copy behaviour is unchanged.

The details-column preview at `FilePreview.tsx` is untouched and keeps `sandbox=""`. The two paths deliberately do not share a frame policy: that one shows a file the model wrote, opened by explicit user action, and has no reason to execute anything.

`MarkdownText` gained a prop that defaults off, so every other consumer of ui-primitives is unaffected. The height a frame reports is model-influenced input and is clamped; an artifact taller than the clamp scrolls internally rather than pushing the conversation off the page.

**The residual risk is misleading content inside the frame, and it is accepted.** A prompt-injected artifact has no origin, no network, no navigation, and no storage — but nothing stops it drawing a convincing "session expired, re-enter your password" form in its own box. The app-drawn banner is the only mitigation, which is why it is not hidden in preview mode. If that ever proves insufficient, the next step is stronger non-spoofable chrome, not a change to the sandbox.
