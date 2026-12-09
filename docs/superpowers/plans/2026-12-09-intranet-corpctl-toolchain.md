# 内网系统接入工具链（corpctl + Skill + 离线交付）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个普通用户即可安装和运行的 `corpctl` 参考实现、配套内网接入 Skill，以及把两者纳入用户态离线包的打包/安装/校验链路，并用真实测试结果生成验收报告与执行报告。

**Architecture:** 新增独立工具包 `tools/corpctl`，用 Node ESM 实现“注册表 → OS 凭据库 → 通用 HTTP adapter → JSON 信封 + 审计”的分层 CLI；注册表描述系统、资源、路径模板、分页和鉴权，不把任何系统逻辑写进 CLI。接入方法写成随包 Skill；离线脚本新增 corpctl tarball、注册表模板、Skill 清单和打包后校验，安装脚本按用户级 npm 前缀安装并验证 `corpctl --version`。

**Tech Stack:** Node.js 24.14+ ESM、`node:test`、Node 全局 `fetch`、现有 `scripts/run-isolated-tests.mjs`、PowerShell/Bash 安装脚本。**不新增第三方依赖。**

**Spec:** `docs/intranet-migration/内网系统接入技术方案-v3.md`（3.2 CLI 契约）、`docs/intranet-migration/内网系统接入需求规格说明书-v3.md`（FR-040/041/042/046/052/053/070/071、退出码）、`docs/intranet-migration/templates/systems.example.json`、`docs/intranet-migration/templates/policy.intranet.example.json`

## Global Constraints

- 不新增第三方依赖；只用 Node 内置模块与全局 `fetch`。运行时使用离线安装脚本已要求的 Node `>=24.14.0`，不再声称“单文件二进制、无运行时”。
- 所有源文件为 ESM `.mjs`；包名 `@openchamber/corpctl`，版本与 release 包保持一致（`2.11.0`）。
- 默认用户态：注册表、审计、凭据均落在当前用户目录；任何路径与安装步骤不得要求管理员/UAC/sudo。
- 凭据只允许来自当前用户 OS 凭据库（Windows DPAPI、macOS Keychain、Linux Secret Service）、凭据代理 `exec` 或受控环境变量；**不实现明文文件凭据**。凭据不得出现在 stdout、stderr、审计事件、dry-run 摘要、错误消息或 URL 中。
- 写操作只有 `--confirm` 才执行；`--dry-run` 只返回预览；二者同时出现是参数错误。写操作必须有确定性的 `Idempotency-Key`：优先 `--idempotency-key`，否则由 `system/resource/verb/body/actor` 的 SHA-256 派生。
- 退出码固定：`0` 成功、`1` 内部错误、`2` 参数错误、`3` 未认证/无权限、`4` 未找到、`5` 上游不可用、`6` 需要人工确认。
- 列表默认 `limit=20`，最大 `200`；无界读取一律拒绝；上游返回超过 `limit` 时截断并标记 `truncated`。
- 不修改 `../opencode`；不运行 git/GitHub 命令（用户未要求提交）。
- 代码、注释、Skill 正文用英文；两份报告用中文。
- 验证命令：`node --test "tools/corpctl/test/*.test.mjs"`、`node --test scripts/offline-delivery.test.mjs`；不使用 `node scripts/run-isolated-tests.mjs scripts` 作为本计划的通过条件（当前 worktree 无 `node_modules`，该套件有无关依赖），如运行则单独记录。

## Scope Boundaries

**本期交付：** 用户态 CLI（读/写/health/describe/auth/init）、OS 凭据库、注册表、HTTP adapter、JSON 信封、本地审计、内网接入 Skill、`corp-index` 索引技能、离线 tarball + 安装 + 打包校验、两份可视化报告。

**本期不交付，验收报告必须列为剩余风险，不得声称覆盖：**
- 中心审计 sink、加密缓冲、补送/去重（FR-073 的中心侧部分）。
- 安装包/二进制代码签名、SHA-256 清单、SBOM（FR-070 的签名部分）。
- policy 读取、`source` 自检、漂移告警（FR-048/FR-074）。
- 中心查看 ≥500 台终端的版本/策略/健康（NFR-013 的中心侧）。
- 每个系统 8 读 2 写的 golden task（SRS 9.4）；本期用 mock 上游做契约与集成测试。
- Windows 凭据库用 DPAPI（当前用户加密文件），不调用 Credential Manager UI；满足“无明文、无管理员”，但不做 `cmdkey` 集成。

## Review Focus

