# 跨项目共享数据库绑定设计

日期：2026-12-01
状态：设计已定稿（全局定义 + 项目显式启用）
范围：让同一个数据库连接在多个项目间只维护一次，项目按需显式启用

## 1. 目标与场景

一个数据库（同一 DSN）经常被多个服务/项目共用。当前每个项目都要在“设置 → 数据库”里重新录入一遍连接信息，既麻烦又容易漂移；密码变更时还要逐个仓库更新。

本设计引入**共享数据库库**：

- 用户在全局“共享数据库”页面定义一次连接（host、端口、库、账号、密码、SSL）；
- 每个项目在数据库页显式“启用”需要的共享库；
- 项目侧只保存一条指向共享配置的 MCP 指针，不复制 DSN；
- 每个项目可独立选择只读/读写；
- 共享连接改一处，所有已启用项目在下一次重启后生效；SQL 代码块执行立即生效。

### 成功标准

- 新建一个项目时，接入一个已共享的数据库只需一次“启用”，无需重新输入连接信息。
- 共享库修改连接信息后，不需要逐个项目重新录入。
- 未启用的项目不会获得该数据库的 MCP 工具，也看不到凭据。
- 现有项目级绑定、会话默认库、SQL 代码块执行行为不回归。

## 2. 非目标（v1 不做）

- 团队共享、加密导出/导入、跨机器同步；
- 共享定义的权限分级；
- 常驻远程 dbhub 网关；
- 共享定义原地改名与跨项目级联清理；
- 项目级覆盖连接字段（host/账号等）；只允许覆盖只读模式与运行版本。

## 3. 现状与约束

- 绑定目前 = 项目 `.opencode/opencode.json` 里的一条 MCP 条目 + 项目内 `.opencode/dbhub/dbhub-<alias>.toml`。
- `primary.json` 与 `primaryByDirectory` 是项目级状态。
- SQL 执行 `/api/db/execute` 目前按“项目目录 + alias”硬算 TOML 路径，因此共享条目无法直接执行。
- UI 通过 `useMcpConfigStore` 的 per-directory 列表发现 dbhub 条目；`scope` 只有 `user | project`。
- 服务端**没有**项目注册表；只有 UI 的 `useProjectsStore` 知道本机项目。
- 应用数据目录约定：`OPENCHAMBER_DATA_DIR`，未设置时 `~/.config/openchamber`。

## 4. 总体方案

采用“共享定义 + 项目薄指针”：

```
共享定义（用户级，唯一真相源）
  <data-dir>/dbhub-shared/<slug>.json          # 连接字段
  <data-dir>/dbhub-shared/<slug>.readonly.toml
  <data-dir>/dbhub-shared/<slug>.readwrite.toml

项目启用（项目级，普通 MCP 条目）
  name: dbhub-<slug>
  command: npx -y @bytebase/dbhub[@version] --config <共享 TOML> --transport stdio
  env: OPENCHAMBER_DB_SHARED=<slug>
       OPENCHAMBER_DB_READONLY=1|0
       OPENCHAMBER_DB_REVISION=<共享定义 updatedAt>
       npm_config_registry=…（内网镜像时）
```

- 项目条目不含 DSN，凭据只存在共享目录。
- 只读/读写各一份 TOML，共用同一 DSN；切换模式只改项目条目指向哪份。
- SQL 执行由服务端从项目条目解析 `--config`，因此共享与本地绑定走同一路径。

## 5. 数据模型与存储

### 5.1 目录

`sharedDirectoryOf()`：

- `OPENCHAMBER_DATA_DIR` 有值时取 `path.resolve(OPENCHAMBER_DATA_DIR)/dbhub-shared`；
- 否则取 `path.join(os.homedir(), '.config', 'openchamber', 'dbhub-shared')`。

作用域为当前操作系统用户。若部署方把 `OPENCHAMBER_DATA_DIR` 指到共享盘，可见范围随之扩大，需在文档中说明。

### 5.2 元数据

`<slug>.json`，权限 `0600`：

```json
{
  "version": 1,
  "alias": "orders",
  "engine": "mysql",
  "host": "db-internal.local",
  "port": "3306",
  "database": "orders",
  "username": "svc_agent",
  "password": "…",
  "sslMode": "require",
  "createdAt": "2026-12-01T00:00:00.000Z",
  "updatedAt": "2026-12-01T00:00:00.000Z"
}
```

