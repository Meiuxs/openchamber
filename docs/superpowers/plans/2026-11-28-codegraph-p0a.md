# CodeGraph P0-a Implementation Plan（修订版）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 OpenChamber 内置 CodeGraph：全局一条受管 MCP 条目（默认开启），打开项目时按“向上找 → 向下探 → 必要才建”的规则准备索引，非 Git 项目弹窗让用户勾选子目录后再建。

**Architecture:** 服务端新增 `packages/web/server/lib/codegraph/`（解析、provider、索引服务、路由），经 `opencode.managed.json` 的 `mcp.servers` 段交给 OpenCode；UI 用一个轻量 store + 全局弹窗 + Settings 开关行。

**Tech Stack:** TypeScript（服务端，`.js` 扩展名导入）、Express、vitest（server）、`bun:test` + `react-dom/server`（UI）、zustand（UI）。

**Spec:** `docs/superpowers/specs/2026-11-28-codegraph-and-open-code-review-integration-design.md`（§4.1）

## 审查修订摘要（第一轮审查结论已并入）

1. **不新增依赖。** 复用 CodeGraph 安装器留下的副本（`%LOCALAPPDATA%\codegraph\current\lib\dist\bin\codegraph.js` / `~/.local/share/codegraph/current/...`），并支持 `OPENCHAMBER_CODEGRAPH_CLI` 覆盖。理由：服务端 `tsc` 不打包依赖；离线包只 bundle `bundleDependencies`；Electron `asarUnpack` 白名单不含其原生 `.node`。
2. **托管配置形状是 `mcp.servers.<name>`**（`config-v2.ts` 的 `writeMcpEntry`），不是 `mcp.<name>`。
3. **设置变更必须能被感知**：`settings-reconciliation.ts` 的 `MANAGED_PLUGIN_SETTINGS_KEYS` 加入 `codegraphEnabled`；`settings/managed-plugin-settings.ts` 是死代码，不改。
4. **Git/工作区项目 0 个子索引 → 后台自动 `init`**（设计 §4.1 ②0 个分支），非 Git 才走弹窗。为此 `empty` 必须带 `eligible`。
5. **事件形状**跟现有事件流一致：`{ type: 'openchamber:codegraph-status', properties: { directory } }`，并在 UI 事件表登记。
6. **UI 目录来源**：`useDirectoryStore.currentDirectory`（已有），目录变化时 `refresh`。
7. **测试框架**：server 用 `packages/web` 的 vitest（`.test.ts`）；UI 用 `bun:test` + `react-dom/server`（`.test.tsx`），命令传**目录**给 `scripts/run-isolated-tests.mjs`。

## Global Constraints

- **不执行任何 git / GitHub 命令**（仓库规则；验证步骤止于检查）。
- **不新增依赖。**
- 所有拉起 CodeGraph 的子进程都必须带 `DO_NOT_TRACK=1`。
- 服务端模块用 `.js` 扩展名导入；server 测试用 vitest（`describe/expect/it`），UI 测试用 `bun:test`。
- 索引状态必须是权威值：失败不能伪装成“没有结果”。
- UI 文案必须走 `@/lib/i18n`；新增 `messages/codegraph.i18n.ts`，并在 15 个 locale 字典展开，每个都要真实翻译。
- 桌面端拉起 node 子进程需 `ELECTRON_RUN_AS_NODE=1`；`process.execPath` 是 bun 时不能直接当 node 用。
- 补丁完成后跑 `bun run check:changed`。

## Review Focus

1. **非 Git 项目且没有候选子目录**：显示“未发现子项目”，不是空列表或报错 → Task 1 `eligible:false` + Task 6 空态。
2. **向上已有 `.codegraph/`**：必须以它为准，不重建 → Task 1 up-walk 优先测试。
3. **用户点“不用了”后再次打开**：不重复弹窗 → Task 4 决定持久化测试。
4. **索引进程失败/被杀**：状态 `failed` 且带原因，可重试，不停在 `indexing` → Task 4 失败路径。
5. **CLI 不存在、或子进程是 bun/Electron**：设置里显示不可用原因，MCP 条目不写入，会话不受影响 → Task 3 + Task 5 降级测试。

---

