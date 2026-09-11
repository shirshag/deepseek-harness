# Agent Note: Electron desktop IPC carrier

Status: implemented

[English](2026-09-10-electron-desktop-ipc-carrier.md) | 中文

## Problem

浏览器 profile 需要可下载的桌面应用，但不能引入 localhost 监听器、第二套存储布局，或能够访问 Node 和任意文件的 renderer。

## Decision

`@gyaani/dsh-desktop` 启动 `desktop` profile，它叠加 `dsh-base`、`dsh-web-app` 和 `dsh-desktop-app`。desktop bundle 保留 Web client 图和 host API gateway，移除 web server 与浏览器启动条目，并在 `dsh-client-connection` 中选择 IPC carrier。

Electron main process 持有 `BrowserWindow`、profile context、特权静态应用 protocol、已批准的 plugin bundle 读取，以及来自 `ctx.connection` 的 Fetch handler。它的 preload 只暴露 unary API 请求、两个事件流、bundle URL 转换和更新操作。renderer 使用 `ElectronApiClient`，因此 `AbstractApiClient` 继续持有信封解析、超时和 SSE 分帧。

两种 carrier 都经由同一个 handler（`api-dispatch.ts`）分发 `/api`，因此不可能通过新增传输方式绕过特权方法栅栏。只有栅栏的信任输入不同：web carrier 读取请求权威，因为任何局域网浏览器都能到达它的 socket；而 IPC carrier 不跨越 socket，它以自己所准入的发送方来满足同一条回环 pin——本机上、应用 origin 上的应用 renderer。因此 main process 会拒绝离开该 origin 的导航，在每个通道上校验发送方 frame，并按 allowlist 重建请求头，而不是转发 renderer 所写的内容。

应用读取已有的 `DSH_HOME` profile、会话、设置、凭据和工作区路径。它不会启动 loopback 服务。GitHub Release 构建生成已签名的 Windows x64 与 Apple-silicon macOS 下载，以及 Linux x64 AppImage；Windows 签名或 macOS 签名与 notarization 凭据缺失时，公开发布会失败。

这实现了 [GUI layering and the RPC protocol](2026-07-19-gui-layering-and-rpc-protocol.md) 中预留的 IPC carrier。

## Alternatives considered

**localhost 浏览器包装器**未被采用，因为监听端口会为单进程桌面应用增加浏览器 origin 和生命周期行为。

**第二套 desktop UI**未被采用，因为 Web client 图已经拥有产品界面，而 client-module protocol 支持非 HTTP bundle carrier。

**renderer Node integration**未被采用，因为它会让 plugin 渲染的内容绕过 host API 的验证与审批模型而访问文件系统和进程 API。

## Consequences

desktop 进程需要维护一个小型物理 carrier 层，并继续使用共享 Fetch API。新的 renderer 可见 host 操作需要显式的 preload 和 main-process allowlist 条目。共享 profile 数据可在命令行、浏览器和桌面启动之间访问，同时畸形或未获批准的 renderer 请求无法变成文件读取或网络请求。

## Verification

聚焦的 profile、connection 和 client-module 测试覆盖模板与 IPC carrier。desktop 工作流在每个目标操作系统上构建真实安装产物，并拒绝未签名的公开发布。
