# OpenChamber 托管 dbhub 网关设计与评估

日期：2026-12-26
状态：已确认（grilling 第一至三轮定稿）
配套需求：[2026-12-26-dbhub-gateway-requirements.md](./2026-12-26-dbhub-gateway-requirements.md)

## 1. 评估

### 1.1 现状

- 每个数据库绑定是一条项目级 OpenCode MCP 条目 `dbhub-<alias>`，TOML 放在 `<project>/.opencode/dbhub/dbhub-<alias>.toml`。
- TOML 和 MCP 条目的 `DSN` 环境变量各存一份明文口令；列表接口还会把 DSN 读回浏览器。
- TOML 只声明了 `execute_sql`。核对 `@bytebase/dbhub@2.2.0` 源码后确认：`buildRegistry` 只在某个 source 没有任何 `[[tools]]` 时补默认工具；只要列出一条，`search_objects` 就不会启用。当前绑定的对象搜索实际缺失。
- 读写绑定的写操作由前端确认，`/api/db/execute` 与 Agent 直接调用 MCP 都不检查会话权限；没有真实授权闸门。
- 没有行数上限、查询超时、结果导出、SSH 隧道、多引擎、对话内配置与常驻访问策略；默认版本 `latest`，每次探测和执行都依赖 `npx`。
- 共享库定义含明文口令的 JSON 与两份 TOML 派生文件；项目启用共享库还需要改 MCP 条目，切主选/改模式会触碰 OpenCode 配置。

### 1.2 候选形态

| 形态 | 固定工具 | 会话上下文与逐写授权 | 凭据收敛与清洗 | 配置/共享生效 | 运行时覆盖 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| A. 保留逐绑定 MCP 条目 | 否，工具随绑定增长 | 只能靠提示词与 OpenCode 静态权限规则 | 仍受 dbhub 原始输出限制 | 修改 MCP 条目，可能触发重启 | 现有覆盖面最大 | 不满足 R4、R19、R26 |
| B. OpenChamber 托管的 stdio MCP 服务 | 是 | MCP `tools/call` 不携带会话 id，拿不到会话绑定与权限确认上下文 | 可在服务端集中处理 | 服务端读取，无需改 OpenCode 配置 | 需要把服务脚本送到各运行端 | 只能满足一部分需求 |
| C. OpenChamber 托管的 OpenCode 插件工具网关 | 是 | 插件拿到 `sessionID`、`agent`、`messageID`、`callID`，可调 `ctx.permission.assert` | 服务端集中处理，插件只跑薄转发 | 服务端读取，下一次调用生效 | 由 OpenChamber 管理的 OpenCode 覆盖 web、桌面、VS Code 与连接服务端的移动端 | **推荐** |
| D. OpenChamber 服务端 HTTP MCP | 是 | 同 B，无会话上下文 | 可集中处理 | 服务端读取 | 需处理鉴权、代理与远程节点 | 收益不如 C，复杂度更高 |
| E. 面向用户安装的 guest extension | 是 | 依赖扩展插件与服务桥接，拿不到现有宿主回调与权限语义 | 需另建存储与桥接 | 受扩展启用与服务状态影响 | 扩展在 VS Code 不支持，且 `opencodePlugin` 与 `service` 受企业策略限制 | 不采用 |

决定采用形态 C。它随 OpenChamber 核心发布，不做成 guest extension，也不需要用户安装扩展或授予扩展能力。它仍然承担“dbhub MCP 网关”的职责：对模型暴露一组稳定工具，内部按需通过 MCP stdio 拉起一次性 dbhub 并调用 `execute_sql` / `search_objects`。如果以后 OpenCode 让 MCP 工具携带可靠的会话上下文，可把插件这一薄层换成受管 MCP server，服务端契约不变。

### 1.3 收益与代价

收益：

- 工具列表恒定，提示词可以稳定描述“当前库 + source 参数”，绑定再多也不膨胀上下文。
- 会话选择、主选、权限模式和确认弹窗都能在正确阶段拿到；写操作可以在 spawn 之前拒绝。
- 秘密只在服务端受保护存储；临时 TOML 用占位符，结果与错误统一清洗；`search_objects`、行数上限、超时、导出可以真正落地。
- 绑定、共享库、主选、模式切换都不再改 OpenCode 配置，不需要重启实例。
- 内层仍是 dbhub 原生只读与隧道能力，插件只负责编排与闸门，不重新实现 SQL 引擎。

代价与风险：

- 需要一次性迁移旧 MCP 条目与含秘密 TOML，迁移失败路径必须保守。
- 依赖 OpenCode 会话指令与权限 API；需要针对受支持版本做实测，API 缺失时降级为工具描述并且不伪装已授权。
- 每次工具调用仍是一条一次性 dbhub 进程，启动延迟与现在“每条绑定一个常驻 MCP 进程”不同；换来了可预测的清理与隔离。
- 外部 OpenCode、node 项目与隔离空间读不到宿主托管插件，v1 保留旧模式并明确提示，不做静默迁移。
- 不采用 guest extension：扩展插件缺少现有的宿主回调语义，`opencodePlugin` 与 `service` 受企业策略限制，VS Code 资源也不渲染扩展；把它做成扩展会让核心数据库能力回退。

