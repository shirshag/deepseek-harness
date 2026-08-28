# @gyaani/dsh-blob-store-azure

[English](README.md) | 中文

[Azure Blob 存储](https://learn.microsoft.com/azure/storage/blobs/) 提供方，用于[云端对象存储接缝](./README.md)（`ctx.blobStore`）。它与其他云端提供方插件一样，直接通过 `fetch` 访问 Blob 服务的 REST API，并使用每次操作时解析的共享访问签名（SAS）进行认证。

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `containerName` | 必填 | 存储账户内的目标容器。 |
| `accountUrl` | 省略 | 服务终结点，如 `https://acct.blob.core.windows.net`；与 `sasTokenEnv` 搭配。 |
| `connectionString` | 省略 | 明文连接字符串；优先使用 `connectionStringEnv`。secret 角色配置。 |
| `connectionStringEnv` | `AZURE_STORAGE_CONNECTION_STRING` | 连接字符串或账户 SAS 字符串的凭据引用，经 `ctx.credentials` 或启动环境解析。 |
| `sasTokenEnv` | `AZURE_STORAGE_SAS_TOKEN` | 裸 SAS 令牌的凭据引用，与 `accountUrl` 搭配。 |
| `prefix` | `''` | 包含性前缀；所有操作都限制在其下。 |

```yaml
- id: blob-store-azure
  name: '@gyaani/dsh-blob-store-azure'
  config:
    containerName: reports
    connectionStringEnv: AZURE_STORAGE_CONNECTION_STRING
    prefix: team-data/
```

每次操作的解析顺序：明文连接字符串 → `connectionStringEnv` 引用 → `accountUrl` + `sasTokenEnv`。全部落空时操作以 `BLOB_CREDENTIAL_MISSING` 失败；可用性检查保持同步，不会查询凭据存储。

## 行为

- **围栏** — 调用方路径经过校验（禁止反斜杠、禁止 `.`/`..` 段）后拼接到 `prefix` 之下；服务返回的前缀之外的条目会大声失败而不是泄漏。
- **列举** — 每次调用一个 delimiter 层级；blob 条目在服务返回时携带大小、ETag 与 ISO-8601 最后修改时间；前缀以 `/` 结尾。续传标记经由 `BlobListResult` 往返。
- **写入** — `createIfAbsent` 以 `If-None-Match: *` 发布，`replaceIfVersion` 以 `If-Match <etag>` 发布；守护被拒时以 `BLOB_CONFLICT` 浮出。无条件写先探测存在性，让 `operation` 如实报告 create 或 update。
- **失败** — HTTP 404/403/412 映射为 `BLOB_NOT_FOUND`/`BLOB_ACCESS_DENIED`/`BLOB_CONFLICT`；其他状态与传输错误使用 `BLOB_PROVIDER_ERROR`。在每个 await 点上，调用方的取消都优先于传输失败，并以 `BLOB_ABORTED` 呈现。

## Model Experience

### 尚无直接模型表面

#### What the model sees

没有。本包只注册提供方；尚无模型可见工具消费 `ctx.blobStore`（见接缝的 README）。

#### Token effect

不会向任何模型请求添加 token；本提供方注册到 `ctx.blobStore`，不拥有提示、schema 或工具表面。

#### KV Cache effect

无失效、无前缀贡献：模型不会直接观察到该提供方。

## Known Limitations and Deferred Work

- **仅支持 SAS 认证** — account-key SharedKey 签名与 Entra ID / OAuth 令牌凭据被推迟；account-key 连接字符串可以解析，但操作会以 `BLOB_CREDENTIAL_MISSING` 失败，而不是被静默接受。
- **无 delete、copy 或流式分页** — 接缝只暴露 list/read/write；破坏性操作需要先有自己的策略决策。
- **整对象传输** — 读取会把完整对象下载进内存，上界即对象大小；范围读取与流式写入推迟到有消费者需要时。
- **手写 REST 客户端** — 由于官方 `@azure/storage-blob` SDK 的传输层无法在离线状态下满足逐文件覆盖率门禁而被否决；如果出现 OAuth/签名需求，重新评估是合理的。
