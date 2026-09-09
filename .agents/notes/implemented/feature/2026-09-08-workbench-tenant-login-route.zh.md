# Agent Note: Workbench tenant login route

Status: implemented

[English](2026-09-08-workbench-tenant-login-route.md) | 中文

## Problem

Workbench 需要自己的租户品牌入口界面。未认证访客到达访问门禁时，会在同源存储中找不到 token 并重定向到主应用，因此独立外壳若没有位于该门禁之外的路由，就无法呈现自己的登录界面。该重定向还会把本地开发构建送往已部署的主应用，因此外壳无法端到端地被验证。密码登录必须建立现有有效访问服务在返回应用根路径时读取的 token 快照。

## Decision

`<app-base>/login` 是现有 Web 外壳内的专用路由。`app-shell` 将 `location.pathname` 与 `workbenchLoginPath(appBasePath)` 比较，并渲染 `LoginRoute` 而不是受访问门禁保护的应用。该分支不注入 `workbenchAccess`。在同一路径上，访问插件不启动浏览器会话，而是提供 `signedOutService`：一个 `unauthorized` 状态，拒绝所有策略、不发出请求、也不重定向。boot 要求每个图入口都完成激活，而 `dsh-client-ui-nav` 等已发布插件会注入 `workbenchAccess`，因此什么都不提供会让它们一直挂起，并让登录页整体启动失败。提供一个只拒绝的服务满足了注入，却不冒充会话——与查询串 fixture 不同，它不授权任何东西。

未认证或不可恢复的会话现在重定向到该路由，而不是 `mainAppUrl`。`WorkbenchAccess` 用 `workbenchLoginPath(config.appBasePath)` 解析目标，因此运行在 `127.0.0.1:3080` 的构建会落到自己的 `/login`，而不是已部署的主应用，外壳也因此可以端到端验证。插件不会在登录路径上安装服务，所以重定向不会成环。

该路由分两步。第一步接收必填的 Sub-tenant Code 并调用 `GET /v1/organization_logo?organisation_code=<code>`。响应携带 `organisation_code`、`organisation_name`，以及在组织没有标志时为空字符串的 `logo_url`，因此第二步用名称作标题，并只在 `logo_url` 非空时显示标志。第二步接收电子邮件、密码和 Google reCAPTCHA 完成状态，再以精确的 `{ login_name, password, org_code }` 调用 `POST /v1/auth/login/password`——第一步的租户代码是凭据的一部分，而不只是查询键。返回第一步会清除密码和 CAPTCHA token。提交进行中会禁用表单并阻止重复提交。已发布的密码登录请求没有 CAPTCHA 字段，因此 widget token 是客户端前置条件，直到后端接受它。

成功的密码登录会把 `access_token`、`refresh_token` 以及由 `expires_in` 推导的毫秒级 `token_expires_at` 持久化到同源 `localStorage`，然后导航到应用根路径。此后访问插件既有的启动流程读取会话，并以 `Authorization: Bearer <access_token>` 调用 `GET /v1/access/effective`；刷新、`401` 处理和受保护请求行为都未改动。`packages/client/web/src/password-session.ts` 在写入侧拥有这三个键，因为外壳与访问插件分别打包——这和该插件早已面对的、由主应用写入 token 的安排相同。

两个端点都通过配置的 `apiRoot` 解析，并且都接受带或不带结尾 `/v1` 段的根路径：当根路径已经以 `/v1` 结尾时，以 `/v1/` 开头的请求路径会去掉自身前缀。访问插件的 `resolveApiPath` 做同样的事，因此 `https://staging.gyaaniworkbot.com/api/gyaani` 与 `.../api/gyaani/v1` 指向同一套部署。路径仍必须是根相对的，并保持在配置根路径之下；逃逸出去的路径会抛错而不是发出请求。

`LoginApi` 是两次调用的面向浏览器适配器，可通过 `LoginRouteProps` 注入。`createPasswordLoginApi` 是默认提供方，并验证非空 `organisation_code`、存在时为字符串的 `logo_url`、非空 token 和正整数 `expires_in`；它把空 `logo_url` 视为没有标志，并在缺少 `organisation_name` 时回退到组织代码。它透出失败信封的 API `message`，因此 `Invalid email or password` 会显示在表单中。`mockLoginApi` 仍可注入到确定性 UI 测试中，但不是生产默认值。