## 2. 架构

```
浏览器 / 移动端 UI
   │  /api/db/*（绑定、共享库、探针、SQL 代码块、导出设置）
   ▼
OpenChamber server
   ├─ db/bindings        项目绑定与共享库元数据（无秘密）
   ├─ db/secrets         受保护秘密存储与引用
   ├─ db/classifier      SQL 读/写保守判定
   ├─ db/executor        一次性 TOML + 一次性 dbhub 进程 + 结果解析/清洗/裁剪/导出
   ├─ db/probe           SELECT 1 探活、失败分层、诊断尾部
   ├─ db/policy          会话访问策略文本
   └─ db/gateway         工具分发、审批令牌、会话目录解析
   │
   │  /api/openchamber/dbhub/tool 与 /approval（回环 + bearer token）
   ▲
OpenCode
   ├─ dbhub 网关插件：注册固定 4 个工具，转发到 server；写操作经托管 ask 规则与 ctx.permission.assert
   ├─ 会话指令条目：注入 dbhub 访问策略
   └─ permission 确认 UI：ask / safety / auto 策略由现有运行时处理
```

数据面只有服务端：插件进程拿不到绑定秘密，只拿回环回调地址与一次性进程 token。dbhub 子进程由服务端按调用拉起，读配置占位符、从子进程环境拿秘密、结束后杀进程树并删除临时 TOML。

## 3. 模块与分叉边界

全部新逻辑放在 fork 自有目录，符合 `fork-layering`：

- 服务端 `packages/web/server/lib/db/`
  - `bindings.ts`：v2 项目绑定与共享启用记录，路径校验、原子写、锁、alias 唯一性。
  - `secrets.ts`：秘密引用、受保护存储适配与降级文件、引用计数清理。
  - `migration.ts`：v1 → v2 迁移与旧文件清理。
  - `classifier.ts`：SQL 读写判定。
  - `executor.ts`：TOML 生成、子进程环境白名单、MCP 调用、输出上限、结果清洗、裁剪与导出。
  - `probe.ts`：有效连接 `SELECT 1` 探测、分层归因、预算。
  - `gateway-service.ts`：四个工具的实现、source 解析、审批令牌。
  - `gateway-plugin.ts`：生成托管 OpenCode 插件目录与固定工具定义。
  - `gateway-routes.ts`：`/api/openchamber/dbhub/*` 路由与既有 `/api/db/*` 的新数据源适配。
  - `runtime.ts`：dbhub 可执行文件解析、固定版本、受管安装。
  - `policy.ts`：访问策略文本与会话指令同步。
- 现有 `dbhub-session.ts`、`dbhub-probe.ts`、`db-execute.ts`、`shared-bindings.ts`、`binding-config.ts` 重构到新模块；旧导出保留到迁移兼容期结束后再删除。
- UI 仍在 `packages/ui/src/lib/db-bindings/`、`packages/ui/src/stores/useDbBindingStore.ts`、`useDbHealthStore.ts`、`useDbSharedStore.ts`、`packages/ui/src/components/sections/database/`。数据库页面改读新 API，不再依赖 `useMcpConfigStore` 的 dbhub 条目。
- 上游拥有的文件只留接缝：
  - 托管配置已有的插件目录列表与 `runtime.ts` 的组合处，用 fork adapter 把网关插件目录加入列表；不往上游文件塞业务逻辑。
  - 路由与回调 token 复用 `fork/runtime.ts`、`fork/routes.ts` 的注册接缝；回调路由沿用 `agent-tool` 已验证的“回环 + 进程随机 bearer token + timingSafeEqual”模式。
  - `skipsBodyParsing` 已覆盖 `/api/db/*`，新增 `/api/openchamber/dbhub/*` 使用独立 `express.json` 限制。

## 4. 数据模型

### 4.1 绑定记录

项目绑定文件：`<project>/.opencode/dbhub/bindings/<bindingId>.json`，目录权限 0700、文件 0600，写入走同目录临时文件 + rename。文件名用不可变 id，改名不改文件。示例：

```json
{
  "version": 2,
  "id": "dbh_a1b2c3d4",
  "alias": "orders-prod",
  "engine": "mysql",
  "host": "db.internal",
  "port": "3306",
  "database": "orders",
  "username": "svc_agent",
  "sslMode": "require",
  "readonly": true,
  "dbhubVersion": "2.2.0",
  "maxRows": null,
  "queryTimeout": 60,
  "ssh": null,
  "secrets": { "dsn": "dbhsec_7f3a9c2d1e4b" },
  "createdAt": "2026-12-26T00:00:00.000Z",
  "updatedAt": "2026-12-26T00:00:00.000Z"
}
```

