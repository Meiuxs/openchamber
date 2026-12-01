# SQL 代码块执行（内置数据库）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** SQL 代码块右上角可执行当前项目 dbhub 绑定的 SQL，结果在代码块下方展示、可复制为 JSON/Markdown/CSV，并作为会话级合成上下文进入下一条消息供 AI 读取。

**Architecture:** UI 代码块动作 → `POST /api/db/execute` → 服务端用项目 `.opencode/dbhub/<alias>.toml` 启动一次性 `@bytebase/dbhub`（复用连接探测的进程/JSON-RPC 机制）→ 调用 MCP `execute_sql` → 解析 `content[0].text` 的 JSON 信封返回。只读/读写由 TOML 的 `readonly` 强制；结果存会话级内存 store，并以独立于现有 synthetic 槽的"按会话上下文"注入下一条消息。

**Tech Stack:** TypeScript / React / Zustand / Express / Bun test / `@bytebase/dbhub`（npx，无新依赖）。

**Spec:** `docs/superpowers/specs/2026-12-01-sql-code-execution-design.md`

## Global Constraints

- 不新增依赖；不修改 `../opencode`；`changelog/` 只读。
- 产品代码不新增注释（oxlint `openchamber(no-comments)`）；设计理由写进各目录 `DOCUMENTATION.md`。
- 任何超过 800 行的文件不得继续变大；新文件保持单一职责。
- 15 个语言字典都必须有真实翻译，禁止英文占位（`messages.test.ts` 校验齐全性）。
- `bun run check:changed -- --base HEAD` 必须通过；仅允许仓库既有基线失败（未触碰的 `packages/web/server` lint、knip 未使用导出），不得新增 finding。
- 保留无关工作区改动；不得 `git stash`。
- 不记录任何密钥/凭据；SQL 与结果只进入当前用户会话。
- 现有 Explain / ReplyCommand / 数据库绑定行为保持不变。

## Review Focus

1. 助手回复仍在流式输出时，SQL 块不得出现执行按钮（`presentation.settled === false`）。
2. 用户消息里的 SQL 块可执行（无 `settledReply`），结果键与会话正确；助手消息不因透传 `messageId` 而误开 Explain。
3. 只读绑定执行写语句必须显示 `READONLY_VIOLATION` 的本地化提示；读写绑定在确认前不得发起请求。
4. 在会话 A 执行的结果不得出现在会话 B 的下一条消息（会话级上下文隔离）。
5. 超大结果/超时/进程失败必须给出可读错误且不悬挂：2MB stdout、30s 超时、200 行展示上限。

---

### Task 1: 抽取可复用的 dbhub 一次性会话

**Files:**
- Create: `packages/web/server/lib/db/dbhub-session.ts`
- Modify: `packages/web/server/lib/db/dbhub-probe.ts`
- Test: `packages/web/server/lib/db/dbhub-session.test.ts`

**Interfaces:**
- Produces:
  - `export type DbhubJsonRpcResponse = { jsonrpc?: string; id?: number | string; result?: Record<string, unknown>; error?: { message?: string } }`
  - `export type DbhubRpc = { request(method: string, params: Record<string, unknown>): Promise<DbhubJsonRpcResponse>; notify(method: string): void }`
  - `export const packageSpecFor = (requestedVersion: string): { ok: true; spec: string } | { ok: false; error: string }`
  - `export const runDbhubSession = <T>(input: { configPath: string; packageSpec: string; timeoutMs: number; maxStdoutBytes: number }, run: (rpc: DbhubRpc) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }>`
- `probeDbhubConnection(body: DbProbeFields): Promise<DbProbeResult>` 签名不变。

- [ ] **Step 1: 写失败测试** `dbhub-session.test.ts`

