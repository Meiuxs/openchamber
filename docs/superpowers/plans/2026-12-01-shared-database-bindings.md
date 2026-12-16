# 跨项目共享数据库绑定 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让一个数据库连接在用户级只定义一次，项目按需显式启用，且不复制凭据。

**Architecture:** 用户数据目录下保存共享定义（JSON + 只读/读写两份 TOML）；项目启用时写入一条普通 project-scope MCP 指针，`--config` 指向共享 TOML，环境变量标记共享来源、模式与 revision。SQL 执行由服务端从项目条目解析 `--config`，本地与共享绑定统一解析。

**Tech Stack:** TypeScript、Express、zod、React、zustand、vitest / bun:test。

**Spec:** `docs/superpowers/specs/2026-12-01-shared-database-bindings-design.md`

## Global Constraints

- 共享目录：`OPENCHAMBER_DATA_DIR`（默认 `~/.config/openchamber`）下的 `dbhub-shared/`。
- 共享 JSON 权限 `0600`；TOML 上限 8 KB；slug 规则 `^[a-z0-9][a-z0-9-]{0,39}$`。
- 共享定义只含连接字段：engine / host / port / database / username / password / sslMode。
- 项目指针环境变量名固定：`OPENCHAMBER_DB_SHARED`、`OPENCHAMBER_DB_READONLY`、`OPENCHAMBER_DB_REVISION`。
- 只读由 TOML 的 `[[tools]] readonly = true` 强制；读写模式必须由用户显式选择。
- 所有新增文案进入 `db-bindings.i18n.ts`；全部 17 个 locale（`en`、`de`、`fr`、`nl`、`zh-CN`、`zh-TW`、`uk`、`es`、`pt-BR`、`ko`、`pl`、`ja`、`tr`、`ar`、`he`、`it`、`gl`）必须完整，不允许回退掩盖缺失键。
- 测试按仓库既有隔离运行方式执行；既有失败基线见 memory `ui-suite-baseline-failures`，不得把基线失败当成本次回归。
- 不新增网络依赖的 e2e；真实 dbhub e2e 仅在 `OPENCHAMBER_DB_E2E=1` 时运行。

## Review Focus

1. **共享定义被删除后，项目指针仍存在**：项目页必须显示失效卡片，不崩溃、不自动删除条目；选择器与 SQL 执行忽略它。
2. **共享库加载失败或 JSON 损坏**：项目页显示“共享库不可用/定义缺失”，不得用旧 host 或伪造连接字段。
3. **同名冲突**：项目已有 `dbhub-<slug>` 本地条目时启用共享库必须被拒绝；重复启用同一指针应幂等。
4. **Windows 绝对路径与空格**：`--config` 以 command 数组传递；服务端解析时只接受绝对路径且文件存在。
5. **并发保存与 TOML 模式不一致**：服务端原子写、last-write-wins；只读 TOML 必须含 `readonly = true`，读写必须含 `readonly = false`。

---

## 文件结构

| 层 | 文件 | 责任 |
|---|---|---|
| server | `packages/web/server/lib/db/shared-bindings.ts`（新） | 共享定义存储、校验、路径 |
| server | `packages/web/server/lib/db/db-shared-routes.ts`（新） | `/api/db/shared` 路由 |
| server | `packages/web/server/lib/db/db-execute.ts`（改） | 从项目条目解析 `--config` |
| server | `packages/web/server/lib/server-frame/feature-routes-runtime.ts`（改） | 注册新路由 |
| UI | `packages/ui/src/lib/db-bindings/dsn.ts`（改） | 共享标记、spec 合并、指针 draft、会话签名 |
| UI | `packages/ui/src/stores/useDbSharedStore.ts`（新） | 全局共享定义 store |
| UI | `packages/ui/src/components/sections/database/DbConnectionFields.tsx`（新） | 共用连接字段表单 |
| UI | `packages/ui/src/components/sections/database/BindingDialog.tsx`（新，从 DatabasePage 移出） | 新建/编辑弹窗，支持 local/shared |
| UI | `packages/ui/src/components/sections/database/SharedLibraryView.tsx`（新，原计划名 SharedDatabasesPage） | 全局共享库页 |
| UI | `packages/ui/src/components/sections/database/SharedPointerDialog.tsx`（新） | 项目内共享指针操作弹窗 |
| UI | `packages/ui/src/components/sections/database/EnableSharedBindingDialog.tsx`（新） | 项目启用共享库弹窗 |
| UI | `packages/ui/src/components/sections/database/DatabasePage.tsx`（改） | 项目页集成 |
| UI | `packages/ui/src/components/sections/mcp/McpGrid.tsx`（改） | 共享指针标记 |
| UI | `packages/ui/src/lib/settings/metadata.ts`、`pageTitle.ts`、`components/views/SettingsView.tsx`（改） | 页面注册 |
| UI | `packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts`（改） | 文案 |
| UI | `packages/ui/src/components/chat/composer/ui/SessionDbBindingPicker.tsx`、`input/useComposerSubmission.ts`、`markdown/SqlExecute.tsx`（改） | 合并共享表、签名 |

---

### Task 1: 共享定义存储模块

**Files:**
- Create: `packages/web/server/lib/db/shared-bindings.ts`
- Test: `packages/web/server/lib/db/shared-bindings.test.ts`

**Interfaces:**
- Produces:
  - `type SharedDbEngine = 'mysql' | 'postgresql'`
  - `interface SharedBindingInput { alias; engine; host; port; database; username; password; sslMode; tomlReadonly; tomlReadwrite }`
  - `interface SharedBindingRecord extends Omit<SharedBindingInput, 'tomlReadonly' | 'tomlReadwrite'> { version: 1; createdAt; updatedAt; readonlyConfigPath; readwriteConfigPath }`
  - `sharedDirectoryOf(env?)`, `sharedConfigPathOf(directory, slug, mode)`
  - `createSharedBindingStore(directory?)` → `{ list, read, create, update, remove }`

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/server/lib/db/shared-bindings.test.ts
import { describe, expect, test } from 'vitest';
import { readFile, rm } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createSharedBindingStore } from './shared-bindings.js';

const toml = (readonly: boolean) => [
  '[[sources]]',
  'id = "default"',
  'dsn = "mysql://u:p@db.local:3306/orders"',
  '',
  '[[tools]]',
  'name = "execute_sql"',
  'source = "default"',
  `readonly = ${readonly ? 'true' : 'false'}`,
  '',
].join('\n');

const input = (overrides: Record<string, unknown> = {}) => ({
  alias: 'orders',
  engine: 'mysql' as const,
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  password: 'p',
  sslMode: '' as const,
  tomlReadonly: toml(true),
  tomlReadwrite: toml(false),
  ...overrides,
});

const withDir = async (fn: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-db-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

describe('shared binding store', () => {
  test('creates, reads, lists, updates and removes a definition', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      const created = await store.create(input());
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.definition.readonlyConfigPath.endsWith('orders.readonly.toml')).toBe(true);
      expect(await store.read('orders')).toMatchObject({ alias: 'orders', host: 'db.local' });
      expect((await store.list()).map((entry) => entry.alias)).toEqual(['orders']);

      const updated = await store.update('orders', input({ host: 'db2.local' }));
      expect(updated.ok && updated.definition.createdAt).toBe(created.definition.createdAt);
      expect((await store.read('orders'))?.host).toBe('db2.local');

      expect(await store.remove('orders')).toEqual({ ok: true, removed: true });
      expect(await store.read('orders')).toBeNull();
    });
  });

  test('rejects duplicates, bad slugs and mismatched TOML modes', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      expect((await store.create(input())).ok).toBe(true);
      expect(await store.create(input())).toMatchObject({ ok: false, code: 'exists' });
      expect(await store.create(input({ alias: '../x' }))).toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'new', tomlReadonly: toml(false) })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'big', tomlReadonly: 'x'.repeat(9 * 1024) })))
        .toMatchObject({ ok: false, code: 'invalid' });
    });
  });

  test('skips corrupt JSON when listing', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      await store.create(input());
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path.join(dir, 'broken.json'), '{not json', 'utf8');
      expect((await store.list()).map((entry) => entry.alias)).toEqual(['orders']);
    });
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/web && bunx vitest run server/lib/db/shared-bindings.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