- `readonly` 默认 `true`；`maxRows` 为 `null` 时用全局默认。
- `ssh` 只存非密配置：`{ host, port, user, auth: "key" | "password" | "agent", keyPath?, proxyJump?, hostKeyFingerprint? }`；口令与密钥口令的引用放在 `secrets`。
- `secretRef` 形状固定为 `dbhsec_<12 位小写十六进制>`，随机生成，与项目路径、别名无关；引用名不是秘密但也不返回模型。
- 绑定 `id` 生成后不变；别名在项目内唯一，形如 `^[a-z0-9][a-z0-9-]{0,39}$`。source 句柄就是 `id`，解析时优先按 id 精确匹配，再按当前项目别名精确匹配，冲突或不存在时报错。
- `primary.json` 改为 `{ "bindingId": "dbh_..." }`；读取时若绑定不存在就返回无主选。

项目启用共享库用同一目录的一条记录：

```json
{
  "version": 2,
  "id": "dbh_5e6f7a8b",
  "sharedSlug": "orders",
  "readonly": false,
  "dbhubVersion": "2.2.0",
  "disabled": false,
  "createdAt": "...",
  "updatedAt": "..."
}
```

连接字段、SSH 与秘密引用来自共享定义；解析时即时读取共享定义并校验 `projectIds`。共享定义更新后下一次调用生效，不需要修订号与“重新加载”动作；共享定义删除后该项目记录显示“定义缺失”，调用前失败并提示移除或重新创建。

共享定义保存在 `<data-dir>/dbhub-shared/<slug>.json`，字段与项目绑定相同并多一个可选 `projectIds`；不再持久化 `.readonly.toml` / `.readwrite.toml`。旧 TOML 在迁移成功后删除。

### 4.2 校验与写入

- 所有写入经 zod 校验，字段长度沿用当前上限；端口 1–65535；引擎与 SSL 模式按引擎校验；SQLite 拒绝用户名、口令与 SSL 字段。
- 同一绑定的 create/update/remove 在进程内按路径或 slug 串行；不同绑定可并行；跨进程仍为最后写入者胜，不做 ETag。
- 项目路径校验沿用现有规则：绝对、存在、非符号链接；`.opencode` 与 `.opencode/dbhub` 必须是真实目录；目标必须是普通文件。
- 写入失败恢复上一份内容并清理临时文件；秘密写入成功而元数据失败时留下孤儿秘密引用，由后台清理或下次覆盖复用。

## 5. 秘密存储

- 新模块 `db/secrets.ts` 复用宿主现有受保护存储能力：macOS Keychain、Windows DPAPI、Linux Secret Service；无系统存储时降级到 `<data-dir>/dbhub-secrets.json`，文件 0600、原子写、按引用名索引，并在设置页显示存储类型为降级。
- 键格式 `dbhub:<bindingId 或 sharedSlug>:<field>`，`field` 为 `dsn`、`dsnPassword`、`sshPassword`、`sshPassphrase` 等。绑定元数据只保存随机引用名。
- 保存顺序固定：先 `secrets.set(ref, value)` 成功，再写元数据。失败时元数据保持旧值；删除或覆盖绑定后扫描其余绑定，仅释放不再被任何记录引用的秘密；清理失败只记不含值或路径的警告。
- 读取在执行、探活前实时进行，不缓存明文。引用存在但取值为空、读取失败或拼不回 DSN 时抛 `secret_missing`，返回本地化“口令已丢失，请重新输入”，不 spawn、不退化成空口令。
- 浏览器只拿 `hasPassword` / `hasSshSecret` 布尔值。编辑提交时空白口令字段表示保持原值，新值才更新秘密。

## 6. 网关插件与回调接口

### 6.1 插件

`gateway-plugin.ts` 在 OpenCode 实例目录下生成一个私有插件目录，加入托管插件列表，始终存在，不随绑定数量变化。插件 setup 里注册 4 个工具；工具定义是静态 JSON Schema，参数校验在服务端再走一遍 zod。

插件只做三件事：

1. 读取宿主已提供的回调地址与 token（复用 OpenCode 子进程环境里的回调 URL/token，插件请求 `/api/openchamber/dbhub/tool`）；缺失时工具返回“网关连接不可用”，不影响 OpenCode 启动。
2. 转发 `{ tool, args, sessionID, messageID, callID }` 到服务端；带上 `context.signal`，本轮中止时中止请求。
3. 服务端返回 `approval_required` 时，调用 `ctx.permission.assert({ sessionID: context.sessionID, agent: context.agent, action, resources, source: { type: "tool", messageID: context.messageID, id: context.id } })`，再把允许或拒绝与一次性审批令牌送回 `/api/openchamber/dbhub/approval`；最终用服务端返回的文本作为工具结果。

