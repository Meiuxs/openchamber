# CodeGraph Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 OpenChamber 的 CodeGraph 集成补齐为可安装、可升级、版本/健康可见、Node 运行时兜底、索引可治理、面板功能完整的受管外部工具。

**Architecture:** 服务端新增运行时管理器统一持有 CLI/Node/版本/健康缓存；托管安装采用 `<dataDir>/tools/codegraph/versions/<version>` + `current.json` 指针；安装走隔离 npmrc 的内网镜像；扩展服务通过每-guest 环境注入拿到托管 CLI；候选项目上下文由 web 端 `instructions.forDirectory` 组合提供者注入。

**Tech Stack:** TypeScript（服务端 `.js` 扩展名导入）、Express、vitest（server）、`bun:test` + `react-dom/server`（UI）、zustand、内置扩展（esbuild 打包的 IIFE + Node 服务）。

**Spec:** `docs/superpowers/specs/2026-11-30-codegraph-lifecycle-design.md`

## Global Constraints

- **不新增任何 npm 依赖。**
- CodeGraph Node 支持范围：`>=20 <25`（`CODEGRAPH_NODE_RANGE`）。
- 最低支持版本 `1.6.3`；默认安装/推荐版本 `1.6.7`；可用 `OPENCHAMBER_CODEGRAPH_VERSION` 覆盖，但只接受 `^\d+\.\d+\.\d+$`。
- 企业模式下解析不到内网 npm 镜像时，安装必须 fail-closed（`registry-required`），不得回退公网。
- 所有拉起 CodeGraph 的子进程必须带 `DO_NOT_TRACK=1` 与 `CODEGRAPH_TELEMETRY=0`；MCP 额外带 `CODEGRAPH_MCP_TOOLS=explore` 与 `CODEGRAPH_EXPLORE_MAX_CHARS`。
- 服务端 import 必须以 `.js` 结尾；UI 文案必须走 `@/lib/i18n`，新增键在 15 个 locale（en/de/fr/nl/zh-CN/zh-TW/uk/es/pt-BR/ko/pl/ja/tr/ar/he）全部补齐。
- **未获用户明确授权前不执行 `git commit` / `git push`。** 任务末尾的“提交”步骤只在用户授权后执行；否则保留工作区改动并报告。
- 测试基线：UI/web/electron/vscode 的既有失败按 `ui-suite-baseline-failures` 记忆处理。
- 每个阶段结束运行 `bun run check:changed`；阶段 1、2 另跑 `bun run type-check:web` 与 `bun run type-check:ui`。
- 不删除用户全局安装；不自动删除索引；不实现“在宿主编辑器打开文件”。

## Review Focus

1. **企业模式镜像绕过**：用户 `.npmrc` 的 `@colbymchenry:registry` 可能覆盖 `--registry`，导致安装走到公网 —— 由 Task 12 的“请求 host 与镜像不一致 → `assertRegistryHosts` false”覆盖。
2. **安装失败/取消破坏旧版本**：staging、指针切换或进程被杀后必须保留上一份可用安装 —— 由 Task 13 的“失败/取消：staging 删除、旧指针不变”覆盖。
3. **Node 运行时误判**：Electron 的 `process.execPath` 不是 Node，宿主 Node ≥25 会被 CodeGraph 硬退出 —— 由 Task 4 的“Electron：probe 收到 `ELECTRON_RUN_AS_NODE`”与“Node 26 宿主 + 自带 Node”用例覆盖。
4. **健康探测失败被当成未建索引**：`status --json` 非零/超时必须是 `null`，不能是 `initialized:false` —— 由 Task 5 的“非零退出 → null”与 Task 7 的“健康探测失败 → health=null”覆盖。
5. **候选上下文指向错误目录**：子目录会话/`viaSubScan` 必须给出真实索引根，否则 agent 用错 `projectPath` —— 由 Task 19 的“indexed && viaSubScan → 文本包含真实 root 绝对路径”覆盖。

---

## File Structure

服务端（`packages/web/server/lib/codegraph/`）：

- `contracts.ts` — 既有解析/状态类型 + 新增运行时/健康类型
- `version.ts` — 版本常量、Node 范围、安装版本解析
- `managed.ts` — 托管目录布局、指针读写、版本枚举
- `provider.ts` — CLI 解析（override → 内置 → 托管 → 全局 → PATH）、MCP 环境
- `node-runtime.ts` — Node 运行时选择与版本守卫
- `health.ts` — `status --json` 探测、体积统计
- `runtime-manager.ts` — 运行时状态、缓存、订阅
- `service.ts` — 状态、索引、重建、清理
- `routes.ts` — HTTP 接口与自动索引门禁
- `wiring.ts` — 组合根
- `install.ts` — 托管路径、安装参数、指针提交
- `npm-runner.ts` — npm 命令解析、进程、取消、镜像 host 校验
- `install-service.ts` — 安装任务状态机
- `npm/npm-registry-config.ts` — 新增 `resolveNpmRegistryInfo`

UI：

- `packages/ui/src/lib/codegraph/types.ts`、`api.ts`
- `packages/ui/src/stores/useCodeGraphStore.ts`
- `packages/ui/src/components/sections/openchamber/CodeGraphSettingsRow.tsx`
- `packages/ui/src/components/codegraph/CodeGraphInstallDialog.tsx`
- `packages/ui/src/lib/i18n/messages/codegraph.i18n.ts`

扩展：

