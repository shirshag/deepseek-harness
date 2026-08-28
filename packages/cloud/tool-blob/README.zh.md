# @gyaani/dsh-tool-blob

[English](README.md) | 中文

[blob-store 接缝](../blob-store/README.md)（`ctx.blobStore`）之上的模型可见工具 `cloud_ls`、`cloud_pull` 与 `cloud_push`。本包拥有 schema、参数校验、暂存位置、上限、提示指引与呈现方式，从不直接接触具体提供方。

| 工具 | 用途 |
|---|---|
| `cloud_ls` | 列举一个目录层级，含大小与子目录前缀。 |
| `cloud_pull` | 把单个 blob 或整个远端目录下载到会话工作区内的 `.dsh-cloud`，并记录“来源→本地”清单及版本令牌。 |
| `cloud_push` | 回存一个暂存文件：以拉取时令牌守护并发远端变更（`force:true` 强制覆盖），或经显式 `remotePath` 无守护写入。 |

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `ls` / `pull` / `push` | `true` | 逐工具开关。 |
| `stagingDir` | `<会话工作区>/.dsh-cloud` | 绝对暂存根目录覆盖。 |
| `pullMaxObjectBytes` | `52428800` | 单对象大小硬上限；超出即失败。 |
| `pullMaxFiles` | `64` | 单次拉取文件数硬上限；超出提前停止并标记截断。 |
| `pullMaxTotalBytes` | `268435456` | 单次拉取总字节的停止并报告上界。 |

```yaml
- id: tool-blob
  name: '@gyaani/dsh-tool-blob'
```

这些工具**没有超时预算**：与文件系统接缝的文件 IO 一致不加时限，取消经每次调用的 signal 流转。暂存路径经过遍历攻击校验；push 永远不会落到暂存目录之外。远端并发变更会变成一条可操作的错误结果，指引模型重新拉取或传 `force:true`。

## Model Experience

### 浏览、暂存与回写云端对象

#### What the model sees

目录列举的条目行（大小、最后修改时间）；拉取确认列出每个暂存文件的云端来源与暂存根之下的本地目的地；推送确认指明写入的 blob、create/update 结果、字节数与新版本令牌。错误携带稳定代码，冲突读起来是可操作的指引而不是堆栈。

#### Token effect

只有每次调用的工具结果进入上下文；列举受配置上限分页约束，绝不会未经请求注入提示。

#### KV Cache effect

工具结果像其他输出一样追加在可复用请求前缀之后；没有任何提示节随调用变化。

## Known Limitations and Deferred Work

- **清单仅存于暂存区** — 删除 `.dsh-cloud` 会丢失拉取记录；此后推送这些文件需要显式 `remotePath` 且无守护发布。
- **仅整对象传输** — 范围读取与流式上传随接缝一并推迟。
- **拉取无流式分页** — 遍历器在下载前先把整棵子树的元数据枚举进内存；超过上限的容器按设计提前停止。
- **云端读写不限时** — 与文件系统接缝一致；卡死的传输只能靠取消解决。
