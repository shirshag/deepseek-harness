# @gyaani/dsh-session-persistence-postgres

[English](README.md) | 中文

PostgreSQL 持久化会话后端 —— 一个 `SessionPersistence` 提供方（[会话持久化](../../../.agents/notes/implemented/architecture/2026-06-14-session-persistence.md)），满足与 JSONL、SQLite 后端完全相同的契约（仅追加、seq 连续、惰性物化、加载时闭合被中断的 turn），只是表达在一个中心数据库的行上，而不是宿主本机磁盘的字节上。

真正的差别不在方言。另外两个后端把会话存在为它提供服务的那台机器上，因此会话属于某台宿主；本后端把会话存在多台宿主都能抵达的数据库里，因此会话属于这个存储。下文中一切看起来像多疑的设计 —— 每次追加一个事务、每次写入都取行锁、一个跨重启仍然成立的 store 身份 —— 都是这项改变的代价。决策记录：[中心会话存储 Agent Note](../../../.agents/notes/implemented/architecture/2026-09-23-postgres-session-store.md)。

`locate(meta)` 返回 `undefined`：所有会话共用一个数据库，因此不存在诚实的、独立的单会话记录路径。

## 存储模型

每个 `SessionEvent` 1:1 映射为 `events` 表的一行 `(session_id, seq, type, time, data, source_event_seqs, surface_op, ignorable)`，以 `(session_id, seq)` 为主键，并以 `ON DELETE CASCADE` 引用 `sessions`。日志之外的元数据（`SessionHeader`）、每次物化的 incarnation id 以及每条日志单调递增的 revision 存在 `sessions` 行里。单例 `persistence_state` 行携带不可变的 store id 与布局版本，`CHECK (singleton = 1)` 让"只有一行"成为数据库约束而不是约定。`sessions` 行只由第一次 `append` 写入 —— 它的存在就是惰性物化的信号，因此 `list` 报告的正是拥有该行的那些会话。

有四处列的选择与直接照搬 SQLite 布局不同，每一处都因为朴素答案在这里是错的：

- **`data text`，而不是 `jsonb`。** `jsonb` 会重排对象键、丢弃重复键并重新序列化数字；`json` 保留文本但仍会校验并拒绝某些能通过 `JSON.stringify` 的输入。契约是原样保存 payload，因此该列是 `text`，唯一的上限是 PostgreSQL 单值 1 GB。
- **`bigint` 毫秒时间戳，而不是 `timestamptz`。** `createdAt`、`time` 与 `seq` 都是非负安全整数。时间戳往返会重新量化到微秒，并引入一个没有正确答案的时区问题。
- **每个标识列上的 `COLLATE "C"`。** PostgreSQL 的默认排序规则本就区分大小写与尾随空格，所以这不是在修补不安全的默认值：它把比较钉在字节相等上，使得一个以非确定性或不区分大小写排序规则创建的数据库无法悄悄把 id 匹配放宽。等会话带上所有者之后，这项检查就变成承重的。
- **`uuid`，而不是定长字符列。** `gen_random_uuid()` 从 PostgreSQL 13 起内置，因此 store 身份不需要扩展，也不需要 `CREATE EXTENSION` 权限。后端在启动时断言服务端版本，而不是等一个"未知函数"错误。

### `bigint` 以字符串抵达

驱动把 `int8` 解码为 JavaScript **字符串**，这是刻意的：让精度丢失成为一个决定而不是一次意外 —— 而它又把结果行类型标为 `any`，所以编译器什么也抓不到。因此每个 `bigint` 列都经过一个断言转换器，拒绝任何落在非负安全整数范围之外的值。不使用 `pg.types.setTypeParser`：它会改动一个被依赖图中每个驱动消费者共享的进程级全局注册表。

## 行之上的契约语义

