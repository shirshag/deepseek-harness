# @gyaani/dsh-client-connection

[English](README.md) | 中文

协议消费层：客户端插件的 apply 会挂载 `ctx.connection`（共享 API 客户端 + 当前页面的 loopback 状态 + 可观察且按 generation 生效的 `hostDescription` + 单消费方流循环启动器）；导出表层携带协议约定类型、`AbstractApiClient` 抽象，以及循环的 sink／配置类型。每次就绪握手成功后，都会在 `onConnected` 之前发布完整的 `host.describe` 值；generation 失效或显式 stop 会清空它，因此原生能力消费者不会保留已经断线的判断。浏览器载体以 HTTP POST 发送 unary／respond，并为 `events.mux` 与 `events.host` 各开一条只下行的 WebSocket；进程内载体满足同一双流抽象。Host half 按所配置的 `carrier` 组合出唯一的 `/api` handler——interceptor 叠加共享特权栅栏与 API Proxy 回退（`src/api-dispatch.ts`）——`web` carrier 另外持有为其供料的 HTTP route 及 Fetch bridge；已注册的 Typert interceptor 会先认领自己的 Remote endpoint，未认领请求再回退 API Proxy。Loopback hostname 判定逻辑留在包内部：`/api` Host fence 与 WebSocket upgrade 会直接使用它，其他客户端插件则消费派生的 `ctx.connection.isLoopback` 状态。组合出的 `/api` handler 让特权方法集（`host.pickDirectory`、`host.openPath`，以及整个配置面——`settings.describe`/`openDocument`/`update`/`replace`/`mutate` 与 `credentials.describe`/`set`/`unset`；读取与原生操作也在内，因为 describe 会返回已暴露的配置、打开操作会作用于 Host 桌面，而探测任意引用会报出某条凭据来自何处——以及 agent（智能体） preset 的创作面 `agentPreset.read`/`copy`/`openDocument`/`remove`，因为组装指明了一个会话所运行的插件，读取它是侦察，而 copy/remove/openDocument 管理名单并驱动宿主桌面（创作只有复制一种写入，因此这些方法都不接收组装文本或路径）；`agentPreset.list` 与 `agentPreset.select` 不在其中——名单只携带 id 与信任级别，而选择一个 preset 并不比 `session.create` 自带的 `agentPreset` 多给任何能力，何况默认 preset 本就带着 bash）以空信任表过信任 fence，从而钉在回环——已声明的 `trustedHosts` 授权可达其余全部方法，而这些方法在真正的认证层出现之前仍只限回环本机。`ipc` carrier 不跨越任何 socket，因此没有可读的请求权威：满足该 pin 的是它自身的发送方校验；它还在 `ctx.connection` 上暴露 `maxRequestBodyBytes`，因为该上限由它自己执行，而不是经由 HTTP bridge。平台载体与 ConnectionController 循环属于包内部；apply 负责选择并驱动它们。下行边界见 [WebSocket 下行载体 Agent Note](../../../.agents/notes/implemented/architecture/2026-08-04-websocket-downlink-carrier.md)。

## /api 浏览器信任栅栏

node 半侧在桥接或 upgrade 前守卫 `/api` 下的每个入口（`src/api-request-trust.ts`）。每个请求——无论是否带浏览器标记——`Host` 都必须是回环地址权威，或与某个 `trustedHosts` 条目匹配：带端口的 `host:port` 条目精确匹配，不带端口的条目匹配任意端口，两侧均经 WHATWG 归一化后比较（DNS rebinding 防御）。刻意不为无浏览器标记的 HTTP 请求开捷径：明文 HTTP 下浏览器的图片与导航读取既不带 `Origin` 也不带 Fetch-Metadata，因此无标记请求仍可能是被重绑页面发起的、响应可被读走的读取，而 Host 是重绑唯一伪造不了的请求头；WebSocket 浏览器握手会带 `Origin` 并通过同一道比较。非浏览器客户端经由回环地址、部署推导的 LAN IP 字面量或已声明的权威通过同一道栅栏。当标记存在时，如附带 `Origin`，则它必须与 Host 权威完全一致；显式的 `sec-fetch-site: cross-site` 标记一律拒绝。不是纯的、规范形 `host[:port]` 权威的 `trustedHosts` 条目——即 WHATWG 解析读回后与原文不完全一致的——会让插件加载明确报错：否则解析会悄悄授权 `harness.internal/path` 这类笔误里的 hostname，或把悬空冒号、补零端口放大成任意端口授权。HTTP 失败在任何 RPC 分发之前以纯 403 应答，upgrade 失败在启动任何事件流前拒绝握手。非回环组合必须显式信任其服务权威：Web 运行时从全接口服务器配置推导 LAN IP 字面量，cordis.yml 中的 `trustedHosts` 与 CLI（命令行界面）的 `--trusted-host` flag 则声明具名权威。`dsh web --host 0.0.0.0` 在远程访问具备认证层之前有意不受支持。这道栅栏是可达性策略，而不是认证；Web 载体不提供认证层。决策记录：[api 浏览器信任边界 Agent Note](../../../.agents/notes/implemented/architecture/2026-07-28-api-browser-trust-boundary.md)。