- `packages/extensions/codegraph/package.json`
- `packages/extensions/codegraph/service/main.ts`
- `packages/extensions/codegraph/panel/main.ts`

---

## Phase 1：运行时与状态基础

### Task 1: 共享类型与版本规则

**Files:**
- Create: `packages/web/server/lib/codegraph/version.ts`
- Create: `packages/web/server/lib/codegraph/version.test.ts`
- Modify: `packages/web/server/lib/codegraph/contracts.ts`

**Interfaces:**
- Produces: `CODEGRAPH_MIN_VERSION = '1.6.3'`、`CODEGRAPH_RECOMMENDED_VERSION = '1.6.7'`、`CODEGRAPH_NODE_RANGE = '>=20 <25'`、`CODEGRAPH_HEALTH_TIMEOUT_MS = 8_000`、`CODEGRAPH_HEALTH_TTL_MS = 60_000`
- Produces: `isSupportedNodeVersion(version: string | null): boolean`、`isOutdatedCodeGraph(version: string | null): boolean`、`isExactVersion(value: string): boolean`、`resolveInstallVersion(env?: NodeJS.ProcessEnv): string`
- Produces types in `contracts.ts`（与设计 §5.3/§5.5 完全一致）: `NodeRuntime = { binary: string; version: string | null; source: 'override' | 'host' | 'host-node' | 'codegraph-bundled'; supported: boolean }`、`CodeGraphRuntimeSource = 'override' | 'bundled' | 'managed' | 'global' | 'path'`、`CodeGraphRuntimeInfo = { found; source; version; minVersion; recommendedVersion; outdated; node: NodeRuntime; registry: { url; source; required } }`、`CodeGraphIndexHealth`、`CodeGraphInstallInfo = { state: 'idle' | 'installing' | 'done' | 'failed' | 'cancelled'; jobId; version; startedAt; finishedAt; error: { code; message } | null; lines: string[] }`、`CodeGraphNpmInfo = { found; command: string | null }`、`CodeGraphManagedInfo = { activeVersion: string | null; versions: Array<{ version: string; sizeBytes: number | null }> }`、`CodeGraphPolicyInfo = { enterpriseMode; installAllowed; reason: 'npm-missing' | 'registry-required' | 'not-allowed' | null }`、`CodeGraphRuntimePayload = { runtime; install; npm; managed; policy }`；`CodeGraphStatus` 增加 `runtime`、`health`、`healthProbing`

- [ ] **Step 1: 写失败测试**

```ts
// version.test.ts
expect(isSupportedNodeVersion('v20.0.0')).toBe(true);
expect(isSupportedNodeVersion('24.19.0')).toBe(true);
expect(isSupportedNodeVersion('25.0.0')).toBe(false);
expect(isSupportedNodeVersion('v26.1.0')).toBe(false);
expect(isSupportedNodeVersion(null)).toBe(false);
expect(isOutdatedCodeGraph('1.6.2')).toBe(true);
expect(isOutdatedCodeGraph('1.6.3')).toBe(false);
expect(isOutdatedCodeGraph(null)).toBe(false);
expect(resolveInstallVersion({})).toBe('1.6.7');
expect(resolveInstallVersion({ OPENCHAMBER_CODEGRAPH_VERSION: '1.6.5' })).toBe('1.6.5');
expect(resolveInstallVersion({ OPENCHAMBER_CODEGRAPH_VERSION: 'latest' })).toBe('1.6.7');
expect(isExactVersion('1.6.7')).toBe(true);
expect(isExactVersion('^1.6.7')).toBe(false);
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/version.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`version.ts` 使用 `compareVersions`（`../version-order.js`）；Node 版本用 `Number.parseInt(major)` 判断 20–24。`contracts.ts` 按上面列出的字段定义类型；`CodeGraphRuntimeInfo.registry.source` 为 `'policy' | 'env' | 'profile' | 'npmrc' | 'default'`。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/version.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/version.test.ts`
Expected: PASS；不提交 git（见 Global Constraints）。

---

### Task 2: 托管安装目录与指针

**Files:**
- Create: `packages/web/server/lib/codegraph/managed.ts`
- Create: `packages/web/server/lib/codegraph/managed.test.ts`

**Interfaces:**
- Produces: `ManagedInstall = { version: string; prefix: string; cliPath: string }`
- Produces: `managedRoot(dataDirectory: string): string` → `<dataDirectory>/tools/codegraph`
- Produces: `managedCliPath(prefix: string): string` → `<prefix>/node_modules/@colbymchenry/codegraph/dist/bin/codegraph.js`
- Produces: `readManagedInstall(dataDirectory: string, exists?: (path: string) => boolean): ManagedInstall | null`
- Produces: `listManagedVersions(dataDirectory: string, exists?: (path: string) => boolean): ManagedInstall[]`（按版本降序）
- Produces: `writeManagedPointer(dataDirectory: string, version: string): Promise<void>`（原子写）
- Produces: `removeManagedVersion(dataDirectory: string, version: string): Promise<void>`

- [ ] **Step 1: 写失败测试**

```ts
// 指针有效
write `{ "version": "1.6.7", "prefix": "versions/1.6.7" }` → readManagedInstall 返回 version/cliPath
// 坏 JSON → null
// 指针 prefix 不在 versions/ 下 → null
// 指针目标 CLI 不存在 → 回退到 versions 下最高且有效的版本
// listManagedVersions 忽略非 semver 目录
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/managed.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

指针校验：`prefix === versions/${version}` 且 `cliPath` 存在于 `managedRoot/versions/<version>/...`。`writeManagedPointer` 写 `current.json.tmp-<pid>` 后 `rename`。`removeManagedVersion` 只删 `versions/<semver>`，拒绝删除 `managedRoot` 本身。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/managed.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/managed.test.ts`
Expected: PASS。