`VITE_RECAPTCHA_SITE_KEY` 是可选的部署变量，并以 `captchaSiteKey` 存在于 `WorkbenchConfig` 中。路由每个文档只加载一次 Google reCAPTCHA v2 并显式渲染控件。它等待该 API 自己的 `onload` 回调，而不是 script 元素的 load 事件：`window.grecaptcha` 在 `render` 被装上之前就已存在，因此在 load 事件里渲染会以 `render is not a function` 失败，并让表单无法产生 token。缺少该键时，表单依据主机名回退：回环主机会得到一个带标签的开发绕过复选框，产出字面 token `development-bypass`，其他任何主机都会得到阻断提示而没有登录路径。因此本地开发可以不带键运行，而丢失了键的已部署构建谁也登录不了——绕过由主机推导，而不是由谁都能设置的开关决定。

成功的注入 mock 登录仅在测试中导航；它不写入浏览器会话标记。

## Alternatives considered

**保留指向 `mainAppUrl` 的未认证重定向**被否决。Workbench 一旦拥有真实的密码登录，把未认证访客送往主应用就等于把入口交还给另一个产品，并让本地构建离开已部署环境后无法使用。`mainAppUrl` 仍是经过校验的部署配置，但已经没有代码路径读取它。

**把 CAPTCHA token 发送给密码登录端点**被否决，因为已发布的请求体没有对应字段。凭空发明一个等于让客户端断言 API 未记录的契约；在端点接受它之前，该 token 仍是客户端关卡。

**为 UI-first 阶段搭临时 HTTP 端点**被否决。浏览器内适配器把 mock 留在拥有该表单的包里，不需要宿主路由、代理条目或 API 根路径改动，并在端点就绪时只留下一个接缝需要替换。

**要求已部署的 API 根路径必须包含 `/v1`** 被否决。访问插件的既有配置在各环境中两种写法都有，不匹配会产生 `/v1/v1/...` 请求，以纯粹的 `404` 失败，没有任何信息指出原因。在两个包里规范化一个路径段，代价小于它避免的配置错误。

**保留登录路径 fixture**被否决。就绪 fixture 会将 `/login` 变成授权绕过，并掩盖真实密码登录是否建立了可用 token 快照。

**在每个构建中都强制要求该键**在它让本地工作无法进行后被否决：reCAPTCHA 站点密钥按域名注册，因此 staging 的密钥会拒绝回环来源，而回环也无法申请到密钥。用“缺少密钥加回环主机名”推导绕过，既让已部署路径保持唯一——已部署主机没有可启用的绕过——又让开发能够走到登录调用。

**在 `/login` 上启动浏览器访问服务**被否决。它的启动流程找不到 token，会判定会话未认证并重定向——现在的目标正是 `/login` 本身。该路由需要的是一个供注入的服务对象，而不是会话生命周期，因此登录分支提供只拒绝的服务，并在 `start()` 之前返回。

## Testing

`packages/client/web/tests/login-api.client.spec.ts` 覆盖组织 logo 请求、精确的密码登录请求体、token 响应和 `401` 消息。`packages/client/web/tests/password-session.client.spec.ts` 覆盖持久化的 token 快照。`packages/client/web/tests/login-route.client.spec.tsx` 覆盖必填字段、Google reCAPTCHA 回调和密码可见性。`packages/client/access/tests/index.client.spec.ts` 证明登录路由安装的是只拒绝的服务，它拒绝每条策略与每个受保护请求，并且不发出 `fetch`；`service.client.spec.ts` 覆盖共享根路径规范化，并把每一次未认证重定向都钉在登录路由而不是 `mainAppUrl` 上。`packages/client/web/tests/app-shell.client.spec.tsx` 证明登录路由渲染的是表单，而不是受访问门禁保护的应用。

## Consequences

Workbench 呈现自己的租户品牌入口，并通过已部署 API 完成登录，不存在 fixture 或 mock-session 授权路径。表单要求 Google reCAPTCHA，但已发布的密码登录端点尚不接收其 token 来进行服务端验证。忘记密码与忘记用户 ID 是没有行为的展示占位。该路由直接读取 `location.pathname`，与外壳既有的路径处理一致，因此它不属于这个外壳并不具备的路由器。`/v1` 规范化在 `login-api.ts` 与访问插件的 `resolveApiPath` 中重复，因为两个包分别打包。

它到达的有效访问就是[有效访问笔记](../architecture/2026-09-01-workbench-effective-access.md)描述的那一套；本次改动增加的是一个入口，不是第二条授权路径。