1. **凭据泄漏**：上游 401、网络错误、dry-run、审计、`--fields` 投影都不能回显 token；错误消息固定文案，不拼上游 body；URL 去掉 userinfo。Owner: Task 3 / Task 4 / Task 6 / Task 7。
2. **未确认写入**：`create/update/delete` 缺少 `--confirm` 必须退出 6 且不发请求；`--dry-run --confirm` 退出 2；`resource.readOnly: true` 或缺少 scope 时必须拒绝写。Owner: Task 2 / Task 5 / Task 7。
3. **分页与输出失控**：`limit` 夹在 1..200，上游多返回时截断；`cursor` 透传并回填 `nextCursor`；`--fields` 只保留请求字段且拒绝凭据类字段；非 JSON 响应截断；响应体上限 10 MB。Owner: Task 4。
4. **注册表局部失败**：一个系统配置非法不能让其他系统不可用；请求该系统返回 `SYSTEM_INVALID`；路径模板拒绝 `..`、`//`、反斜杠和绝对 URL；`baseUrl` 非 HTTPS 且未显式 `allowInsecure` 时拒绝。Owner: Task 2。
5. **凭据静默降级**：显式 `auth.type` 取不到时必须失败（`AUTH_MISSING`/`AUTH_FAILED`），不得匿名重试；默认 `auto` 只在 OS 凭据库没有条目时才尝试环境变量，且要记录实际 `authMode`。Owner: Task 3。
6. **离线包缺件**：打包后若缺 corpctl tarball、tarball 内缺 `bin/corpctl.mjs`、版本不符、注册表模板、Skill 目录或 manifest，校验必须在压缩前失败；旧包没有 corpctl 时安装脚本明确警告。Owner: Task 9。
7. **Windows 用户态路径**：安装脚本只写用户级 npm 前缀/PATH，不触碰 `%ProgramFiles%`；tarball 用文件名交给 npm；`-DryRun` 下不执行 `corpctl`。Owner: Task 9。

---

### Task 1: 包骨架、错误模型、信封与参数解析

**Files:**
- Create: `tools/corpctl/package.json`
- Create: `tools/corpctl/bin/corpctl.mjs`
- Create: `tools/corpctl/src/errors.mjs`
- Create: `tools/corpctl/src/envelope.mjs`
- Create: `tools/corpctl/src/args.mjs`
- Create: `tools/corpctl/src/version.mjs`
- Create: `tools/corpctl/templates/registry.example.json`
- Create: `tools/corpctl/README.md`
- Create: `tools/corpctl/DOCUMENTATION.md`
- Test: `tools/corpctl/test/args.test.mjs`
- Test: `tools/corpctl/test/envelope.test.mjs`

**Interfaces:**
- Produces:
```js
// errors.mjs
export const EXIT_CODES = Object.freeze({ OK: 0, INTERNAL: 1, USAGE: 2, AUTH: 3, NOT_FOUND: 4, UPSTREAM: 5, CONFIRMATION: 6 });
export class CorpctlError extends Error {
  constructor(code, message, { retryable = false, exitCode = EXIT_CODES.INTERNAL, details = null } = {})
  code; message; retryable; exitCode; details;
}
// envelope.mjs
export function okEnvelope(data, meta): { ok: true, data, meta, error: null }
export function errorEnvelope(error, meta): { ok: false, data: null, meta, error: { code, message, retryable } }
// args.mjs
export function parseArgv(argv: string[]): ParsedArgs
// ParsedArgs =
//   { kind:'help'|'version', options }
// | { kind:'global-health', options }
// | { kind:'system', system, verb:'health'|'describe', options }
// | { kind:'resource', system, resource, verb, options, params }
// | { kind:'auth', action:'set'|'status'|'delete', system, options }
// | { kind:'init', options }
// options = { limit: 20, cursor: null, fields: string[], timeoutMs: 30000, data: null, dataFile: null,
//             idempotencyKey: null, dryRun: false, confirm: false, json: false, force: false }
```
- Grammar：
  - `corpctl --help` / `--version`
  - `corpctl health` → 全局健康（CLI、注册表、审计目录；不访问上游）
  - `corpctl init [--force]` → 写入注册表模板（已存在且无 `--force` 时报错）
  - `corpctl auth set|status|delete <system>` → token 只从 stdin 读取
  - `corpctl <system> health|describe`
  - `corpctl <system> <resource> list|get|search|create|update|delete`
  - 其他组合退 2。

- [ ] **Step 1: 写失败测试 `args.test.mjs`**

```js
test('parses resource command and query options', () => {
  const a = parseArgv(['gitlab', 'mr', 'list', '--project', 'group/repo', '--state', 'opened', '--limit', '50']);
  assert.equal(a.kind, 'resource');
  assert.equal(a.system, 'gitlab');
  assert.equal(a.resource, 'mr');
  assert.equal(a.verb, 'list');
  assert.equal(a.params.project, 'group/repo');
  assert.equal(a.params.state, 'opened');
  assert.equal(a.options.limit, 50);
});
test('supports global and system health plus describe', () => {
  assert.equal(parseArgv(['health']).kind, 'global-health');
  assert.equal(parseArgv(['cmdb', 'health']).kind, 'system');
  assert.equal(parseArgv(['cmdb', 'describe']).verb, 'describe');
});
test('parses auth and init', () => {
  assert.equal(parseArgv(['auth', 'set', 'cmdb']).action, 'set');
  assert.equal(parseArgv(['init']).kind, 'init');
});
test('rejects unknown bare flags, invalid limit, dry-run plus confirm', () => {
  assert.throws(() => parseArgv(['gitlab', 'mr', 'list', '--bogus']), (e) => e.code === 'USAGE');
  assert.throws(() => parseArgv(['gitlab', 'mr', 'list', '--limit', '0']), /limit/i);
  assert.throws(() => parseArgv(['gitlab', 'mr', 'create', '--dry-run', '--confirm']), /dry-run/i);
  assert.throws(() => parseArgv(['gitlab', 'mr', 'list', '--data', '{}']), /data/i);
});
```

