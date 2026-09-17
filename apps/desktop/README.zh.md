# Gyaani 桌面应用

[English](README.md)

`@gyaani/dsh-desktop` 将 `desktop` dsh profile 打包为启用 context isolation 的 Electron 应用。它的 renderer 使用与 `dsh web` 相同的 Web client 图，而 main process 通过 IPC 将获准的 API 请求和事件流直接转发到已组合的 host。

应用读取常规 `DSH_HOME` 位置，其中包括已有的 profile、设置、凭据、会话存储和工作区。它不会启动 localhost 服务。发布工作流生成 Windows x64 NSIS 安装程序、Apple-silicon macOS DMG 与 ZIP，以及 Linux x64 AppImage。

运行 `pnpm --filter @gyaani/dsh-desktop run dist` 可构建 workspace artifacts 并创建本地安装程序。直接调用 Electron Builder 时，先在 workspace root 运行 `pnpm run build`。

## Knowledge Base

Knowledge Base 浏览器使用登录用户自己的 token 读取 Gyaani Admin API，因此不需要任何 storage 配置。文档通过浏览器解析、host 抓取的只读 signed URL 下载；host 自身不持有任何 storage 凭据。

`standard`（默认）和 `code` preset 带有下载落地所需的 staging seam。`minimal` 与 `cordis` 不挂载它，因此浏览器在它们之下保持不可用。

### 可选：`cloud_*` model tool

与 Knowledge Base 相互独立，agent 可以获得挂载在 Azure Blob container 之上的 `cloud_ls`、`cloud_pull` 和 `cloud_push`。它们读取的存储与 Knowledge Base 浏览器不同。仅在配置了 container 时才会注册：

```
AZURE_STORAGE_CONNECTION_STRING=<connection string>
AZURE_CONTAINER_NAME=<container>
```

打包后应用的工作目录是安装位置，因此代码仓库中的项目 `.env` 不会被读取。请将它们放入启动器确实会读取的 `$DSH_HOME/.env`（默认为 `~/.dsh/.env`），或导出到启动应用的环境中。无论哪种方式都必须重启应用 — 该行只在 boot 时求值一次。容器与凭据的运维侧设置参见 [Azure TSE deployment](../../docs/azure-tse.md)。

## Model Experience

无。应用传输现有的 host 和 client protocol；它不增加 prompt section、tool、model-visible variable 或持久化事件。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- **发布凭据是必需的** — 稳定发布工作流会拒绝缺少 Windows 签名或 macOS 签名/notarization 凭据的构建。
