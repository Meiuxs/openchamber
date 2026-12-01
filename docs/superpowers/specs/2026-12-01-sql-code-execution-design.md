# SQL 代码块执行（内置数据库）设计

日期：2026-12-01
状态：已确认（grilling 复核 Q1–Q21 定稿）

## 目标

在渲染出的 SQL 代码块右上角提供"执行"按钮：直接连接当前项目已配置的 dbhub 数据库绑定执行，结果在代码块下方展示，并以合成上下文注入当前会话的下一条消息，让 AI 也能看到。

## 已确认决策

1. **范围**：所有完整 SQL fence（用户消息与已完成助手回复），仅默认 surface、可编辑列；导出渲染、peek、diff/suggestion、未完成 fence、只读列不显示。SQL 语言识别 `sql|mysql|postgres|postgresql`。
2. **数据库**：沿用会话生效绑定（会话选择 > 项目主绑定 > 第一个绑定），不做选择器；无可用绑定时不显示按钮；面板显示实际绑定与模式（复用 `settings.db.grid.readonly/readwrite`）。
3. **读写**：只读/读写由绑定 TOML 的 `readonly` 决定，dbhub 强制；只读绑定直接执行，读写绑定每次执行前弹确认框（显示绑定、模式、SQL 全文可滚动），不做"本会话记住"。
4. **失败**：SQL/数据库错误正常展示，并把 SQL + 错误一并注入 AI 上下文。
5. **AI 上下文**：按发送会话存放（不跨会话泄漏），下次发言时自动携带；界面语言本地化；6KB 截断并标注；不自动触发 AI 回复。
6. **结果 UI**：会话级内存 store（sessionId + messageId + SQL 哈希），滚动回来仍在、刷新清空；按语句纵向堆叠，每条显示序号、单行 SQL 摘要、行数、截断标记与表格；messages 以文本展示；失败显示错误条。
7. **复制格式**：单条语句可选 JSON / Markdown / CSV；多条语句整包复制只提供 JSON 与 Markdown，CSV 在每条语句区块内单独提供。每条语句区块也各自提供三格式复制。
8. **AI 上下文格式**：紧凑文本（非 JSON）；成功与失败模板分开；模板走 i18n。
9. **上限**：执行超时 30s；SQL ≤ 64KB；stdout ≤ 2MB；界面展示 ≤ 200 行；AI 上下文 ≤ 6000 字符。
10. **安全边界**：`/api/db/execute` 复用现有 `/api/db/*` 信任级别（全局 API 鉴权、默认仅本机）；仅校验别名 slug、绝对目录、TOML 存在、SQL/版本格式；不新增项目白名单。
11. **dbhub 版本**：由 UI 传入绑定里配置的版本，服务端做与连接测试相同的格式校验。
12. **错误呈现**：`READONLY_VIOLATION` 映射为本地化提示并附原文；其他错误显示原文（超过上限截断）。
13. **BTW 侧聊**：处于 peek surface，按第 1 条不提供执行按钮。
14. **端到端验证**：真实 `@bytebase/dbhub` + 临时 SQLite 文件（`sqlite:///…`），经 HTTP 路由执行 SELECT/INSERT/只读拒绝；不连接用户业务库。该测试为 opt-in（`OPENCHAMBER_DB_E2E=1`）。
15. **不做**：新增数据库驱动依赖、SQL 方言解析、自动 AI 回复、结果落盘、设置页改动。

## 服务端契约

`POST /api/db/execute`
- Header：`x-opencode-directory`（绝对项目目录）。
- Body：`{ alias: string; sql: string; dbhubVersion: string }`。
- 校验失败：`400 { ok: false, error }`。
- dbhub 报错（request 成功、SQL 失败）：`200 { ok: false, error, code? }`。
- 进程/连接失败：`502 { ok: false, error }`。
- 成功：`200 { ok: true, statements: Array<{ sql?: string; rows: unknown[]; count: number; truncated?: boolean }>, messages?: string[] }`。

dbhub 返回：MCP `execute_sql` 的 `content[0].text` 是 JSON 信封
- 成功：`{ success: true, data: { statements: [...], source_id, messages? } }`
- 失败：`{ success: false, error, code, details? }` + `isError: true`（非 JSON-RPC error）。

实现要点：
- 复用 `packages/web/server/lib/db/dbhub-probe.ts` 的一次性进程机制，抽取 `dbhub-session.ts`（spawn / JSON-RPC / 超时 / 输出上限 / 进程树清理），探测与执行共用。
- 执行时直接用绑定的 TOML（`bindingConfigPathOf`），不再写临时文件；`initialize → notifications/initialized → tools/list（选出 execute_sql*）→ tools/call`。
- 产品代码不新增注释（仓库 `openchamber(no-comments)` 规则）。

## UI 契约

- 纯函数 `lib/db-bindings/sql-execute.ts`：语言识别、响应防御式解析、JSON/Markdown/CSV 序列化、上下文模板格式化与截断、结果键（sessionId + messageId + SQL FNV-1a 哈希）。
- `stores/useSqlExecutionStore.ts`：`byKey` 内存状态（running/done/error），不持久化。
- `sync/input-store.ts` 新增 `sessionSyntheticParts`（按 sessionId）与 append/consume/restore；`useComposerSubmission` 组装 synthetic 时与会话一起消费，失败时回写。不改现有 `pendingSyntheticParts` 语义。
- `markdown/SqlExecute.tsx`：`useSqlExecution` 解析绑定、执行、确认框、复制菜单、结果面板；`MarkdownCode.tsx` 在动作区接入按钮、在 body 后接入面板。
- 用户消息的 SQL 块：`SimpleMarkdownRenderer` 恒为 `settled`，`settledReply` 为空；把 `messageId` 从 `MessageBody → UserMessageBody → UserTextPart → SimpleMarkdownRenderer` 透传，`sessionId` 回退到列会话。助手流式期间 `settled=false`，按钮不出现。
- 状态键：`${sessionId}:${messageId}:${sqlHash}`。

## 测试

- 服务端单测：请求校验、信封解析、缺 TOML 不 spawn、路由 400/响应形状。
- UI 单测：语言判定、解析、三种序列化、上下文截断、会话上下文 store。
- 组件测试：按钮可见性矩阵；只读直接执行、读写先确认；成功/失败渲染；结果写入会话级上下文且不跨会话；导出/peek/只读/流式隐藏。
- E2E（opt-in）：express 路由 + 真实 dbhub + 临时 SQLite，验证 SELECT、写入后查询、只读拒绝、缺绑定 400。

## 非目标

- 不提供取消按钮（一次性进程，超时清理）。
- 不做多结果集的 CSV 整包复制。
- 不持久化执行结果，不修改设置页数据库表单。
