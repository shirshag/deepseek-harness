# identity/ — 共享身份

[English](README.md) | 中文

调用方是谁。这里存在两类值，不可混淆：不标识任何账户的关联值，以及确实标识账户的已认证 Workbench 主体。

| 包 | 职责 | ctx key |
|---|---|---|
| [`access-envelope/`](access-envelope/README.md) | 不依赖 Cordis 的 Workbench 有效访问协议：API 路径解析、响应归一化、组织选择、身份品牌类型 | — |
| [`anonymous-user-id/`](anonymous-user-id/README.md) | 为遥测、反馈和 DeepSeek 请求持久化一个限定于 Harness home 的匿名关联 id | — |
| [`workbench-identity/`](workbench-identity/README.md) | 把出示的凭据转换为已验证主体的服务定义 | `workbenchIdentity` |
| [`workbench-identity-admin-api/`](workbench-identity-admin-api/README.md) | 面向 Gyaani Admin API 验证调用方 bearer 的提供方 | `workbenchIdentity` |

`anonymous-user-id` 不表示任何账户，也不授予任何权限。`workbenchIdentity` 是认证结果，是本目录中唯一可用于判定调用方能访问什么的值。