```ts
// packages/web/server/lib/db/shared-bindings.ts
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const SHARED_BINDING_DIR_NAME = 'dbhub-shared';
export const MAX_SHARED_TOML_BYTES = 8 * 1024;
const ALIAS_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ENGINE_SCHEMA = z.enum(['mysql', 'postgresql']);
const SSL_SCHEMA = z.enum(['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full']);
const RECORD_SCHEMA = z.object({
  version: z.literal(1),
  alias: z.string().regex(ALIAS_SLUG),
  engine: ENGINE_SCHEMA,
  host: z.string().trim().min(1).max(255),
  port: z.string().regex(/^\d{1,5}$/),
  database: z.string().trim().min(1).max(255),
  username: z.string().max(255),
  password: z.string().max(1024),
  sslMode: SSL_SCHEMA,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type SharedDbEngine = z.infer<typeof ENGINE_SCHEMA>;
export type SharedDbSslMode = z.infer<typeof SSL_SCHEMA>;

export interface SharedBindingInput {
  alias: string;
  engine: SharedDbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: SharedDbSslMode;
  tomlReadonly: string;
  tomlReadwrite: string;
}

export interface SharedBindingRecord extends Omit<SharedBindingInput, 'tomlReadonly' | 'tomlReadwrite'> {
  version: 1;
  createdAt: string;
  updatedAt: string;
  readonlyConfigPath: string;
  readwriteConfigPath: string;
}

export type SharedBindingResult<T> =
  | { ok: true; definition: T }
  | { ok: false; code: 'invalid' | 'exists' | 'not-found' | 'io'; error: string };

export const sharedDirectoryOf = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  const root = configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'openchamber');
  return path.join(root, SHARED_BINDING_DIR_NAME);
};

export const sharedConfigPathOf = (
  directory: string,
  slug: string,
  mode: 'readonly' | 'readwrite',
): string | null => {
  if (!path.isAbsolute(directory) || !ALIAS_SLUG.test(slug)) return null;
  return path.join(directory, `${slug}.${mode}.toml`);
};

const connectionOf = (input: SharedBindingInput) => ({
  alias: input.alias,
  engine: input.engine,
  host: input.host,
  port: input.port,
  database: input.database,
  username: input.username,
  password: input.password,
  sslMode: input.sslMode,
});

const validationError = (error: string): SharedBindingResult<never> => ({ ok: false, code: 'invalid', error });

const validateInput = (input: SharedBindingInput): SharedBindingResult<never> | null => {
  if (!ALIAS_SLUG.test(input.alias)) return validationError('A shared database needs a valid name');
  if (!ENGINE_SCHEMA.safeParse(input.engine).success) return validationError('Unsupported database engine');
  if (!SSL_SCHEMA.safeParse(input.sslMode).success) return validationError('Unsupported SSL mode');
  if (input.host.trim() === '') return validationError('Host is required');
  if (input.database.trim() === '') return validationError('Database is required');
  if (!/^\d{1,5}$/.test(input.port)) return validationError('Port must be a number');
  const port = Number(input.port);
  if (port < 1 || port > 65535) return validationError('Port must be between 1 and 65535');
  for (const [label, toml, readonly] of [
    ['read-only', input.tomlReadonly, true],
    ['read/write', input.tomlReadwrite, false],
  ] as const) {
    if (toml.trim() === '') return validationError(`The ${label} config is required`);
    if (Buffer.byteLength(toml, 'utf8') > MAX_SHARED_TOML_BYTES) return validationError(`The ${label} config is too large`);
    if (!toml.includes('[[sources]]') || !/dsn\s*=/.test(toml)) return validationError(`The ${label} config is incomplete`);
    if (!toml.includes(`readonly = ${readonly ? 'true' : 'false'}`)) {
      return validationError(`The ${label} config has the wrong readonly mode`);
    }
  }
  return null;
};

const exists = async (target: string): Promise<boolean> => {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
};

const withPaths = (directory: string, record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'>): SharedBindingRecord => ({
  ...record,
  readonlyConfigPath: path.join(directory, `${record.alias}.readonly.toml`),
  readwriteConfigPath: path.join(directory, `${record.alias}.readwrite.toml`),
});

export const createSharedBindingStore = (directory: string = sharedDirectoryOf()) => {
  const jsonPathOf = (slug: string) => path.join(directory, `${slug}.json`);

  const writeAtomic = async (target: string, content: string): Promise<void> => {
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, content, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, target);
  };

  const read = async (slug: string): Promise<SharedBindingRecord | null> => {
    if (!ALIAS_SLUG.test(slug)) return null;
    let text: string;
    try {
      text = await readFile(jsonPathOf(slug), 'utf8');
    } catch {
      return null;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      return null;
    }
    const parsed = RECORD_SCHEMA.safeParse(parsedJson);
    if (!parsed.success || parsed.data.alias !== slug) return null;
    return withPaths(directory, parsed.data);
  };

  const list = async (): Promise<SharedBindingRecord[]> => {
    let names: string[];
    try {
      names = await readdir(directory);
    } catch {
      return [];
    }
    const records = await Promise.all(
      names.filter((name) => name.endsWith('.json')).map((name) => read(name.slice(0, -'.json'.length))),
    );
    return records
      .filter((record): record is SharedBindingRecord => record !== null)
      .sort((left, right) => left.alias.localeCompare(right.alias));
  };

  const writeFiles = async (input: SharedBindingInput, record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'>) => {
    await mkdir(directory, { recursive: true });
    await writeAtomic(path.join(directory, `${record.alias}.readonly.toml`), input.tomlReadonly);
    await writeAtomic(path.join(directory, `${record.alias}.readwrite.toml`), input.tomlReadwrite);
    await writeAtomic(jsonPathOf(record.alias), JSON.stringify(record, null, 2));
  };

  const create = async (input: SharedBindingInput): Promise<SharedBindingResult<SharedBindingRecord>> => {
    const invalid = validateInput(input);
    if (invalid) return invalid;
    if (await exists(jsonPathOf(input.alias))) {
      return { ok: false, code: 'exists', error: 'A shared database with this name already exists' };
    }
    const now = new Date().toISOString();
    const record = { ...connectionOf(input), version: 1 as const, createdAt: now, updatedAt: now };
    try {
      await writeFiles(input, record);
      return { ok: true, definition: withPaths(directory, record) };
    } catch (error) {
      return { ok: false, code: 'io', error: error instanceof Error ? error.message : 'Could not save the shared database' };
    }
  };

  const update = async (slug: string, input: SharedBindingInput): Promise<SharedBindingResult<SharedBindingRecord>> => {
    const existing = await read(slug);
    if (!existing) return { ok: false, code: 'not-found', error: 'That shared database does not exist' };
    const invalid = validateInput({ ...input, alias: slug });
    if (invalid) return invalid;
    const record = {
      ...connectionOf({ ...input, alias: slug }),
      version: 1 as const,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    try {
      await writeFiles({ ...input, alias: slug }, record);
      return { ok: true, definition: withPaths(directory, record) };
    } catch (error) {
      return { ok: false, code: 'io', error: error instanceof Error ? error.message : 'Could not save the shared database' };
    }
  };

  const remove = async (slug: string): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
    if (!ALIAS_SLUG.test(slug)) return { ok: true, removed: false };
    const existing = await read(slug);
    if (!existing) return { ok: true, removed: false };
    try {
      await rm(jsonPathOf(slug), { force: true });
      await rm(existing.readonlyConfigPath, { force: true });
      await rm(existing.readwriteConfigPath, { force: true });
      return { ok: true, removed: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not remove the shared database' };
    }
  };

  return { list, read, create, update, remove };
};
```

- [ ] **Step 4: 运行并确认通过**

Run: `cd packages/web && bunx vitest run server/lib/db/shared-bindings.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/db/shared-bindings.ts packages/web/server/lib/db/shared-bindings.test.ts
git commit -m "feat(server): store shared database definitions"
```

---

### Task 2: 共享定义路由

**Files:**
- Create: `packages/web/server/lib/db/db-shared-routes.ts`
- Create: `packages/web/server/lib/db/db-shared-routes.test.ts`
- Modify: `packages/web/server/lib/server-frame/feature-routes-runtime.ts`（import + `registerDbSharedRoutes(app)` 紧跟 `registerDbTestRoutes(app)`）

**Interfaces:**
- Consumes: Task 1 的 `createSharedBindingStore`、`sharedDirectoryOf`。
- Produces: `registerDbSharedRoutes(app)`；响应形状：
  - `GET /api/db/shared` → `{ ok: true, definitions: SharedBindingRecord[] }`
  - `POST /api/db/shared` → `{ ok: true, definition }`；409 重名；400 非法
  - `PUT /api/db/shared/:slug` → `{ ok: true, definition }`；404 不存在
  - `DELETE /api/db/shared/:slug` → `{ ok: true, removed }`

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/server/lib/db/db-shared-routes.test.ts
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';

import type { Application } from '../shared/http-contracts.js';
import { registerDbSharedRoutes } from './db-shared-routes.js';

const toml = (readonly: boolean) => [
  '[[sources]]', 'id = "default"', 'dsn = "mysql://u:p@db.local:3306/orders"', '',
  '[[tools]]', 'name = "execute_sql"', 'source = "default"', `readonly = ${readonly ? 'true' : 'false'}`, '',
].join('\n');

const body = (overrides: Record<string, unknown> = {}) => ({
  alias: 'orders', engine: 'mysql', host: 'db.local', port: '3306', database: 'orders',
  username: 'u', password: 'p', sslMode: '', tomlReadonly: toml(true), tomlReadwrite: toml(false),
  ...overrides,
});

let dir = '';
let server: ReturnType<Application['listen']> | null = null;
let base = '';

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-routes-'));
  process.env.OPENCHAMBER_DATA_DIR = dir;
  const app: Application = express();
  registerDbSharedRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  delete process.env.OPENCHAMBER_DATA_DIR;
  await rm(dir, { recursive: true, force: true });
});

test('creates, lists, updates and deletes a shared database', async () => {
  const created = await fetch(`${base}/api/db/shared`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body()),
  });
  expect(created.status).toBe(200);
  expect((await created.json()).definition.alias).toBe('orders');

  const duplicate = await fetch(`${base}/api/db/shared`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body()),
  });
  expect(duplicate.status).toBe(409);

  const listed = await fetch(`${base}/api/db/shared`);
  expect((await listed.json()).definitions).toHaveLength(1);

  const updated = await fetch(`${base}/api/db/shared/orders`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body({ host: 'db2.local' })),
  });
  expect(updated.status).toBe(200);
  expect((await updated.json()).definition.host).toBe('db2.local');

  const missing = await fetch(`${base}/api/db/shared/missing`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body({ alias: 'missing' })),
  });
  expect(missing.status).toBe(404);

  const removed = await fetch(`${base}/api/db/shared/orders`, { method: 'DELETE' });
  expect((await removed.json()).removed).toBe(true);
  expect((await (await fetch(`${base}/api/db/shared`)).json()).definitions).toHaveLength(0);
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/web && bunx vitest run server/lib/db/db-shared-routes.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

```ts
// packages/web/server/lib/db/db-shared-routes.ts
import type { Application, Request, Response } from '../shared/http-contracts.js';
import express from 'express';
import { z } from 'zod';

import { createSharedBindingStore, sharedDirectoryOf } from './shared-bindings.js';

const SSL_MODES = ['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;
const inputSchema = z.object({
  alias: z.string().optional(),
  engine: z.enum(['mysql', 'postgresql']),
  host: z.string(),
  port: z.string(),
  database: z.string(),
  username: z.string(),
  password: z.string(),
  sslMode: z.enum(SSL_MODES),
  tomlReadonly: z.string(),
  tomlReadwrite: z.string(),
});

const store = () => createSharedBindingStore(sharedDirectoryOf());

const failureStatus = (code: 'invalid' | 'exists' | 'not-found' | 'io'): number =>
  code === 'exists' ? 409 : code === 'not-found' ? 404 : code === 'invalid' ? 400 : 500;

export const registerDbSharedRoutes = (app: Application): void => {
  app.get('/api/db/shared', (_req: Request, res: Response) => {
    void (async () => {
      try {
        res.json({ ok: true, definitions: await store().list() });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not list shared databases' });
      }
    })();
  });

  app.post('/api/db/shared', express.json({ limit: '24kb' }), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsed = inputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: 'A valid shared database is required' });
          return;
        }
        const alias = (parsed.data.alias ?? '').trim().toLowerCase();
        const result = await store().create({ ...parsed.data, alias } as never);
        if (!result.ok) {
          res.status(failureStatus(result.code)).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not create the shared database' });
      }
    })();
  });

  app.put('/api/db/shared/:slug', express.json({ limit: '24kb' }), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsed = inputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: 'A valid shared database is required' });
          return;
        }
        const slug = String(req.params.slug ?? '').trim().toLowerCase();
        const result = await store().update(slug, { ...parsed.data, alias: slug } as never);
        if (!result.ok) {
          res.status(failureStatus(result.code)).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not update the shared database' });
      }
    })();
  });

  app.delete('/api/db/shared/:slug', (req: Request, res: Response) => {
    void (async () => {
      try {
        const slug = String(req.params.slug ?? '').trim().toLowerCase();
        const result = await store().remove(slug);
        if (!result.ok) {
          res.status(500).json(result);
          return;
        }
        if (!result.removed) {
          res.status(404).json({ ok: false, error: 'That shared database does not exist' });
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not remove the shared database' });
      }
    })();
  });
};
```