```ts
import { expect, test } from 'bun:test';
import { packageSpecFor } from './dbhub-session.js';

test('latest and pinned versions map to an npx package spec', () => {
  expect(packageSpecFor('')).toEqual({ ok: true, spec: '@bytebase/dbhub' });
  expect(packageSpecFor('latest')).toEqual({ ok: true, spec: '@bytebase/dbhub' });
  expect(packageSpecFor('2.1.0')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0' });
  expect(packageSpecFor('2.1.0-beta.1')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0-beta.1' });
});

test('an unexpected version is rejected', () => {
  const result = packageSpecFor('2.1; rm -rf /');
  expect(result.ok).toBe(false);
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/web && bun test server/lib/db/dbhub-session.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现会话抽取**

把 `dbhub-probe.ts` 里的 spawn/JSON-RPC/超时/上限/killTree 搬到 `dbhub-session.ts`，`runDbhubSession` 负责进程生命周期并调用 `run(rpc)`；`probeDbhubConnection` 改为：临时 TOML（逻辑保留）+ `runDbhubSession`（initialize → notifications/initialized → tools/list）。`PROBE_TIMEOUT_MS`、`MAX_STDOUT_BYTES` 留在 probe，通过参数传入。错误文案保持原文案（"Connection test timed out"、"Could not start npx: …"、"dbhub exited before answering"）。

- [ ] **Step 4: 运行测试与类型检查**

Run: `cd packages/web && bun test server/lib/db/dbhub-session.test.ts && bunx tsc -p tsconfig.json --noEmit`
Expected: PASS；无类型错误。

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/db/dbhub-session.ts packages/web/server/lib/db/dbhub-session.test.ts packages/web/server/lib/db/dbhub-probe.ts
git commit -m "refactor(server): share the one-shot dbhub session"
```

---

### Task 2: 服务端请求校验与 dbhub 信封解析

**Files:**
- Create: `packages/web/server/lib/db/db-execute.ts`
- Test: `packages/web/server/lib/db/db-execute.test.ts`

**Interfaces:**
- Produces:
  - `export const MAX_EXECUTE_SQL_BYTES = 64 * 1024`
  - `export const EXECUTE_TIMEOUT_MS = 30_000`
  - `export const EXECUTE_MAX_STDOUT_BYTES = 2 * 1024 * 1024`
  - `export type DbExecuteStatement = { sql?: string; rows: unknown[]; count: number; truncated?: boolean }`
  - `export type DbExecuteResult = { ok: true; statements: DbExecuteStatement[]; messages?: string[] } | { ok: false; kind: 'request' | 'tool' | 'transport'; error: string; code?: string }`
  - `export const parseDbExecuteRequest = (body: unknown): { ok: true; value: { alias: string; sql: string; dbhubVersion: string } } | { ok: false; error: string }`
  - `export const parseDbhubToolEnvelope = (text: string, isError: boolean): DbExecuteResult`
  - `export const executeDbSql = (input: { directory: string; alias: string; sql: string; dbhubVersion: string }): Promise<DbExecuteResult>`

- [ ] **Step 1: 写失败测试**