- [ ] **Step 2: 运行确认失败** — `node --test "tools/corpctl/test/*.test.mjs"/args.test.mjs`。
- [ ] **Step 3: 实现包骨架与模块**

`package.json` 关键字段：

```json
{
  "name": "@openchamber/corpctl",
  "version": "2.11.0",
  "private": false,
  "type": "module",
  "bin": { "corpctl": "./bin/corpctl.mjs" },
  "exports": { ".": "./src/cli.mjs" },
  "engines": { "node": ">=24.14.0" },
  "scripts": {
    "test": "node --test test",
    "type-check": "node --check bin/corpctl.mjs && node --check src/cli.mjs"
  },
  "files": ["bin", "src", "templates", "README.md", "DOCUMENTATION.md"]
}
```

`args.mjs`：未知 `--name value` 进 `params`；未知裸 `--name` 抛 `USAGE`；`--fields` 拆逗号并去重；`--timeout` 秒转 `timeoutMs` 且必须 >0；`--data` 仅写命令允许，读命令出现即 `USAGE`；`--data` 与 `--data-file` 互斥。所有解析错误抛 `CorpctlError('USAGE', ..., { exitCode: 2 })`。

`bin/corpctl.mjs` 只做 shebang、`import { runCli }`、`process.exitCode = await runCli(process.argv.slice(2))`。

`version.mjs` 用 `readFileSync(new URL('../package.json', import.meta.url))` 读取版本并导出 `VERSION`。

- [ ] **Step 4: 写 `envelope.test.mjs` 并实现信封**

断言成功信封、`CorpctlError` 映射、非 `CorpctlError` 包装为 `INTERNAL` 且不含 `stack`/`details`。运行 `node --test "tools/corpctl/test/*.test.mjs"/envelope.test.mjs`。

- [ ] **Step 5: 全量运行 Task 1 测试** — `node --test "tools/corpctl/test/*.test.mjs" && node --check tools/corpctl/bin/corpctl.mjs`，PASS。

---

### Task 2: 注册表加载、校验与系统解析

**Files:**
- Create: `tools/corpctl/src/registry.mjs`
- Create: `docs/intranet-migration/templates/corpctl.registry.example.json`
- Modify: `tools/corpctl/templates/registry.example.json`
- Test: `tools/corpctl/test/registry.test.mjs`

**Interfaces:**
- Produces:
```js
export function loadRegistry({ file, readFile = fs.readFileSync }): { systems: Map<string, object>, errors: Array<{ id: string|null, message: string }> }
export function resolveSystem(registry, id: string): object // throws SYSTEM_NOT_FOUND(4) / SYSTEM_INVALID(2)
export function defaultRegistryPath({ platform = process.platform, env = process.env, home = os.homedir() }): string
```
- 系统字段：`id`（`^[a-z][a-z0-9-]{1,31}$`）、`name`、`mode === 'http'`、`baseUrl`、`auth`（可选）、`resources`（非空）、`scopes`（数组）、`readOnlyByDefault`（布尔，仅表示“写必须确认”）、`allowInsecure`、`allowLoopback`、`risk`、`status`、`owner`、`skill`。
- 资源字段：`path`、`itemPath`、`searchPath`、`itemsField`、`idField`、`limitParam`、`cursorParam`、`updateMethod`、`scope`、`readOnly`（**默认 false**，只有显式 true 才禁止写）。
- 路径校验：以 `/` 开头，拒绝 `//`、`\`、`?`、`#`、`..` 段、绝对 URL；`baseUrl` 必须是 http(s) URL，非 HTTPS 时仅 `allowInsecure:true` 可用；默认拒绝 loopback/链路本地，`allowLoopback:true` 才允许测试与本机。
- `readOnlyByDefault` **不得**映射到 `resource.readOnly`；写仍由 `--confirm` 控制。

- [ ] **Step 1: 写失败测试**

