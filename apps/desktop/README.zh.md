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

## 租户构建：把配置固化进二进制

构建可以自带部署策略，而不是从安装包旁边的文件里读取。`applyBakedEnv` 在 `loadLayeredEnv` 之前运行，因此固化值落在继承层，优先级高于两个 `.env` 文件——包括属于接收者的 `$DSH_HOME/.env`。web-app README 所说的「打包的租户部署应当导出开关，而不是随一个用户可编辑的文件分发」，指的就是这件事。

固化是显式选择，绝不默认发生。普通的 `pnpm run build` 不固化任何东西，二进制行为与以往完全一致。要产出租户构建，导出全部可固化变量并设置 `DSH_BAKE_TENANT_CONFIG`：

```sh
export MANAGED_MODELS_ONLY=1
export MODEL_CONNECTION_SHARED_SECRET=<secret>
export MODEL_CONNECTION_KEY_DERIVATION=sha256-text
DSH_BAKE_TENANT_CONFIG=1 pnpm run build
pnpm --filter @gyaani/dsh-desktop exec electron-builder --publish never
```

环境中缺少任一变量会让构建失败，而不是产出一个悄悄丢掉策略的二进制——缺少密钥的租户构建不会挂载任何受管路由，只会显示空的模型选择器，比构建报错更难排查。可固化集合是 [`src/baked-env.ts`](src/baked-env.ts) 中的白名单；往里添加是一个刻意的动作，因为构建期替换在运行时是不可见的。

固化值完全无法被覆盖，导出环境变量也不行。要改就得重新构建。这正是目的：能设置环境变量的接收者，不应当能推翻部署方做出的决定。

**带有 `MODEL_CONNECTION_SHARED_SECRET` 的构建属于内部制品。** `asar` 是归档格式而非加密，`npx asar extract` 一条命令即可取出该值。持有此类安装包的人都能解开密封的连接信封，而信封中携带上游供应商令牌。仅在可接受该风险的范围内分发，并像对待任何流转过的凭据一样轮换密钥。要彻底消除这一暴露，需要宿主不再持有长期共享密钥——改为由管理后端在登录后签发按用户、短时效的材料——那是后端改动，而非打包改动。

## Model Experience

无。应用传输现有的 host 和 client protocol；它不增加 prompt section、tool、model-visible variable 或持久化事件。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- **发布凭据是必需的** — 稳定发布工作流会拒绝缺少 Windows 签名或 macOS 签名/notarization 凭据的构建。