### Task 1: 索引解析（纯逻辑）✅ 已实现

**Files:** `packages/web/server/lib/codegraph/contracts.ts`、`resolve.ts`、`resolve.test.ts`

**Produces**
```ts
type CodeGraphResolution =
  | { kind: 'indexed'; root: string; viaSubScan: boolean }
  | { kind: 'candidates'; base: string; candidates: CodeGraphCandidate[] }
  | { kind: 'empty'; base: string; eligible: boolean }
  | { kind: 'refused'; base: string; reason: 'filesystem-root' | 'home' };
findNearestIndexRoot(directory, options?: { stopAt?: string }): Promise<string | null>
resolveCodeGraphProject(directory, options?: { stopAt?: string }): Promise<CodeGraphResolution>
```

规则：向上找 `.codegraph` → 命中即用；否则 `eligible = 有 .git 或工作区清单`，eligible 向下 BFS（深度 ≤4、≤64、跳过清单目录）；`empty.eligible` 区分“Git 但没索引（可自动建）”与“非 Git（要问人）”。非 Git 不扫已有索引，只列直接子目录里的项目清单。

**测试**：9 个用例，真实临时目录，`stopAt` 隔离机器级 `.codegraph`（本机 `~/.codegraph`、`D:\Code\.codegraph` 确实存在）。

---

### Task 2: 托管配置支持 `mcp.servers` ✅ 已实现

**Files:** `managed-plugin-config.ts`（`appendManagedMcp`）、`managed-config-file.ts`、两个 `.test.ts`

- `appendManagedMcp(rawConfig, servers)`：`mcp` / `mcp.servers` 非对象时抛错；同名覆盖；空 map 不改动配置。
- `ManagedConfigFile.mcp?: { servers: Record<string, ManagedMcpServer> }`。
- `writeConfigFile` 写 `mcp: { servers }`；`buildManagedChildEnv` 在 `OPENCODE_CONFIG_CONTENT` 分支追加。
- provider 抛错时 `.catch(() => ({}))`，不阻塞 OpenCode 子进程。

**测试**：4 + 6 个用例，含“owned 文件”“CONTENT 分支”“provider 抛错降级”。

---

### Task 3: provider + 设置开关 + 企业策略 ✅ 已实现

**Files:** `codegraph/provider.ts`、`provider.test.ts`、`enterprise-mode.ts`、`settings-reconciliation.ts`、`settings-helpers.ts`、UI 注册表与 store 四个文件、两个 registry 快照。

**Produces**
```ts
resolveCodeGraphRuntime({ execPath, packageRoot, env, platform, homedir, exists }): CodeGraphRuntime | null
codeGraphMcpServers({ enabled, runtime }): Record<string, ManagedMcpServer>
```

解析顺序：`OPENCHAMBER_CODEGRAPH_CLI` → 打包内置 → 用户级安装目录。找不到返回 `null`。

**设置**：`codegraphEnabled`，`scope: 'instance'`，默认 `true`；`AGENT_TOOL_BOOLEAN_KEYS` 加它；`settings-reconciliation` 的 managed 键集合加它。

**企业策略**：`policyFileSchema.codegraph`（可选布尔）、`EnterprisePolicy.codegraph`、`parsePolicyFile` 白名单必须同步（**漏这里会读到 undefined**，已踩过）；`fromFile?.codegraph !== false`（默认允许）；策略文件非法时 `false`（fail-closed）。

---

### Task 4: 索引服务（状态、决定、执行器）

**Files:** Create `codegraph/store.ts`、`codegraph/service.ts`；Test `codegraph/service.test.ts`

**Interfaces**
```ts
type CodeGraphService = {
  status(directory: string): Promise<CodeGraphStatus>;
  setDecision(directory: string, decision: CodeGraphDecision): Promise<void>;
  index(directory: string, targets: string[]): Promise<CodeGraphStatus>;
};
createCodeGraphService({ fs, storePath, runtime, run, onChange })
```
`run(args, { cwd, env })` 注入（生产用 `child_process.spawn`，测试用假函数）。

