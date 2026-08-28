# @gyaani/dsh-fs-azure-blob

[English](README.md) | 中文

[Azure Blob 存储](https://learn.microsoft.com/azure/storage/blobs/) 实现，用于文件系统接缝 [`ctx.fs`](../fs/README.md)，为文件位于云端的部署替代本地或沙箱后端挂载。它与其他云端提供方插件一致，直接通过注入的 `fetch` 访问 Blob 服务的 REST API，并使用每次操作经 [`ctx.credentials`](../../credentials/README.md) 解析的 SAS 凭据认证。

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `containerName` | 必填 | 存储账户内的目标容器。 |
| `accountUrl` | 省略 | 服务终结点，如 `https://acct.blob.core.windows.net`；与 `sasTokenEnv` 搭配。 |
| `connectionString` | 省略 | 明文连接字符串；优先使用 `connectionStringEnv`。secret 角色配置。 |
| `connectionStringEnv` | `AZURE_STORAGE_CONNECTION_STRING` | 连接字符串或账户 SAS 字符串的凭据引用。 |
| `sasTokenEnv` | `AZURE_STORAGE_SAS_TOKEN` | 裸 SAS 令牌的凭据引用，与 `accountUrl` 搭配。 |
| `prefix` | `''` | 包含性前缀；所有路径都位于其下（`''` = 整个容器）。 |

```yaml
- id: fs-azure-blob
  name: '@gyaani/dsh-fs-azure-blob'
  config:
    containerName: reports
    connectionStringEnv: AZURE_STORAGE_CONNECTION_STRING
```

包含即前缀：调用方路径经过遍历攻击校验后拼接于其下，因此每次调用的沙箱策略参数被接受但刻意忽略 —— 以作用域取代逐路径沙箱。

## 行为

- **身份** — 解析出的目标以容器键作为不透明身份；ETag 全程充当新鲜度令牌。
- **目录** — blob 命名空间没有真实目录；有子节点的前缀以虚拟目录形式呈现，listDir 每次调用走一个 delimiter 层级。
- **写入** — `createIfAbsent` 以 `If-None-Match: *` 发布；`replaceIfVersion` 以 `If-Match <etag>` 发布；守护被拒时分别以 `FS_STALE_VERSION` / `FS_NOT_OBSERVED` 呈现。覆盖会抓取旧内容作为差异基准，旧对象为二进制时放弃（`null`）。
- **编辑** — 字面匹配针对按需下载的新内容进行，且处于逐目标锁内；版本守卫在匹配之前检查，与本地后端顺序一致。
- **不限时 IO** — 读写不设 deadline，与文件系统子系统契约一致；取消经每次调用的 signal 流转。

## Model Experience

间接地经由普通文件工具（`read`、`write`、`edit` 以及任何列目录的消费者）：模型看到熟悉的相对工作区路径，而传输与围栏保持内部。

#### KV Cache effect

无直接失效；工具结果照常追加在可复用请求前缀之后。

## Known Limitations and Deferred Work

- **并非执行世界** — `processPath` 返回不可打开的逻辑身份，因为没有同处一地的子进程世界；要让 bash/LSP 与此后端组合，需要先落地 E2B 形态的远程执行模式。
- **`glob`/`grep` 不在此世界** — ripgrep 发现阶段按设计运行在宿主进程世界，无法寻址此后端。
- **仅支持 SAS 认证** — SharedKey 签名与 Entra ID 令牌被推迟。
- **整对象传输** — 编辑会把完整文件读入内存，上界即对象本身；范围读取与流式上传被推迟。