- **追加是一个事务。** `appendBatch` 物化 `sessions` 行（若仍为惰性）、对照已存储的 `MAX(seq)` 断言 seq 连续契约、插入每个事件并递增 revision，否则整体回滚。`SELECT … FOR UPDATE` 行锁在**每一次**追加时都取，而不只是物化那次：在默认的 READ COMMITTED 隔离级别下，正是这把锁把本事务的 `MAX(seq)` 读取与并发追加者串行化，而 `(session_id, seq)` 主键是它背后的第二道栅栏。于是两个写者要么阻塞、要么冲突，绝不交错。
- **每批一条语句，不论批有多大。** 事件通过 `unnest` 在七个并行数组上插入，而不是每行每列一个占位符。扩展查询协议把一条语句限制在 65535 个绑定参数，每事件八列会让多行 `VALUES` 插入在 8191 个事件处触顶 —— 一个长的、工具密集的 turn 就能达到，并且会表现为一个不透明的驱动错误。无论批大小都只用八个参数，等于消除了这个上限而不是管理它，也不留下任何需要推敲的分块边界。
- **前缀读取是一个 repeatable read 事务。** 元数据行与事件行一起读出，因此前缀所标注的 revision 不可能描述与随之返回的事件不同的状态。当另一台宿主正在追加时，这是一个真实存在的竞态，而不是理论上的。
- **后缀读取会定位。** `readFrom` 由 `WHERE session_id = $1 AND seq >= $2` 直接经主键服务。在网络之上，另一种做法是为了服务投影缓存的尾部读取而拉取每个会话的全部事件。
- **惰性物化**与**加载时闭合被中断的 turn** 遵循共享的[崩溃恢复契约](../../../.agents/notes/implemented/architecture/2026-06-14-session-persistence.md)，经由同一个 coordinator 和行式后端共享的同一套残尾扫描。
- **Revision** 形如 `postgres:store:<uuid>:incarnation:<uuid>:revision:<n>`。网络数据库没有 inode，因此存储的 `store_id` 本身就是 store 身份 —— 每个数据库唯一且跨重启存活，这正是防止不同存储的 revision 比较相等所需要的。

## 启动：一个事务，一把 advisory lock

PostgreSQL 拥有事务性 DDL，因此整个 schema 建立过程是原子的：探测 schema、缺失时创建、确保三张表与索引、插入单例状态行、读回 store id 与布局版本。遇到本构建并非为之编写的版本会明确拒绝并同时指明两个版本；而由于拒绝会回滚，它不会给下一次启动留下半个 schema。没有迁移，也没有就地升级。

一把事务级 advisory lock 串行化并发启动 —— 它在 `COMMIT`、`ROLLBACK` 与连接丢失时释放，因此不存在锁泄漏，也没有需要记得执行的释放步骤。没有它，并发的 `CREATE TABLE IF NOT EXISTS` 仍可能在系统目录的唯一索引上抛出唯一性冲突。

刻意**不**使用 `CREATE SCHEMA IF NOT EXISTS`。即便 schema 已经存在，它仍会检查*数据库*级的 `CREATE` 权限，于是最常见的部署形态 —— schema 由 DBA 预先创建、角色只被授予其上的 `CREATE, USAGE` —— 会在每次启动时因一条本无事可做的语句而失败于 `42501`。先用 `to_regnamespace` 探测，意味着只有在确实需要创建 schema 时才请求数据库级权限。

每条语句都显式指明其 schema，而不依赖按连接设置的 `search_path`。事务模式下的连接池会为每个事务分发不同的后端连接，因此该设置恰恰会在本后端所面向的托管部署上悄悄失效。schema 名在加载时被校验为裸的小写标识符，这正是插值安全的依据 —— 它无法作为绑定参数。

## 配置（schemastery）

