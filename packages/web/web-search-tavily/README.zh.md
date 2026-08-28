# @gyaani/dsh-web-search-tavily

[English](README.md) | 中文

基于 [Tavily](https://tavily.com) 的 harness [Web 能力 seam](../web/README.md)（`ctx.web`）`WebSearchProvider`。它调用 `POST {baseURL}/search`，把请求的来源上限作为 `max_results` 发送，并将 Tavily 排序后的 `results[]` 映射成标准化的 `WebSearchResult`。

这个实现包向 `ctx.web` 注册提供方；它不持有服务，也不注册模型可见工具。每次搜索都会重新解析凭据与 Settings 分节，因此保存后的密钥或设置会在下一次操作生效，无需重启或重新注册提供方。

## 配置

| 键 | 默认值 | 含义 |
|---|---|---|
| `apiKey` | 省略 | Tavily API 密钥字面值。优先使用 `apiKeyEnv`；非空字面值优先。 |
| `apiKeyEnv` | `TAVILY_API_KEY` | 通过 `ctx.credentials` 解析的凭据引用；该服务缺失时从启动环境解析。缺失值以 `WEB_PROVIDER_CREDENTIAL_MISSING` 失败。 |
| `baseURL` | `https://api.tavily.com` | 端点基址；追加 `/search`。无法解析时提供方不可用。 |
| `searchDepth` | `basic` | Tavily 相关性与延迟模式：`advanced`、`basic`、`fast` 或 `ultra-fast`。 |
| `chunksPerSource` | `3` | 每个来源请求的相关片段数。必须是 1 到 3 的整数。 |
| `topic` | `general` | 搜索类别：`general`、`news` 或 `finance`。 |
| `includeAnswer` | `false` | 请求 Tavily 可选的生成答案，并作为 `WebSearchResult.content`。 |

```yaml
- id: web-search-tavily
  name: '@gyaani/dsh-web-search-tavily'
  config:
    apiKeyEnv: TAVILY_API_KEY
    searchDepth: basic
```

该条目是 `web-search-tavily` Settings 分节的 base 层。`apiKey` 是 secret 角色配置，会从每一层描述中脱敏；Web 插件卡片通过 credentials 服务写入引用的凭据，而不会把它存入 Settings 文档。

## 映射与失败

每个结果把 `url` 映射到 `url`，把非空 `title` 映射到 `title`，把非空 `content` 映射到 `snippet`，把非空 `published_date` 映射到 `publishedAt`。没有 URL 的条目会被丢弃。非空可选 `answer` 映射到 `content`。请求的 `maxResults` 会成为 `max_results`，并限制在 Tavily API 的最大值 20；Web 服务仍会执行最终的返回来源上限。

Tavily HTTP 详情（例如 `detail.error`）通过 `WebError` `WEB_PROVIDER_ERROR` 暴露；网络与响应解析失败使用相同代码。调用方取消使用 `WEB_ABORTED`。重定向会在联系目标之前被拒绝。

## 模型体验

通过 [`dsh-tool-web`](../tool-web/README.md) 间接作用：对话模型会看到 Tavily URL、标题、排序后的内容片段、发布日期与可选答案。提供方私有的分数、原始内容、图片、favicon、用量数据与请求 id 不进入上下文。

#### KV Cache 影响

仅追加；搜索输出位于可复用请求前缀之后。

## 已知限制与延期工作

- **提供方只公开提供方级控制**——每次调用的域名、国家、日期、精确匹配、图片、原始内容与安全搜索筛选，需要先成为提供方中立的请求字段，模型工具才能请求它们。
- **Tavily Extract 不是 `web_fetch` 提供方**——Extract 接受调用方选择的 URL；在安全替换已发布的抓取操作之前，需要单独决定 URL 策略。
- **同步可用性检查无法查询凭据存储**——无法解析密钥时，已配置的提供方仍保持注册，并以 `WEB_PROVIDER_CREDENTIAL_MISSING` 使操作失败。