不把绑定秘密、探测逻辑或 SQL 分类放进插件生成代码。插件代码由服务端生成、无构建步骤，只在服务端升级时更新。

### 6.2 路由

- `POST /api/openchamber/dbhub/tool`：回环来源 + 进程 token 鉴权；body `{ tool, args, sessionID, messageID, callID }`。服务端用 `sessionID` 解析会话目录，加载项目绑定与当前会话生效绑定，按工具分发。
- `POST /api/openchamber/dbhub/approval`：body `{ token, approved, reason }`。审批令牌只存在内存，绑定 `hash(tool, args, sessionID, bindingId, bindingRevision, mode)`，2 分钟过期，单次使用；批准后重新解析绑定、重新判定 SQL，再执行。
- 请求体上限 128KB；响应带 `Cache-Control: no-store`；所有错误返回 `{ ok: false, code, message }`，`message` 已本地化并清洗。
- 每个响应与现有 Agent 工具一样保持单次请求语义；不新增轮询。审批等待发生在插件侧的权限确认，不占用服务端连接。

### 6.3 会话与绑定解析

- 工具调用都必须有 `sessionID`；服务端通过 OpenCode 会话接口解析目录，拿不到时返回“无法定位当前会话项目”，不得回退到进程 cwd 或第一个项目。
- 生效绑定规则：显式 `source` > 会话选择 > 项目主选 > 排序第一的可用绑定。绑定解析结果同时返回绑定修订号，供审批令牌与执行前复核。
- `dbhub_list_sources` 只列当前项目。其他项目的连接不暴露句柄；跨项目复制放到后续阶段并需要用户确认。

### 6.4 工具行为

- **`dbhub_list_sources`**：无必需参数。返回 `{ currentSessionSource, sources: [{ source, alias, engine, endpoint, readonly, ssh, shared, status }] }`。`endpoint` 只有 `host:port/database`；SQLite 只给文件名或短标签，不给绝对路径。`status` 为 `ready`、`missingSecret`、`definitionMissing`、`disabled`、`unsupportedRuntime`；不返回 DSN、账号或路径。
- **`dbhub_search_objects`**：参数 `source?`、`object_type`、`pattern?`、`schema?`、`table?`、`detail_level?`、`limit?`。始终以只读 TOML 执行，不要求写权限确认。调用 dbhub 的 `search_objects`，结果经过行数与体积上限、文本清洗后返回。
- **`dbhub_execute_sql`**：参数 `source?`、`sql`、`maxRows?`、`export?`。流程见第 8 节。返回语句数组，每条含可选 `sql`、`rows`、`count`、`truncated?`、`shown?`；字节上限与 `maxRows` 在各语句上如实体现。
- **`dbhub_configure`**：参数分三类：
  - 连接：`alias?`、`engine`、`host`、`port`、`database`、`user`、`password?`、`dsn?`、`sslMode?`、`readonly?`。
  - 选项：`maxRows?`、`queryTimeout?`、`sshHost?`、`sshPort?`、`sshUser?`、`sshAuthKind?`、`sshKeyPath?`、`sshProxyJump?`、`sshOff?`。
  - 动作：`renameFrom?`、`overwrite?`、`scan?`。
  
  行为：先列已有绑定判断更新还是新增；用户已给的连接事实直接使用，缺项只返回 `missing` 清单；运行时已安装时必须试连成功才保存，失败不保存候选（运行时未安装时允许保存完整事实并提示未验证）；同主机、端口、引擎、账号只改库名时复用已存口令；只读只能打开；SSH 口令类字段被拒绝并引导到设置页；扫描与覆盖走权限确认，扫描候选只在用户确认后保存。模型不能删除绑定，不能跨项目复制；删除只在设置页做，跨项目复制留到阶段三。成功回执返回 source 句柄、试连结果与下一步，不回显任何输入秘密。

## 7. 执行引擎

### 7.1 一次性 TOML

每次调用由 `executor.ts` 生成临时 TOML，放在 `<data-dir>/dbhub/tmp/` 下，目录 0700、文件 0600，文件名随机；启动时清扫崩溃残留，调用结束在 `finally` 删除，Windows 上删除失败按现有 EBUSY 重试并留待下次清扫。内容示例：

```toml
[[sources]]
id = "default"
dsn = "${OPENCHAMBER_DB_DSN}"
# 有隧道时追加 ssh_* 字段，秘密值全部用 ${OPENCHAMBER_DB_SSH_*} 占位
# ssh_* 与 sslmode 等已支持的字段在 source 级给出

[[tools]]
name = "execute_sql"
source = "default"
readonly = true
max_rows = 200

[[tools]]
name = "search_objects"
source = "default"
```

规则：

