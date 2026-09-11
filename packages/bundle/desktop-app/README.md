# dsh desktop application bundle

[中文](README.zh.md)

`@gyaani/dsh-desktop-app` is the top bundle in the `desktop` profile. It layers over `dsh-web-app`, preserves its client plugin roster and host services, disables the web server and browser startup rows, and selects the IPC carrier for `dsh-client-connection`.

The Electron application supplies the physical carrier. It reads `ctx.clientModules.graph()` and `clientPath()` for the approved renderer bundles, then sends API requests to the host's Fetch handler in the same process. The bundle uses the native directory picker because the desktop process owns the operator display.

The profile continues to use the standard `DSH_HOME` path. It does not convert or copy profile, session, settings, credential, or workspace data.

## Model Experience

None, as the patch layer only swaps the physical carrier under the existing client graph; nothing here reaches a model request.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- **Electron owns the physical carrier** — starting `dsh --profile desktop` without the Electron application boots the host composition but has no renderer.