**行为**
- 决定持久化到 `{ version: 1, projects: { [canonicalPath]: { decision, updatedAt } } }`，原子写。
- `index` 对每个 target 执行 `['init', target, '--yes']`，`cwd = target`，`env` 含 `DO_NOT_TRACK: '1'`。
- 任一非 0 退出 → `failed` + stderr 尾部（≤500 字符）；全部成功 → `ready` 且记录 `indexed`。
- 同目录索引进行中再次 `index` 直接返回当前状态。
- `runtime === null` → 立即 `failed`，错误消息说明未找到 CLI。

**测试**：跳过的决定被持久化；失败给出原因；参数与环境正确；并发去重；无 runtime 降级。

---

### Task 5: HTTP 路由与运行时接线

**Files:** Create `codegraph/routes.ts`、`routes.test.ts`；Modify `packages/web/server/runtime.ts`

**Interfaces**
```ts
registerCodeGraphRoutes(app, {
  service,
  isKnownDirectory: (directory: string) => Promise<boolean>,
})
```
- `GET /api/codegraph/status?directory=`
- `POST /api/codegraph/index` `{ directory, targets }`
- `POST /api/codegraph/decision` `{ directory, decision }`

`isKnownDirectory` 必须是 **async**（数据源 `listConfiguredProjects` 是异步），并接受会话 worktree 目录。`targets` 用 `realpath` 校验必须落在 `directory` 之内（防符号链接逃逸）。

**运行时接线**
- 构造 runtime/service；`onChange` 发 `broadcastOpenChamberUiEvent({ type: 'openchamber:codegraph-status', properties: { directory } })`。
- `createManagedConfigRuntime({ ..., listManagedMcpServers: async () => codeGraphMcpServers({ enabled, runtime }) })`，`enabled = policy.codegraph && settings.codegraphEnabled !== false`。
- **Git/工作区且 `empty.eligible` 的项目，在状态查询时触发一次后台 `index([base])`**（用 store 记住“已自动尝试”，避免每次刷新重跑）。
- 桌面端：`nodeBinary === process.execPath` 且是 Electron 时，子进程环境补 `ELECTRON_RUN_AS_NODE=1`；`process.execPath` 是 bun 时不当作 node。

**测试**：未知目录 400；targets 越界 400；成功透传 status；事件名为 `openchamber:codegraph-status` 且带 `properties`。

---

### Task 6: UI —— 弹窗、状态 store、设置开关、i18n

**Files:** Create `ui/src/lib/codegraph/{types,api}.ts`、`ui/src/stores/useCodeGraphStore.ts`、`ui/src/components/codegraph/CodeGraphIndexDialog.tsx`、`ui/src/lib/i18n/messages/codegraph.i18n.ts`；Modify `App.tsx`（挂载）、`OpenChamberToolsSettings.tsx`（开关行）、15 个 locale 字典。

**接线**：`useDirectoryStore.currentDirectory` 变化 → `refresh(directory)`；同时监听 `openchamber:codegraph-status`。自动打开条件：`codegraphEnabled === true`、`resolution.kind === 'candidates'` 或 `empty.eligible === false`、`decision === null`、且该项目本次会话未弹过。

**测试**：`bun:test` + `react-dom/server`（与 `AppLinkConfirmDialog.test.tsx` 同构）：候选列表渲染、空态渲染、勾选后回调的 target 列表。

---

### Task 7: 端到端验证

- [ ] `bun run --cwd packages/web vitest run server/lib/codegraph server/lib/opencode/managed-config-file.mcp.test.ts server/lib/opencode/managed-plugin-config.test.ts`
- [ ] `bun run --cwd packages/ui test`（既有失败以 `ui-suite-baseline-failures` 为基线；`settings-helpers.test.js` 的 `nestedRepositoryScanDepth` 漂移是既有失败）
- [ ] 启动隔离实例：`OPENCHAMBER_HMR_UI_PORT=4311 OPENCHAMBER_HMR_API_PORT=4312 bun run dev`
- [ ] 临时非 Git 目录 `plain/{api,web}`（各放 `package.json`）→ 打开 → 弹窗列出 `api`/`web` → 勾 `api` → 建索引 → `plain/api/.codegraph` 存在
- [ ] 检查实例目录的 `opencode.managed.json`：`mcp.servers.codegraph.environment.DO_NOT_TRACK === '1'`
- [ ] 关掉弹窗重开项目 → 不再弹
- [ ] 索引期间观察无发往 `telemetry.getcodegraph.com` 的连接
- [ ] `bun run check:changed`