- `alias` 同时是文件名 slug 与项目 MCP 条目名后缀，全局唯一。
- slug 规则沿用现有 alias 白名单：`^[a-z0-9][a-z0-9-]*$`，最长 40。
- 不含 `dbhubVersion`、只读模式、primary：版本属于项目启用参数，后两者属于项目状态。
- JSON 是唯一真相源；两份 TOML 是同一次写入的派生文件。TOML 由 UI 使用现有 `buildDbhubToml(spec)` 生成，服务端只校验与持久化，避免把构造逻辑复制到 server。

### 5.3 写入约束

- 原子写：每份文件写入同目录、带随机后缀的临时文件（`0600`）后 `rename` 覆盖；先落两份 TOML，最后落 JSON。JSON 是读取入口，最后提交可避免读到“元数据已更新、TOML 还是旧的”的半成品。写入失败时按写入前快照回滚已经替换的文件并清理临时文件，避免留下半更新的派生文件。
- 权限：`mode: 0o600`。
- 并发：同一 slug 的 create/update/remove 在进程内按 slug 串行化，不同 slug 可并行；跨进程仍为最后写入者胜，不做 ETag/乐观锁（单用户本机工具，冲突概率极低）。
- 路径校验：共享目录必须是绝对路径且目录名为 `dbhub-shared`，实际目录不能是普通文件或符号链接；slug 白名单 `^[a-z0-9][a-z0-9-]{0,39}$`，拒绝 `..`、绝对路径与目录外路径；目标文件不能是符号链接。测试与生产实现共用同一校验。
- TOML 上限 8 KB；DSN 非空；engine 仅 `mysql | postgresql`。字段长度上限由持久化 schema 执行（host/database/username ≤ 255、password ≤ 1024、alias ≤ 40、`projectIds` ≤ 200 个且单个 ≤ 512 字符），避免写入后读回失败。
- TOML 结构校验解析表头与键值（忽略注释，支持紧凑写法），拒绝缺失/错误 `readonly` 模式或空 source/DSN；写入时与磁盘上的共享 TOML 使用同一校验函数。

### 5.4 可见范围（projectIds，2026-12-04 补充）

- `projectIds?: string[]`：缺省或空数组 = 所有项目；存在时只有列出的项目能看到并在项目页启用。服务端限制 1–200 个、单个最长 512 字符，并去重；空数组在持久化时归一化为缺省（JSON 中不写该字段）。
- 判定发生在 UI（`isSharedDefinitionInProjectScope`）。`GET /api/db/shared` 仍返回全部定义，供共享库管理；这不是权限边界。
- 收窄范围不会禁用已启用的指针；已启用的项目继续工作，项目页用「不在范围内」提示。
- 项目 id 由路径生成（`path_<base64>`），项目移动/改名后旧 id 会失效；编辑对话框会提示并允许移除。
- 新建时默认指定当前项目；「存为共享」同样只对当前项目可见。可选择「在所选项目启用」批量写入只读指针。
- 只对 hub 本地项目生效：node 项目和隔离空间项目的目录不在 hub 本地，既不会出现在可见项目列表里，也不能创建共享指针（UI 禁用启用/分发，服务端拒绝非本地目录头）；它们不能伪造 projectIds。

### 5.5 运行端限制（2026-12-16 补充）

- 共享库只存在于 hub 本地的数据目录（`OPENCHAMBER_DATA_DIR/dbhub-shared`）；node 项目运行在远端节点，隔离空间有独立的目录与运行态，hub 本地绝对 TOML 路径对它们不可达。
- 项目页对 node/space 项目禁用“启用共享库”“存为共享”和分发；服务端 `/api/db/binding`、`/api/db/primary` 等经 `resolveOptionalProjectDirectory` 解析目录，节点路径（`/nodes/<id>/...`）与隔离空间路径（`/spaces/...`）会被拒绝。
- 会话选择器与 SQL 执行不会为 node/space 项目解析共享指针；需要数据库的 node/space 项目使用各自运行端内的本地绑定。

## 6. 服务端接口

新增 `packages/web/server/lib/db/shared-bindings.ts`：