> 注：`as never` 只是为了绕开 zod 推导与手写输入类型的差异；实现时优先让 `SharedBindingInput` 与 schema 输出对齐，能去掉就删掉。

- [ ] **Step 4: 注册路由**

在 `feature-routes-runtime.ts` 顶部加：

```ts
import { registerDbSharedRoutes } from '../db/db-shared-routes.js';
```

在 `registerDbTestRoutes(app);` 下一行加：

```ts
registerDbSharedRoutes(app);
```

- [ ] **Step 5: 运行测试**

Run: `cd packages/web && bunx vitest run server/lib/db/db-shared-routes.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/server/lib/db/db-shared-routes.ts packages/web/server/lib/db/db-shared-routes.test.ts packages/web/server/lib/server-frame/feature-routes-runtime.ts
git commit -m "feat(server): expose shared database routes"
```

---

### Task 3: SQL 执行解析项目条目

**Files:**
- Modify: `packages/web/server/lib/db/db-execute.ts`
- Test: `packages/web/server/lib/db/db-execute.resolve.test.ts`
- Modify: `packages/web/server/lib/db/db-execute.e2e.test.ts`（新增共享指针用例）

**Interfaces:**
- Produces: `dbConfigPathOf(directory, alias): Promise<string | null>`
- `executeDbSql` 优先用它，失败回退 `bindingConfigPathOf`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/server/lib/db/db-execute.resolve.test.ts
import { describe, expect, test } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { dbConfigPathOf } from './db-execute.js';