## Self-Review

- 覆盖 §4.1 的全部交互分支；**候选注入会话上下文**延后到 P0-b（需要 OpenCode 侧注入点），已在 Task 7 记录为已知缺口。
- 类型在各任务间同名同形（`CodeGraphResolution` / `CodeGraphStatus` / `CodeGraphRuntime` / `ManagedMcpServer`）。
- 5 条 Review Focus 各自映射到 Task 1/4/3/5 的测试。
- 不新增依赖，避免离线包与 Electron asar 的连带风险。

---

## 实施与验证结果（2026-11-28）

- 单测：`vitest run server/lib/codegraph server/lib/opencode/managed-config-file.mcp.test.js` → 5 文件 / 38 用例通过；`type-check:web`、`type-check:ui` 无错误。
- UI：`bun test src/components/codegraph src/lib/i18n src/lib/settings` → 189 通过；`packages/vscode` 的 `settings-registry-gate.test.ts` → 8 通过。
- 端到端（真实 CLI，经 `wiring.ts` 的生产链路）：非 Git 目录放 `package.json` → `GET /api/codegraph/status` 触发自动索引 → `phase: ready`、`resolution.kind: indexed`、`.codegraph` 已生成 → `POST /api/codegraph/decision` 后 `decision` 稳定为 `indexed` 且不再重复提示；`mcpServers()` 产出 `mcp.servers.codegraph`（`node` + `serve --mcp`，`DO_NOT_TRACK=1`）。
- 端到端暴露并修复的两个真实缺陷：
  - **bun 宿主**：bun 1.4.4 的 `process.versions.node` 报 26.x，CodeGraph 对 Node ≥ 25 硬退出。`resolveHostNodeBinary()` 现在在 bun 下改用真实的 `node`（可由 `OPENCHAMBER_NODE_BINARY` 覆盖），并有单测固定。
  - **路径未规范化**：Windows 8.3 短路径（`C:\Users\G00024~1`）绕过 home/根目录守卫并让向上查找越过 `stopAt` 边界。`resolve.ts` 统一用 `realpathSync.native` 规范化入口与 `stopAt`。
- 已知缺口：`packages/web/server/runtime.ts` 在 HEAD 已是 3166 行（上限 800），本次净增 14 行接线导致 `check:changed` 的 file-size 项仍失败；需要单独把 `main()` 里的组合根拆成模块后才能真正通过。`lint` / `dead code` 的失败来自工作区内其它并行改动（`db-bindings`、`guests/clone.ts`、`sourceBoard` 等），不在本特性文件内。

---

## P1-a：代码地图内置扩展（2026-11-29 完成）

规格 §4.2 的「内置扩展：panel + local service」已落地，包在 `packages/extensions/codegraph/`：

- `package.json`：`id = openchamber-builtin-codegraph`，rail panel + `page: true`，`service.permissions.exec = ["node", "codegraph"]`。
- `service/main.ts`（built 到 `service/main.js`）：只读 HTTP 服务，`/health`、`/status`、`/query`、`/graph`、`/impact`、`/files`；Bearer 校验、目录必须是绝对且存在的路径、命令一律 `execFile`（无 shell）、每个 CLI 调用 20s/8MB 上限、`DO_NOT_TRACK=1`。
- CLI 解析：`OPENCHAMBER_CODEGRAPH_CLI` → 用户级 launcher → npm 前缀 → 机器级位置（`ProgramData` / `Program Files` / `/usr/local/lib` / `/opt`），全部只读探测；`OPENCHAMBER_NODE_BINARY` 可覆盖运行时。
- `panel/main.ts`（built 到 IIFE）：状态条 + 符号搜索 + 调用方/被调用/影响范围，15 个 host locale 全量文案；无索引时显示「本项目尚未建立索引」，不伪装成「查不到」。
- `packages/extensions/registry.json` 增加条目；`bun run extensions:build` 产出 `packages/web/server/built-in-extensions/`（构建时用真实安装解析器校验 manifest）。
- 测试：`scripts/codegraph-extension.test.mjs`（11 个用例：根目录顺序、CLI 解析、Bearer/参数校验、五个接口的返回形状，以及一个**真实 CLI 端到端**：建索引→查询→callers）；`scripts/build-builtin-extensions.test.mjs` 增加真实包构建断言。
- 类型检查覆盖：`packages/extensions/codegraph/tsconfig.json` 已加入根 `tsconfig.json` 的 references，`bun run type-check` 会检查 panel 与 service 源码。