- `sharedDirectoryOf()`
- `listSharedBindings(): Promise<SharedBinding[]>`
- `readSharedBinding(slug): Promise<SharedBinding | null>`
- `createSharedBinding(input): Promise<Result>`
- `updateSharedBinding(slug, input): Promise<Result>`
- `removeSharedBinding(slug): Promise<Result>`
- `sharedConfigPathOf(slug, mode): string | null`

`SharedBinding`（API 返回）：

```ts
{
  alias, engine, host, port, database, username, password, sslMode,
  version: 1, createdAt, updatedAt,
  readonlyConfigPath, readwriteConfigPath
}
```

新增路由 `packages/web/server/lib/db/db-shared-routes.ts`，与 `registerDbTestRoutes` 同处注册：

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/api/db/shared` | 列出全部共享定义（含两份 TOML 绝对路径） |
| POST | `/api/db/shared` | 新建；slug 已存在返回 409 |
| PUT | `/api/db/shared/:slug` | 更新；不存在返回 404；不允许改 slug |
| DELETE | `/api/db/shared/:slug` | 硬删除 JSON + 两份 TOML |
| POST | `/api/db/probe` | 按项目 + alias 解析出 MCP 条目实际的 `--config`，起一次性 dbhub 握手探活 |

- 不需要 `x-opencode-directory` 头：这些是用户级资源。
- 连接测试复用现有 `POST /api/db/test`，只提交**只读**那份 TOML。
- 错误统一 `{ ok: false, error }`；成功 `{ ok: true, ... }`。
- 读写都走 zod 校验；服务端不解析连接字段，但对提交/磁盘上的 TOML 做结构校验（见 §5.3），要求只读/读写模式匹配。
- 请求必须是 `application/json`，畸形 JSON 返回统一 JSON 错误，按路由设置体积上限；所有响应带 `Cache-Control: no-store`（共享定义含明文凭据）。

### 6.1 SQL 执行解析

修改 `packages/web/server/lib/db/db-execute.ts`：

1. `getMcpConfig('dbhub-' + alias, directory)` 找到项目实际生效条目；
2. 校验 command 里包含 `@bytebase/dbhub`；
3. 从 command 中取 `--config` 后面的绝对路径；
4. 校验路径为绝对路径、文件存在、是普通文件；
5. 找不到条目、条目不是 dbhub、没有 `--config` 或路径不可用时，回退到现有 `bindingConfigPathOf(directory, alias)`；
6. 仍不存在则返回 `kind: 'request', error: 'That database binding does not exist'`。

这样共享指针与本地绑定统一解析。只读仍由 TOML 的 `[[tools]] readonly` 强制执行，SQL 执行不额外判断。

## 7. 项目启用/停用

### 7.1 启用

在项目 `.opencode/opencode.json` 写入 project-scope 条目：

```
name: dbhub-<slug>
type: local
command: ["npx","-y","@bytebase/dbhub[@<version>]","--config","<readonly|readwrite TOML>","--transport","stdio"]
environment:
  OPENCHAMBER_DB_SHARED=<slug>
  OPENCHAMBER_DB_READONLY=1|0
  OPENCHAMBER_DB_REVISION=<共享定义 updatedAt>
  npm_config_registry=<可选，沿用现有内网镜像>