```ts
interface Config {
  url: string                      // postgresql://role:password@host:port/database — required, no default
  schema?: string                  // bare lower-case identifier; default 'dsh', never 'public'
  tls?: 'verify-full' | 'require' | 'disable'   // default 'verify-full'
  maxConnections?: number          // default 8
  connectionTimeoutMs?: number     // default 10_000
  idleTimeoutMs?: number           // default 30_000
  statementTimeoutMs?: number      // default 30_000
  schemaLockTimeoutMs?: number     // default 15_000
  preparedSessionCacheSize?: number  // positive integer; default 5
  writeBatchMaxDelayMs?: number      // positive integer; default 200; maximum 2_147_483_647
}
```

`url` 携带密码，因此它来自环境变量，绝不来自组合文件中的字面量：

```yml
config:
  url: !!js process.env.DSH_SESSION_DB_URL
  schema: dsh
```

**URL 在这里、以 WHATWG 语义、只解析一次，然后把解码后的组件交给驱动。** 这是两种解析器中更安全的一种：WHATWG 在 authority 的*最后*一个 `@` 处结束 userinfo 并对其中内容做编码，因此包含 `@` 或 `:` 的密码能原样往返；而 libpq 形态的连接串解析器在*第一个* `@` 处切分，会悄悄把密码的其余部分变成主机名 —— 这种失败所报的主机是 URL 里从未出现过的。任何 URL 都无法吸收的是 `/`、`?`、`#`（它们结束 authority）以及单独的 `%`（它开启一个转义）：密码中的这四个字符必须百分号编码。格式错误的 URL、缺失的密码、异种协议与错误的转义各自在加载期失败并给出指明规则的消息，而本包中没有任何诊断会打印密码或 URL —— 错误映射只指明角色、主机、端口、数据库与 schema。

**`tls` 是唯一的 TLS 控制项，URL 中的任何 `sslmode` 都被忽略。** 驱动自身的映射把 `sslmode=require` 读作一种*不*验证服务端证书的配置，比这个名字所暗示的更弱。`verify-full`（默认）加密并对照信任库验证服务端，是唯一能挺过主动网络攻击者的模式。`require` 只加密而不认证，因此任何能应答该连接的代理都能读取并改写每条语句；它的存在是为了应对信任库无法验证其证书的服务端。`disable` 以明文发送密码与每条语句，只有在回环 socket 上才说得通。在 `verify-full` 之下，只有具名主机才会发送 SNI 服务器名：RFC 6066 禁止在其中放置 IP 字面量，而 Node 会告警并最终忽略它，因此把地址传进去只会看起来钉住了服务端身份、实则什么也没钉住。对地址的验证仍然有效，经由证书的 IP subject-alternative name。

`maxConnections` 是被预算出来的而非默认放大：在与应用共享的实例上，harness 的连接池与应用争夺同一个 `max_connections`。

## 部署

角色必须能在自己的 schema 中创建对象。从 PostgreSQL 15 起，`public` schema 默认不向任何人授予 `CREATE`，而 `CREATE SCHEMA` 需要数据库级的 `CREATE`，因此 harness 无法为自己引导出这项权限。一次性的 DBA 步骤：

```sql
CREATE SCHEMA IF NOT EXISTS dsh AUTHORIZATION aiwb_app;
-- or, when the schema is pre-created by someone else:
GRANT CREATE, USAGE ON SCHEMA dsh TO aiwb_app;
```

启动时的 `42501` 会被回答为一个具名错误，并原样引用上述 `GRANT`，因为服务端自己的消息只有"permission denied for schema"，没有任何补救办法 —— 而这正是最可能出现的首次运行失败。

对同机服务端优先使用 `127.0.0.1` 而不是 `localhost`：在 Windows 与双栈 Linux 上 `localhost` 会先解析到 `::1`，而默认安装只监听 `127.0.0.1`。症状是 `ECONNREFUSED ::1:5432`，`08006` 的映射会重复这条建议。

## 测试

