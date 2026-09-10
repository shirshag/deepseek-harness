# dsh desktop application bundle

[English](README.md)

`@gyaani/dsh-desktop-app` 是 `desktop` profile 的顶层 bundle。它叠加在 `dsh-web-app` 之上，保留其 client plugin roster 和 host 服务，禁用 web server 与浏览器启动条目，并为 `dsh-client-connection` 选择 IPC carrier。

Electron 应用提供物理 carrier。它读取 `ctx.clientModules.graph()` 和 `clientPath()` 来取得获准的 renderer bundle，然后在同一进程中把 API 请求发送到 host 的 Fetch handler。bundle 使用 native directory picker，因为 desktop 进程拥有操作员显示器。

profile 继续使用标准 `DSH_HOME` 路径。它不会转换或复制 profile、会话、设置、凭据或工作区数据。

## Model Experience

无，因为该 patch 层只是在既有 client 图之下替换物理 carrier；这里没有任何内容进入模型请求。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- **Electron 拥有物理 carrier** — 不通过 Electron 应用启动 `dsh --profile desktop` 时会启动 host composition，但没有 renderer。
