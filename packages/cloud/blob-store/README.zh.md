# @gyaani/dsh-blob-store

[English](README.md) | 中文

云端对象存储能力接缝（`ctx.blobStore`）：提供方注册表、与注册顺序无关的选择逻辑、共享的 list/read/write 词汇，以及 `BlobStoreError` 错误分类。选择语义与 [`ctx.web`](../web/README.md) 一致：配置的 id 直接锁定选择；未配置时要求恰好一个可用的提供方。`$DSH_BLOB_STORE_PROVIDER` 作为运维覆盖写入同一个 `provider` 字段，不是隐藏的优先级链。

路径相对于提供方配置的根（容器根或前缀围栏）并始终使用 `/` 分隔；提供方负责把它们映射到原生对象名，并把每个操作都限制在自己的围栏之内。

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `provider` | 省略 | 显式提供方 id；注册的可用提供方恰好一个时自动选择。 |

## 扩展点

提供方包调用 `ctx.blobStore.registerProvider(provider)` 并获得与其 fiber 绑定的 disposer。提供方实现 `available()`（本地廉价检查，不发网络请求）、`list`、`read` 与 `write`。写操作可携带新鲜度意图 —— `createIfAbsent` 或携带后端版本令牌的 `replaceIfVersion` —— 与[文件系统接缝](../../fs/fs/README.md)的守护写入同构。

## Model Experience

### 尚无直接模型表面

#### What the model sees

没有。目前没有任何模型可见工具消费 `ctx.blobStore`；规划中的 Consumer 角色（`dsh-tool-blob`）将拥有基于该接缝的容器浏览与拉取/推送体验。

#### Token effect

不会向任何模型请求添加 token；本接缝自身不暴露提示、schema 或工具表面。

#### KV Cache effect

无失效、无前缀贡献：模型不会直接观察到该接缝。

## Known Limitations and Deferred Work

- **没有破坏性或派生操作** — 词汇只有 list/read/write；delete、copy 与签名 URL 生成需要先有自己的策略决策才能进入接缝。
- **整对象传输** — 读取返回完整对象；范围读取与流式传输推迟到有消费者需要时。