```js
test('loads valid systems and isolates invalid ones', () => {
  const { systems, errors } = loadRegistry({ file: 'ignored', readFile: () => JSON.stringify({
    version: 1,
    systems: [
      { id: 'cmdb', name: 'CMDB', mode: 'http', baseUrl: 'https://cmdb.corp.internal/api', scopes: ['read:asset'], resources: { asset: { path: '/assets', itemPath: '/assets/{id}' } } },
      { id: 'Bad Id', name: 'x', mode: 'http', baseUrl: 'http://insecure.internal', resources: {} },
    ],
  }) });
  assert.equal(systems.size, 1);
  assert.equal(errors.length, 1);
});
test('readOnlyByDefault does not make resources read-only', () => {
  const { systems } = loadRegistry({ readFile: () => JSON.stringify({ version: 1, systems: [{ id: 'x1', name: 'X', mode: 'http', baseUrl: 'https://x.internal', readOnlyByDefault: true, resources: { a: { path: '/a', itemPath: '/a/{id}' } } }] }) });
  assert.equal(systems.get('x1').resources.a.readOnly, false);
});
test('rejects path traversal and absolute paths', () => {
  for (const path of ['//evil/x', '/a/../b', '/a\\b', 'https://evil/x', '/a?x=1']) {
    assert.equal(loadRegistry({ readFile: () => JSON.stringify({ version: 1, systems: [{ id: 'x1', name: 'X', mode: 'http', baseUrl: 'https://x.internal', resources: { a: { path } } }] }) }).systems.size, 0);
  }
});
test('plain HTTP requires allowInsecure and loopback requires allowLoopback', () => { ... });
test('defaultRegistryPath is user-level on all platforms', () => {
  assert.match(defaultRegistryPath({ platform: 'win32', env: { APPDATA: 'C:/Users/u/AppData/Roaming' }, home: 'C:/Users/u' }), /CorpCtl/);
  assert.match(defaultRegistryPath({ platform: 'linux', env: {}, home: '/home/u' }), /\.config\/corpctl/);
  assert.match(defaultRegistryPath({ platform: 'darwin', env: {}, home: '/Users/u' }), /Application Support\/CorpCtl/);
});
```

- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现 `registry.mjs`**：JSON 解析失败整表 `REGISTRY_INVALID`（2）；单系统失败写入 `errors` 并跳过；重复 id 全部标记 error。`resolveSystem` 命中 error 抛 `SYSTEM_INVALID`。
- [ ] **Step 4: 写注册表模板**

`tools/corpctl/templates/registry.example.json` 与 `docs/intranet-migration/templates/corpctl.registry.example.json` 内容一致，含 `cmdb`、`gitlab` 两个示例；每个资源写 `scope`、`path`、`itemPath`、`searchPath`、`limitParam`、`cursorParam`、`readOnly`。模板中 `owner/skill/status` 必填，`auth` 用 `{"type":"auto"}`，不出现 token。增加测试断言两份文件内容一致。

- [ ] **Step 5: 通过** — `node --test "tools/corpctl/test/*.test.mjs"/registry.test.mjs`。

---

### Task 3: OS 凭据库、凭据代理与 auth 命令

**Files:**
- Create: `tools/corpctl/src/credentials.mjs`
- Test: `tools/corpctl/test/credentials.test.mjs`

**Interfaces:**
- Produces:
```js
export function resolveCredential(system, { env = process.env, run = execFileSync, platform = process.platform, home = os.homedir(), store } = {}):
  { token: string, mode: 'keychain'|'env'|'exec', headerName: string, headerValue: string }
export function createCredentialStore({ platform = process.platform, run = execFileSync, home = os.homedir(), appDir } = {}):
  { set(systemId, token): void; get(systemId): string|null; delete(systemId): void; status(systemId): { present: boolean, backend: string } }
export function pickHeader(scheme, token): { headerName: string, headerValue: string }
```
- `auth.type`：`auto`（默认；先 OS 凭据库，再 `CORPCTL_<ID>_TOKEN`；都没有则 `AUTH_MISSING`）、`keychain`、`env`、`exec`。
- Header：`Bearer`（默认，`Authorization`）、`PRIVATE-TOKEN`（同名 header）、`Basic`（`Authorization: Basic <token>`）。
- Windows 凭据库：token 用当前用户 DPAPI 加密后存 `%APPDATA%\CorpCtl\credentials\<id>.dpapi`；通过 `powershell -NoProfile -NonInteractive -Command` 调 `ConvertFrom-SecureString`/`ConvertTo-SecureString`，token 从 stdin 传入，**不出现在命令行**。
- macOS：`security add-generic-password -U -s corpctl:<id> -a <user> -w`；读取 `security find-generic-password -s corpctl:<id> -w`；删除 `security delete-generic-password -s corpctl:<id>`。
- Linux：`secret-tool store --label corpctl:<id> service corpctl system <id>`（token 走 stdin）；`secret-tool lookup`；`secret-tool clear`。
- `exec`：`execFileSync(command, args, { shell:false, timeout:10000, encoding:'utf8' })`；空输出 `AUTH_MISSING`，非零 `AUTH_FAILED`。
- 不实现 `file`；返回的 headerValue 不得进入日志。

- [ ] **Step 1: 写失败测试**

```js
test('auto prefers keychain then env and fails closed', () => {
  const store = { get: () => 'from-keychain' };
  assert.equal(resolveCredential({ id: 'cmdb', auth: { type: 'auto' } }, { env: { CORPCTL_CMDB_TOKEN: 'env' }, store }).mode, 'keychain');
  assert.equal(resolveCredential({ id: 'cmdb', auth: { type: 'auto' } }, { env: { CORPCTL_CMDB_TOKEN: 'env' }, store: { get: () => null } }).mode, 'env');
  assert.throws(() => resolveCredential({ id: 'cmdb', auth: { type: 'env', env: 'MISSING' } }, { env: {} }), (e) => e.code === 'AUTH_MISSING' && e.exitCode === 3);
});
test('schemes produce the right header', () => {
  assert.deepEqual(pickHeader('Bearer', 't'), { headerName: 'Authorization', headerValue: 'Bearer t' });
  assert.deepEqual(pickHeader('PRIVATE-TOKEN', 't'), { headerName: 'PRIVATE-TOKEN', headerValue: 't' });
  assert.equal(pickHeader('Basic', 'dTpw').headerValue, 'Basic dTpw');
});
test('exec credential trims stdout and maps non-zero to AUTH_FAILED', () => { ... });
test('windows store uses DPAPI powershell and never puts token in argv', () => {
  const calls = [];
  const store = createCredentialStore({ platform: 'win32', appDir: 'C:/Users/u/AppData/Roaming/CorpCtl', run: (cmd, args, opts) => { calls.push({ cmd, args, input: opts.input }); return ''; } });
  store.set('cmdb', 'secret');
  assert.match(calls[0].cmd, /powershell/i);
  assert.ok(!calls[0].args.join(' ').includes('secret'));
  assert.match(calls[0].input, /secret/);
});
test('macOS and Linux stores call security / secret-tool', () => { ... });
```

- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现**。Windows 写入用临时文件 + 原子 rename；目录 `icacls` 可选（失败不阻断，DPAPI 已加密）。`status` 不返回 token。
- [ ] **Step 4: 通过** — `node --test "tools/corpctl/test/*.test.mjs"/credentials.test.mjs`。

---

### Task 4: HTTP adapter 读路径（list/get/search/health/describe）

**Files:**
- Create: `tools/corpctl/src/http-adapter.mjs`
- Test: `tools/corpctl/test/http-adapter.test.mjs`

**Interfaces:**
- Produces:
```js
export function createHttpAdapter(system, { fetchImpl = fetch, credential, now = Date.now } = {}): {
  health(): Promise<{ status: 'ok', latencyMs: number }>;
  describe(): Promise<{ system, resources: Array<{ name, verbs, scopes, readOnly }> }>;
  list(input): Promise<{ items, nextCursor, truncated }>;
  get(input): Promise<unknown>;
  search(input): Promise<{ items, nextCursor, truncated }>;
  create(input): Promise<{ data, id, idempotencyKey }>;
  update(input): Promise<{ data, id, idempotencyKey }>;
  delete(input): Promise<{ data, id, idempotencyKey }>;
}
// input = { resource, params, query, limit, cursor, fields, timeoutMs, data?, dryRun?, confirm?, idempotencyKey?, actor }
```
- URL 拼接：`baseUrl` 末尾补 `/`，resource path 去掉开头 `/` 后用 `new URL(relative, base)`；因此 `https://host/api` + `/assets` → `https://host/api/assets`。占位符从 `params` 取值并 `encodeURIComponent`；剩余 params 变查询参数。
- 同源校验；`redirect:'manual'`；3xx 视为 `UPSTREAM_ERROR`。默认拒绝 loopback/链路本地，`system.allowLoopback:true` 放行。
- 响应：`itemsField` 点路径取数组；`limit` 后 `slice(0, limit)` 并 `truncated=true`；`nextCursor` 取 `body.nextCursor|next_cursor|meta.nextCursor|Link rel=next`；响应体上限 10 MB；非 JSON 转文本截断 4,000 字符。
- `fields` 投影前拒绝 `/token|secret|credential|authorization|cookie|password/i` 字段（`FIELDS_FORBIDDEN`，2）。
- 错误：401/403→`AUTH_FAILED`(3)、404→`NOT_FOUND`(4)、429→`RATE_LIMITED`(5)、5xx→`UPSTREAM_ERROR`(5)、超时→`TIMEOUT`(5)。错误消息固定，不拼上游 body。
- `health` 路径 `system.healthPath ?? '/health'`，保留 base path。

- [ ] **Step 1: 写失败测试（本地 HTTP server，`allowLoopback:true`）**

```js
test('list keeps /api base, sends auth/pagination and projects fields', async () => { ... assert.match(seen.url, /^\/api\/assets/); ... });
test('maps 401 and 500 without leaking token or upstream body', async () => {
  // server returns 401 body containing 'tok'; assert !message.includes('tok')
});
test('truncates upstream items to limit', async () => { /* 1000 items, limit 5 → 5 + truncated */ });
test('rejects forbidden fields and cross-origin redirects', async () => { ... });
test('health uses basePath and does not send write method', async () => { ... });
```

- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 通过** — `node --test "tools/corpctl/test/*.test.mjs"/http-adapter.test.mjs`。

---

### Task 5: HTTP adapter 写路径（dry-run / confirm / 幂等 / 只读 / scope）

**Files:**
- Modify: `tools/corpctl/src/http-adapter.mjs`
- Test: `tools/corpctl/test/http-adapter-write.test.mjs`

**Interfaces:**
- 写方法：`create=POST resource.path`、`update=resource.updateMethod ?? 'PUT'` 到 `itemPath`、`delete=DELETE itemPath`。
- `--dry-run` 返回 `{ dryRun:true, method, url, headers:{ [authHeader]:'***' }, body:redact(data), idempotencyKey }`，不发请求。
- 缺 `--confirm` → `CONFIRMATION_REQUIRED`(6)；`resource.readOnly` → `READ_ONLY`(3)；`resource.scope` 不在 `system.scopes` → `FORBIDDEN`(3)。
- 幂等键：显式值优先；否则 `sha256(JSON.stringify({system,resource,verb,body,actor}))`；请求头 `Idempotency-Key`。
- 204/205/空 body 返回 `{ data:null, id: data?.id ?? params.id ?? null, idempotencyKey }`。
- 写前调用 `audit.ensureWritable()`；不可写则 `AUDIT_UNAVAILABLE`(1) 且不发请求。