const withDir = async (fn: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-resolve-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const seedProject = async (dir: string, name: string, command: string[], toml: string) => {
  await mkdir(path.join(dir, '.opencode'), { recursive: true });
  await writeFile(path.join(dir, '.opencode', 'opencode.json'), JSON.stringify({
    mcp: { servers: { [name]: { type: 'local', command } } },
  }), 'utf8');
  if (toml) await writeFile(toml, '[[sources]]\nid = "default"\ndsn = "sqlite:///x"\n', 'utf8');
};

describe('dbConfigPathOf', () => {
  test('resolves the --config of a shared pointer entry', async () => {
    await withDir(async (dir) => {
      const toml = path.join(dir, 'shared.readonly.toml');
      await seedProject(dir, 'dbhub-orders', ['npx', '-y', '@bytebase/dbhub', '--config', toml, '--transport', 'stdio'], toml);
      expect(await dbConfigPathOf(dir, 'orders')).toBe(toml);
    });
  });

  test('falls back to the project dbhub directory when there is no entry', async () => {
    await withDir(async (dir) => {
      const toml = path.join(dir, '.opencode', 'dbhub', 'dbhub-orders.toml');
      await mkdir(path.dirname(toml), { recursive: true });
      await writeFile(toml, 'x', 'utf8');
      expect(await dbConfigPathOf(dir, 'orders')).toBe(toml);
    });
  });

  test('ignores a non-dbhub entry and a relative config path', async () => {
    await withDir(async (dir) => {
      await seedProject(dir, 'dbhub-orders', ['node', 'other.js', '--config', 'relative.toml'], '');
      expect(await dbConfigPathOf(dir, 'orders')).toBeNull();
      await seedProject(dir, 'dbhub-orders', ['npx', '-y', '@bytebase/dbhub', '--config', 'relative.toml'], '');
      expect(await dbConfigPathOf(dir, 'orders')).toBeNull();
    });
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `cd packages/web && bunx vitest run server/lib/db/db-execute.resolve.test.ts`
Expected: FAIL，`dbConfigPathOf` 未导出。

- [ ] **Step 3: 实现**

在 `db-execute.ts` 顶部加：

```ts
import path from 'node:path';
import { getMcpConfig } from '../opencode/mcp.js';
```

新增：

```ts
/**
 * The TOML a project's dbhub entry actually runs with. Shared bindings point at
 * an absolute path outside the project, so the path has to come from the entry
 * instead of being recomputed from the alias.
 */
export const dbConfigPathOf = async (directory: string, alias: string): Promise<string | null> => {
  if (!path.isAbsolute(directory)) return null;
  let entry: ReturnType<typeof getMcpConfig>;
  try {
    entry = getMcpConfig(`dbhub-${alias}`, directory);
  } catch {
    entry = null;
  }
  const command = entry && entry.type === 'local' ? entry.command : [];
  if (!command.some((part) => part.includes('@bytebase/dbhub'))) {
    return legacyConfigPathOf(directory, alias);
  }
  const at = command.indexOf('--config');
  const candidate = at >= 0 ? command[at + 1] : undefined;
  if (!candidate || !path.isAbsolute(candidate)) return legacyConfigPathOf(directory, alias);
  try {
    const info = await stat(candidate);
    return info.isFile() ? candidate : legacyConfigPathOf(directory, alias);
  } catch {
    return legacyConfigPathOf(directory, alias);
  }
};

const legacyConfigPathOf = async (directory: string, alias: string): Promise<string | null> => {
  const configPath = bindingConfigPathOf(directory, alias);
  if (!configPath) return null;
  try {
    const info = await stat(configPath);
    return info.isFile() ? configPath : null;
  } catch {
    return null;
  }
};
```

把 `executeDbSql` 中：

```ts
const configPath = bindingConfigPathOf(input.directory, input.alias);
if (!configPath) {
  return { ok: false, kind: 'request', error: 'A valid project directory and binding name are required' };
}
try {
  await stat(configPath);
} catch {
  return { ok: false, kind: 'request', error: 'That database binding does not exist' };
}
```

替换为：

```ts
if (!path.isAbsolute(input.directory)) {
  return { ok: false, kind: 'request', error: 'A valid project directory and binding name are required' };
}
const configPath = await dbConfigPathOf(input.directory, input.alias);
if (!configPath) {
  return { ok: false, kind: 'request', error: 'That database binding does not exist' };
}
```

- [ ] **Step 4: 运行测试**

Run: `cd packages/web && bunx vitest run server/lib/db/db-execute.resolve.test.ts server/lib/db/db-execute.test.ts`
Expected: PASS（`missing binding` 与 `relative directory` 用例仍通过）。

- [ ] **Step 5: 扩展真实 e2e**

在 `db-execute.e2e.test.ts` 增加一个用例（在现有绑定写入之后）。项目配置格式是 `{ mcp: { servers: { … } } }`，条目直接复用 `configPathOf()` 指向的 SQLite TOML，因此不需要共享定义 JSON：

```ts
e2e('resolves a shared pointer entry by its --config', async () => {
  const sharedName = 'e2e-shared';
  await writeFile(path.join(directory, '.opencode', 'opencode.json'), JSON.stringify({
    mcp: {
      servers: {
        [`dbhub-${sharedName}`]: {
          type: 'local',
          command: ['npx', '-y', '@bytebase/dbhub', '--config', configPathOf(), '--transport', 'stdio'],
          environment: { OPENCHAMBER_DB_SHARED: sharedName, OPENCHAMBER_DB_READONLY: '1' },
        },
      },
    },
  }), 'utf8');
  // The project TOML for `e2e` is still on disk; the pointer alias has none.
  const { status, body } = await execute('SELECT 1 AS n', sharedName);
  expect(status).toBe(200);
  expect(body.ok).toBe(true);
}, TIMEOUT);
```

> `execute()` 已带 `x-opencode-directory` 头；该用例验证服务端从 MCP 条目的 `--config` 解析，而不是按 alias 拼项目路径。

- [ ] **Step 6: 提交**

```bash
git add packages/web/server/lib/db/db-execute.ts packages/web/server/lib/db/db-execute.resolve.test.ts packages/web/server/lib/db/db-execute.e2e.test.ts
git commit -m "feat(server): execute SQL through the binding's --config"
```

---

### Task 4: UI 共享解析与指针构造

**Files:**
- Modify: `packages/ui/src/lib/db-bindings/dsn.ts`
- Test: `packages/ui/src/lib/db-bindings/dsn.shared.test.ts`

**Interfaces:**
- Produces:
  - `SHARED_ENV`、`REVISION_ENV`
  - `interface SharedDbDefinition { alias; engine; host; port; database; username; password; sslMode; version: 1; createdAt; updatedAt; readonlyConfigPath; readwriteConfigPath }`
  - `interface SharedDbInput { ...连接字段; tomlReadonly; tomlReadwrite }`
  - `sharedSlugOfServer(server)`, `sharedRevisionOfServer(server)`, `sharedModeOfServer(server)`, `sharedConfigPathOfServer(server)`
  - `isSharedBindingPointer(server)`, `dbhubVersionOfServer(server)`
  - `readDbBindingSpec(server, sharedBySlug?)`、`listDbBindings(servers, sharedBySlug?)`
  - `buildSharedPointerDraft(input)`
  - `bindingSignatureOf(choice)`、`dbBindingPromptFor({ announcedKey, ... })`
  - `specOfSharedDefinition(definition)`、`sharedInputOf(spec)`、`dsnOfSharedDefinition(definition)`

- [ ] **Step 1: 写失败测试**

```ts
// packages/ui/src/lib/db-bindings/dsn.shared.test.ts
import { describe, expect, test } from 'bun:test';

import {
  bindingSignatureOf,
  buildSharedPointerDraft,
  dbBindingPromptFor,
  listDbBindings,
  readDbBindingSpec,
  sharedSlugOfServer,
  type SharedDbDefinition,
} from './dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

const definition: SharedDbDefinition = {
  alias: 'orders', engine: 'mysql', host: 'db.local', port: '3306', database: 'orders',
  username: 'u', password: 'p', sslMode: '', version: 1,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T01:00:00.000Z',
  readonlyConfigPath: '/data/dbhub-shared/orders.readonly.toml',
  readwriteConfigPath: '/data/dbhub-shared/orders.readwrite.toml',
};

const pointer = (overrides: Partial<McpServerWithScope> = {}): McpServerWithScope => ({
  name: 'dbhub-orders',
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub@2.1.0', '--config', definition.readonlyConfigPath, '--transport', 'stdio'],
  environment: { OPENCHAMBER_DB_SHARED: 'orders', OPENCHAMBER_DB_READONLY: '1', OPENCHAMBER_DB_REVISION: definition.updatedAt },
  ...overrides,
} as McpServerWithScope);

describe('shared binding resolution', () => {
  test('builds a spec from the shared definition and the project mode', () => {
    expect(sharedSlugOfServer(pointer())).toBe('orders');
    expect(readDbBindingSpec(pointer(), { orders: definition })).toMatchObject({
      alias: 'orders', host: 'db.local', database: 'orders', readonly: true, dbhubVersion: '2.1.0', shared: true,
    });
  });

  test('returns null when the definition is gone and filters it from the list', () => {
    expect(readDbBindingSpec(pointer(), {})).toBeNull();
    expect(listDbBindings([pointer()], {})).toEqual([]);
    expect(listDbBindings([pointer()], { orders: definition })).toHaveLength(1);
  });

  test('builds a pointer draft without a DSN', () => {
    const draft = buildSharedPointerDraft({
      alias: 'orders', version: '2.1.0', readonly: false,
      configPath: definition.readwriteConfigPath, revision: definition.updatedAt, npmRegistry: 'https://npm.local/',
    });
    expect(draft.name).toBe('dbhub-orders');
    expect(draft.environment).toContainEqual({ key: 'OPENCHAMBER_DB_SHARED', value: 'orders' });
    expect(draft.environment).toContainEqual({ key: 'OPENCHAMBER_DB_READONLY', value: '0' });
    expect(draft.environment?.some((entry) => entry.key === 'DSN')).toBeFalsy();
  });

  test('changes the announcement key when the definition revision changes', () => {
    const bindings = listDbBindings([pointer()], { orders: definition });
    const first = bindingSignatureOf(bindings[0]);
    const changed = bindingSignatureOf(listDbBindings([pointer()], {
      orders: { ...definition, updatedAt: '2026-12-01T02:00:00.000Z' },
    })[0]);
    expect(first).not.toBe(changed);
    expect(dbBindingPromptFor({
      bindings, primaryName: 'dbhub-orders', selectedEntry: null, announcedKey: first, template: '{name} {entry}',
    })).toBeNull();
    expect(dbBindingPromptFor({
      bindings, primaryName: 'dbhub-orders', selectedEntry: null, announcedKey: 'other', template: '{name} {entry}',
    })?.key).toBe(first);
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun test packages/ui/src/lib/db-bindings/dsn.shared.test.ts`
Expected: FAIL，导出不存在。

- [ ] **Step 3: 实现**

在 `dsn.ts` 中追加（并修改现有 `readDbBindingSpec`、`listDbBindings`、`dbBindingPromptFor`）：

```ts
export const SHARED_ENV = 'OPENCHAMBER_DB_SHARED';
export const REVISION_ENV = 'OPENCHAMBER_DB_REVISION';

export interface SharedDbDefinition {
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: DbSslMode;
  version: 1;
  createdAt: string;
  updatedAt: string;
  readonlyConfigPath: string;
  readwriteConfigPath: string;
}

export interface SharedDbInput {
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: DbSslMode;
  tomlReadonly: string;
  tomlReadwrite: string;
}

export const sharedSlugOfServer = (server: McpServerWithScope): string | null => {
  const slug = server.environment?.[SHARED_ENV];
  return typeof slug === 'string' && slug.trim() !== '' ? slug.trim() : null;
};

export const isSharedBindingPointer = (server: McpServerWithScope): boolean => sharedSlugOfServer(server) !== null;

export const sharedRevisionOfServer = (server: McpServerWithScope): string | null => {
  const revision = server.environment?.[REVISION_ENV];
  return typeof revision === 'string' && revision.trim() !== '' ? revision.trim() : null;
};

export const sharedModeOfServer = (server: McpServerWithScope): 'readonly' | 'readwrite' =>
  (server.environment ?? {})[READONLY_ENV] === '0' ? 'readwrite' : 'readonly';

export const sharedConfigPathOfServer = (server: McpServerWithScope): string | null => {
  const command = server.type === 'local' ? server.command : undefined;
  const at = command ? command.indexOf('--config') : -1;
  const value = at >= 0 ? command?.[at + 1] : undefined;
  return typeof value === 'string' && value !== '' ? value : null;
};

export const dbhubVersionOfServer = (server: McpServerWithScope): string => versionOfServer(server);
```

改造 `readDbBindingSpec`：

```ts
export const readDbBindingSpec = (
  server: McpServerWithScope,
  sharedBySlug: Readonly<Record<string, SharedDbDefinition>> = {},
): DbBindingSpec | null => {
  const sharedSlug = sharedSlugOfServer(server);
  if (sharedSlug) {
    const shared = sharedBySlug[sharedSlug];
    if (!shared) return null;
    const env = server.environment ?? {};
    return {
      alias: shared.alias,
      engine: shared.engine,
      host: shared.host,
      port: shared.port,
      database: shared.database,
      username: shared.username,
      password: shared.password,
      sslMode: isSslMode(shared.sslMode) ? shared.sslMode : '',
      readonly: env[READONLY_ENV] !== '0',
      dbhubVersion: versionOfServer(server),
      shared: true,
    };
  }
  // …现有 DSN 解析逻辑保持不变
};
```

`DbBindingSpec` 增加 `shared?: boolean`。`DbBindingChoice` 增加 `shared: boolean; revision: string | null`。

改造 `listDbBindings`：

```ts
export const listDbBindings = (
  servers: readonly McpServerWithScope[],
  sharedBySlug: Readonly<Record<string, SharedDbDefinition>> = {},
): DbBindingChoice[] =>
  servers
    .filter((server) => isDbhubServer(server) && server.disabled !== true)
    .map((server) => {
      const spec = readDbBindingSpec(server, sharedBySlug);
      return spec
        ? {
            entryName: server.name,
            spec,
            shared: spec.shared === true,
            revision: spec.shared ? sharedRevisionOfServer(server) : null,
          }
        : null;
    })
    .filter((choice): choice is DbBindingChoice => choice !== null);
```

新增：

```ts
const packageTagOf = (version: string): string => {
  const trimmed = version.trim();
  return trimmed && trimmed !== 'latest' ? `${DBHUB_PACKAGE}@${trimmed}` : DBHUB_PACKAGE;
};

export const buildSharedPointerDraft = (input: {
  alias: string;
  version: string;
  readonly: boolean;
  configPath: string;
  revision: string;
  npmRegistry: string | null;
  disabled?: boolean;
}): McpDraft => {
  const environment = [
    { key: SHARED_ENV, value: input.alias },
    { key: READONLY_ENV, value: input.readonly ? '1' : '0' },
    { key: REVISION_ENV, value: input.revision },
  ];
  const registry = input.npmRegistry?.trim();
  if (registry) environment.push({ key: 'npm_config_registry', value: registry });
  return {
    name: bindingNameOf(input.alias),
    scope: 'project',
    type: 'local',
    command: ['npx', '-y', packageTagOf(input.version), '--config', input.configPath, '--transport', 'stdio'],
    url: '',
    environment,
    headers: [],
    ...MCP_DRAFT_OAUTH_UNSET,
    oauthAuthServerMetadataUrl: '',
    protocol: 'legacy',
    timeoutStartup: '20000',
    timeoutCatalog: '',
    timeoutExecution: '30000',
    codemode: 'default',
    disabled: input.disabled === true,
  };
};

export const specOfSharedDefinition = (definition: SharedDbDefinition): DbBindingSpec => ({
  alias: definition.alias,
  engine: definition.engine,
  host: definition.host,
  port: definition.port,
  database: definition.database,
  username: definition.username,
  password: definition.password,
  sslMode: definition.sslMode,
  readonly: true,
  dbhubVersion: DEFAULT_DBHUB_VERSION,
  shared: true,
});

export const dsnOfSharedDefinition = (definition: SharedDbDefinition): string =>
  buildDbDsn({
    engine: definition.engine,
    host: definition.host,
    port: definition.port,
    database: definition.database,
    username: definition.username,
    password: definition.password,
    sslMode: definition.sslMode,
  });

export const sharedInputOf = (spec: DbBindingSpec): SharedDbInput => ({
  alias: bindingSlugOf(spec.alias),
  engine: spec.engine,
  host: spec.host.trim(),
  port: spec.port.trim(),
  database: spec.database.trim(),
  username: spec.username,
  password: spec.password,
  sslMode: spec.sslMode,
  tomlReadonly: buildDbhubToml({ ...spec, readonly: true }),
  tomlReadwrite: buildDbhubToml({ ...spec, readonly: false }),
});
```

改造 `buildDbhubMcpDraft` 使用 `packageTagOf`，避免两套版本拼接。

改造会话签名：

```ts
export const bindingSignatureOf = (choice: DbBindingChoice): string =>
  [choice.entryName, choice.spec.readonly ? 'ro' : 'rw', choice.shared ? (choice.revision ?? '') : ''].join('|');

export const dbBindingPromptFor = (input: {
  bindings: readonly DbBindingChoice[];
  primaryName: string | null;
  selectedEntry: string | null;
  announcedKey: string | null;
  template?: string;
  modeLabel?: { readonly: string; readwrite: string };
}): { key: string; text: string } | null => {
  const choice = resolveEffectiveBinding(input.bindings, input.primaryName, input.selectedEntry);
  if (!choice) return null;
  const key = bindingSignatureOf(choice);
  if (key === input.announcedKey) return null;
  return { key, text: buildDbBindingPrompt(choice, input.template, input.modeLabel) };
};
```

- [ ] **Step 4: 更新现有调用与测试**

- `dsn.test.ts` 中 `dbBindingPromptFor` 的参数 `announcedEntry` 改为 `announcedKey`；断言由 `text`/`entryName` 改为 `key`/`text`。
- 其余 `readDbBindingSpec` / `listDbBindings` 单参数调用保持可用（默认空表）。

Run: `bun test packages/ui/src/lib/db-bindings/dsn.test.ts packages/ui/src/lib/db-bindings/dsn.shared.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/lib/db-bindings/dsn.ts packages/ui/src/lib/db-bindings/dsn.test.ts packages/ui/src/lib/db-bindings/dsn.shared.test.ts
git commit -m "feat(ui): resolve shared database bindings"
```

---

### Task 5: 共享定义 store

**Files:**
- Create: `packages/ui/src/stores/useDbSharedStore.ts`
- Test: `packages/ui/src/stores/useDbSharedStore.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `SharedDbDefinition`、`SharedDbInput`。
- Produces: `useDbSharedStore`，状态 `definitionsBySlug`、`loaded`、`loading`、`error`；动作 `ensureLoaded`、`reload`、`createShared`、`updateShared`、`removeShared`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/ui/src/stores/useDbSharedStore.test.ts
import { beforeEach, describe, expect, test } from 'bun:test';

import { useDbSharedStore, type SharedDbInput } from './useDbSharedStore';

const definition = {
  alias: 'orders', engine: 'mysql', host: 'db.local', port: '3306', database: 'orders',
  username: 'u', password: 'p', sslMode: '', version: 1,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  readonlyConfigPath: '/d/orders.readonly.toml', readwriteConfigPath: '/d/orders.readwrite.toml',
};

const input: SharedDbInput = {
  alias: 'orders', engine: 'mysql', host: 'db.local', port: '3306', database: 'orders',
  username: 'u', password: 'p', sslMode: '', tomlReadonly: 'ro', tomlReadwrite: 'rw',
};

beforeEach(() => {
  useDbSharedStore.setState({ definitionsBySlug: {}, loaded: false, loading: false, error: null });
  globalThis.fetch = (async () => new Response('{}', { status: 500 })) as typeof fetch;
});

describe('useDbSharedStore', () => {
  test('loads definitions by alias', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, definitions: [definition] }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
    await useDbSharedStore.getState().reload();
    expect(useDbSharedStore.getState().definitionsBySlug.orders?.host).toBe('db.local');
    expect(useDbSharedStore.getState().loaded).toBe(true);
  });

  test('records a load failure without throwing', async () => {
    await useDbSharedStore.getState().reload();
    expect(useDbSharedStore.getState().loaded).toBe(false);
    expect(useDbSharedStore.getState().error).toBeTruthy();
  });

  test('creates then refreshes the list', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(url)}`);
      if (init?.method === 'POST') return new Response(JSON.stringify({ ok: true, definition }), { status: 200 });
      return new Response(JSON.stringify({ ok: true, definitions: [definition] }), { status: 200 });
    }) as typeof fetch;
    expect(await useDbSharedStore.getState().createShared(input)).toEqual({ ok: true });
    expect(calls).toContain('GET /api/db/shared');
    expect(useDbSharedStore.getState().definitionsBySlug.orders).toBeTruthy();
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun test packages/ui/src/stores/useDbSharedStore.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

```ts
// packages/ui/src/stores/useDbSharedStore.ts
import { create } from 'zustand';

import type { SharedDbDefinition, SharedDbInput } from '@/lib/db-bindings/dsn';
import { runtimeFetch } from '@/lib/runtime-fetch';

export type { SharedDbDefinition, SharedDbInput } from '@/lib/db-bindings/dsn';

type MutationResult = { ok: true } | { ok: false; error: string };

interface DbSharedState {
  definitionsBySlug: Record<string, SharedDbDefinition>;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  ensureLoaded: () => Promise<void>;
  reload: () => Promise<void>;
  createShared: (input: SharedDbInput) => Promise<MutationResult>;
  updateShared: (alias: string, input: SharedDbInput) => Promise<MutationResult>;
  removeShared: (alias: string) => Promise<MutationResult>;
}

const jsonOf = async (response: Response): Promise<Record<string, unknown> | null> =>
  await response.json().catch(() => null) as Record<string, unknown> | null;

export const useDbSharedStore = create<DbSharedState>()((set, get) => ({
  definitionsBySlug: {},
  loaded: false,
  loading: false,
  error: null,

  ensureLoaded: async () => {
    if (get().loaded || get().loading) return;
    await get().reload();
  },

  reload: async () => {
    set({ loading: true, error: null });
    try {
      const response = await runtimeFetch('/api/db/shared');
      const payload = await jsonOf(response);
      const definitions = Array.isArray(payload?.definitions) ? payload.definitions as SharedDbDefinition[] : null;
      if (!response.ok || payload?.ok !== true || !definitions) {
        throw new Error(typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}`);
      }
      set({
        definitionsBySlug: Object.fromEntries(definitions.map((definition) => [definition.alias, definition])),
        loaded: true,
        loading: false,
        error: null,
      });
    } catch (error) {
      set({ loading: false, error: error instanceof Error ? error.message : String(error) });
    }
  },

  createShared: async (input) => {
    const response = await runtimeFetch('/api/db/shared', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const payload = await jsonOf(response);
    if (!response.ok || payload?.ok !== true) {
      return { ok: false, error: typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}` };
    }
    await get().reload();
    return { ok: true };
  },

  updateShared: async (alias, input) => {
    const response = await runtimeFetch(`/api/db/shared/${encodeURIComponent(alias)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const payload = await jsonOf(response);
    if (!response.ok || payload?.ok !== true) {
      return { ok: false, error: typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}` };
    }
    await get().reload();
    return { ok: true };
  },

  removeShared: async (alias) => {
    const response = await runtimeFetch(`/api/db/shared/${encodeURIComponent(alias)}`, { method: 'DELETE' });
    const payload = await jsonOf(response);
    if (!response.ok || payload?.ok !== true) {
      return { ok: false, error: typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}` };
    }
    await get().reload();
    return { ok: true };
  },
}));
```

- [ ] **Step 4: 运行测试**

Run: `bun test packages/ui/src/stores/useDbSharedStore.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/stores/useDbSharedStore.ts packages/ui/src/stores/useDbSharedStore.test.ts
git commit -m "feat(ui): add shared database store"
```

---

### Task 6: 抽取共用连接表单与弹窗

**Files:**
- Create: `packages/ui/src/components/sections/database/DbConnectionFields.tsx`
- Create: `packages/ui/src/components/sections/database/BindingDialog.tsx`
- Modify: `packages/ui/src/components/sections/database/DatabasePage.tsx`（移除内联 `BindingDialog` 与 `runTestConnection`，改为导入）

**Interfaces:**
- Produces:
  - `interface DbConnectionFieldsProps { draft; patch; dsnText; onDsnChange; parseNote; dsnInvalid; revealPassword; onToggleReveal; aliasError; portInvalid; existingAliases; showReadonly; showPrimary; makePrimary; onMakePrimaryChange; aliasLocked; npmRegistry; }`
  - `interface BindingDialogProps { open; mode: 'local' | 'shared'; spec; existingName; existingAliases; directory; npmRegistry; isPrimary; showPrimarySwitch; aliasLocked?; onSave: (spec: DbBindingSpec) => Promise<{ ok: true } | { ok: false; error: string }>; onClose: () => void; }`
- `BindingDialog` 内部保留 DSN 粘贴解析、测试连接、字段校验、保存按钮。页面只提供 `onSave`。

- [ ] **Step 1: 移动现有实现**

把 `DatabasePage.tsx` 中的 `SSL_DEFAULT`、`ENGINE_LABELS`、`TestState`、`runTestConnection`、`BindingDialogProps`、`BindingDialog` 整体移到 `BindingDialog.tsx`，并拆出字段区到 `DbConnectionFields.tsx`。字段区包含：DSN 粘贴框与解析提示、引擎按钮、别名/host/port/库/用户/密码/SSL 网格、只读开关（`showReadonly`）、primary 开关（`showPrimary`）、高级版本区、registry 提示。

- [ ] **Step 2: 增加共享模式，保留本地行为**

`BindingDialog` 原有 props 不变，新增：

```ts
mode?: 'local' | 'shared';
onSave?: (spec: DbBindingSpec) => Promise<{ ok: true } | { ok: false; error: string }>;
aliasLocked?: boolean;
showReadonly?: boolean; // 默认 true；共享模式传 false
```

`handleSave` 在 `onSave` 存在时走回调：

```tsx
const handleSave = async () => {
  if (saving) return;
  if (!ensureComplete()) return;
  const targetName = bindingNameOf(draft.alias);
  const taken = existingAliases.some((alias) => bindingNameOf(alias) === targetName);
  if (taken && existingName !== targetName) {
    toast.error(t('settings.db.dialog.nameTaken'));
    return;
  }
  setSaving(true);
  try {
    if (onSave) {
      const result = await onSave(draft);
      if (!result.ok) throw new Error(result.error);
      toast.success(t(mode === 'shared' ? 'settings.sharedDb.toast.saved' : 'settings.db.toast.saved', { name: targetName }));
      onClose();
      return;
    }
    // …以下完全是现有的本地保存逻辑（写 TOML → createMcp/updateMcp → 处理 primary），原样保留
  } catch (error) {
    toast.error(t(mode === 'shared' ? 'settings.sharedDb.toast.saveFailed' : 'settings.db.toast.saveFailed'), {
      description: error instanceof Error ? error.message : undefined,
    });
  } finally {
    setSaving(false);
  }
};
```

- 只有 `showReadonly !== false` 时渲染只读开关；共享模式下该开关隐藏，因为两种模式都在共享定义里。
- `aliasLocked` 为真时给名称输入框加 `disabled`。
- 测试连接仍用 `buildDbhubToml({ ...draft, readonly: true })`，共享模式也测只读配置。

- [ ] **Step 3: 运行类型检查与现有测试**

Run: `bun run --cwd packages/ui type-check`
Expected: PASS。

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/lib/db-bindings packages/ui/src/stores`
Expected: 仅既有基线失败。