- 始终同时声明 `execute_sql` 与 `search_objects`；`search_objects` 不允许带 `readonly` 或 `max_rows`。
- `readonly` 由本次执行模式决定：只读绑定与读写绑定上的读语句用 `true`；只有已获批准的写语句用 `false`。
- `max_rows` 取本次 `maxRows`，其次绑定值，其次全局 `defaultMaxRows`；全局默认 200，0 或空则省略。`query_timeout` 默认 60 秒，与 `connection_timeout` 一起写到 source 级，取值来自绑定设置与默认值，不超过上限。
- 秘密值只出现在子进程环境，变量名与 TOML 中引用的集合必须一一对应；缺失时直接失败，不启动进程。子进程环境采用白名单，包含 PATH、HOME、临时目录、locale、代理与 npm registry 等运行必需项，不继承 OpenCode/OpenChamber 的 API key 等无关环境变量。
- 多引擎 DSN 由服务端按字段拼装；阶段二覆盖 MySQL、PostgreSQL、MariaDB、SQL Server、SQLite，SQLite 只写 `dsn = "sqlite:///path"`（路径做 URI 编码）且不写 SSL/账号字段；Oracle 与 ClickHouse 在阶段三接入；各引擎方言在保存时校验不支持字段。

### 7.2 进程与输出

- 复用并扩展现有 `dbhub-session.ts`：`initialize`、`notifications/initialized`、`tools/call`；响应 id 统一按字符串/数字匹配；增量 UTF-8 解码；单行与累计上限；进程树清理（POSIX 进程组、Windows `taskkill /T /F`）与退出等待上限。
- 每次调用独立，允许并发；独占临时文件与子进程，不共享连接。
- MCP 工具响应是文本 JSON：成功 `{ success: true, data: { statements, messages? } }`，失败 `{ success: false, error, code?, details? }` 或文本。解析失败保留清洗后的尾部。结果超过上限终止并返回 `result_too_large`。
- 请求级超时由查询超时加余量得出；另设初始化超时。取消信号来自 HTTP 请求关闭和插件转发的中止，触发后杀进程树并删除临时文件。

### 7.3 行数与导出

- dbhub 自己会按 `max_rows` 裁剪并标记 `truncated`；网关在解析后统一规范化：保留 `count` 原值，补充 `shown = rows.length`；若 dbhub 未标 `truncated` 而网关自身再裁剪则按同样字段补标。
- 导出默认不受 `defaultMaxRows` 限制，除非调用显式给 `maxRows`。CSV 按列首次出现顺序求并集、RFC 4180 转义、CRLF、无 BOM；JSON 载荷为 `{ source, statements:[{ sql, rows, count }], exportedAt }`，不含 DSN、账号或主机。
- 输出目录为 `exportDir` 或 `<data-dir>/dbhub-exports/`；不放进项目目录，不做自动清理；`exportDir` 作为全局数据库设置保存时创建目录并写可写探针，失败零写入。文件名用 source 句柄安全化加时间戳，冲突追加序号，不覆盖。写失败返回内联结果加本地化提示，不让查询失败。

## 8. 只读与写授权

- `classifier.ts` 移植保守状态机：去掉普通注释、识别引号/反引号/`$$` 分隔、按顶层分号拆分、首关键词白名单 `SELECT/SHOW/DESCRIBE/DESC/EXPLAIN/VALUES/TABLE/PRAGMA` 为读，`WITH` 跳过配平括号找到主语句且主语句为 `SELECT` 才为读；MySQL `/*!…*/` 的正文参与判定。空输入与只有注释按读处理。
- 执行流程：
  1. 只读绑定：不询问，直接生成只读 TOML 调用 dbhub。写语句由 dbhub 原生拒绝，返回 `READONLY_VIOLATION` 加本地化指引；网关不提前改写结果。
  2. 读写绑定 + 读语句：无需确认，用只读 TOML 执行，形成分类器误判时的第二道拒绝。
  3. 读写绑定 + 写语句：`/tool` 返回 `approval_required` 与一次性令牌，附展示用动作和资源文本（source 句柄、别名、引擎与 `host:port/database`、语句类型、SQL 前 48 字符，全部经过清洗，不含完整语句）。插件调用 `ctx.permission.assert`，拒绝或异常则回调 `/approval` 的 `approved: false`，服务端返回本地化拒绝并且不 spawn、不写临时文件。
  4. 批准后 `/approval` 重新解析绑定、确认绑定期望修订号、模式仍为读写且 SQL 仍判为写，才用读写 TOML 执行。令牌过期、重复、参数变更或绑定变更都按拒绝处理。