- [ ] **Step 1: 写失败测试**

```js
test('write without confirm exits 6 and sends nothing', async () => { ... });
test('dry-run previews, redacts body token and sends nothing', async () => { ... });
test('confirmed write sends deterministic idempotency key and supports 204', async () => { ... });
test('read-only and missing scope refuse writes', async () => { ... });
test('audit unavailable blocks write before upstream call', async () => { ... });
```

- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 通过** — `node --test "tools/corpctl/test/*.test.mjs"/http-adapter-write.test.mjs`。

---

### Task 6: 审计事件、脱敏与可写性检查

**Files:**
- Create: `tools/corpctl/src/audit.mjs`
- Test: `tools/corpctl/test/audit.test.mjs`

**Interfaces:**
- Produces：
```js
export function redact(value): unknown
export function defaultAuditPath({ platform, env, home }): string
export function createAuditLogger({ file, env, appVersion, endpoint, appendFile, mkdir, now }): {
  log(event): { ok: boolean, error: string|null };
  ensureWritable(): void; // throws AUDIT_UNAVAILABLE(1)
}
```
- 事件 schema：`ts, actor, principal, authMode, session, system, resource, action, verb, mode, risk, result, summary, durationMs, dryRun, idempotencyKey, traceId, redacted, endpoint, appVersion`。
- `log` 内部先 `redact(event)` 再写；`redacted` 由是否发生替换决定。
- 默认路径：Windows `%LOCALAPPDATA%\CorpCtl\audit.jsonl`、macOS `~/Library/Application Support/CorpCtl/audit.jsonl`、Linux `~/.local/share/corpctl/audit.jsonl`；目录 `0700`、文件 `0600`（Windows 只保证 DPAPI 凭据，审计 ACL 列为限制）。
- 写失败返回 `{ok:false,error}`；读命令不阻塞；写命令由 Task 5 先 `ensureWritable()`。

- [ ] **Step 1: 写失败测试**

```js
test('redacts recursively, URLs and keeps structure', () => { ... });
test('log redacts the event before writing', () => { /* event token:'t' → line token:'***' */ });
test('ensureWritable throws when directory is not writable', () => { ... });
test('timestamp is ISO and fields exist', () => { ... });
```

- [ ] **Step 2–4: 失败 → 实现 → 通过**。

---

### Task 7: CLI 编排与端到端集成测试

**Files:**
- Create: `tools/corpctl/src/cli.mjs`
- Modify: `tools/corpctl/bin/corpctl.mjs`
- Create: `tools/corpctl/test/fixtures/registry.json`
- Test: `tools/corpctl/test/cli.test.mjs`

**Interfaces:**
- Produces `export async function runCli(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, fetchImpl = fetch, now = Date.now, stdin = process.stdin } = {}): Promise<number>`。
- 流程：parse → help/version/global health/init/auth → registry → system → credential → adapter → dispatch → envelope → audit → stdout → exit code。
- `corpctl health`：输出 `{cliVersion, registry:{path,ok,systems,errors}, audit:{path,writable}, node}`，不访问上游，缺注册表也返回 0 并标 `ok:false`。
- `corpctl init`：把内置 `templates/registry.example.json` 写到 `defaultRegistryPath()`；目录 `0700`；已存在且无 `--force` → `USAGE`(2)。
- `corpctl auth set <system>`：从 stdin 读一行 token（去空白，空则 `USAGE`），写 OS 凭据库；`status` 只返回 present/backend；`delete` 幂等。
- `describe` 不解析凭据；`health` 需要凭据。
- 审计：成功/失败都记录；写事件含 `idempotencyKey`、`dryRun`、`result`；`session` 取 `CORPCTL_SESSION`。
- 错误：stdout 只输出 `errorEnvelope`；stderr 一行固定提示；返回 `error.exitCode`。

- [ ] **Step 1: 写失败测试（spawn 真实进程 + mock server + 临时 HOME/APPDATA）**

```js
test('global health works without registry and system read exits 0', async () => { ... });
test('write without confirm exits 6, server sees no write', async () => { ... });
test('confirmed write exits 0 and audit contains idempotencyKey', async () => { ... });
test('missing credential exits 3 and server sees no request', async () => { ... });
test('auth set/status/delete uses stdin and never argv', async () => { ... });
test('PRIVATE-TOKEN scheme reaches upstream header', async () => { ... });
```

- [ ] **Step 2–4: 失败 → 实现 → 通过**。
- [ ] **Step 5: 全包回归** — `node --test "tools/corpctl/test/*.test.mjs"`，全部 PASS。

---

### Task 8: 内网接入 Skill、索引技能与注册表参考

**Files:**
- Create: `.agents/skills/intranet-system-access/SKILL.md`
- Create: `.agents/skills/intranet-system-access/references/registry-contract.md`
- Create: `.agents/skills/corp-index/SKILL.md`
- Test: `tools/corpctl/test/skill.test.mjs`