## `/api` WebSocket 下行

`/api/events.mux` 与 `/api/events.host` 各接受一条 WebSocket upgrade，并只向浏览器发送对应的 `ServerRequest` 文本消息；客户端不会在这些 socket 上发送业务数据。任一 socket 结束都会使当前 connection generation 失败并重建两条流，连接就绪仍要求两条 socket 均已打开且 `host.describe` HTTP 调用成功。Host teardown 会终止两条 socket、中止各自的 source，并等待 source 清理完成后再返回。普通网络 GET 这些路径会返回 426，不保留 SSE（Server-Sent Events）回退；`toFetchHandler` 的 SSE 编解码服务进程内同构载体与 `ipc` carrier，后者自行分帧、从不 upgrade。

## 线路上的调用方身份

每个 `/api` 请求与两条 WebSocket 下行，都要先通过组合 handler 中的认证步骤，再进入其余任何判定（`src/api-dispatch.ts`、`src/caller-identity.ts`）。浏览器以 `Authorization: Bearer <token>` 出示其 Workbench bearer，并附带 `x-dsh-org-id` 声明；Host 将二者交给 `ctx.workbenchIdentity`，并把验证所得的主体放进每个路由行都会收到的调用上下文。此处不解析任何令牌：bearer 只到达一次 `verify` 调用，绝不被保留、记录、回显或置入错误详情；而所声明的组织是一个由提供方对照真实成员关系去解析的请求，不是授权。未挂载身份提供方的部署会匿名服务调用方，主体缺席；`requireAuthenticated` 则彻底移除这条路径，且在没有提供方时开启它会让插件加载失败，而不是把所有调用方都当作无名者来服务。

拒绝有意区分两种情形。`unauthenticated` 意味着需要重新登录；`identity-unavailable` 意味着身份服务端不可达，客户端应当重试。把两者合并，会让一次故障演变成所有用户被登出。带信封的调用以 `200` 加一个携带错误码与该请求自身 rpcId 的 `ServerResponse` 被拒绝，因为裸状态码到达客户端时只是一次不透明的传输失败，恰好丢掉这项区分；事件流与导出下载没有信封，因此改以 `401`/`503` 应答。

浏览器无法在 WebSocket 打开时设置请求头，因此下行以额外的子协议 token 携带同一份凭据 —— `dsh.v1` 指明本线路的分帧，随后是 `dsh.bearer.<base64url>` 与 `dsh.org.<base64url>`。base64url 是必需的：`=` 不是 RFC 6455 允许的 token 字符。服务端只回显 `dsh.v1`，因为回显所提供的 token 等于把调用方的 bearer 重复写进响应头；而无法完成往返的 token 会被读作缺席，而不是读作另一位调用方的身份。验证在 upgrade 之前完成，因此被拒的 socket 在握手阶段即被拒绝，而不是先升级再关闭 —— 后者在客户端看来与一次传输抖动无异。

这是第二道栅栏，并不取代上文的 Host 与 Origin 栅栏：在已认证用户浏览器内被重绑的页面携带的正是该用户的有效令牌，因此配置面上的回环 pin 一如既往地保留。

## 模型体验

无。协议消费层只在浏览器与主机之间搬运已经组合好的消息；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

- **History 会恢复未附加的会话**：打开 history 可能创建宿主侧 agent，并增加首次打开的延迟；没有仅从持久化读取的路径。
- **`/api` 桥把每个请求体整体缓冲在内存里**：`maxRequestBodyBytes`（默认 160 MiB，按默认 100 MiB 图片总量上限经 base64 膨胀加信封余量得出）因此同时是单请求的驻留内存上界；要降低它而不缩小图片限额，需要流式请求体路径。