没有伪造驱动。存储后端的契约*就是*真实服务端对所发送语句的处理 —— 隔离级别、加锁顺序、绑定参数上限、排序规则、64 位解码 —— 而手写替身只能以假设而非观察来回答这些问题。因此行为测试集针对真实服务端运行，并在未设置 `DSH_TEST_POSTGRES_URL` 时自我跳过，正如端到端 lane 在没有 API key 时自我跳过；单文件覆盖率闸门在同一条件下豁免两个依赖服务端的源文件，而在该变量已设置时完整生效。纯模块（URL 与 schema 校验、错误翻译、invariant 伴生件）在每台机器上都被闸门覆盖。

```sh
DSH_TEST_POSTGRES_URL='postgresql://aiwb_app:…@host:5432/aiwb_db' \
  DSH_TEST_POSTGRES_SCHEMA=dsh_test \
  pnpm vitest run packages/session/session-persistence-postgres
```

该测试集拥有自己的 schema 并在各 fixture 之间清空它，因此可以指向共享实例而不触碰真实会话行。它运行其他后端同样被要求满足的两套后端无关契约，外加只有服务端才能回答的机制：越过绑定参数上限的一批事件、恰好只有一方胜出的两次并发追加、大小写不同因而不匹配的 id、原样往返的 payload，以及一次回滚后不留下任何 schema 的启动拒绝。

## 模型体验

### 恢复的会话历史

#### 模型看到什么

行存储不贡献任何实时提示词或 schema。加载会恢复与其他后端相同的 surface 历史并保留先前的 header 供重建；新的循环组合其当前信封。恢复会把"有助手请求但没有持久化调用"补齐为 `TOOL_NOT_STARTED`；"有持久化调用但没有结果"变为 `TOOL_OUTCOME_UNKNOWN`，它告诉模型只重试只读或幂等的工作，并验证可能的副作用或询问用户。行元数据与原始 chunk 不是消息。

#### Token 影响

实时请求 token 为零。恢复会还原被保留的历史并支付当前信封的开销，外加每个被中断调用的引用修复结果。

#### KV Cache 影响

行存储不改变实时请求前缀。被恢复的循环只有在其重建的历史、当前信封与模型路由都匹配时才能复用提供方缓存；崩溃修复结果为追加。

## 已知限制与暂缓事项

- **没有会话租约** —— 两台宿主可能同时持有同一会话的活动实例。事务性追加避免了日志损坏（失败方在主键上出错），但用户可见的结果是一次失败的 turn，而不是一次干净的交接。在租约落地之前只运行单实例；advisory lock 或 `sessions` 上的 `leased_by`/`lease_expires_at` 列是两个候选机制，`LISTEN`/`NOTIFY` 是自然的失效通道。
- **会话尚未携带所有者** —— 存储中的每一行对本后端的每个调用方都可见。所有者列与读路径作用域限定是另一次改动；在那之前，中心存储是一个*共享*存储。
- **一旦存在真实聊天记录，启动期 DDL 就不再站得住脚** —— 它无法被删除重建。版本化迁移是最终答案；今天，本构建并非为之编写的布局版本会被拒绝而不是迁移。
- **harness 并不拥有它的数据库** —— 专用 schema 让边界可见，但那是约定而非隔离：应用团队所拥有的 `pg_dump` 恢复或迁移工具可以在运行中的宿主脚下删除或重建该 schema，而两个连接池争夺同一个 `max_connections`。独立数据库仍是正确的最终状态。
- **没有任何东西删除已存储的会话** —— 行会一直累积直到被外部移除。该 seam 没有删除 API；`ON DELETE CASCADE` 正是为这类带外清理而接好的。
- **`readRaw` 不可用** —— `supportsRawArtifacts` 为 `false`，因此需要原样持久字节的消费方（会话日志导出）在这里没有支撑。从行合成 JSONL 文本并不是后端写下的那些字节。
- **事务中途断连是常态而非异常** —— coordinator 的 write-behind 在后台写入失败时保留缓冲事件，但网络存储让这条路径由罕见变为寻常。