**Interfaces:**
- `intranet-system-access`：触发词“接入内网系统、登记系统、写 corpctl adapter、选择 CLI/MCP、排查 401/403/退出码”；包含 When to use / Command contract / Register a system / CLI or MCP / Exit codes / Safety；命令语法覆盖 `corpctl health`、`auth set`、`<system> <resource> <verb>`；注册表示例指向 `registry-contract.md`。
- `corp-index`：只做索引，列出已接入系统与对应 Skill 名称，说明 `corpctl describe` 与 `health` 的用途；不复制具体系统用法。
- reference 必须覆盖 `baseUrl`、`resources`、`itemPath`、`searchPath`、`itemsField`、`limitParam`、`cursorParam`、`allowInsecure`、`allowLoopback`、`scope`、`readOnly`、`auth`。

- [ ] **Step 1: 写失败测试**：frontmatter、必需 heading、无 token 形态、reference 字段、`corp-index` 存在。
- [ ] **Step 2–4: 失败 → 写 Skill → 通过**。

---

### Task 9: 离线交付：打包、安装、校验

**Files:**
- Create: `scripts/lib/offline-delivery.mjs`
- Create: `scripts/delivery/verify-package.mjs`
- Modify: `scripts/offline-package.mjs`
- Modify: `scripts/delivery/install.ps1`
- Modify: `scripts/delivery/install.sh`
- Modify: `scripts/delivery/INSTALL.txt`
- Modify: `scripts/bump-version.mjs`
- Modify: `package.json`
- Modify: `.gitignore`
- Test: `scripts/offline-delivery.test.mjs`

**Interfaces:**
- Produces:
```js
export const DELIVERED_SKILLS = ['gitlab-issue-create', 'intranet-system-access', 'corp-index'];
export function deliveryTarballs(version): ['openchamber-sdk-<v>.tgz','openchamber-web-<v>.tgz','openchamber-corpctl-<v>.tgz'];
export function verifyStaging(dir, version, { exists, readFile, execFileSync }): { ok: boolean, errors: string[] };
```
- `verifyStaging` 检查：三个 tarball；corpctl tarball 内 `package/bin/corpctl.mjs`、`package/src/cli.mjs`、`package/package.json` 且 version === release；`install.ps1`、`install.sh`、`INSTALL.txt`、`registry.example.json`、`skills/manifest.json` 含三个 skill 且每个 `SKILL.md` 存在、`commands/manifest.json` 中每个 command 文件存在。
- `verify-package.mjs <staging> <version>` 失败退出 1。
- 安装脚本：
  - 只在 `openchamber-corpctl-<version>.tgz` 存在时安装；不存在则 `Write-Warning`/`echo 警告` 并继续（旧包）。
  - `-DryRun`/`DRY_RUN=1` 下只打印，不执行 `corpctl`。
  - 安装后解析全局目录绝对路径执行 `corpctl --version`（Windows `corpctl.cmd`，Unix `<prefix>/bin/corpctl`）；若目录不在用户 PATH，补用户 PATH（不写系统 PATH）。
  - `-Registry` 模式优先 `npm install -g --registry <registry> "@openchamber/corpctl@<version>"`，失败回退本地 tarball。
  - 首次安装把 `registry.example.json` 复制到用户配置目录（已存在不覆盖）。

- [ ] **Step 1: 写失败测试 `scripts/offline-delivery.test.mjs`**：三个 tarball 名称；空目录报缺件；完整 staging 通过；空 tarball/版本不符/缺 `corpctl.mjs` 失败。
- [ ] **Step 2: 运行确认失败** — `node --test scripts/offline-delivery.test.mjs`。
- [ ] **Step 3: 实现 helper、verify 工具与测试**。
- [ ] **Step 4: 修改 `offline-package.mjs`**：import helper；`deliveredSkills = DELIVERED_SKILLS`；`corpctlDir = tools/corpctl`；清理旧 `openchamber-corpctl-*.tgz`；`run('npm pack --ignore-scripts', { cwd: corpctlDir })`；复制 tarball、注册表模板到 staging；压缩前 `verifyStaging`，失败 `fail`。
- [ ] **Step 5: 修改安装脚本**（PowerShell 与 Bash 同逻辑，见 Interfaces）。
- [ ] **Step 6: 更新 `INSTALL.txt`、`bump-version.mjs`、根 `package.json`、`.gitignore`**

  INSTALL 交付物列表加入 corpctl tarball 与 `registry.example.json`；手工安装加入 `npm install -g ./openchamber-corpctl-<version>.tgz`、`corpctl init`、`corpctl health`。
  `RELEASE_PACKAGE_FILES` 加入 `tools/corpctl/package.json`。
  根 `test` 链加入 `node --test "tools/corpctl/test/*.test.mjs"`；新增 `"test:corpctl": "node --test "tools/corpctl/test/*.test.mjs""`。
  `.gitignore` 加 `tools/corpctl/*.tgz`。

- [ ] **Step 7: 验证**