---

### Task 3: CLI 解析扩展与 MCP 环境

**Files:**
- Modify: `packages/web/server/lib/codegraph/provider.ts:9-134`
- Test: `packages/web/server/lib/codegraph/provider.test.ts`

**Interfaces:**
- Consumes: `readManagedInstall`（Task 2）
- Produces: `CodeGraphRuntime` 增加 `source: CodeGraphRuntimeSource`、`installRoot: string | null`
- Produces: `CodeGraphRuntimeLookup` 增加 `dataDirectory?: string`、`pathEntries?: string[]`、`realpath?: (path: string) => string`
- Produces: `pathDerivedRoots(pathEntries: string[], realpath: (path: string) => string): string[]`
- Produces: `codeGraphMcpServers` 环境增加 `CODEGRAPH_TELEMETRY: '0'`、`CODEGRAPH_EXPLORE_MAX_CHARS`

- [ ] **Step 1: 写失败测试**

```ts
// 顺序：override > bundled > managed > global > path
// managed 指针指向 <data>/tools/codegraph/current.json
// bun 根 ~/.bun/install/global/node_modules 命中
// PATH 中 <prefix>/bin/codegraph 的真实路径在 @colbymchenry/codegraph 内 → 推导 CLI
// codeGraphMcpServers 环境包含 CODEGRAPH_TELEMETRY='0'、CODEGRAPH_EXPLORE_MAX_CHARS='8000'
// OPENCHAMBER_CODEGRAPH_EXPLORE_MAX_CHARS='12000' 时使用 12000
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/provider.test.ts`
Expected: FAIL（缺少 source/新环境变量）。

- [ ] **Step 3: 实现**

顺序：`OPENCHAMBER_CODEGRAPH_CLI` → `packageRoot/node_modules/...` → `readManagedInstall(dataDirectory)` → `globalInstallRoots` + 新根 → `pathDerivedRoots`。新根：`~/.bun/install/global/node_modules`、pnpm global（`~/.local/share/pnpm/global/*/node_modules` 与 `%LOCALAPPDATA%\pnpm\global\*\node_modules`）、Volta、`/opt/homebrew/lib`。PATH 派生只读探测，不执行 shim。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/provider.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/provider.test.ts`
Expected: PASS。

---

### Task 4: Node 运行时选择

**Files:**
- Create: `packages/web/server/lib/codegraph/node-runtime.ts`
- Create: `packages/web/server/lib/codegraph/node-runtime.test.ts`

**Interfaces:**
- Consumes: `isSupportedNodeVersion`（Task 1）
- Produces: `NodeVersionProbe = (binary: string, env: NodeJS.ProcessEnv) => string | null`
- Produces: `resolveNodeRuntime(input: { execPath; env; platform; isBun; isElectron; codegraphRoots: string[]; probeVersion: NodeVersionProbe }): NodeRuntime`

- [ ] **Step 1: 写失败测试**

```ts
// Node 24 宿主：source 'host'，supported true
// Node 26 宿主 + <root>/current/node.exe 可用：source 'codegraph-bundled'，supported true
// Electron：probe 收到 ELECTRON_RUN_AS_NODE='1'
// Bun：使用 'node'，source 'host-node'
// 宿主 26 且无自带 Node：保留宿主，supported false
// OPENCHAMBER_NODE_BINARY 优先，source 'override'
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/node-runtime.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

顺序：override → Electron/host（探测带 `ELECTRON_RUN_AS_NODE`）→ Bun 的 `node` → 不支持时尝试 `codegraphRoots` 下的 `current/node.exe`、`current/node`、`current/bin/node`、`node_modules/@colbymchenry/codegraph-<platform>-<arch>/node{.exe}`；仍无则保留宿主并 `supported:false`。版本探测缓存由调用方负责。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/node-runtime.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/node-runtime.test.ts`
Expected: PASS。

---

### Task 5: 索引健康探测与体积

**Files:**
- Create: `packages/web/server/lib/codegraph/health.ts`
- Create: `packages/web/server/lib/codegraph/health.test.ts`

**Interfaces:**
- Produces: `HealthRun = (args: string[], root: string) => Promise<{ code: number | null; stdout: string; stderr: string }>`
- Produces: `probeIndexHealth(input: { root: string; run: HealthRun; now?: () => number; timeoutMs?: number }): Promise<CodeGraphIndexHealth | null>`
- Produces: `directorySize(root: string, options?: { maxEntries?: number }): Promise<number | null>`

- [ ] **Step 1: 写失败测试**

```ts
// 参数是 ['status', '--json', root]（不是 -p）
// 正常 JSON 解析 fileCount/nodeCount/edgeCount/lastIndexed
// 明确 stale 字段 → stale true
// 非零退出 → null（不是 initialized:false）
// 非法 JSON → null
// 超时 → null
// directorySize 累加 db/wal 并遵守 maxEntries
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/health.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