- [ ] **Step 4: 提交**

```bash
git add packages/ui/src/components/sections/database/DbConnectionFields.tsx packages/ui/src/components/sections/database/BindingDialog.tsx packages/ui/src/components/sections/database/DatabasePage.tsx
git commit -m "refactor(ui): extract the database binding dialog"
```

---

### Task 7: 共享数据库页与页面注册

**Files:**
- Create: `packages/ui/src/components/sections/database/SharedDatabasesPage.tsx`
- Modify: `packages/ui/src/lib/settings/metadata.ts`、`packages/ui/src/lib/settings/pageTitle.ts`、`packages/ui/src/components/views/SettingsView.tsx`
- Modify: `packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts`（en/zh-CN 完整，其余回退 en）

**Interfaces:**
- Consumes: Task 5 store、Task 6 `BindingDialog`、Task 4 `specOfSharedDefinition` / `sharedInputOf`。
- Produces: `SharedDatabasesPage`；slug `shared-databases`。

- [ ] **Step 1: 注册页面**

`metadata.ts`：在 `SettingsPageSlug` union 加 `'shared-databases'`；在 `databases` 条目后加：

```ts
{
  slug: 'shared-databases',
  title: 'Shared databases',
  group: 'opencode',
  kind: 'single',
  keywords: ['shared', 'global', 'database', 'databases', 'mysql', 'postgres', 'postgresql', 'dbhub', 'reuse', 'projects'],
},
```

`pageTitle.ts`：加 `'shared-databases': 'settings.page.sharedDatabases.title'`。

`SettingsView.tsx`：import `SharedDatabasesPage`，在 `case 'databases'` 后加：

```tsx
case 'shared-databases':
  return <SharedDatabasesPage />;
```

- [ ] **Step 2: 写页面**