- 权限模式不自定义，但授权规则必须由宿主强制：托管权限规则把 `dbhub_execute_sql` 与 `dbhub_configure` 的 `ask` 规则追加在配置规则之后，利用最后匹配生效的规则，防止用户或 Agent 的通配 `allow` 绕过。OpenChamber 现有权限 hook 在 `safety` 模式下对这两个 action 不交给安全分类器，直接询问；`auto` 模式仍按现有自动放行机制把 `ask` 改成 `allow`。因此 `auto` 自动放行，`ask` / `safety` 弹确认，子代理的确认由 OpenCode 现有会话链路处理。权限接口缺失或 `assert` 抛错按拒绝返回。
- 工具不声明短超时；等待用户确认发生在插件与 OpenCode 权限流程中，不占用服务端请求，也不会被服务端进程超时误判为拒绝。
- `/api/db/execute`（SQL 代码块）复用同一分类与执行引擎：只读绑定直接执行；读写绑定的写语句要求请求体带 `confirmWrite: true`，服务端在分类为写且标记缺失时返回 400，不接受只靠前端隐藏。结果与上下文注入格式保持现有契约。

## 9. 探针与健康

- `probe.ts` 以绑定生效配置生成只读 TOML，调用 `execute_sql` 执行 `SELECT 1`，记录耗时与 dbhub 握手版本；不再只看握手。dbhub 启动阶段本身会主动连接 source，因此连接错误也会在探针中出现。
- 超时预算：普通连接 25s，SSH 连接 45s；前端看门狗设为 30s / 60s，严格大于宿主预算。超时与进程退出都先杀进程树。
- 失败分类：`config`（配置/版本/目标不存在）、`startup`（npx/npm/dbhub 未安装或启动失败）、`connection`（网络/认证/库不存在）、`timeout`；SSH 配置时增加层归因：SSH 层特征（握手、认证、私钥解析、ProxyJump）优先于数据库层特征，无法判定时如实给“无法判定”并附尾部。
- 诊断文本取末尾 600 字符，剥离 `at …` 栈帧及续行、按行边界截断、折叠 URL userinfo、清洗已知秘密。接口只返回处理后的 `error` 与 `kind`，不返回原始 stderr。
- 健康缓存保持 60s TTL 与并发去重；页面打开批量探测沿用并发上限，测试按钮显式 `force`，没有后台轮询。

## 10. 存储、共享库与迁移

### 10.1 共享库

- 共享定义不再保存 TOML；`GET /api/db/shared` 只返回元数据与 `hasPassword`，不返回连接串。共享定义更新后已启用项目的下一次调用立即生效，删除“共享定义有更新 · 重新加载”徽标与重载动作；项目侧只保留启停、只读/读写与移除启用。
- 项目启用是引用记录，不再写 MCP 条目；切换只读/读写只改引用记录的 `readonly`，下一次调用生效。
- `projectIds` 在 `dbhub_list_sources`、source 解析与执行前都检查；不在范围内的共享定义即便已有项目引用也拒绝执行并显示“不在范围内”，不依赖 UI 过滤。
- 删除共享定义直接删除 JSON 与秘密；项目记录保留为 `definitionMissing`，UI 显示缺失并提供移除按钮，不自动级联删除。

### 10.2 迁移

迁移在服务端启动时对满足网关条件的已配置项目自动执行，并在首次访问项目数据库接口前按项目重试；每个项目加锁、幂等。迁移成功后删除旧 MCP 条目与含秘密 TOML，不自动把秘密写回旧 MCP 配置；网关不可用时不修改旧配置并显示原因。降级旧版本后看不到新绑定但 v2 元数据保留，重新升级即可恢复。流程如下：

1. 检测是否具备网关模式条件：OpenChamber 管理 OpenCode 配置且托管插件可送达。不满足就跳过迁移并在绑定页显示原因，旧配置保持原样。
2. 扫描项目 MCP 条目 `dbhub-<alias>` 与 `.opencode/dbhub/dbhub-<alias>.toml`，同时读取共享库旧 JSON/TOML。
3. 解析出连接字段、只读模式、版本、SSH（若有）与秘密；在秘密存储建立引用并写入成功。
4. 写 v2 项目绑定文件与 `primary.json`；共享定义写 v2 JSON；项目启用共享库写引用记录。旧 `primary.json` 的 alias 映射到新 id。
5. 回读验证新记录与秘密可解析；
6. 删除旧 TOML 与项目 MCP 条目（共享定义删除旧两份 TOML）。清理失败逐条报告，不回滚已成功的绑定。
7. 任何一步在秘密写入失败或验证失败时保留旧配置并停止该绑定迁移，只记录不含秘密与路径的警告；下次启动或访问重试。

迁移不保留旧 TOML 的明文口令副本，也不提供自动回写旧 MCP 配置的路径；老版本构建不再识别新存储，降级后看不到绑定但 v2 文件不被破坏，重新升级即可恢复。升级说明需写明。

### 10.3 旧模式并存

- 网关不可用的项目继续走旧 MCP 条目路径。旧 `buildDbhubToml` 同步修补为同时声明 `search_objects`，并至少剥离探针错误里的账号信息，避免修补前旧模式继续缺工具。
- UI 根据运行时能力显示“网关可用”或“旧模式，原因…”，在旧模式下不提供网关专属设置（行数上限、导出、SSH 等）以免看起来生效实际不生效。

