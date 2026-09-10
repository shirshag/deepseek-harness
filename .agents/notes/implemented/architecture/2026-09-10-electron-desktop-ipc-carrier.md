# Agent Note: Electron desktop IPC carrier

Status: implemented

English | [中文](2026-09-10-electron-desktop-ipc-carrier.zh.md)

## Problem

The browser profile needs a desktop download without a localhost listener, a second storage layout, or a renderer that can reach Node and arbitrary files.

## Decision

`@gyaani/dsh-desktop` boots the `desktop` profile, which stacks `dsh-base`, `dsh-web-app`, and `dsh-desktop-app`. The desktop bundle retains the web client graph and host API gateway, removes the web server and browser startup rows, and selects the IPC carrier in `dsh-client-connection`.

The Electron main process owns `BrowserWindow`, the profile context, a privileged static-app protocol, approved plugin-bundle reads, and the Fetch handler from `ctx.connection`. Its preload exposes only unary API requests, the two event streams, bundle URL conversion, and update actions. The renderer uses `ElectronApiClient`, so `AbstractApiClient` retains envelope parsing, timeouts, and SSE framing.

Both carriers dispatch `/api` through one handler (`api-dispatch.ts`), so the privileged-method fence cannot be bypassed by adding a transport. Only the fence's trust input varies: the web carrier reads the request authority, because any LAN browser can reach its socket, while the IPC carrier crosses no socket and satisfies the same loopback pin from the sender it admits — the application renderer, on the application origin, on this machine. The main process therefore refuses navigation away from that origin, checks the sending frame on every channel, and rebuilds request headers from an allowlist rather than forwarding what the renderer wrote.

The application reads the existing `DSH_HOME` profile, session, settings, credential, and workspace paths. It starts no loopback service. GitHub Release builds produce signed Windows x64 and Apple-silicon macOS downloads plus Linux x64 AppImage; a public release fails when its Windows signing or macOS signing/notarization credentials are absent.

This realizes the IPC-carrier reservation in [GUI layering and the RPC protocol](2026-07-19-gui-layering-and-rpc-protocol.md).

## Alternatives considered

**A localhost browser wrapper** lost because a listening port adds browser-origin and lifecycle behavior to a single-process desktop application.

**A second desktop UI** lost because the Web client graph already owns the product interface and the client-module protocol supports a non-HTTP bundle carrier.

**Renderer Node integration** lost because it would let plugin-rendered content access the filesystem and process APIs without the host API's validation and approval model.

## Consequences

The desktop process has a small physical-carrier layer to maintain alongside the shared Fetch API. New renderer-visible host actions require an explicit preload and main-process allowlist entry. The shared profile data remains accessible across command-line, browser, and desktop launches, while malformed or unapproved renderer requests cannot become filesystem reads or network requests.

## Verification

Focused profile, connection, and client-module tests cover the template and IPC carrier. The desktop workflow builds the real installer artifacts on each target operating system and refuses unsigned public publication.