Run:
```bash
node --test scripts/offline-delivery.test.mjs
node --check scripts/offline-package.mjs
node --check scripts/delivery/verify-package.mjs
bash -n scripts/delivery/install.sh
pwsh -NoProfile -Command "[scriptblock]::Create((Get-Content -Raw scripts/delivery/install.ps1)) | Out-Null"
```
Expected: 全部通过。

- [ ] **Step 8: 注册表模板与 tarball 一致性验证**

Run: `node --test "tools/corpctl/test/*.test.mjs"/registry.test.mjs`（模板一致性测试在 Task 2 内）与 `npm pack --dry-run`（cwd `tools/corpctl`）。
Expected: 包内包含 `bin/corpctl.mjs`、`src/cli.mjs`、`templates/registry.example.json`。

- [ ] **Step 9: 组包 dry-run**

Run: `node scripts/offline-package.mjs --skip-build`。无构建产物时允许失败，但错误必须来自缺少既有 tarball/构建产物，且必须在 `verifyStaging` 之前；记录实际输出。

---

### Task 10: 可视化验收报告与执行报告

**Files:**
- Create: `docs/intranet-migration/内网系统接入工具验收报告.html`
- Create: `docs/intranet-migration/内网系统接入工具验收报告.png`
- Create: `docs/intranet-migration/内网系统接入工具执行报告.html`
- Create: `docs/intranet-migration/内网系统接入工具执行报告.png`

**Interfaces:**
- 独立 HTML，内联 CSS，无外部资源；手机宽度无横向滚动；浅色/深色可读。
- 验收报告：结论、交付物、FR 对照（只写本期覆盖的 FR）、测试证据（命令/通过数/失败数）、安全验收、**未交付范围与剩余风险**、上线建议。
- 执行报告：时间线、改动文件、并行分工、两轮审查发现与处置、测试记录、受限项。

- [ ] **Step 1: 收集真实证据**

```bash
node --test "tools/corpctl/test/*.test.mjs"
node --test scripts/offline-delivery.test.mjs
npm pack --dry-run   # cwd tools/corpctl
```
记录实际通过/失败数与耗时；未执行的测试不得写成通过。

- [ ] **Step 2: 写两份 HTML**，用真实数字；每份含至少一个内联 SVG 进度图。
- [ ] **Step 3: 浏览器渲染检查**：本地静态服务器打开，确认无控制台错误、无横向滚动、浅色/深色可读；截图保存为同名 `.png`。
- [ ] **Step 4: 交叉核对**：路径真实存在、数字与 Step 1 一致、FR 对照不引用不存在的测试。

---

### Task 11: 两轮独立审查与修复

**Files:**
- Modify: 审查发现指向的文件
- Create: `docs/intranet-migration/内网系统接入工具审查记录.md`

- [ ] **Step 1: 第一轮独立审查（功能与安全）**：范围 `tools/corpctl`、两个 Skill、离线脚本；重点 Review Focus 1–7、退出码、凭据泄漏、写确认、注册表隔离、Windows 路径。P0/P1 必须修复。
- [ ] **Step 2: 修复并回归**，记录发现/处置/证据。
- [ ] **Step 3: 第二轮独立审查（回归与交付）**：全部 diff + 两份报告 + 离线包；重点回归、报告与测试一致性、旧包兼容。
- [ ] **Step 4: 修复、最终全量测试并更新审查记录**

```bash
node --test "tools/corpctl/test/*.test.mjs"
node --test scripts/offline-delivery.test.mjs
```
Expected: 全部 PASS；P0/P1 关闭。

---

## 并行执行编排

- **Task 1 必须先完成**（目录与接口基座）。
- **Wave A（Task 2/3/4/6/8 并行）**：注册表、凭据、HTTP 读、审计、Skill 互不依赖，接口以本计划为准。
- **Wave B（Task 5/7/9 并行）**：写路径在 Task 4 文件上追加（必须等 Task 4）；CLI 编排依赖 2–6；离线交付只依赖包名/文件名，可与 CLI 并行。
- **Wave C（Task 10/11）**：报告依赖全部测试；审查在报告后两轮。
- 每个 subagent 只改自己 Task 的 Files；`http-adapter.mjs` 不允许两个 agent 同时改。

## 验证矩阵

| 需求/契约 | 验证 |
|---|---|
| FR-040 默认只读/写确认 | Task 5/7：无 `--confirm` 退 6，上游零请求 |
| FR-041 scopes | Task 2/5：resource.scope 不在 system.scopes 时退 3 |
| FR-042 凭据不入日志 | Task 3/4/6/7：错误、审计、dry-run、`--fields` 均无 token |
| FR-046 写审计 | Task 6/7：完整事件字段、写前可写性检查 |
| FR-052 健康检查/超时 | Task 4/7：`corpctl health`、`<system> health`、`--timeout` |
| FR-053 幂等 | Task 5/7：确定性 `Idempotency-Key` 与审计记录 |
| FR-070/071 用户态安装 | Task 9：用户级 npm 前缀、PATH、`corpctl --version` |
| FR-072 OS 凭据库 | Task 3/7：DPAPI/Keychain/Secret Service，无明文文件 |
| 退出码 0–6 | Task 1/7：每条错误路径断言 |
