# @gyaani/dsh-client-knowledge-base

[English](README.md) | 中文

知识库插件的浏览器侧。它提供 `ctx.knowledgeBase`：对 Gyaani Admin API 中知识库与文档的分页读取，以及下载所需的只读签名存储 URL 的解析。

该插件只存在于浏览器，因为 Workbench 会话凭据只存在于浏览器。它自身从不经手该凭据：每个请求都经由 `ctx.workbenchAccess.requestProtected`，由后者负责主动刷新、单次响应式重试与未授权跳转。路径保持根相对，以便访问服务将其解析到部署配置的 API 根之下并应用其前缀逃逸防护；本包不构造任何绝对 URL，也不读取环境变量。

两级列表，与 API 暴露的层级一致：`listBases` 走 `/v1/clients/{clientId}/organizations/{orgId}/knowledge-bases`，`listDocuments` 走 `/v1/clients/{clientId}/knowledge-bases/{kbId}/documents`。两者都按页码分页，当 `page * per_page` 达到报告的总数后 `KnowledgePage.nextPage` 即缺省。租户——客户与组织——读自访问服务的有效访问快照而非再次拉取，因此在另一个标签页切换组织会经由同一订阅传达到本插件。

`signedUrl` 之所以存在，是因为只有一个端点会签发签名 URL，即 `/v1/organizations/storage-summary`，而它不分页：它返回该组织下每个知识库中的每个文件。因此响应在此建立索引，以每个 blob 的未签名存储位置为键——这正是文档列表所报告的值；以位置而非文件名为键，可以避免依赖存储层的 id 前缀与空格替换规则。索引在首次使用时获取，而非在对话框打开时；仅当调用方需要的条目缺失、或其自身 `se` 过期时间已进入 `SIGNED_URL_SKEW_MS` 区间时才刷新。并发调用方共享同一次在途请求。

响应跨越线路边界，因此 `decode.ts` 校验插件读取的每个字段，并在失败时指名该字段，而不是让 `undefined` 浮现到界面上。

浏览器从不自行获取文档本身。它把签名 URL 经 `cloud.stageSignedUrl` 交给宿主，由宿主把字节写入会话工作区的 `.dsh-cloud` 区域——那是智能体唯一能读取它们的位置。这一拆分正是让 Workbench 凭据留在浏览器、而文件落在宿主的原因。

拿到已解析的 URL 后可以做两件不同的事，其中只有一件牵涉宿主。**把文档加入工作区**会把 URL 交给 `cloud.stageSignedUrl`，这需要会话的暂存接缝——随附的 `standard` 与 `code` 预设会挂载它，`minimal` 与 `cordis` 不会。**下载**则在浏览器中打开该 URL，因此在任何预设下都能送达使用者，而宿主从不接触这些字节。浏览本身两者都不需要：`listBases` 与 `listDocuments` 是浏览器侧 HTTP，不受任何门控。

最后这一点是承重的。填充「本工作区中可用」一栏的 `cloud.staged`，在未挂载接缝处回答空列表而非报错——否则一次只询问*已经暂存了什么*的读取，会把整个浏览器一起拖垮，而这正是它此前造成的后果。

## 模型体验

无。本浏览器插件只为操作者读取 Admin API；暂存后的文件是以 `@gyaani/dsh-client-ui-workspace` 追加到草稿中的工作区相对路径抵达模型的。

#### KV 缓存影响

无；本包既不组装也不发送供应商请求。

## 已知限制与暂缓事项

- **签名 URL 解析需要一次组织级全量拉取。** API 没有按文档签发的接口，因此解析单个文档要下载整个组织的索引，其成本随组织文件总数增长。一个 `documents/{docId}/download-url` 端点将同时消灭索引、连接与过期簿记。
- **没有字节大小。** 两个列表端点都不报告对象大小，因此调用方若要展示大小，就得为每一行单独发一次请求。
- **单一组织。** 租户取自访问快照的 `activeOrganization`；本插件中没有组织选择器。