## 11. 访问策略与会话指令

- `policy.ts` 生成约 600–2000 字符的紧凑策略，只描述本插件已配置绑定的授权路径、禁止命令行/脚本/其它 MCP 绕道、只读拒绝不得换路、不支持的库让位、重叠目标先问用户；不重复工具参数说明，不含真实连接信息与未替换模板。
- 通过 OpenCode 已有会话指令条目 API（与 session-knowledge 相同的 `experimental.session.instructions.entry.put/remove`）按会话写入固定 key，随绑定与设置变化同步；服务不支持时静默跳过，只保留工具描述这一层。
- 设置项 `announceAccessPolicy` 默认开启；关闭时移除条目；禁用网关或无绑定时策略为空。工具描述只在 `dbhub_execute_sql` 放一句最短禁令，四份描述不重复整段政策。

## 12. UI 改动

- `DatabasePage` 改读新绑定 API 与共享库 API；移除对 `useMcpConfigStore` 中 dbhub 条目的依赖。保留项目/共享切换、项目选择、刷新、卡片、主选、健康与删除确认。
- 卡片：显示 source 句柄复制入口、引擎、`host:port/database`、只读/读写、共享、SSH 标记、健康、MCP/网关卡状态位改为网关可用性与绑定状态；工具条支持搜索、排序与批量测试。
- 编辑弹窗：引擎扩展、连接 URL/属性串粘贴解析、口令只写、`hasPassword` 提示、SSL、只读、版本；高级区行数上限、查询超时、SSH 隧道字段；SQLite 按引擎隐藏字段；“测试连接”走有效连接探测，“测试 SSH 隧道”走独立探测；保存时探测成功才提交。
- 共享库页：定义编辑不含已存口令回显，启用记录在项目页管理；删除确认沿用输入 alias。
- SQL 代码块、会话选择器、composer 提示改为使用 source 句柄与生效绑定解析；现有主选与选择器持久化保留。SQL 代码块结果面板继续只支持复制 JSON、Markdown、CSV，不新增文件导出按钮；落盘导出只属于工具路径。
- 阶段二在现有 `@` 提及弹窗增加“数据库”分组，列出当前项目绑定，选中插入可见 chip，显示别名与只读标记，一条消息可插入多个，提交时序列化为 `@db:<source句柄>` 并注入提示。复用现有 mention 管道的 fork seam，不修改 upstream 文件里的文件/会话提及语义。
- 全局设置新增或复用：`defaultMaxRows` 初始 200、`exportDir` 默认数据目录且不自动清理、`announceAccessPolicy` 默认开启；导出目录保存走写探针，失败零写入。

## 13. 运行时矩阵

| 运行端 | 网关 | 说明 |
| --- | --- | --- |
| Web 服务端 | 可用 | 托管插件写入实例配置；重启/刷新由既有托管配置流程处理 |
| 桌面端 | 可用 | 同 Web；文件路径与进程树沿用现有跨平台处理 |
| VS Code 服务端 | 可用 | 由服务端托管 OpenCode 注入插件；Webview 只调服务端 API |
| hosted mobile / Capacitor | 可用 | 只是服务端客户端，工具在服务端运行；表单不依赖本地进程 |
| 外部 OpenCode | 不可用 | 不写用户全局配置；保留旧 MCP 模式并显示原因 |
| node 项目 | 不可用（v1） | 保持节点本地绑定；绑定页提示不支持网关，不改旧配置 |
| 隔离空间 | 不可用（v1） | 空间内 OpenCode 不读宿主托管配置；保持空间内本地绑定 |

## 14. 运行时、版本与安装

- `runtime.ts` 解析顺序：环境变量显式覆盖、PATH 中可用 `dbhub`、mise/全局安装、数据目录受管安装，最后才是 `npx -y @bytebase/dbhub@<version>` 回退。
- 默认版本常量固定为 2.2.0；`packageSpecFor` 继续校验版本格式但默认值改为 2.2.0。只读与 SSH 要求至少 1.4.0；低于 1.0.0 拒绝；1.0.0–1.3.x 与未实测版本在 UI 警告。校验在保存与执行前都做，不静默降级成会被忽略的写法。
- 受管安装：阶段二提供，入口在数据库设置页顶部状态条以及绑定测试或工具调用缺件的就地提示；数据目录下固定版本安装，阶段二带 `mysql2`、`pg`、`mssql`、`mariadb` 四个驱动，SQLite 使用 Node 内置模块，不装 `oracledb` 与 AWS SDK 等重依赖；阶段三接入 Oracle 与 ClickHouse 时追加 `@clickhouse/client` 与 `oracledb`，仍不装 AWS SDK；复用 npm 包解析与内网 registry，显示安装阶段与失败原因；失败后可显式用配置的镜像重试；不自动更新、不覆盖用户自装版本。安装状态走内存快照，刷新页面不丢、服务重启后重新检测。