```tsx
// packages/ui/src/components/sections/database/SharedDatabasesPage.tsx
export const SharedDatabasesPage: React.FC = () => {
  const { t } = useI18n();
  const definitionsBySlug = useDbSharedStore((state) => state.definitionsBySlug);
  const loaded = useDbSharedStore((state) => state.loaded);
  const error = useDbSharedStore((state) => state.error);
  const ensureLoaded = useDbSharedStore((state) => state.ensureLoaded);
  const createShared = useDbSharedStore((state) => state.createShared);
  const updateShared = useDbSharedStore((state) => state.updateShared);
  const removeShared = useDbSharedStore((state) => state.removeShared);
  const [search, setSearch] = React.useState('');
  const [dialog, setDialog] = React.useState<{ definition: SharedDbDefinition | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<SharedDbDefinition | null>(null);
  const [deleteConfirm, setDeleteConfirm] = React.useState('');
  const [deleting, setDeleting] = React.useState(false);

  React.useEffect(() => { void ensureLoaded(); }, [ensureLoaded]);

  const definitions = React.useMemo(() => {
    const query = search.trim().toLowerCase();
    return Object.values(definitionsBySlug)
      .filter((definition) => !query
        || definition.alias.includes(query)
        || definition.host.toLowerCase().includes(query)
        || definition.database.toLowerCase().includes(query))
      .sort((left, right) => left.alias.localeCompare(right.alias));
  }, [definitionsBySlug, search]);

  const handleSave = async (draft: DbBindingSpec) => {
    const input = sharedInputOf(draft);
    const result = dialog?.definition
      ? await updateShared(dialog.definition.alias, input)
      : await createShared(input);
    return result.ok ? { ok: true as const } : { ok: false as const, error: result.error };
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const result = await removeShared(deleteTarget.alias);
    setDeleting(false);
    if (!result.ok) {
      toast.error(t('settings.sharedDb.toast.deleteFailed'), { description: result.error });
      return;
    }
    toast.success(t('settings.sharedDb.toast.deleted', { name: deleteTarget.alias }));
    setDeleteTarget(null);
    setDeleteConfirm('');
  };

  return (
    <SettingsPageLayout title={t('settings.page.sharedDatabases.title')} namedBySidebar>
      <SettingsCardToolbar
        search={{ value: search, onChange: setSearch, placeholder: t('settings.sharedDb.grid.searchPlaceholder') }}
        actions={<span className="typography-micro text-muted-foreground">{t('settings.sharedDb.grid.scopeHint')}</span>}
      />
      {error ? <p className="pb-3 typography-meta text-destructive">{t('settings.sharedDb.toast.loadFailed', { detail: error })}</p> : null}
      {loaded && definitions.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.sharedDb.grid.empty')}</p>
      ) : null}
      <div className={SETTINGS_CARD_GRID_CLASS}>
        <SettingsAddCard label={t('settings.sharedDb.grid.addTitle')} hint={t('settings.sharedDb.grid.addHint')} onClick={() => setDialog({ definition: null })} settingsItem="db.shared.create" />
        {definitions.map((definition) => (
          <SettingsCard
            key={definition.alias}
            icon={<SettingsCardIcon name="database-2" />}
            title={definition.alias}
            subtitle={`${definition.host}:${definition.port}/${definition.database}`}
            badges={(
              <>
                <SettingsCardChip>{definition.engine === 'mysql' ? 'MySQL' : 'PostgreSQL'}</SettingsCardChip>
                <SettingsCardPill tone="info">{t('settings.sharedDb.grid.globalBadge')}</SettingsCardPill>
              </>
            )}
            footer={<SettingsCardChip>{t('settings.sharedDb.grid.updatedAt', { time: relativeTimeOf(definition.updatedAt) })}</SettingsCardChip>}
            onOpen={() => setDialog({ definition })}
            actionsLabel={t('settings.mcp.grid.actionsAria', { name: definition.alias })}
            actions={[
              { label: t('settings.sharedDb.grid.action.edit'), icon: 'edit', onSelect: () => setDialog({ definition }) },
              { label: t('settings.common.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => setDeleteTarget(definition) },
            ]}
          />
        ))}
      </div>

      {dialog ? (
        <BindingDialog
          open
          mode="shared"
          spec={dialog.definition ? specOfSharedDefinition(dialog.definition) : emptySpec()}
          existingName={dialog.definition?.alias ?? null}
          existingAliases={Object.keys(definitionsBySlug)}
          directory={null}
          npmRegistry={useUIStore.getState().npmRegistry}
          isPrimary={false}
          showPrimarySwitch={false}
          aliasLocked={dialog.definition !== null}
          onSave={handleSave}
          onClose={() => setDialog(null)}
        />
      ) : null}

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && !deleting) { setDeleteTarget(null); setDeleteConfirm(''); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.sharedDb.deleteDialog.title', { name: deleteTarget?.alias ?? '' })}</DialogTitle>
            <DialogDescription>{t('settings.sharedDb.deleteDialog.description')}</DialogDescription>
          </DialogHeader>
          <Input
            value={deleteConfirm}
            onChange={(event) => setDeleteConfirm(event.target.value)}
            placeholder={deleteTarget?.alias ?? ''}
            aria-label={t('settings.sharedDb.deleteDialog.confirmLabel')}
          />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => { setDeleteTarget(null); setDeleteConfirm(''); }} disabled={deleting}>
              {t('settings.common.actions.cancel')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleDelete()}
              disabled={deleting || deleteConfirm.trim() !== (deleteTarget?.alias ?? '')}
            >
              {t('settings.sharedDb.deleteDialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsPageLayout>
  );
};
```

`emptySpec()` 从 `DatabasePage` 抽到 `database/bindingSpec.ts`（导出 `emptySpec`、`ENGINE_LABELS`、`SSL_DEFAULT`），供两页共用。`relativeTimeOf` 用 `Intl.RelativeTimeFormat` 或直接显示 `updatedAt.slice(0,10)`；实现时选最简单的本地格式化，不引入依赖。

- [ ] **Step 3: 补 i18n**

在 `db-bindings.i18n.ts` 的 `en` 与 `zh-CN` 中加入 Task 7/8/9/10 需要的全部键（见“i18n 键清单”）。其它 locale 不强制补齐，运行时回退英文。

i18n 键清单（en 值按语义填，zh-CN 同步翻译）：

```
settings.page.sharedDatabases.title
settings.sharedDb.grid.empty
settings.sharedDb.grid.addTitle
settings.sharedDb.grid.addHint
settings.sharedDb.grid.globalBadge
settings.sharedDb.grid.scopeHint
settings.sharedDb.grid.updatedAt
settings.sharedDb.grid.searchPlaceholder
settings.sharedDb.grid.action.edit
settings.sharedDb.dialog.description
settings.sharedDb.toast.loadFailed
settings.sharedDb.toast.saved
settings.sharedDb.toast.saveFailed
settings.sharedDb.toast.deleted
settings.sharedDb.toast.deleteFailed
settings.sharedDb.deleteDialog.title
settings.sharedDb.deleteDialog.description
settings.sharedDb.deleteDialog.confirmLabel
settings.sharedDb.deleteDialog.confirm
settings.sharedDb.project.sectionTitle
settings.sharedDb.project.sectionHint
settings.sharedDb.project.enable
settings.sharedDb.project.badge
settings.sharedDb.project.action.editShared
settings.sharedDb.project.action.reload
settings.sharedDb.project.action.disable
settings.sharedDb.project.action.enable
settings.sharedDb.project.action.remove
settings.sharedDb.project.action.readonly
settings.sharedDb.project.action.readwrite
settings.sharedDb.project.action.saveAsShared
settings.sharedDb.project.staleBadge
settings.sharedDb.project.missingDefinition
settings.sharedDb.project.missingConfig
settings.sharedDb.project.fixPointer
settings.sharedDb.project.unavailable
settings.sharedDb.project.retry
settings.sharedDb.enable.title
settings.sharedDb.enable.description
settings.sharedDb.enable.modeLabel
settings.sharedDb.enable.versionLabel
settings.sharedDb.enable.confirm
settings.sharedDb.toast.enabled
settings.sharedDb.toast.enabledFailed
settings.sharedDb.toast.nameConflict
settings.sharedDb.toast.disabled
settings.sharedDb.toast.removed
settings.sharedDb.toast.reloaded
settings.sharedDb.toast.fixFailed
settings.sharedDb.toast.saveAsSharedIdentical
settings.sharedDb.toast.saveAsSharedConflict
settings.mcp.grid.scope.sharedPointer
```

- [ ] **Step 4: 运行类型检查**

Run: `bun run --cwd packages/ui type-check`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/sections/database/SharedDatabasesPage.tsx packages/ui/src/components/sections/database/bindingSpec.ts packages/ui/src/lib/settings/metadata.ts packages/ui/src/lib/settings/pageTitle.ts packages/ui/src/components/views/SettingsView.tsx packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts
git commit -m "feat(ui): add the shared databases page"
```

---

### Task 8: 项目数据库页共享集成

**Files:**
- Create: `packages/ui/src/components/sections/database/SharedPointerDialog.tsx`
- Create: `packages/ui/src/components/sections/database/EnableSharedBindingDialog.tsx`
- Modify: `packages/ui/src/components/sections/database/DatabasePage.tsx`
- Test: `packages/ui/src/components/sections/database/databaseShared.logic.test.ts`（纯函数部分）

**Interfaces:**
- Consumes: Task 4/5/6/7 的 helper、store、dialog。
- Produces: 项目页的共享库区块、共享卡片动作、失效卡片、保存为共享。

- [ ] **Step 1: 纯逻辑测试**

```ts
// packages/ui/src/components/sections/database/databaseShared.logic.test.ts
import { describe, expect, test } from 'bun:test';

import { isSharedPointerStale, sharedDefinitionsToEnable } from './databaseSharedLogic';