未做（需要产品决定）：把受管 MCP（`mcp.servers.codegraph`）显示在 Settings → MCP 列表里 —— 该列表只读用户/项目/`OPENCODE_CONFIG` 三层配置，受管配置是单独的 `opencode.managed.json`，当前不会出现在那里。

---

## P1-b：MCP 页面可见受管服务器 + 企业策略放开未列明来源（2026-11-29 完成）

### 受管 MCP 出现在 Settings → MCP
- 受管配置由 `createManagedConfigRuntime` 写入 `<instanceDir>/opencode.managed.json`；服务器在 `runtime.ts` 里用 `setManagedMcpConfigPath()` 把该路径登记给 MCP 视图（新增 `managed-config-location.ts` 只放文件名常量，避免循环依赖）。
- `mcp.ts` 每次列表/详情请求读取该文件的 `mcp.servers`，以 `{ managed: true, scope: null, path: null }` 合并进结果；同名时磁盘层（用户/项目）优先。
- `POST/PATCH/DELETE /api/config/mcp/:name` 命中受管名称时返回 **409**（`is managed by OpenChamber`），不会写盘。
- 前端：`McpServerWithScope.managed?: boolean`；命中时展示只读提示 + 命令，隐藏编辑表单与删除按钮。
- 测试：`server/lib/opencode/mcp-managed-view.test.js`（合并、同名优先级之外的缺省行为、不可变更、坏文件容错）、`config-entity-routes.test.js` 的 409 用例、`McpPage.managed.test.tsx` 的只读渲染。

### 企业策略：允许未列明来源
- 新增策略字段 `allowUnlistedExtensionSources`（默认 `false`），支持 `policy.json` 与 `OPENCHAMBER_ALLOW_UNLISTED_EXTENSION_SOURCES=1`。
- `installTrust()` 在该字段为 true 时回到 open 模式（任意 HTTPS 来源；回环/链路本地仍拦截），`enterpriseBlockedCapabilities()` 也不再拦截 git/path 来源。
- 该限制来自 upstream 的 `installTrust` 白名单模型（`acafc1a1f` / `2cb1c5b1d` 引入），并非 CodeGraph 改动所致；此前「企业模式无法加载不知来源的 zip」正是因为 zip **URL** 的主机不在 `allowedInsecureGitOrigins` 里。
- 测试：`enterprise-mode.test.js`、`internal-hosts.test.js`、`guests/enterprise.test.js` 各新增用例；`scripts/delivery/policy.example.json` 增补第 8b 项说明。

### 质量门现状
- `ratchet` 无新发现；`type-check:server` / `type-check:ui` 通过。
- `file size` 仍只报 `runtime.ts`（3180→3169，已把接线压到最小；该文件在基线已超限，需单独拆分 `main()`）。
- `lint` / `dead code` 的失败来自工作区内其它并行改动（`useFileCanvas` 等 hooks 警告、`db-bindings` 未使用导出），不在本特性文件内。

### 内置扩展在企业模式显示「不允许」的修复（2026-11-29）
- 现象：Code Map 在 Settings → Extensions 里状态为「不允许」。
- 根因：内置扩展在目录里带 `source: 'bundled'`，`enterpriseBlockedCapabilities()` 只放行 `zip`，于是 `service` 能力被企业策略拦截；这与扩展是否可信无关。
- 修复：随应用发布的内置扩展视为可信（`source === 'bundled'` 直接返回 `[]`），仍是企业模式下唯一不需要白名单的来源；用户安装的 git/path/zip 规则不变。
- 测试：`guests/enterprise.test.js` 新增 bundled 用例；dev 实例（API 3902，UI 5180）热重载后 `GET /api/guests` 中 `openchamber-builtin-codegraph` 不再带 `enterpriseBlocked`，`service.granted: true`。