## 15. 测试与验证

- 服务端单测：绑定存储原子写与回滚、别名/句柄解析、共享作用域校验、秘密引用写入顺序与缺失路径、迁移各失败分支与幂等、分类器边界语料（注释、引号、`WITH`、MySQL 可执行注释、多语句）、清洗、行数规范化、导出 CSV/JSON、探针分类、DSN 拼装与引擎校验。
- 网关接口测试：四项工具固定注册；`search_objects` 在 TOML 中存在；读写写操作在未批准、拒绝、不可用时不 spawn 且不写临时文件；批准后重新校验绑定与 SQL；令牌过期/重复/参数变更拒绝；只读绑定写由假 dbhub 返回 `READONLY_VIOLATION`；取消中止子进程。
- 真实 dbhub e2e（opt-in，`OPENCHAMBER_DB_E2E=1`）：临时 SQLite 绑定，覆盖 list/search/execute 读、写、只读拒绝、行数上限、导出、探针；另用临时目录验证 v1 → v2 迁移后旧 MCP 条目与 TOML 消失、绑定可用、秘密不出现在项目目录。
- 插件契约测试：生成的插件语法通过 `node --check`，工具名与 schema 固定，缺少回调环境时返回错误而不抛启动异常，权限拒绝时返回服务端拒绝文本。
- UI 测试：口令不回显、空口令保持、共享作用域禁用、SQL 代码块确认、错误与重试、旧模式提示。
- 运行时验证：web、桌面端、VS Code 服务端各走一次真实 OpenCode 托管配置；hosted/Capacitor 只验服务端与界面；node/space/外部 OpenCode 验证提示且不修改旧配置。

## 16. 分阶段落地

1. **阶段一：网关基础**：v2 绑定与秘密存储、自动迁移、托管插件与回调路由、`list_sources` / `execute_sql` / `search_objects`、只读与写授权闸门及托管 ask 规则、行数上限默认 200、查询超时默认 60、探针 `SELECT 1` 与清洗、访问策略、SQL 代码块与设置页适配、共享库改引用并去掉重载流程、旧模式兼容。`dbhub_configure` 在阶段一不注册，固定工具暂为三个。
2. **阶段二：连接能力**：`dbhub_configure` 对话配置与缓存扫描、服务端固定四个工具、多引擎与连接串解析、SSH 隧道与独立测试、工具结果导出与导出目录、输入框 `@` 数据库分组与可见 chip 多源引用、运行时受管安装入口与进度。
3. **阶段三：可选扩展**：Oracle 与 ClickHouse、node 项目与隔离空间接入、跨项目复制、连接导入导出、dbhub 自定义工具与 `explain_sql` / `health_check` 开关。

## 17. 已确认决策与实现前验证

已确认：

- 形态是核心 fork 模块加托管 OpenCode 插件，不做 guest extension。
- 写授权由托管 `ask` 规则强制，`safety` 对 `dbhub_execute_sql` 与 `dbhub_configure` 不走分类器，只有会话 `auto` 自动放行，服务端复核绑定与 SQL。
- 满足条件的 hub 本地项目自动迁移；不自动把秘密写回旧 MCP 配置；网关不可用时保留元数据并提示原因；降级期间旧版本看不到绑定。
- 阶段一只交付前三个工具和网关基础；阶段二交付对话配置、导出、SSH、五个引擎、`@` 多源 chip 与受管安装。
- `defaultMaxRows` 初始 200，`queryTimeout` 默认 60 秒；无系统钥匙串时降级到数据目录 0600 文件并显示降级存储。
- 导出默认落数据目录、不自动清理、`exportDir` 为全局设置；SQL 代码块面板不新增文件导出。
- 模型不能删除绑定或跨项目复制；扫描、覆盖在保存前确认；运行时缺失时允许保存未验证连接。
- 阶段二引擎为 MySQL、PostgreSQL、MariaDB、SQL Server、SQLite；固定安装四个 npm 驱动加 Node 内置 SQLite；Oracle 与 ClickHouse 留到阶段三，接管安装时再追加对应驱动。
- 共享定义修改后立即生效，去掉重新加载流程；`@` 引用使用数据库分组与可见 chip，提交为 `@db:<句柄>`。

实现前仍需实测，不等同于产品决策：

- OpenCode 各支持版本对自定义 `permission.assert` action 与资源文本的弹窗渲染；若显示不合适，确保资源文本仍可读，并评估是否需要专用确认卡片。
- 托管插件列表与回调环境在 agent-tool 未启用、外部 OpenCode 切换、VS Code 服务端等组合下的实际可用性。
- 受管安装各平台驱动安装结果与 Node 内置 SQLite 的目标运行版本下限。
- 现有 mention 弹窗的 fork seam 与数据库 chip 的序列化、发送链路兼容性。