```ts
import { expect, test } from 'bun:test';
import { MAX_EXECUTE_SQL_BYTES, parseDbExecuteRequest, parseDbhubToolEnvelope } from './db-execute.js';

test('a request needs an alias, SQL and a valid version', () => {
  expect(parseDbExecuteRequest({ alias: 'orders', sql: 'SELECT 1', dbhubVersion: 'latest' }))
    .toEqual({ ok: true, value: { alias: 'orders', sql: 'SELECT 1', dbhubVersion: 'latest' } });
  expect(parseDbExecuteRequest({ alias: '../x', sql: 'SELECT 1' }).ok).toBe(false);
  expect(parseDbExecuteRequest({ alias: 'orders', sql: '   ' }).ok).toBe(false);
  expect(parseDbExecuteRequest({ alias: 'orders', sql: 'x'.repeat(MAX_EXECUTE_SQL_BYTES + 1) }).ok).toBe(false);
  expect(parseDbExecuteRequest({ alias: 'orders', sql: 'SELECT 1', dbhubVersion: '1;bad' }).ok).toBe(false);
});

test('a success envelope yields statements', () => {
  const text = JSON.stringify({
    success: true,
    data: { statements: [{ sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 }], source_id: 'default' },
  });
  expect(parseDbhubToolEnvelope(text, false)).toEqual({
    ok: true,
    statements: [{ sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 }],
    messages: undefined,
  });
});

test('an error envelope keeps the dbhub code', () => {
  const text = JSON.stringify({ success: false, error: 'Read-only mode is enabled.', code: 'READONLY_VIOLATION' });
  expect(parseDbhubToolEnvelope(text, true)).toEqual({
    ok: false, kind: 'tool', error: 'Read-only mode is enabled.', code: 'READONLY_VIOLATION',
  });
});

test('unparseable output becomes a tool error with its text', () => {
  expect(parseDbhubToolEnvelope('not json', false)).toEqual({ ok: false, kind: 'tool', error: 'not json' });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/web && bun test server/lib/db/db-execute.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现校验与解析**

- `parseDbExecuteRequest`：`alias` 必须匹配 `^[a-z0-9][a-z0-9-]*$`（小写化后）；`sql.trim()` 非空且 UTF-8 字节 ≤ 64KB；`dbhubVersion` 用 Task 1 的 `packageSpecFor` 校验（空串视为 latest）。
- `parseDbhubToolEnvelope(text, isError)`：失败/`isError`/`success === false` → `{ ok:false, kind:'tool', error: envelope.error ?? text, code }`；成功 → 映射 `data.statements`（rows 非数组则 `[]`，count 非数字则取 rows.length，truncated 仅 true 时保留），messages 只保留字符串；JSON 解析失败 → 原文本（截断 500 字符）。
- `executeDbSql`：`bindingConfigPathOf` 校验目录/别名 → `stat()` 不存在返回 `{ ok:false, kind:'request', error:'That database binding does not exist' }` → `packageSpecFor` → `runDbhubSession`（EXECUTE_TIMEOUT_MS / EXECUTE_MAX_STDOUT_BYTES）→ initialize、notifications/initialized、tools/list、tools/call。`tools/list` 中选择名字等于 `execute_sql` 或以 `execute_sql_` 开头的工具；没有则 `{ ok:false, kind:'transport', error:'The binding does not expose execute_sql' }`。`tools/call` 取 `result.content[0].text`（非字符串则 JSON.stringify），`result.isError === true` 传入解析；会话层错误返回 `kind:'transport'`。

- [ ] **Step 4: 运行测试**

Run: `cd packages/web && bun test server/lib/db/db-execute.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/db/db-execute.ts packages/web/server/lib/db/db-execute.test.ts
git commit -m "feat(server): validate and parse dbhub execute_sql results"
```

---

### Task 3: 执行路由

**Files:**
- Modify: `packages/web/server/lib/db/db-test-routes.ts`
- Test: `packages/web/server/lib/db/db-test-routes.execute.test.ts`

**Interfaces:**
- Consumes: `executeDbSql`、`parseDbExecuteRequest`（Task 2）。
- Produces: `POST /api/db/execute`（`express.json({ limit: '128kb' })`）。

- [ ] **Step 1: 写失败测试**

```ts
import { afterAll, expect, test } from 'bun:test';
import express from 'express';
import type { Application } from '../shared/http-contracts.js';
import { registerDbTestRoutes } from './db-test-routes.js';

const app = express();
registerDbTestRoutes(app as Application);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
afterAll(() => { server.close(); });