schema `.passthrough()`；`stale` 只在 CLI 明确给出相关字段时设置，否则 `null`；`skippedFiles` 宽松解析；`AbortSignal.timeout` 或 race 实现超时。`directorySize` 有界递归，失败返回 `null`。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/health.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/health.test.ts`
Expected: PASS。

---

### Task 6: 运行时管理器

**Files:**
- Create: `packages/web/server/lib/codegraph/runtime-manager.ts`
- Create: `packages/web/server/lib/codegraph/runtime-manager.test.ts`

**Interfaces:**
- Consumes: `CodeGraphRuntime`（Task 3）、`CodeGraphRuntimeInfo`（Task 1）、`resolveNodeRuntime`（Task 4）、`isOutdatedCodeGraph`（Task 1）
- Produces: `createCodeGraphRuntimeManager(deps: { resolve: () => CodeGraphRuntime | null; resolveNode: (runtime) => NodeRuntime; probeVersion: (runtime) => Promise<string | null>; registry: () => CodeGraphRuntimeInfo['registry']; now?: () => number; ttlMs?: number }): CodeGraphRuntimeManager`
- Produces: `CodeGraphRuntimeManager = { current(): CodeGraphRuntimeInfo; runtime(): CodeGraphRuntime | null; refresh(): Promise<CodeGraphRuntimeInfo>; invalidate(): void; subscribe(listener): () => void }`

- [ ] **Step 1: 写失败测试**

```ts
// refresh 解析 runtime + version + node，found true
// ttl 内第二次 refresh 不重复探测
// invalidate 后重新探测
// 探测失败时 version null、found 仍 true
// runtime 从 null 变 found 时通知订阅者
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/runtime-manager.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

内部保存 `runtime`、`info`、`lastProbeAt`；`refresh` 串行化（single-flight）；`subscribe` 仅在 `found/source/version/node.supported` 变化时通知。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/runtime-manager.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/runtime-manager.test.ts`
Expected: PASS。

---

### Task 7: 服务层状态、重建与清理

**Files:**
- Modify: `packages/web/server/lib/codegraph/service.ts`
- Modify: `packages/web/server/lib/codegraph/contracts.ts`
- Test: `packages/web/server/lib/codegraph/service.test.ts`

**Interfaces:**
- Consumes: `CodeGraphRuntimeManager`（Task 6）、`probeIndexHealth`（Task 5）
- Produces: `CodeGraphService` 增加 `reindex(directory: string, root: string): Promise<CodeGraphStatus>`、`cleanup(directory: string, root: string): Promise<CodeGraphStatus>`
- Produces: `CodeGraphServiceDeps` 的 `runtime` 改为 `runtime: CodeGraphRuntimeManager | null`，新增 `probeHealth?: (root: string) => Promise<CodeGraphIndexHealth | null>`
- Produces: `status()` 不等待健康探测：先返回缓存/`healthProbing`，后台探测完成后 `onChange`

- [ ] **Step 1: 写失败测试**

```ts
// status 返回 runtime 和 healthProbing=true，随后 health 就绪
// 健康探测失败 → health=null，且不返回 initialized:false
// reindex 传 root：已索引执行 ['index', root]
// reindex 未索引执行 ['init', root, '--yes']
// reindex 拒绝不在 resolution/candidates 中的 root
// cleanup 执行 ['uninit', root, '--force']
// cleanup 在 uninit 不支持时删除 <root>/.codegraph（仅当 root 在允许集合内）
// cleanup 拒绝非 .codegraph 根
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/service.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`statusOf` 通过管理器 `refresh()`（TTL）取 `runtime`；解析出 `indexed` 时查健康缓存（TTL `CODEGRAPH_HEALTH_TTL_MS`），未命中则启动 `void probe().then(...)` 并置 `healthProbing:true`。`reindex`/`cleanup` 使用 `path.resolve` + `realpath` 比较允许的 root 集合；`cleanup` 先试 `uninit --force`，CLI 报未知命令时回退为删除 `<root>/.codegraph`。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/service.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/service.test.ts`
Expected: PASS。

---

### Task 8: 路由、接线与自动索引门禁

**Files:**
- Modify: `packages/web/server/lib/codegraph/routes.ts`
- Modify: `packages/web/server/lib/codegraph/wiring.ts`
- Test: `packages/web/server/lib/codegraph/routes.test.ts`（新建）

**Interfaces:**
- Consumes: `CodeGraphService`（Task 7）、`createCodeGraphRuntimeManager`（Task 6）
- Produces: `POST /api/codegraph/reindex` 请求 `{ directory, root }`
- Produces: `POST /api/codegraph/cleanup` 请求 `{ directory, root, confirm: true }`
- Produces: `registerCodeGraphRoutes` 依赖增加 `runtimeInfo: () => CodeGraphRuntimeInfo`
- Produces: 自动索引条件 `runtime.found && runtime.node.supported && phase === 'idle'`

- [ ] **Step 1: 写失败测试**

```ts
// reindex/cleanup 缺 root → 400
// root 越界 → 400
// cleanup 缺 confirm → 400
// 无 runtime 时 status 仍返回 200 且不触发 index
// runtime.found=false 时 empty+eligible 不自动索引
// runtime 从不可用变可用时清除 no-cli 失败 phase（服务层单测）
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/routes.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