describe('database shared logic', () => {
  test('lists definitions that have no project pointer yet', () => {
    const definitions = [{ alias: 'a' }, { alias: 'b' }];
    expect(sharedDefinitionsToEnable(definitions as never, [])).toHaveLength(2);
    expect(sharedDefinitionsToEnable(definitions as never, [{ name: 'dbhub-a', environment: { OPENCHAMBER_DB_SHARED: 'a' } }] as never))
      .toEqual([{ alias: 'b' }]);
  });

  test('marks a pointer stale when its revision differs from the definition', () => {
    expect(isSharedPointerStale({ environment: { OPENCHAMBER_DB_REVISION: 'old' } } as never, { updatedAt: 'new' } as never)).toBe(true);
    expect(isSharedPointerStale({ environment: { OPENCHAMBER_DB_REVISION: 'same' } } as never, { updatedAt: 'same' } as never)).toBe(false);
  });
});
```

- [ ] **Step 2: 实现纯逻辑**

```ts
// packages/ui/src/components/sections/database/databaseSharedLogic.ts
import { sharedSlugOfServer } from '@/lib/db-bindings/dsn';
import type { SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

export const sharedDefinitionsToEnable = (
  definitions: readonly SharedDbDefinition[],
  servers: readonly McpServerWithScope[],
): SharedDbDefinition[] => {
  const enabled = new Set(servers.map(sharedSlugOfServer).filter((slug): slug is string => slug !== null));
  return definitions.filter((definition) => !enabled.has(definition.alias));
};

export const isSharedPointerStale = (
  server: McpServerWithScope,
  definition: SharedDbDefinition,
): boolean => {
  const revision = server.environment?.OPENCHAMBER_DB_REVISION;
  return typeof revision === 'string' && revision !== definition.updatedAt;
};
```

- [ ] **Step 3: 实现两个弹窗**

`EnableSharedBindingDialog`：props `{ definition; open; onClose; onConfirm: (input: { readonly: boolean; version: string }) => Promise<void> }`；正文显示 `host:port/db`，模式用两个 Button（只读/读写），版本用 `Input`（默认 `DEFAULT_DBHUB_VERSION`）。

`SharedPointerDialog`：props `{ server; definition; stale; onClose; onSwitchMode; onReload; onDisable; onRemove; onEditShared }`；显示连接字段（来自 `definition`）、当前模式、stale 提示，按钮按动作调用。

- [ ] **Step 4: 改造 DatabasePage**

新增 imports 与状态：

```tsx
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import { sharedSlugOfServer, sharedModeOfServer, sharedRevisionOfServer, dbhubVersionOfServer, buildSharedPointerDraft, specOfSharedDefinition, sharedInputOf, dsnOfSharedDefinition } from '@/lib/db-bindings/dsn';
import { EnableSharedBindingDialog } from './EnableSharedBindingDialog';
import { SharedPointerDialog } from './SharedPointerDialog';
import { isSharedPointerStale, sharedDefinitionsToEnable } from './databaseSharedLogic';
```

在 `DatabasePage` 内：

```tsx
const sharedBySlug = useDbSharedStore((state) => state.definitionsBySlug);
const ensureShared = useDbSharedStore((state) => state.ensureLoaded);
const createShared = useDbSharedStore((state) => state.createShared);
React.useEffect(() => { void ensureShared(); }, [ensureShared]);

const sharedDefinitions = React.useMemo(() => Object.values(sharedBySlug), [sharedBySlug]);
const availableShared = React.useMemo(
  () => sharedDefinitionsToEnable(sharedDefinitions, servers),
  [sharedDefinitions, servers],
);
```

卡片循环改为：

```tsx
{servers.map((server) => {
  const sharedSlug = sharedSlugOfServer(server);
  const sharedDefinition = sharedSlug ? sharedBySlug[sharedSlug] : null;
  const broken = sharedSlug !== null && !sharedDefinition;
  const spec = readDbBindingSpec(server, sharedBySlug);
  const enabled = server.disabled !== true;
  const isPrimary = effectivePrimary === server.name;
  if (broken) {
    return (
      <SettingsCard
        key={server.name}
        icon={<SettingsCardIcon name="database-2" />}
        title={sharedSlug ?? server.name}
        subtitle={t('settings.sharedDb.project.missingDefinition')}
        badges={<SettingsCardPill tone="error">{t('settings.sharedDb.project.missingDefinition')}</SettingsCardPill>}
        actions={[
          { label: t('settings.sharedDb.project.action.remove'), icon: 'delete-bin', destructive: true, onSelect: () => void handleRemoveShared(server) },
          { label: t('settings.sharedDb.project.action.editShared'), icon: 'external-link', onSelect: () => goToSharedPage() },
        ]}
        actionsLabel={t('settings.mcp.grid.actionsAria', { name: server.name })}
      />
    );
  }
  if (sharedDefinition) {
    const stale = isSharedPointerStale(server, sharedDefinition);
    return (
      <SettingsCard
        key={server.name}
        icon={<SettingsCardIcon name="database-2" />}
        title={sharedDefinition.alias}
        subtitle={`${sharedDefinition.host}:${sharedDefinition.port}/${sharedDefinition.database}`}
        badges={(
          <>
            <SettingsCardChip>{sharedDefinition.engine === 'mysql' ? 'MySQL' : 'PostgreSQL'}</SettingsCardChip>
            <SettingsCardChip>{t('settings.sharedDb.project.badge')}</SettingsCardChip>
            {stale ? <SettingsCardPill tone="warning">{t('settings.sharedDb.project.staleBadge')}</SettingsCardPill> : null}
            <StatusPill status={mcpStatus[server.name]?.status.status} enabled={enabled} />
          </>
        )}
        muted={!enabled}
        footer={<>{sharedModeOfServer(server) === 'readonly' ? t('settings.db.grid.readonly') : t('settings.db.grid.readwrite')}<SettingsCardChip>{t('settings.sharedDb.project.badge')}</SettingsCardChip></>}
        onOpen={() => setSharedPointerTarget(server.name)}
        actionsLabel={t('settings.mcp.grid.actionsAria', { name: server.name })}
        actions={[
          ...(stale ? [{ label: t('settings.sharedDb.project.action.reload'), icon: 'refresh' as const, onSelect: () => void handleReloadShared(server) }] : []),
          { label: t('settings.sharedDb.project.action.editShared'), icon: 'edit', onSelect: () => setSharedPointerTarget(server.name) },
          { label: t('settings.sharedDb.project.action.remove'), icon: 'delete-bin', destructive: true, onSelect: () => void handleRemoveShared(server) },
        ]}
      />
    );
  }
  // …原有本地绑定卡片逻辑
})}
```

共享库区块放在主网格后：

```tsx
{availableShared.length > 0 ? (
  <section className="pt-6">
    <h3 className="typography-ui-label font-medium">{t('settings.sharedDb.project.sectionTitle')}</h3>
    <p className="pb-3 typography-micro text-muted-foreground">{t('settings.sharedDb.project.sectionHint')}</p>
    <div className={SETTINGS_CARD_GRID_CLASS}>
      {availableShared.map((definition) => (
        <SettingsCard
          key={definition.alias}
          icon={<SettingsCardIcon name="database-2" />}
          title={definition.alias}
          subtitle={`${definition.host}:${definition.port}/${definition.database}`}
          badges={<SettingsCardChip>{t('settings.sharedDb.grid.globalBadge')}</SettingsCardChip>}
          actions={[{ label: t('settings.sharedDb.project.enable'), icon: 'add', onSelect: () => setEnableTarget(definition.alias) }]}
          actionsLabel={t('settings.mcp.grid.actionsAria', { name: definition.alias })}
        />
      ))}
    </div>
  </section>
) : null}
```

动作实现：

```tsx
const handleEnableShared = async (definition: SharedDbDefinition, mode: 'readonly' | 'readwrite', version: string) => {
  const name = bindingNameOf(definition.alias);
  const existing = servers.find((entry) => entry.name === name);
  if (existing) {
    // Re-enabling the same pointer is idempotent; a local binding or a pointer
    // to another slug owns the name and must be resolved by the user.
    if (sharedSlugOfServer(existing) !== definition.alias) {
      toast.error(t('settings.sharedDb.toast.nameConflict', { name }));
      return;
    }
    if (existing.disabled === true) {
      const updated = await updateMcp(name, { disabled: false }, settingsDirectory);
      if (!updated.ok) {
        toast.error(t('settings.sharedDb.toast.enabledFailed'), { description: updated.message });
        return;
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
    }
    toast.success(t('settings.sharedDb.toast.enabled', { name: definition.alias }));
    setEnableTarget(null);
    return;
  }
  const draft = buildSharedPointerDraft({
    alias: definition.alias,
    version,
    readonly: mode === 'readonly',
    configPath: mode === 'readonly' ? definition.readonlyConfigPath : definition.readwriteConfigPath,
    revision: definition.updatedAt,
    npmRegistry: npmRegistry || null,
  });
  const result = await createMcp(draft, settingsDirectory);
  if (!result.ok) {
    toast.error(t('settings.sharedDb.toast.enabledFailed'), { description: result.message });
    return;
  }
  await loadMcpConfigs({ force: true, directory: settingsDirectory });
  toast.success(t('settings.sharedDb.toast.enabled', { name: definition.alias }));
  setEnableTarget(null);
};

const handleSwitchSharedMode = async (server: McpServerWithScope, definition: SharedDbDefinition) => {
  const next = sharedModeOfServer(server) === 'readonly' ? 'readwrite' : 'readonly';
  const draft = buildSharedPointerDraft({
    alias: definition.alias,
    version: dbhubVersionOfServer(server),
    readonly: next === 'readonly',
    configPath: next === 'readonly' ? definition.readonlyConfigPath : definition.readwriteConfigPath,
    revision: sharedRevisionOfServer(server) ?? definition.updatedAt,
    npmRegistry: npmRegistry || null,
    disabled: server.disabled === true,
  });
  const result = await updateMcp(server.name, draft, settingsDirectory);
  if (!result.ok) { toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.message }); return; }
  await loadMcpConfigs({ force: true, directory: settingsDirectory });
  toast.success(t(next === 'readonly' ? 'settings.sharedDb.toast.readonly' : 'settings.sharedDb.toast.readwrite'));
};

const handleReloadShared = async (server: McpServerWithScope, definition: SharedDbDefinition) => {
  const environment = { ...(server.environment ?? {}), OPENCHAMBER_DB_REVISION: definition.updatedAt };
  const result = await updateMcp(server.name, { environment: envRecordToArray(environment) }, settingsDirectory);
  if (!result.ok) { toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.message }); return; }
  await loadMcpConfigs({ force: true, directory: settingsDirectory });
  toast.success(t('settings.sharedDb.toast.reloaded'));
};

const handleRemoveShared = async (server: McpServerWithScope) => {
  const result = await deleteMcp(server.name, settingsDirectory);
  if (!result.ok) { toast.error(t('settings.db.toast.deleteFailed')); return; }
  if (effectivePrimary === server.name) await setPrimary(settingsDirectory, null);
  await loadMcpConfigs({ force: true, directory: settingsDirectory });
  toast.success(t('settings.sharedDb.toast.removed', { name: server.name }));
};