test('a request without SQL is rejected', async () => {
  const response = await fetch(`${base}/api/db/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-opencode-directory': process.cwd() },
    body: JSON.stringify({ alias: 'orders' }),
  });
  expect(response.status).toBe(400);
  expect((await response.json() as { ok?: boolean }).ok).toBe(false);
});

test('an unknown binding is rejected before any process starts', async () => {
  const response = await fetch(`${base}/api/db/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-opencode-directory': process.cwd() },
    body: JSON.stringify({ alias: 'missing', sql: 'SELECT 1' }),
  });
  expect(response.status).toBe(400);
  expect((await response.json() as { error?: string }).error).toContain('does not exist');
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/web && bun test server/lib/db/db-test-routes.execute.test.ts`
Expected: FAIL（404）

- [ ] **Step 3: 实现路由**

`directoryOf(req)` 复用；`parseDbExecuteRequest(req.body)` 失败 → 400 `{ ok:false, error }`；`executeDbSql` 结果按 `kind` 映射：`request` → 400，`tool` → 200 `{ ok:false, error, code }`，`transport` → 502；成功 → 200 `{ ok:true, statements, messages }`。异常 → 500。

- [ ] **Step 4: 运行测试**

Run: `cd packages/web && bun test server/lib/db/db-test-routes.execute.test.ts server/lib/db/db-execute.test.ts server/lib/db/dbhub-session.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/db/db-test-routes.ts packages/web/server/lib/db/db-test-routes.execute.test.ts
git commit -m "feat(server): add the SQL execute route"
```

---

### Task 4: UI 纯函数（识别、解析、三种复制格式、AI 上下文）

**Files:**
- Create: `packages/ui/src/lib/db-bindings/sql-execute.ts`
- Test: `packages/ui/src/lib/db-bindings/sql-execute.test.ts`

**Interfaces:**
- Produces:
  - `export const SQL_DISPLAY_ROW_LIMIT = 200`
  - `export const SQL_CONTEXT_MAX_CHARS = 6000`
  - `export const isSqlLanguage = (language: string): boolean`
  - `export type SqlStatementResult = { sql?: string; rows: Record<string, unknown>[]; count: number; truncated?: boolean }`
  - `export type SqlExecutionResult = { ok: true; statements: SqlStatementResult[]; messages: string[] } | { ok: false; error: string; code?: string }`
  - `export const parseSqlExecuteResponse = (payload: unknown): SqlExecutionResult`
  - `export const sqlResultToJson = (result: Extract<SqlExecutionResult, { ok: true }>, statement?: SqlStatementResult): string`
  - `export const sqlResultToCsv = (statement: SqlStatementResult): string`
  - `export const sqlResultToMarkdown = (result: Extract<SqlExecutionResult, { ok: true }>, statement?: SqlStatementResult): string`
  - `export const formatSqlContext = (input: { template: string; binding: string; mode: string; sql: string; result: string }): string`
  - `export const truncateSqlContext = (text: string, max?: number): string`
  - `export const sqlResultKey = (sessionId: string, messageId: string, sql: string): string`

- [ ] **Step 1: 写失败测试**（断言要点）
  - `isSqlLanguage` 接受 `sql/MySQL/Postgres/PostgreSQL`，拒绝 `bash/diff`。
  - `parseSqlExecuteResponse`：成功/失败/畸形输入（非对象、statements 非数组）。
  - `sqlResultToCsv`：逗号/引号/换行转义、null/undefined 为空、对象值 JSON.stringify、列头取行键并集。
  - `sqlResultToMarkdown`：`|` 与换行转义、每条语句标题、单条语句不带标题。
  - `sqlResultToJson`：整包为 `{statements,messages}`；指定 `statement` 时只输出该条。
  - `formatSqlContext` 替换 `{binding}{mode}{sql}{result}`；`truncateSqlContext` ≤ 6000 且带截断标记。
  - `sqlResultKey` 对相同输入稳定、不同 SQL/message 不同。

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/ui && bun test src/lib/db-bindings/sql-execute.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现纯函数**

CSV 使用 RFC4180 风格：字段含 `",\n\r` 时加引号并双写引号；行键并集按首次出现顺序；Markdown 表格单元格把 `|` 转 `\|`、换行转 `<br>`；JSON 用 2 空格缩进；`sqlResultKey` 用 FNV-1a 32 位哈希（十六进制）。上下文模板替换后调用 `truncateSqlContext`。

- [ ] **Step 4: 运行测试**

Run: `cd packages/ui && bun test src/lib/db-bindings/sql-execute.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/lib/db-bindings/sql-execute.ts packages/ui/src/lib/db-bindings/sql-execute.test.ts
git commit -m "feat(ui): add SQL execution parsing and copy formats"
```

---

### Task 5: 结果 store 与会话级 synthetic 上下文

**Files:**
- Create: `packages/ui/src/stores/useSqlExecutionStore.ts`
- Test: `packages/ui/src/stores/useSqlExecutionStore.test.ts`
- Modify: `packages/ui/src/sync/input-store.ts`
- Test: `packages/ui/src/sync/input-store.test.ts`

**Interfaces:**
- Produces（store）:
  - `export type SqlExecutionState = { status: 'running'; startedAt: number } | { status: 'done'; result: SqlExecutionResult }`
  - `export const useSqlExecutionStore`（zustand，无持久化）：
    - `byKey: Record<string, SqlExecutionState>`
    - `setRun(key: string): void`
    - `setResult(key: string, result: SqlExecutionResult): void`
    - `clear(key: string): void`
- Produces（input-store）:
  - `sessionSyntheticParts: Record<string, SyntheticContextPart[]>`
  - `appendSessionSyntheticPart(sessionId: string, part: SyntheticContextPart): void`
  - `consumeSessionSyntheticParts(sessionId: string): SyntheticContextPart[] | null`
  - `restoreSessionSyntheticParts(sessionId: string, parts: readonly SyntheticContextPart[]): void`

- [ ] **Step 1: 写失败测试**
  - store：`setRun` → running；`setResult` → done；`clear` 删除；不同 key 互不影响。
  - input-store：append 两个会话互不串；consume 只取对应会话并清空；restore 放回；`pendingSyntheticParts` 旧行为不变（沿用现有 `pinned composer addressing` 用例）。

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/ui && bun test src/stores/useSqlExecutionStore.test.ts src/sync/input-store.test.ts`
Expected: FAIL（新 API 不存在）

- [ ] **Step 3: 实现**

input-store 新字段与三个 action（append 用不可变复制；consume 读取后清空；restore 前插保留顺序）。不改 `setPendingSyntheticParts/get/consume` 的既有语义。

- [ ] **Step 4: 运行测试**

Run: `cd packages/ui && bun test src/stores/useSqlExecutionStore.test.ts src/sync/input-store.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/stores/useSqlExecutionStore.ts packages/ui/src/stores/useSqlExecutionStore.test.ts packages/ui/src/sync/input-store.ts packages/ui/src/sync/input-store.test.ts
git commit -m "feat(ui): keep SQL results and per-session context"
```

---

### Task 6: composer 消费与失败回写

**Files:**
- Modify: `packages/ui/src/components/chat/composer/input/useComposerSubmission.ts`
- Modify: `packages/ui/src/components/chat/composer/input/handleComposerSendFailure.ts`
- Test: `packages/ui/src/components/chat/composer/input/handleComposerSendFailure.test.ts`

**Interfaces:**
- Consumes: `consumeSessionSyntheticParts` / `restoreSessionSyntheticParts`（Task 5）。
- Produces: `SendFailureContext` 增加 `restoreSessionParts?: () => void`。

- [ ] **Step 1: 写失败测试**

在 `handleComposerSendFailure.test.ts` 增加：失败时调用 `restoreSessionParts` 一次；`keepComposerDraft` 时不调用。

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/ui && bun test src/components/chat/composer/input/handleComposerSendFailure.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**
  - `useComposerSubmission`：在现有 `syntheticParts` 消费处（约 `:451`）增加 `const sessionParts = isBtwActive || options?.keepComposerDraft || !currentSessionId ? [] : consumeSessionSyntheticParts(currentSessionId) ?? []`，并入 `syntheticParts` 与 `syntheticTexts`；`restoreConsumedInput` 与发送失败路径调用 `restoreSessionSyntheticParts(currentSessionId, sessionParts)`（保持顺序）。
  - `handleComposerSendFailure`：新可选回调 `restoreSessionParts`，在恢复草稿处一并调用（`keepComposerDraft` 时跳过）。
  - 不改 `keepComposerDraft` 的其它隔离行为。

- [ ] **Step 4: 运行测试 + 类型检查**

Run: `cd packages/ui && bun test src/components/chat/composer/input/handleComposerSendFailure.test.ts && bun run type-check`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/chat/composer/input/useComposerSubmission.ts packages/ui/src/components/chat/composer/input/handleComposerSendFailure.ts packages/ui/src/components/chat/composer/input/handleComposerSendFailure.test.ts
git commit -m "feat(ui): send per-session SQL context with the next message"
```

---

### Task 7: i18n（20 个键 × 15 语言）

**Files:**
- Create: `packages/ui/src/lib/i18n/messages/sql-execute.i18n.ts`
- Modify: `packages/ui/src/lib/i18n/messages/{ar,de,en,es,fr,he,ja,ko,nl,pl,pt-BR,tr,uk,zh-CN,zh-TW}.ts`

**Interfaces:**
- Produces: `export const sqlExecuteI18n = { en: {...}, 'zh-CN': {...}, ... }`（全部 15 个键集合一致）。

- [ ] **Step 1: 写翻译模块**

键：`markdownRenderer.code.actions.executeSqlTitle`、`markdownRenderer.code.sql.{confirmTitle,confirmHint,confirmAction,running,done,failed,statementHeading,rowsLabel,truncatedLabel,empty,readonlyBlocked,contextAdded,copyTitle,copyJson,copyMarkdown,copyCsv,copied,contextTemplate,contextErrorTemplate}`。每条给真实翻译（中文/繁体/日/韩/德/法/西/葡/荷/波/土/乌/阿/希/英）。

- [ ] **Step 2: 接入 15 个 locale**

每个 locale 文件：`import { sqlExecuteI18n } from './sql-execute.i18n';`，在现有 `...dbBindingsI18n.<locale>,` 后加 `...sqlExecuteI18n.<locale>,`。

- [ ] **Step 3: 运行字典测试**

Run: `cd packages/ui && bun test src/lib/i18n/messages.test.ts`
Expected: PASS（键集合齐全、无空值）

- [ ] **Step 4: 提交**

```bash
git add packages/ui/src/lib/i18n/messages/sql-execute.i18n.ts packages/ui/src/lib/i18n/messages/*.ts
git commit -m "feat(i18n): add SQL execution strings"
```

---

### Task 8: SqlExecute 组件、MarkdownCode 接入与用户消息标识透传

**Files:**
- Create: `packages/ui/src/components/chat/markdown/SqlExecute.tsx`
- Modify: `packages/ui/src/components/chat/markdown/MarkdownCode.tsx`
- Modify: `packages/ui/src/components/chat/message/MessageBody.tsx`
- Modify: `packages/ui/src/components/chat/message/body/UserMessageBody.tsx`
- Modify: `packages/ui/src/components/chat/message/parts/UserTextPart.tsx`
- Test: `packages/ui/src/components/chat/markdown/MarkdownCode.sqlExecute.test.tsx`

**Interfaces:**
- Produces: `export type SqlExecuteControls = { available: boolean; button: React.ReactNode; panel: React.ReactNode }`
- Produces: `export const useSqlExecution = (input: { sql: string; language: string; sessionId: string | null; messageId: string | null }): SqlExecuteControls`
- `UserTextPart` 新增可选 prop `messageId?: string` 并透传给 `SimpleMarkdownRenderer`；`UserMessageBody` 与 `MessageBody` 逐层透传。

- [ ] **Step 1: 写失败测试**（happy-dom，参考 `MarkdownCode.explain.test.tsx`）
  - 助手 settled SQL 块 + 有绑定 → `[data-sql-execute]` 存在；`ts` 块/无绑定/peek/`purpose="copy"`/只读上下文/`settled={false}` → 不存在。
  - 用户消息形态（`settled`、无 `uiBlocks`、有 `messageId`）→ 按钮存在。
  - 只读绑定点击 → 无确认框、fetch 一次、面板显示结果、`consumeSessionSyntheticParts(sessionId)` 返回含 SQL 与结果的部分。
  - 读写绑定点击 → `[data-sql-confirm]` 出现；取消不发请求；确认后发请求。
  - 失败响应 → 面板错误 + 上下文含错误模板。
  - 请求体断言 `alias`、`sql`、`dbhubVersion` 与 `x-opencode-directory` 头。
  - Mock：`mock.module('@/stores/useMcpConfigStore')` 返回固定 dbhub 服务器；`useDbBindingStore.setState({ primaryByDirectory: { '/repo': 'dbhub-orders' } })`；`globalThis.fetch` 返回固定 JSON。

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/ui && bun test src/components/chat/markdown/MarkdownCode.sqlExecute.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 `SqlExecute.tsx`**
  - 解析绑定：`listDbBindings(selectMcpServersForDirectory(...))` + `resolveEffectiveBinding`（primary 用 `useDbBindingStore.primaryByDirectory[directory]`，selected 用 `selectionBySession[sessionId]`）。
  - 执行：`runtimeFetch('/api/db/execute', { method:'POST', headers:{'Content-Type':'application/json','x-opencode-directory':directory}, body: JSON.stringify({ alias: bindingSlugOf(entryName), sql, dbhubVersion: spec.dbhubVersion }) })`；用 Task 4 解析。
  - 状态键 `sqlResultKey(sessionId, messageId, sql)`；`useSqlExecutionStore` 记录 running/done。
  - 成功/失败都 `appendSessionSyntheticPart(sessionId, { text: truncateSqlContext(...), synthetic: true })`；面板显示 `contextAdded` 提示。
  - 按钮图标 `play`，`data-sql-execute`，`aria-label`；`data-export-ignore`。
  - 面板：状态行（绑定别名 + `settings.db.grid.readonly/readwrite`）、语句区块（`data-sql-statement`）、表格上限 200 行、截断标记、messages、错误条（`READONLY_VIOLATION` 映射 `readonlyBlocked`）、复制菜单（`DropdownMenu`，JSON/Markdown/CSV；多条语句时整包只 JSON/Markdown）。
  - 确认框：`Dialog`，`data-sql-confirm`，显示绑定/模式/可滚动 SQL，确认按钮警示色。
  - 复制走 `copyTextToClipboard`。

- [ ] **Step 4: 接入 `MarkdownCode`**
  - `const sqlExecute = useSqlExecution({ sql: copySource, language, sessionId: settledReply?.sessionId ?? columnSession.sessionId, messageId: settledReply?.messageId ?? presentation.messageId ?? null })`。
  - `available` 需同时满足 `presentation.settled`、`surface === 'default'`、`!promptReadOnly`、`!proposal`、`!incomplete`、`isSqlLanguage(language)`、SQL 非空。
  - 动作区渲染 `sqlExecute.button`；`MarkdownCodeBody` 之后渲染 `sqlExecute.panel`。

- [ ] **Step 5: 透传 `messageId`**
  - `MessageBody.tsx`：`messageId={props.messageId}` 传给 `UserMessageBody`。
  - `UserMessageBody.tsx`：props 与 `UserTextPart` 增加并透传 `messageId`。
  - `UserTextPart.tsx`：`messageId={messageId}` 传给 `SimpleMarkdownRenderer`（不要传 `uiBlocks`，Explain 保持只在助手消息）。

- [ ] **Step 6: 运行组件测试与类型检查**

Run: `cd packages/ui && bun test src/components/chat/markdown/MarkdownCode.sqlExecute.test.tsx src/components/chat/markdown/MarkdownCode.explain.test.tsx && bun run type-check`
Expected: PASS

- [ ] **Step 7: 提交**

```bash
git add packages/ui/src/components/chat/markdown/SqlExecute.tsx packages/ui/src/components/chat/markdown/MarkdownCode.tsx packages/ui/src/components/chat/message/MessageBody.tsx packages/ui/src/components/chat/message/body/UserMessageBody.tsx packages/ui/src/components/chat/message/parts/UserTextPart.tsx packages/ui/src/components/chat/markdown/MarkdownCode.sqlExecute.test.tsx
git commit -m "feat(ui): execute SQL from code blocks"
```

---

### Task 9: 端到端验证（真实 dbhub + 临时 SQLite）

**Files:**
- Create: `packages/web/server/lib/db/db-execute.e2e.test.ts`

**Interfaces:**
- Consumes: `registerDbTestRoutes`（Task 3）、`executeDbSql` 行为。
- Env: `OPENCHAMBER_DB_E2E=1` 才运行；首次 npx 可能下载，测试超时 240s。

- [ ] **Step 1: 写 E2E 测试**
  - `mkdtemp(os.tmpdir()/openchamber-db-e2e-)`；写 `<dir>/.opencode/dbhub/dbhub-e2e.toml`：
    ```
    [[sources]]
    id = "default"
    dsn = "sqlite:///<abs path, forward slashes>/e2e.db"
    [[tools]]
    name = "execute_sql"
    source = "default"
    readonly = false
    ```
  - express + `registerDbTestRoutes` + `listen(0)`；fetch `POST /api/db/execute`，头 `x-opencode-directory: <dir>`。
  - 用例：
    1. `SELECT 1 AS n` → 200、`statements[0].rows[0].n === 1`。
    2. `CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1); SELECT count(*) AS c FROM t;` → 最后一条 `c === 1`。
    3. 重写 TOML `readonly = true` 后 `INSERT INTO t VALUES (2)` → `{ ok:false, code:'READONLY_VIOLATION' }`。
    4. 不存在的别名 → 400 且含 `does not exist`。
  - 结束清理进程与临时目录。
  - 若 `sqlite:///` 形式被 dbhub 拒绝，按错误文本调整（参考 `src/utils/sqlite-dsn.ts`），并把可用形式固定进测试。

- [ ] **Step 2: 运行 E2E**

Run: `cd packages/web && OPENCHAMBER_DB_E2E=1 bun test server/lib/db/db-execute.e2e.test.ts`
Expected: PASS（4 个用例）

- [ ] **Step 3: 提交**

```bash
git add packages/web/server/lib/db/db-execute.e2e.test.ts
git commit -m "test(server): end-to-end SQL execution against a real dbhub"
```

---

### Task 10: 文档、全量检查与合入 main

**Files:**
- Modify: `packages/ui/src/components/chat/markdown/DOCUMENTATION.md`
- Modify: `packages/ui/src/components/chat/composer/DOCUMENTATION.md`
- Modify: `packages/ui/src/sync/DOCUMENTATION.md`

- [ ] **Step 1: 更新文档**
  - markdown：按钮出现条件（settled/默认 surface/可编辑列/SQL 语言/有绑定）、流式与用户消息行为、结果面板与复制格式、只读拒绝映射。
  - composer：会话级 synthetic 上下文的追加/消费/失败回写；与 `pendingSyntheticParts` 的隔离。
  - sync：input-store 新字段与三个 action；内存结果 store 不持久化。

- [ ] **Step 2: 聚焦测试全跑**

Run: `cd packages/ui && bun test src/lib/db-bindings/sql-execute.test.ts src/stores/useSqlExecutionStore.test.ts src/sync/input-store.test.ts src/components/chat/markdown/MarkdownCode.sqlExecute.test.tsx src/components/chat/markdown/MarkdownCode.explain.test.tsx src/components/chat/composer/input/handleComposerSendFailure.test.ts src/lib/i18n/messages.test.ts`
Expected: 全 PASS

- [ ] **Step 3: 服务端测试全跑**

Run: `cd packages/web && bun test server/lib/db/ && OPENCHAMBER_DB_E2E=1 bun test server/lib/db/db-execute.e2e.test.ts`
Expected: 全 PASS

- [ ] **Step 4: 仓库门禁**

Run: `bun run type-check:ui && bun run check:changed -- --base HEAD`
Expected: 类型检查通过；ratchet 无新 finding、文件大小通过；仅允许既有基线失败（未触碰的服务端 lint/knip）。

- [ ] **Step 5: 提交文档**

```bash
git add packages/ui/src/components/chat/markdown/DOCUMENTATION.md packages/ui/src/components/chat/composer/DOCUMENTATION.md packages/ui/src/sync/DOCUMENTATION.md
git commit -m "docs: describe SQL code block execution"
```

- [ ] **Step 6: 合入 main**

确认 `D:/Code/openchamber` 的 `main` 工作区无已跟踪改动后：

```bash
git -C "D:/Code/openchamber" merge --no-ff -m "merge: SQL 代码块执行（内置数据库）" "Meiuxs/工具解释功能"
```

合并后在该工作区跑 `bun run type-check:ui` 与聚焦测试，确认无合并语义冲突。不推送远端（除非用户明确要求）。

---

## Self-Review 记录

- 规格覆盖：Q1 范围→Task 8；Q2 绑定→Task 8；Q3 确认→Task 8；Q4 失败→Task 8；Q5 上下文→Task 5/6；Q6 store→Task 5；Q7 上限→Task 2/4/8；Q8 复制→Task 4/8；Q9 多格式→Task 4/8；Q10 确认→Task 8；Q11 堆叠/部分失败→Task 8；Q12 本地化→Task 7/8；Q13 实现方式→Task 5；Q14 BTW→Task 8（surface 门控）；Q15 边界→Task 2/3；Q16 版本→Task 2；Q17 只读错误→Task 4/8；Q18 测试→Task 1–9；Q19 文档→Task 10；Q20 冒烟→Task 9（SQLite，不碰业务库）；Q21 无绑定隐藏→Task 8。
- 类型一致性：服务端 `DbExecuteResult`、UI `SqlExecutionResult` 字段名一致（`statements/rows/count/truncated/messages/code`）。
- 无新增依赖；无产品代码注释；无 800 行文件增长（`useComposerSubmission` 仅数行改动）。