wiring 创建管理器并注入 service；启动时 `void manager.refresh()`。routes 在自动索引条件中加入运行时与安装态判断。`reindex`/`cleanup` 只接受 `root`，不扩展 `isKnownDirectory`。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/routes.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/routes.test.ts`
Expected: PASS。

---

### Task 9: UI 类型、API 与 store

**Files:**
- Modify: `packages/ui/src/lib/codegraph/types.ts`
- Modify: `packages/ui/src/lib/codegraph/api.ts`
- Modify: `packages/ui/src/lib/codegraph/events.ts`
- Modify: `packages/ui/src/lib/openchamberEvents.ts`（接入 envelope）
- Modify: `packages/ui/src/stores/useCodeGraphStore.ts`
- Test: `packages/ui/src/stores/useCodeGraphStore.test.ts`（新建）

**Interfaces:**
- Consumes: server `CodeGraphStatus`/`CodeGraphRuntimeInfo` 形状（Task 1/7）
- Produces: `fetchCodeGraphRuntime()`、`requestCodeGraphReindex(directory, root)`、`requestCodeGraphCleanup(directory, root)`
- Produces: `requestCodeGraphInstall(version?)`、`cancelCodeGraphInstall()`、`requestCodeGraphUninstall(version)`
- Produces: store 字段 `runtime: CodeGraphRuntimeInfo | null`、`install: CodeGraphInstallInfo | null`、`npm: CodeGraphNpmInfo | null`、`managed: CodeGraphManagedInfo | null`、`policy: CodeGraphPolicyInfo | null`、`refreshRuntime()`、`reindex(directory, root)`、`cleanup(directory, root)`、`startInstall(version?)`、`cancelInstall()`、`uninstall(version)`（动作不能叫 `install`：与同名状态字段冲突）
- Produces: `dispatchCodeGraphRuntimeEvent(envelope, emit)`（`openchamber:codegraph-runtime`，与现有 `dispatchCodeGraphStatusEvent` 同形）；`openchamberEvents.ts` 调用它并转发给 `useCodeGraphStore.getState().applyRuntimeEvent(payload)`

- [ ] **Step 1: 写失败测试**

```ts
// runtime 事件把 state 合并进 runtime/install
// dispatchCodeGraphRuntimeEvent 对非本类型返回 false，对合法 payload 返回 true
// reindex 调用正确 URL/body
// cleanup 调用带 confirm:true
// install 调用 POST /api/codegraph/install 并带 version
// cancelInstall 调用 POST /api/codegraph/install/cancel
// status 新字段在 store 中保留
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/ui test`
Expected: FAIL（新测试失败；既有基线失败除外）。

- [ ] **Step 3: 实现**

类型与 server 保持一致；`runtimeFetch` 沿用现有封装；store 不做乐观更新，成功后 `applyStatus`。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/ui test`
Expected: PASS（仅既有基线失败）。

- [ ] **Step 5: 验证**

Run: `bun run type-check:ui`
Expected: 无错误。

---

### Task 10: 设置行显示版本/健康/重建

**Files:**
- Create: `packages/ui/src/components/sections/openchamber/CodeGraphSettingsRow.tsx`
- Modify: `packages/ui/src/components/sections/openchamber/OpenChamberToolsSettings.tsx:483-497`
- Modify: `packages/ui/src/lib/i18n/messages/codegraph.i18n.ts`
- Test: `packages/ui/src/components/sections/openchamber/CodeGraphSettingsRow.test.tsx`

**Interfaces:**
- Consumes: store（Task 9）
- Produces: `CodeGraphSettingsRow` 渲染四种状态：未安装、已安装（版本/来源/Node）、版本过低、索引陈旧/体积超限
- Produces: 新 i18n 键（每个 15 locale）：`codegraph.runtime.version`、`codegraph.runtime.source.*`、`codegraph.runtime.nodeUnsupported`、`codegraph.runtime.outdated`、`codegraph.index.reindex`、`codegraph.index.reindexing`、`codegraph.index.stale`、`codegraph.index.size`、`codegraph.index.skipped`、`codegraph.health.probing`

- [ ] **Step 1: 写失败测试**

```tsx
// 未安装：显示“未检测到 CLI”
// 已安装 1.6.0：显示版本、来源、outdated 提示
// node.supported=false：显示警告
// health.stale=true：显示重建按钮
// health.sizeBytes > 2GB：显示体积告警
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/ui test`
Expected: FAIL。

- [ ] **Step 3: 实现**

