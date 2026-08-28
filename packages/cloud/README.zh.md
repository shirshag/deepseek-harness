# cloud/ — 云端对象存储能力族

[English](README.md) | 中文

面向云端对象存储的提供方中立访问能力，以及实现它的各个提供方。该接缝与 [web](../web/README.md) 族同构：一个服务定义负责提供方注册、选择与共享错误；提供方包注册具体后端；模型可见工具是独立的 Consumer 角色。

| 包 | 角色 | ctx 键 |
|---|---|---|
| [`blob-store/`](blob-store/README.md) | 定义提供方注册、选择、list/read/write 词汇与共享错误 | `ctx.blobStore` |
| [`blob-store-azure/`](blob-store-azure/README.md) | 通过 SAS 认证的 REST 提供带前缀围栏的 Azure Blob 存储 | 注册到 `ctx.blobStore` |
| [`tool-blob/`](tool-blob/README.md) | 面向模型暴露 cloud_ls/cloud_pull/cloud_push | 注册到 `ctx.tools` |

凭据以引用形式传递，并在每次操作时通过 [`ctx.credentials`](../credentials/README.md) 解析；配置永远不携带明文密钥。

[云端对象存储接缝 Agent Note](../../.agents/notes/implemented/architecture/2026-08-25-cloud-object-storage-seam.md) 记录了为什么这个族存在于 `ctx.fs` 旁边而不是取代它。
