# Gyaani 桌面应用

[English](README.md)

`@gyaani/dsh-desktop` 将 `desktop` dsh profile 打包为启用 context isolation 的 Electron 应用。它的 renderer 使用与 `dsh web` 相同的 Web client 图，而 main process 通过 IPC 将获准的 API 请求和事件流直接转发到已组合的 host。

应用读取常规 `DSH_HOME` 位置，其中包括已有的 profile、设置、凭据、会话存储和工作区。它不会启动 localhost 服务。发布工作流生成 Windows x64 NSIS 安装程序、Apple-silicon macOS DMG 与 ZIP，以及 Linux x64 AppImage。

在运行 `pnpm --filter @gyaani/dsh-desktop exec electron-builder --publish never` 之前，先运行 `pnpm run build`。

## Model Experience

无。应用传输现有的 host 和 client protocol；它不增加 prompt section、tool、model-visible variable 或持久化事件。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- **发布凭据是必需的** — 稳定发布工作流会拒绝缺少 Windows 签名或 macOS 签名/notarization 凭据的构建。