行组件保持与 `ToolRow` 视觉一致；重建按钮调用 `store.reindex(directory, resolution.root)`；不新增页面。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/ui test`
Expected: PASS（仅基线失败）。

- [ ] **Step 5: 验证**

Run: `bun run type-check:ui && bun run check:changed`
Expected: 类型通过；文件大小项若仍因 `runtime.ts` 超限按既有方式记录。

---

## Phase 2：安装 / 升级 / 卸载

### Task 11: 镜像来源解析与安装参数

**Files:**
- Modify: `packages/web/server/lib/npm/npm-registry-config.ts`
- Create: `packages/web/server/lib/codegraph/install.ts`
- Test: `packages/web/server/lib/npm/npm-registry-config.test.ts`（新建或补充）、`packages/web/server/lib/codegraph/install.test.ts`

**Interfaces:**
- Produces: `resolveNpmRegistryInfo(input?: { policyRegistry?: string | null; profileRegistry?: string | null; env?: NodeJS.ProcessEnv; npmrcRegistry?: string | null }): { url: string | null; source: 'policy' | 'env' | 'profile' | 'npmrc' | 'default' }`（顺序 policy → env → profile → npmrc → default；`npmrcRegistry` 缺省时读用户 `.npmrc` 的 `registry`）
- Produces: 调用方从 `readMergedSettingsSync({ fs, path, settingsFilePath })` 取 `npmRegistry` 作为 `profileRegistry`（该键已存在于 settings registry，无需新增设置项）
- Produces: `installPaths(dataDirectory: string): { root: string; versions: string; pointer: string }`
- Produces: `buildInstallArgs(input: { staging: string; version: string; registry: string | null }): string[]`
- Produces: `buildIsolatedNpmrc(registry: string): string`
- Produces: `commitManagedInstall(input: { dataDirectory: string; staging: string; version: string }): Promise<ManagedInstall>`

- [ ] **Step 1: 写失败测试**

```ts
// 企业策略 npmRegistry 优先，source 'policy'
// npm_config_registry source 'env'
// 非企业 profile 设置 source 'profile'
// 用户 .npmrc 的 registry source 'npmrc'
// 都没有 source 'default'、url null
// buildInstallArgs 含 --ignore-scripts/--no-audit/--no-fund/--loglevel=http/--userconfig/--globalconfig
// npmrc 含 registry 与 @colbymchenry:registry
// 非法版本抛错
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/install.test.ts server/lib/npm/npm-registry-config.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`resolveNpmRegistryInfo` 不改变现有 `resolveNpmRegistryRequest` 行为；仅补充来源判定。`commitManagedInstall` 把 staging rename 到 `versions/<version>`，再 `writeManagedPointer`；目标已存在时先删除旧目录并在失败时保留指针。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/install.test.ts server/lib/npm/npm-registry-config.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/install.test.ts server/lib/npm/npm-registry-config.test.ts`
Expected: PASS。

---

### Task 12: npm 进程、取消与镜像 host 校验

**Files:**
- Create: `packages/web/server/lib/codegraph/npm-runner.ts`
- Create: `packages/web/server/lib/codegraph/npm-runner.test.ts`

**Interfaces:**
- Consumes: `findWindowsPackageManagerShim`、`findWindowsCommandInterpreter`（`package-manager-probe.ts`）
- Produces: `resolveNpmCommand(input: { platform; env; exists? }): { command: string; prefixArgs: string[]; viaShell: boolean } | null`
- Produces: `redactAuth(line: string): string`
- Produces: `assertRegistryHosts(lines: string[], registryUrl: string): boolean`（解析 `http fetch GET <code> <url>`）
- Produces: `runNpm(input: { npm; args; cwd; env; timeoutMs; onLine; signal? }): Promise<{ code: number | null; cancelled: boolean; timedOut: boolean }>`

- [ ] **Step 1: 写失败测试**

```ts
// Windows 解析 npm.cmd + cmd.exe
// POSIX 返回 npm
// 找不到 npm → null
// 取消杀掉进程并返回 cancelled
// 超时返回 timedOut
// 日志脱敏 _authToken / _auth / password
// 请求 host 与镜像不一致 → assertRegistryHosts false
// 只有镜像 host → true
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/npm-runner.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

Windows 用 `cmd.exe /d /s /c` 包裹已严格校验的参数；POSIX 直接 spawn。取消：Windows `taskkill /PID <pid> /T /F`，POSIX `SIGTERM` 后 `SIGKILL`。日志环由调用方维护，runner 只回调 `onLine`。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/npm-runner.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/npm-runner.test.ts`
Expected: PASS。

---

### Task 13: 安装任务状态机与接口

**Files:**
- Create: `packages/web/server/lib/codegraph/install-service.ts`
- Modify: `packages/web/server/lib/codegraph/routes.ts`
- Modify: `packages/web/server/lib/codegraph/wiring.ts`
- Test: `packages/web/server/lib/codegraph/install-service.test.ts`、`routes.test.ts`

**Interfaces:**
- Consumes: Task 11/12 + runtime manager（Task 6）
- Produces: `createCodeGraphInstaller(deps): { info(); install(version?); cancel(); uninstall(version?); subscribe(listener) }`
- Produces: `GET /api/codegraph/runtime`、`POST /api/codegraph/install`、`POST /api/codegraph/install/cancel`、`POST /api/codegraph/uninstall`
- Produces: 事件 `openchamber:codegraph-runtime`（payload `{ runtime: CodeGraphRuntimeInfo }`）
- Produces: wiring 依赖增加 `broadcastUiEvent?: (event: { type: string; properties: object }) => void` 与 `onRuntimeChanged: () => Promise<void>`；runtime.ts 传入现有 `broadcastOpenChamberUiEvent`

- [ ] **Step 1: 写失败测试**

```ts
// 成功安装：staging 校验 → 指针写 → runtime.invalidate + refresh
// 失败/取消：staging 删除、旧指针不变
// 并发 install → 第二次抛 install-in-progress
// 企业模式无镜像 → registry-required，不启动 npm
// npm 缺失 → npm-missing
// 非目标 host → 安装失败，指针不变
// uninstall 只删托管版本
// runtime 路由返回 install/npm/managed/policy 载荷
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/install-service.test.ts server/lib/codegraph/routes.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