timeout: { startup: 20000, execution: 30000 }
```

- 启用弹窗选择只读/读写（默认只读），并可展开高级项选择 dbhub 版本（默认 `latest`）。
- 不写 DSN，不复制凭据。
- 复用现有 `createMcp`、`updateMcp`、`deleteMcp`，继承实例重启、MCP 状态、权限与逐会话选择。
- 同名冲突：项目已存在 `dbhub-<slug>` 时——
  - 若该条目已是指向同一 slug 的共享指针，视为重复启用：只把 `disabled` 置回 `false`，不改 command；
  - 若是本地绑定或指向其它 slug 的指针，拒绝启用，提示先改名或移除。共享 alias 全局唯一，因此不会出现两个共享定义同名。

### 7.2 动作语义

| 动作 | 行为 |
|---|---|
| 启用 | 无条目则创建指针；有条目但 `disabled` 则置回 `disabled: false` |
| 停用 | 条目置 `disabled: true`，保留模式与版本 |
| 移除 | 删除项目条目；若是 primary 则清空 primary |
| 切换模式 | 用 `updateMcp` 替换 command 的 `--config` 与 `OPENCHAMBER_DB_READONLY` |
| 重新加载 | 用 `updateMcp` 把 `OPENCHAMBER_DB_REVISION` 更新为当前共享定义 `updatedAt`，强制项目实例感知变化并重启 |

- 停用不会清除 primary；重新启用后仍是默认库。
- 启用不会自动把共享库设为项目 primary，沿用现有规则（单绑定天然生效，多绑定沿用 `primary.json`）。
- `listDbBindings` 继续过滤 `disabled` 条目，因此停用的库不会出现在会话选择器与提示中。

### 7.3 “共享定义有更新”标记

- 项目卡片比较条目的 `OPENCHAMBER_DB_REVISION` 与共享定义的 `updatedAt`；
- 不一致显示“共享定义有更新 · 重新加载”；
- 点击执行“重新加载”，成功后标记消失。

### 7.4 删除共享定义

- 硬删除，弹窗要求输入 alias 才能确认；
- 文案明确警告：已启用项目会失效；
- 服务端不级联（没有项目注册表）；
- 已启用项目进入失效状态（见 §9），不自动清理。

## 8. 客户端模型

### 8.1 共享 store

新增 `packages/ui/src/stores/useDbSharedStore.ts`：

- 状态：`definitionsBySlug: Record<string, SharedDbDefinition>`、`problems`、`loaded`、`loading`、`error`；
- 动作：`ensureLoaded()`（共享进行中的加载 Promise，并发调用只发一次请求）、`reload()`、`createShared()`、`updateShared()`、`removeShared()`、`resetForRuntimeSwitch()`；
- 应用启动时与 MCP 配置同批加载一次；共享页与项目页挂载时 `ensureLoaded()`；
- 加载失败时：项目页显示“共享库不可用，重试”；会话选择器与 SQL 执行暂时忽略共享条目，而不是给出错误的 host/库；失败不把 `loaded` 标记为成功，后续可重新加载。请求带代数保护，避免旧响应覆盖新结果；
- 运行时端点切换调用 `resetForRuntimeSwitch()` 清空数据与加载状态，避免沿用上一运行端的数据。

### 8.2 绑定解析

扩展 `packages/ui/src/lib/db-bindings/dsn.ts`：

- `readDbBindingSpec(server, sharedBySlug?)` 保持返回 `DbBindingSpec | null`：
  - 若 `environment.OPENCHAMBER_DB_SHARED` 存在：
    - 找到定义 → 用定义拼 spec（连接字段），`readonly` 取项目 env，返回 `shared: true`；
    - 定义不存在 → 返回 `null`，不伪造连接字段；
  - 否则按现有逻辑读取 DSN env。
- 新增 `sharedSlugOf(server)`：读取 `OPENCHAMBER_DB_SHARED` 标记，供失效卡片与“有更新”判断使用；`readDbBindingSpec` 返回 `null` 但标记存在时，项目页据此渲染“共享定义已删除/不可用”，选择器与 SQL 执行则忽略。
- `listDbBindings(servers, sharedBySlug?)`：过滤失效共享条目，返回带 `shared` 标记的 choice。
- 调用点全部传入共享表并确保已加载：
  - `DatabasePage`
  - `SessionDbBindingPicker`
  - `useComposerSubmission`（发送前注入提示）
  - `useSqlExecution`（代码块执行）

### 8.3 会话提示重新宣告

当前 `announcedBySession` 只记条目名。改为记签名：

```
<entryName>|<readonly>|<sharedUpdatedAt ?? ''>
```

- 共享定义内容变化或模式切换后，下一次发送重新注入“本会话数据库：…”提示；
- 本地绑定切换只读也会重新宣告；
- `dbBindingPromptFor` 返回 `{ key, text }`，调用方用 `key` 调 `markAnnounced`。

## 9. 失效处理矩阵

| 情况 | 项目页表现 | 可用动作 |
|---|---|---|
| 共享定义存在，指针路径失效（数据目录搬移等） | 失效卡片“共享配置路径失效” | 修复指针（按当前定义与模式重写 command）、停用、移除 |
| 共享定义已删除 | 失效卡片“共享定义已删除” | 停用/移除、前往共享库用该 alias 重建 |
| 定义存在但 TOML 缺失/损坏 | 卡片正常；共享页该定义显示“配置损坏” | 共享页重新保存即可重建两份 TOML |
| 定义 JSON 本身损坏 | 列表跳过该文件并记录错误；同名项目指针按“定义已删除”处理 | 手工修复或删除后重建 |
| 共享库整体加载失败 | 顶部提示“共享库不可用” | 重试 |

所有清理动作都由用户触发，不自动删除项目条目。

### 9.1 探活与错误呈现（2026-12-04 补充）

MCP 的 `connected` 只说明 dbhub 进程与握手成功；dbhub 在启动时连接数据库，因此它也能反映启动那一刻的库是否可达，但运行期掉线不会改变 MCP 状态。数据库页因此同时展示两类信号：

- **MCP 状态**：进程是否起来；失败时卡片用 `status.error` 作为悬停提示，并显示归约后的原因。
- **数据库健康**：一次性探活的结果，来源为 `probe | execute | test`。

探活规则：

- 只在需要时探：打开数据库页、点刷新、卡片「测试连接」。不做固定间隔轮询。
- 每次探活 = `npx @bytebase/dbhub` + 一次真实数据库连接，因此结果缓存 60 秒；并发请求共享同一次探测；单次最多 3 个并发。
- `/api/db/probe` 由服务端解析项目条目里的 `--config`，测的就是查询会加载的那份配置；共享库页用 `/api/db/test` 直接提交只读 TOML（未启用的定义没有项目条目）。
- 失败按 `kind` 区分：`config`（条目/TOML 不存在）、`startup`（npx 或 dbhub 没起来）、`connection`（库拒绝连接/认证失败）、`timeout`。卡片显示「数据库不可用 · <kind> · <原因>」。
- 被动信号：SQL 代码块执行遇到 5xx 或网络失败时，把最近一次失败记到该绑定（`source: execute`），卡片显示「上次查询失败」；普通 SQL 错误与只读拒绝不算库故障。成功执行会清除失败标记。
- 共享库卡片提供「测试连接」，失败同样落到该定义的健康标记。
- 绑定/共享定义保存、切换模式、重新加载、删除后清除对应的健康缓存，避免展示旧结果。

## 10. 界面

### 10.1 新全局页：共享数据库

- slug `shared-databases`，settings `opencode` 分组、`Databases` 之后；无项目选择器。
- 卡片：alias、引擎、`host:port/db`、“全局共享”徽标、相对时间 `updatedAt`；不展示 TOML 绝对路径。
- 操作：编辑、删除（输入 alias 确认）、测试连接（只读 TOML）。
- 新增/编辑弹窗复用抽取出的连接字段组件；无只读开关、无 primary 开关；编辑时 alias 只读。
- 搜索框；按 alias 排序。

### 10.2 项目数据库页

- 主网格：本地绑定 + 已启用的共享指针（标“共享”）；用户级普通条目按真实 scope 标“用户级”，行为同本地绑定，v1 不提供“纳入共享库”。
- 共享卡片菜单：切换只读/读写、重新加载、停用、移除、在共享库中编辑（普通导航）。
- 网格下方“共享库”区块：仅列出本项目还没有指针的共享定义；点“启用”打开模式/版本弹窗；无内容时隐藏。
- 本地绑定菜单新增“保存为共享”：
  - 用当前连接创建共享定义（默认同名 alias）；
  - 同名共享定义已存在且 DSN 完全一致 → 直接改为引用它；
  - 同名但 DSN 不同 → 拒绝，要求改名（共享定义不支持改名）；
  - 成功后把项目条目改写为共享指针，并删除项目内旧 TOML。
- 连接表单字段抽取为可复用组件 `DbConnectionFields`，共享页与项目页共用；页面只保留各自开关与动作。

### 10.3 MCP 页

- 共享指针仍作为普通项目 MCP 条目可编辑；
- 卡片增加“共享数据库指针”标记，避免用户误以为是本地绑定；
- 用户破坏标记或路径时，数据库页按 §9 显示失效卡片。

### 10.4 i18n

- 新增文案进 `db-bindings.i18n.ts`，补全全部 17 个 locale（`en`、`de`、`fr`、`nl`、`zh-CN`、`zh-TW`、`uk`、`es`、`pt-BR`、`ko`、`pl`、`ja`、`tr`、`ar`、`he`、`it`、`gl`），不允许以英文默认值掩盖缺失键；
- 统一用词：启用 / 停用 / 移除 / 重新加载 / 共享库。

## 11. 生效时机

- 共享定义保存后：两份 TOML 立即更新；
- SQL 代码块执行每次新起 dbhub 进程，立即使用新配置；
- AI 的 MCP 工具进程常驻，需项目实例重启后才切换；共享页保存后提示“运行中的项目需重启后生效”；
- 项目卡片通过 §7.3 的“有更新”标记暴露欠账，用户点“重新加载”处理；
- 不在保存共享定义时自动重启多个项目，避免打断会话。

## 12. 安全

- 密码明文存于共享目录 JSON 与 TOML，权限 `0600`，与现有 MCP environment 存储一致；不再随项目仓库走，暴露面收敛。
- 作用域为当前 OS 用户；能访问本机 server 的客户端可读取共享定义，与现有项目 MCP 配置同一权限模型。
- 默认只读；读写模式需项目启用时显式选择。
- 服务端只允许写 `dbhub-shared` 目录内的合法 slug 文件，不提供通用文件写接口。

## 13. 兼容与迁移

- 现有项目级绑定、`primary.json`、会话选择、SQL 执行保持不变。
- 现有 `POST/DELETE /api/db/binding` 继续服务本地绑定。
- 手工建在 user scope 的 dbhub 条目保持可见，标“用户级”，按本地绑定处理；若 command 带 `--config` 绝对路径，SQL 执行现在也能正确解析。
- 迁移入口：项目页本地绑定的“保存为共享”。

## 14. 测试

### 14.1 server

- `shared-bindings` 单测：目录解析、创建/读取/更新/删除、slug 校验、重名 409、原子写、TOML 大小限制、路径越界拒绝。
- 路由测试：GET/POST/PUT/DELETE、404/409、无需 directory 头。
- `db-execute` 单测：从共享指针条目解析 `--config`、本地条目、非 dbhub 条目拒绝、无条目回退、文件不存在。
- 现有真实 dbhub e2e 增加一个共享指针条目用例；不新增网络依赖。

### 14.2 UI

- `dsn`：共享标记识别、定义缺失返回失效、`listDbBindings` 合并、提示签名变化。
- `useDbSharedStore`：加载、CRUD、失败状态。
- 项目页：启用/停用/移除/切模式/重新加载/修复指针/失效卡片/保存为共享。
- 共享页：CRUD、删除确认、测试连接调用。
- MCP 页：共享指针标记。
- i18n 完整性。

测试按仓库既有隔离运行方式执行，并以既有失败基线为准，只允许新增失败为零。

## 15. 决策记录

1. 全局定义 + 项目显式启用；项目只写薄指针，不复制 DSN。
2. 作用域当前 OS 用户；目录取 `OPENCHAMBER_DATA_DIR`，默认 `~/.config/openchamber`。
3. 共享定义只含连接字段；版本、只读模式、primary 属于项目。
4. 每个定义一份 JSON + 只读/读写两份 TOML；JSON 为真相源；客户端生成 TOML，服务端校验并原子写；last-write-wins。
5. 接口为 GET/POST/PUT/DELETE `/api/db/shared`；测试连接复用 `/api/db/test` 且只测只读。
6. 删除为硬删除，输入 alias 确认，不级联。
7. 项目指针含 `OPENCHAMBER_DB_SHARED` / `OPENCHAMBER_DB_READONLY` / `OPENCHAMBER_DB_REVISION`；版本按项目在启用弹窗选择。
8. 启用/停用（disabled）/移除（删除）/切换模式/重新加载。
9. 失效矩阵按 §9，所有清理由用户触发。
10. 启用不自动设 primary；移除 primary 时清空；停用保留 primary。
11. 同名项目条目存在时拒绝启用；共享定义不支持改名。
12. “保存为共享”同名同 DSN 直接引用，不同 DSN 拒绝。
13. 新全局页 `shared-databases`；项目页增加共享库区块；用户级条目按真实 scope 标注。
14. 抽取 `DbConnectionFields`；“在共享库中编辑”只做普通导航。
15. 共享改动对 SQL 立即生效，对 MCP 工具需重启；项目卡片显示“有更新”并可重新加载。
16. 会话提示签名改为条目 + 模式 + 共享 updatedAt。
17. MCP 页仍可编辑共享指针，但加标记。
18. 测试以单元/路由/组件为主，不新增网络依赖。
19. 不做团队共享、权限分级、远程网关、改名与级联清理。