const handleSaveAsShared = async (spec: DbBindingSpec) => {
  const input = sharedInputOf(spec);
  const existing = sharedBySlug[input.alias];
  if (existing) {
    if (dsnOfSharedDefinition(existing) !== buildDbDsn(spec)) {
      toast.error(t('settings.sharedDb.toast.saveAsSharedConflict'));
      return;
    }
  } else {
    const created = await createShared(input);
    if (!created.ok) { toast.error(t('settings.sharedDb.toast.saveFailed'), { description: created.error }); return; }
  }
  const definition = useDbSharedStore.getState().definitionsBySlug[input.alias] ?? existing;
  if (!definition) return;
  const server = servers.find((entry) => entry.name === bindingNameOf(input.alias));
  if (!server) return;
  const draft = buildSharedPointerDraft({
    alias: definition.alias,
    version: dbhubVersionOfServer(server),
    readonly: spec.readonly,
    configPath: spec.readonly ? definition.readonlyConfigPath : definition.readwriteConfigPath,
    revision: definition.updatedAt,
    npmRegistry: npmRegistry || null,
  });
  const updated = await updateMcp(server.name, draft, settingsDirectory);
  if (!updated.ok) { toast.error(t('settings.db.toast.saveFailed'), { description: updated.message }); return; }
  await removeBindingToml(server.name, settingsDirectory);
  await loadMcpConfigs({ force: true, directory: settingsDirectory });
  toast.success(t(existing ? 'settings.sharedDb.toast.saveAsSharedIdentical' : 'settings.sharedDb.toast.saved'));
};
```

- [ ] **Step 5: 挂载弹窗与“保存为共享”动作**

- 本地卡片菜单加 `{ label: t('settings.sharedDb.project.action.saveAsShared'), icon: 'link', onSelect: () => void handleSaveAsShared(readDbBindingSpec(server) ?? emptySpec()) }`。
- 渲染 `EnableSharedBindingDialog`（`enableTarget`）与 `SharedPointerDialog`（`sharedPointerTarget`）。
- 失效卡片“前往共享库”用 `useUIStore.getState().setSettingsPage('shared-databases')`（按现有导航 API 调整）。

- [ ] **Step 6: 运行测试与类型检查**

Run: `bun test packages/ui/src/components/sections/database/databaseShared.logic.test.ts`
Run: `bun run --cwd packages/ui type-check`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add packages/ui/src/components/sections/database/DatabasePage.tsx packages/ui/src/components/sections/database/SharedPointerDialog.tsx packages/ui/src/components/sections/database/EnableSharedBindingDialog.tsx packages/ui/src/components/sections/database/databaseSharedLogic.ts packages/ui/src/components/sections/database/databaseShared.logic.test.ts
git commit -m "feat(ui): enable shared databases per project"
```

---

### Task 9: 调用点合并共享表与会话签名

**Files:**
- Modify: `packages/ui/src/components/chat/composer/ui/SessionDbBindingPicker.tsx`
- Modify: `packages/ui/src/components/chat/composer/input/useComposerSubmission.ts`
- Modify: `packages/ui/src/components/chat/markdown/SqlExecute.tsx`
- Test: `packages/ui/src/components/chat/markdown/MarkdownCode.sqlExecute.test.tsx`（如有签名相关断言则更新）

**Interfaces:**
- Consumes: Task 4/5。
- Produces: 三个调用点都传 `sharedBySlug` 并 `ensureLoaded`；`dbBindingPromptFor` 返回 `{ key, text }`。

- [ ] **Step 1: Picker**

```tsx
const sharedBySlug = useDbSharedStore((state) => state.definitionsBySlug);
const ensureShared = useDbSharedStore((state) => state.ensureLoaded);
React.useEffect(() => { void ensureShared(); }, [ensureShared]);
const bindings = React.useMemo(() => listDbBindings(allServers, sharedBySlug), [allServers, sharedBySlug]);
```

- [ ] **Step 2: Composer**

在 hook 内加：

```ts
const sharedBySlug = useDbSharedStore((state) => state.definitionsBySlug);
const ensureShared = useDbSharedStore((state) => state.ensureLoaded);
React.useEffect(() => { void ensureShared(); }, [ensureShared]);
```

发送前：

```ts
const bindings = listDbBindings(selectMcpServersForDirectory(useMcpConfigStore.getState(), sendDirectory), sharedBySlug);
const note = dbBindingPromptFor({
  bindings,
  primaryName: ...,
  selectedEntry: ...,
  announcedKey: currentSessionId ? (bindingStore.announcedBySession[currentSessionId] ?? null) : null,
  template: ...,
  modeLabel: ...,
});
if (note && currentSessionId) bindingStore.markAnnounced(currentSessionId, note.key);
```

- [ ] **Step 3: SQL 执行 hook**

```tsx
const sharedBySlug = useDbSharedStore((state) => state.definitionsBySlug);
const ensureShared = useDbSharedStore((state) => state.ensureLoaded);
React.useEffect(() => { void ensureShared(); }, [ensureShared]);
const bindings = React.useMemo(() => listDbBindings(allServers, sharedBySlug), [allServers, sharedBySlug]);
```

- [ ] **Step 4: 运行相关测试**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/markdown packages/ui/src/components/chat/composer packages/ui/src/lib/db-bindings packages/ui/src/stores`
Expected: 只有既有基线失败。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/chat/composer/ui/SessionDbBindingPicker.tsx packages/ui/src/components/chat/composer/input/useComposerSubmission.ts packages/ui/src/components/chat/markdown/SqlExecute.tsx
git commit -m "feat(ui): carry shared bindings into sessions and SQL execution"
```

---

### Task 10: MCP 页共享指针标记

**Files:**
- Modify: `packages/ui/src/components/sections/mcp/McpGrid.tsx`
- i18n: `settings.mcp.grid.scope.sharedPointer`

- [ ] **Step 1: 实现**

在 `McpGrid.tsx` 引入：

```ts
import { isSharedBindingPointer } from '@/lib/db-bindings/dsn';
```

卡片 `badges` 中加：

```tsx
{isSharedBindingPointer(server) ? (
  <SettingsCardChip>{t('settings.mcp.grid.scope.sharedPointer')}</SettingsCardChip>
) : null}
```

- [ ] **Step 2: 类型检查**

Run: `bun run --cwd packages/ui type-check`
Expected: PASS。

- [ ] **Step 3: 提交**

```bash
git add packages/ui/src/components/sections/mcp/McpGrid.tsx packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts
git commit -m "feat(ui): mark shared database pointers in the MCP grid"
```

---

### Task 11: 全量验证

- [ ] **Step 1: 类型检查**

```bash
bun run --cwd packages/ui type-check
bun run --cwd packages/web type-check:server
```
Expected: 全绿。

- [ ] **Step 2: Lint**

```bash
bun run --cwd packages/ui lint
bun run --cwd packages/web lint:server
```
Expected: 全绿（或仅既有告警）。

- [ ] **Step 3: server 单元与路由**

```bash
cd packages/web && bunx vitest run server/lib/db
```
Expected: PASS（含 Task 1/2/3 新测试与既有 db 测试）。

- [ ] **Step 4: UI 受影响子集（隔离运行）**

```bash
node scripts/run-isolated-tests.mjs packages/ui/src/lib/db-bindings packages/ui/src/stores packages/ui/src/components/sections/database packages/ui/src/components/chat/composer/ui packages/ui/src/components/chat/markdown
```
Expected: 新测试全过；失败只允许落在 memory 的既有基线内。

- [ ] **Step 5: 端到端**

```bash
cd packages/web && OPENCHAMBER_DB_E2E=1 bunx vitest run server/lib/db/db-execute.e2e.test.ts
```
Expected: PASS（若环境缺 SQLite/dbhub，记录实际输出并确认是环境缺失而非代码失败；必要时先 `npx -y @bytebase/dbhub --help` 预热缓存）。

- [ ] **Step 6: 失败对照**

若 UI 子集出现新失败，按“基线文件名单”逐项确认；只有名单外失败才修。对照 `ui-suite-baseline-failures` memory 的 2026-12-01 记录。

- [ ] **Step 7: 提交修正（如有）**

```bash
git add -A
git commit -m "test: verify shared database bindings"
```

---

### Task 12: 合并 main 并推送 fork

**Files:** 无代码改动。

- [ ] **Step 1: 确认工作区干净**

```bash
git status --short
git log --oneline main..HEAD
```
Expected: 无未提交改动；提交列表为本计划的提交。

- [ ] **Step 2: 切到主工作区的 main 并合并**

主 checkout 在 `D:/Code/openchamber`（`git worktree list` 显示 `main`）：

```bash
git -C D:/Code/openchamber status --short
git -C D:/Code/openchamber checkout main
git -C D:/Code/openchamber merge --no-ff Meiuxs/数据库多个项目共享
```

Expected: 合并成功，无冲突。若主工作区有与本次无关的未提交文件，不要带上；先确认它们的状态，不要 `git add -A`。

- [ ] **Step 3: 主工作区复查**

```bash
cd D:/Code/openchamber
bun run --cwd packages/ui type-check
bun run --cwd packages/web type-check:server
```
Expected: 全绿。

- [ ] **Step 4: 推送 fork main**

```bash
git -C D:/Code/openchamber push fork main
```
Expected: 推送成功。

- [ ] **Step 5: 报告**

输出：提交范围、测试命令与结果、合并提交 SHA、推送结果；若 e2e 因环境跳过，明确说明。

---

## 执行方式

用户目标已指定：**在当前会话由我逐任务实现（Native）**，并在实现后按 Task 11/12 验证、合并 main、推送 fork。

---

## 2026-12-16 实现校正

本计划是原始设计记录；以下行为以最终实现与设计文档 §5.3–5.5、§8.1 为准：

- 共享 store 实际状态/动作名为 `definitionsBySlug`、`problems`、`loaded`、`loading`、`error` 和 `ensureLoaded`、`reload`、`createShared`、`updateShared`、`removeShared`、`resetForRuntimeSwitch`（没有 `loadShared`/`refresh`）。并发加载共享同一个 Promise，失败不标记 `loaded`，运行时切换清空状态。
- 共享页组件文件为 `SharedLibraryView.tsx`；项目页和共享页共用 `BindingDialog.tsx`、`DbConnectionFields.tsx`。
- 共享写路径：共享目录必须绝对且目录名为 `dbhub-shared`（非符号链接）；目标文件不能是符号链接；同一 slug 串行写入；临时文件名唯一；写入失败按快照回滚两份 TOML 与 JSON；TOML 做结构校验并校对 `readonly` 模式。
- `projectIds: []` 与缺省等价，持久化时归一化为不写该字段；服务端上限 200 个、单个 512 字符并去重。
- 服务端 `/api/db/*` 对非本地目录（node 节点路径、隔离空间路径）拒绝；node/space 项目不能启用或分发共享库。
- i18n 覆盖全部 17 个 locale，并有 parity 测试禁止以英文默认值掩盖缺失键。
- 路由响应统一 `Cache-Control: no-store`，`/api/db` 跳过全局 urlencoded 解析并强制 JSON 内容类型与路由级体积上限。