任务状态内存态；`install()` 串行；成功顺序：commit → `manager.invalidate()` → `await manager.refresh()` → `onRuntimeChanged()`。失败不调用 `onRuntimeChanged`。事件按 500ms 节流日志行。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/install-service.test.ts server/lib/codegraph/routes.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph`
Expected: 全通过。

---

### Task 14: 扩展服务环境下发与重启链路

**Files:**
- Modify: `packages/web/server/lib/guests/service.ts`（`beginGuestServiceHost` / env 构造）
- Modify: `packages/web/server/runtime.ts`（wiring 回调）
- Test: `packages/web/server/lib/guests/service-env.test.ts`（新建）

**Interfaces:**
- Produces: `beginGuestServiceHost({ registryDir, extraEnv }: { registryDir?: string | null; extraEnv?: (guest: { id: string }) => Record<string, string> })`
- Produces: runtime.ts 的 `onRuntimeChanged` 顺序：`refreshManagedConfigFile()` → `stopGuestService('openchamber-builtin-codegraph')` → `restartOpenCode('codegraph-install')`；仅在托管 OpenCode（非 external）时重启，并做 500ms 去抖

- [ ] **Step 1: 写失败测试**

```ts
// extraEnv 只为 openchamber-builtin-codegraph 返回变量
// 其它 guest 拿不到 OPENCHAMBER_CODEGRAPH_CLI
// 环境仍保留 PATH/HOME 与 SERVICE_TOKEN/PORT
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/guests/service-env.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`startGuestService` 在现有 env 之后合并 `extraEnv({id})`，但不允许覆盖 `OPENCHAMBER_SERVICE_PORT` / `OPENCHAMBER_SERVICE_TOKEN` / host callback。runtime.ts 注入 `OPENCHAMBER_CODEGRAPH_CLI`、`OPENCHAMBER_NODE_BINARY`、可选超时。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/guests/service-env.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run --cwd packages/web vitest run server/lib/guests/service-env.test.ts`
Expected: PASS。

---

### Task 15: UI 安装确认、进度与取消

**Files:**
- Create: `packages/ui/src/components/codegraph/CodeGraphInstallDialog.tsx`
- Modify: `packages/ui/src/components/sections/openchamber/CodeGraphSettingsRow.tsx`
- Modify: `packages/ui/src/lib/i18n/messages/codegraph.i18n.ts`
- Test: `packages/ui/src/components/codegraph/CodeGraphInstallDialog.test.tsx`

**Interfaces:**
- Consumes: store `install`、`npm`、`policy`、`startInstall()`、`cancelInstall()`
- Produces: 确认框展示包名/版本/镜像/目标目录/磁盘提示；进度展示已用时间/日志尾部/取消；失败展示错误码
- Produces: i18n 键：`codegraph.install.button`、`codegraph.install.confirmTitle`、`codegraph.install.confirmBody`、`codegraph.install.registry`、`codegraph.install.target`、`codegraph.install.diskHint`、`codegraph.install.running`、`codegraph.install.cancel`、`codegraph.install.failed`、`codegraph.install.npmMissing`、`codegraph.install.registryRequired`

- [ ] **Step 1: 写失败测试**

```tsx
// 未安装 + npm 可用 + 镜像存在 → 显示安装按钮
// npm 缺失 → 不显示按钮，显示 npmMissing
// 企业模式无镜像 → 不显示按钮，显示 registryRequired
// 安装中 → 显示取消与已用时间
// 失败 → 显示错误信息
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/ui test`
Expected: FAIL。

- [ ] **Step 3: 实现**

确认框使用现有 Dialog 组件；进度只显示 indeterminate + elapsed，不显示假百分比；日志用等宽 `pre` 折叠。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/ui test`
Expected: PASS（仅基线失败）。

- [ ] **Step 5: 验证**

Run: `bun run type-check:ui && bun run check:changed`
Expected: 类型通过。

---

## Phase 3：资源治理

### Task 16: 体积告警与清理入口

**Files:**
- Modify: `packages/ui/src/components/sections/openchamber/CodeGraphSettingsRow.tsx`
- Modify: `packages/ui/src/lib/i18n/messages/codegraph.i18n.ts`
- Test: `packages/ui/src/components/sections/openchamber/CodeGraphSettingsRow.test.tsx`

**Interfaces:**
- Consumes: `health.sizeBytes`、`health.skippedFiles`、store `cleanup(directory, root)`
- Produces: 阈值常量 `CODEGRAPH_SIZE_WARN_BYTES = 2 * 1024 ** 3`（UI 侧）
- Produces: i18n 键：`codegraph.index.cleanup`、`codegraph.index.cleanupConfirm`、`codegraph.index.sizeWarn`、`codegraph.index.skippedFiles`

- [ ] **Step 1: 写失败测试**

```tsx
// sizeBytes > 2GB → 显示告警与清理按钮
// 点击清理需要二次确认（渲染确认文案）
// skippedFiles 非空 → 列出数量/路径
// 未超阈值 → 不显示告警
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/ui test`
Expected: FAIL。

- [ ] **Step 3: 实现**

清理调用 `cleanup(directory, resolution.root)`；不做自动删除。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/ui test`
Expected: PASS（仅基线失败）。

- [ ] **Step 5: 验证**

Run: `bun run type-check:ui && bun run check:changed`
Expected: 类型通过。

---

## Phase 4：面板与 Agent 集成

### Task 17: 扩展服务新端点与状态区分

**Files:**
- Modify: `packages/extensions/codegraph/service/main.ts`
- Modify: `scripts/codegraph-extension.test.mjs`
- Test: `scripts/codegraph-extension.test.mjs`

**Interfaces:**
- Produces: `GET /node`、`GET /cycles`、`GET /implementations`、`GET /files?tests=include|exclude|only`
- Produces: `/status` 返回 `availability: 'ready' | 'not-indexed' | 'no-cli'`，CLI 失败返回 `ok:false`
- Produces: 超时 `OPENCHAMBER_CODEGRAPH_TIMEOUT_MS` 覆盖，默认 `status/query/node` 20s，`impact/cycles/implementations` 60s

- [ ] **Step 1: 写失败测试**

```js
// 无 CLI → status availability 'no-cli'
// CLI 非零退出 → ok:false（不是 not-indexed）
// 未初始化 → availability 'not-indexed'
// /node 参数校验与 JSON 形状
// /cycles、/implementations 透传
// /files?tests=only 传对应 flag
```

- [ ] **Step 2: 运行并确认失败**

Run: `node --test scripts/codegraph-extension.test.mjs`
Expected: FAIL。

- [ ] **Step 3: 实现**

先运行 `codegraph files --help`（1.6.7）确认 `--tests` 的取值拼写；若该 flag 名不同，以 CLI 实际输出为准并同步更新测试。复用 `runCodeGraph`，按端点选择超时；保持 Bearer、绝对目录、`execFile` 无 shell。

- [ ] **Step 4: 运行并确认通过**

Run: `node --test scripts/codegraph-extension.test.mjs`
Expected: PASS（真实 CLI 用例按现有 opt-in 条件）。

- [ ] **Step 5: 验证**

Run: `node --test scripts/codegraph-extension.test.mjs`
Expected: PASS。

---

### Task 18: 面板标签与符号详情

**Files:**
- Modify: `packages/extensions/codegraph/panel/main.ts`
- Modify: `packages/extensions/codegraph/panel/main.test.ts`

**Interfaces:**
- Consumes: Task 17 端点
- Produces: 标签页 符号 / 文件 / 循环依赖；符号详情展示 `/node` 源码；版本 <1.6.3 隐藏 cycles/测试筛选
- Produces: 无 CLI 空态文案（设置中安装）

- [ ] **Step 1: 写失败测试**

```ts
// 无 CLI → 显示安装提示，不显示查询表单
// 点击符号 → 请求 /node 并渲染源码行
// version <1.6.3 → 不渲染 cycles 标签
```

- [ ] **Step 2: 运行并确认失败**

Run: `node --test scripts/codegraph-extension.test.mjs`（以及 panel 现有测试）
Expected: FAIL。

- [ ] **Step 3: 实现**

面板保持单文件、IIFE；新视图复用现有样式类；不新增依赖。

- [ ] **Step 4: 运行并确认通过**

Run: `node --test scripts/codegraph-extension.test.mjs`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run extensions:build`
Expected: 构建成功。

---

### Task 19: 候选项目上下文注入

**Files:**
- Modify: `packages/extensions/codegraph/package.json`（capabilities + instructions）
- Modify: `packages/web/server/runtime.ts`（组合 `forDirectory`）
- Create: `packages/web/server/lib/codegraph/instructions.ts`
- Test: `packages/web/server/lib/codegraph/instructions.test.ts`

**Interfaces:**
- Consumes: `resolveCodeGraphProject`（`resolve.ts`）
- Produces: `codegraphInstructionText(directory: string, resolve?): Promise<string>`（≤4096 字符，10 秒缓存）
- Produces: `createCodeGraphInstructions({ resolve, ttlMs })` 返回 `{ text(directory): Promise<string> }`
- Produces: runtime.ts 构造 `{ forDirectory: async (directory, guestIds) => ... }` 传给 `createGuestAgentContext`：先取 `guestInstructions.forDirectory(directory, guestIds)`，仅当 `guestIds.has('openchamber-builtin-codegraph')` 且文本非空时，把文本追加到该 guest 的条目（无条目则新增一条），不产生重复条目

- [ ] **Step 1: 写失败测试**

```ts
// candidates → 文本包含相对路径与 projectPath 提示
// indexed && viaSubScan → 文本包含真实 root 绝对路径
// indexed 正常 → 空字符串
// refused/empty → 空字符串
// 10 秒内重复调用不重复扫描
// 文本截断到 4096
```

- [ ] **Step 2: 运行并确认失败**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/instructions.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

manifest 增加 `"instructions"` 能力与 `"instructions": true`；runtime.ts 用惰性变量绑定（`guestAgentContext` 构造早于 wiring），不调整初始化顺序。

- [ ] **Step 4: 运行并确认通过**

Run: `bun run --cwd packages/web vitest run server/lib/codegraph/instructions.test.ts`
Expected: PASS。

- [ ] **Step 5: 验证**

Run: `bun run type-check:web && bun run extensions:build && bun run check:changed`
Expected: 类型与构建通过。

---

## 验收清单

- [ ] 阶段 1：`bun run --cwd packages/web vitest run server/lib/codegraph`、`bun run type-check:web`、`bun run type-check:ui`
- [ ] 阶段 2：安装相关 server 测试、UI 测试、`node --test scripts/codegraph-extension.test.mjs`
- [ ] 阶段 3：UI 测试
- [ ] 阶段 4：`bun run extensions:build`、`node --test scripts/codegraph-extension.test.mjs`
- [ ] 端到端（真实 CLI，opt-in）：无 CLI 的临时数据目录 → 安装（假 npm）→ 指针生成 → 解析成功 → 重启回调触发
- [ ] 企业模式：无 `npmRegistry` 时安装按钮禁用；有镜像时参数包含隔离 npmrc
- [ ] 不提交 git（除非用户授权）
