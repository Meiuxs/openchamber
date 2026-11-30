# CodeGraph 集成完善设计：安装/升级、运行时健壮性、资源治理与功能面

- 日期：2026-11-30
- 状态：待评审
- 关联：
  - `docs/superpowers/specs/2026-11-28-codegraph-and-open-code-review-integration-design.md`
  - `docs/superpowers/plans/2026-11-28-codegraph-p0a.md`
  - `docs/investigations/codegraph-and-open-code-review.md`

## 1. 背景与意图

OpenChamber 目前已内置 CodeGraph 的三块能力：

1. 受管 MCP 条目（`mcp.servers.codegraph`），由 `packages/web/server/lib/codegraph/provider.ts` 解析 CLI 并注入 `opencode.managed.json`；
2. 索引管理器（解析项目、自动 `init`、非 Git 项目候选弹窗），见 `resolve.ts` / `service.ts` / `routes.ts`；
3. 代码地图内置扩展（panel + 本地只读服务），见 `packages/extensions/codegraph/`。

这些能力默认机器上**已经装有** CodeGraph CLI。现实情况是：

- 仓库不打包、不 pin CodeGraph。扩展 `package.json` 只有 `@openchamber/sdk` 和 `zod`；根 `package.json`、`bun.lock` 均无 `@colbymchenry/codegraph`。版本完全取决于机器上装了什么。
- 本机实测：CLI **1.6.0**，npm 最新 **1.6.7**（2026-11-30 发布），落后 7 个补丁版本。
- 1.6.3 修复了敏感目录（`~/.ssh` 等）可被 junction/`\\?\` 路径当作项目的安全漏洞，并升级自带 Node 修复 CVE-2026-111497；1.6.4 起 `status` 会报告“索引由旧版本构建”；1.6.5 单文件上限 1 MB → 4 MB；1.6.6 新增 `CODEGRAPH_EXPLORE_MAX_CHARS`。
- 当前状态模型只看 `.codegraph/` 是否存在（`service.ts:56-67`），不探测版本、不探测索引新鲜度、不显示体积，UI 会把“旧索引”显示成“已就绪”。
- 解析器只在 Bun 宿主下换真实 node（`provider.ts:37-48`），宿主 Node ≥25 时 CodeGraph 会硬退出；而 CodeGraph 安装器自带的 Node 24.x 从未被使用。
- 内网/企业部署时 CLI 需要手工安装，且安装路径、镜像源、最低版本都没有产品化入口。

本设计要做的是：把 CodeGraph 当成一个**由 OpenChamber 管理生命周期的外部工具**，补齐安装、升级、版本与健康可见性、运行时兜底、磁盘治理和功能面；同时保持“不新增依赖、不内置二进制、不静默改用户环境”的既有约束。

用户已确认的方向：

- 安装采用**方案 A：OpenChamber 托管目录**；
- 默认安装版本 `1.6.7`，可用 `OPENCHAMBER_CODEGRAPH_VERSION` 覆盖；
- 最低支持版本 `1.6.3`；
- 企业模式下解析不到 npm 镜像时**禁用安装（fail-closed）**，不偷偷走公网；
- 其余改进点全部落地。

## 2. 目标 / 非目标 / 反目标

### 2.1 目标

1. **未安装可一键装**：本机没有任何 CodeGraph CLI 时，设置页提供安装入口，执行 npm 安装到托管目录；企业模式固定走内网镜像。
2. **版本可见、可升级**：显示已装版本、来源、最低/推荐版本；托管安装可原地升级，也可卸载。
3. **运行时不会硬失败**：宿主 Node 不在 CodeGraph 支持范围（`>=20 <25`）时，自动回退到 CodeGraph 自带 Node 或其它可用运行时。
4. **索引健康可见**：显示索引构建版本、是否陈旧、文件/节点/边数量、被跳过的超大文件、`.codegraph` 体积；提供重建入口。
5. **控制成本**：给 `codegraph_explore` 设返回上限；显式关闭遥测；对索引体积给出告警与清理入口。
6. **补齐功能面**：面板支持符号详情、文件树、循环依赖、实现列表；把“候选子项目/索引根”注入会话上下文。
7. **发现范围更广**：除现有全局安装根，还识别 PATH、bun/pnpm/Volta/Homebrew 等安装形态。

### 2.2 非目标

- 不把 CodeGraph 加进 `package.json` / `bun.lock`，不内置 277 MB 平台二进制，不做库嵌入（`node:sqlite` 路线）。
- 不自动升级：升级必须由用户点击。
- 不自动删除索引（无 LRU 静默回收）。
- 不覆盖、不卸载用户自己全局安装的 CodeGraph。
- 不做 Open Code Review（OCR）接入。
- 不新增任何 npm 运行时依赖。

### 2.3 反目标（即使功能“能用”也算失败）

- 企业模式下安装走到公网 npm。
- 把“CLI 未安装 / 索引失败 / 索引陈旧”显示成“查不到结果”。
- 安装失败后破坏上一份可用安装。
- 在用户未确认的情况下删除 `.codegraph/` 或改写全局 npm 环境。

## 3. 约束

- 上游 Node 支持范围：`node >=20 <25`（`docs/investigations/...` §2.13）。
- npm 包结构：`@colbymchenry/codegraph` 仅启动器（约 1.8 MB），平台二进制在 optionalDependencies（`@colbymchenry/codegraph-<platform>-<arch>`），Windows x64 解包约 277 MB；无 postinstall 脚本。
- 内网镜像可访问 `@colbymchenry/codegraph@1.6.7` 及平台包（已确认）。
- 受管 MCP 在 OpenCode 子进程启动时写入，装完 CLI 后必须重启 OpenCode 才生效。
- 桌面版可能没有 `npm`；Electron 只带 Node 运行时。
- 服务端 import 使用 `.js` 扩展名；不新增依赖；`check:changed` 门禁。
- 新增 UI 文案必须进 `packages/ui/src/lib/i18n/messages/codegraph.i18n.ts`，覆盖现有 15 个 locale。
- 测试基线以 `ui-suite-baseline-failures` 记忆为准。

## 4. 方案选择（已在对话中确定）

### 方案 A：OpenChamber 托管目录（采用）

```
npm install --prefix <dataDir>/tools/codegraph/versions/<version> \
  --registry <解析出的镜像> \
  --ignore-scripts --no-audit --no-fund \
  @colbymchenry/codegraph@<version>
```

- 解析器新增一级“托管目录”，CLI 形状仍是 `<prefix>/node_modules/@colbymchenry/codegraph/dist/bin/codegraph.js`。
- 无需管理员权限；卸载 = 删版本目录；升级 = 装新版本 + 原子切换指针。
- 不污染 PATH，不与用户全局安装抢版本。

### 方案 B：全局 `npm i -g`（不采用）

零解析改动，但 Linux/服务端常需 sudo，会和用户自己的 CodeGraph 冲突，卸载时不敢删。排除。

### 方案 C：装进应用自身 `node_modules`（不采用）

与“打包内置”同路径，但 Program Files / asar 只读，升级 OpenChamber 会丢失。排除。

## 5. 设计

### 5.1 运行时解析（`provider.ts`）

解析顺序扩展为：

1. `OPENCHAMBER_CODEGRAPH_CLI` 覆盖；
2. 应用内置（`packageRoot/node_modules/...`）；
3. **托管目录**；
4. 全局安装根（现有列表 + 新增根）；
5. **PATH 派生根**。

运行时对象扩展：

```ts
type CodeGraphRuntimeSource = 'override' | 'bundled' | 'managed' | 'global' | 'path';

type CodeGraphRuntime = {
  nodeBinary: string;
  cliPath: string;
  source: CodeGraphRuntimeSource;
  installRoot: string | null; // 托管版本目录或全局安装根
};
```

**运行时管理器（新增 `runtime-manager.ts`）**：

`wiring.ts` 不再在启动时把 runtime 固化成一个常量，而是创建一个管理器持有当前值、版本信息、Node 运行时和各目录健康缓存：

```ts
type CodeGraphRuntimeManager = {
  current(): CodeGraphRuntimeInfo;
  refresh(): Promise<CodeGraphRuntimeInfo>; // 重新解析 CLI + 版本 + Node
  invalidate(): void;                        // 安装/卸载后调用
  subscribe(listener: (info: CodeGraphRuntimeInfo) => void): () => void;
};
```

- `service`、`health`、`mcpServers()` 每次使用时向管理器取当前值，不再各自闭包旧 runtime。
- 管理器内部解析一次后缓存 30 秒；`invalidate()` 立即失效。
- 重启 OpenCode 由外部注入回调，避免 `runtime.ts` ↔ `wiring.ts` 循环依赖：

```ts
createCodeGraphWiring({
  ...,
  onRuntimeChanged: async () => {
    await managedConfigRuntime?.refreshManagedConfigFile();
    await stopGuestService('openchamber-builtin-codegraph');
    await restartOpenCode('codegraph-install');
  },
});
```

**扩展服务的 CLI/Node 下发**：

内置扩展服务是独立进程，现有环境白名单（`guests/service.ts` 的 `INHERITED_SERVICE_ENV_NAMES`）不含 `OPENCHAMBER_*`，因此看不到托管安装。设计如下：

- 给 `beginGuestServiceHost` 增加可选 `extraEnv?: (guest: { id: string }) => Record<string, string>`；
- `runtime.ts` 为 `openchamber-builtin-codegraph` 提供：
  - `OPENCHAMBER_CODEGRAPH_CLI = runtime.cliPath`（扩展服务已支持该覆盖）；
  - `OPENCHAMBER_NODE_BINARY = runtime.nodeBinary`；
  - `OPENCHAMBER_CODEGRAPH_TIMEOUT_MS`（可选）；
- 运行时变化时调用 `stopGuestService('openchamber-builtin-codegraph')`，下次面板请求会用新环境重启；
- 不把 `OPENCHAMBER_*` 加进全局白名单，避免泄漏给所有扩展。

**托管目录布局**：

```
<dataDir>/tools/codegraph/
  current.json                 { "version": "1.6.7", "prefix": "versions/1.6.7" }
  versions/
    1.6.7/node_modules/@colbymchenry/codegraph/dist/bin/codegraph.js
    1.6.0/...
```

- `current.json` 用“写临时文件 + rename”原子更新；解析时校验 JSON、版本号、目标目录存在且 CLI 文件存在。
- 指针缺失或损坏时，扫描 `versions/*`，选版本号最高且 CLI 存在的目录（确定性回退）。
- 托管版本目录不叫 `current`，避免与 CodeGraph 自己的安装器目录撞名。

**新增全局根**：

- `~/.bun/install/global/node_modules`
- pnpm：`~/.local/share/pnpm/global/*/node_modules`（Windows：`%LOCALAPPDATA%\pnpm\global\*\node_modules`）
- Volta：`~/.volta/tools/image/packages/@colbymchenry/codegraph/lib/node_modules`
- Homebrew：`/opt/homebrew/lib`
- 现有根保持不变。

**PATH 派生**：

- 遍历 `PATH`，找 `codegraph` / `codegraph.cmd` / `codegraph.exe`；
- 用 `realpath` 解析；若真实路径位于 `@colbymchenry/codegraph` 包内，直接推导 `dist/bin/codegraph.js`；
- 若是 npm 前缀 shim（`<prefix>/bin/codegraph`、`<prefix>/codegraph.cmd`），尝试 `<prefix>/lib/node_modules/...` 与 `<prefix>/node_modules/...`；
- 只做只读探测，不直接执行 shim（避免 Windows `.cmd` 与 shell 注入问题）。

### 5.2 Node 运行时选择（新增 `node-runtime.ts`）

```ts
type NodeRuntime = {
  binary: string;
  version: string | null;
  source: 'override' | 'host' | 'host-node' | 'codegraph-bundled';
  supported: boolean; // >=20 <25
};
```

选择顺序：

1. `OPENCHAMBER_NODE_BINARY`（探测 `--version`，2s 超时）；
2. 宿主非 Bun、非 Electron：`process.execPath`，版本取 `process.versions.node`；
3. 宿主是 Electron：仍用 `process.execPath`，但探测和启动都必须带 `ELECTRON_RUN_AS_NODE=1`（MCP 的 `extraEnvironment` 已有该变量，探测函数要复用同一逻辑），版本取 `process.versions.node`；
4. 宿主是 Bun：PATH 上的真实 `node`（现有行为）；
4. 若候选版本不满足 `>=20 <25` 或探测失败，尝试 CodeGraph 自带运行时：
   - 全局 launcher：`<installRoot>/current/node.exe`（Windows）、`<installRoot>/current/node`、`<installRoot>/current/bin/node`（POSIX）；
   - 托管前缀：`<prefix>/node_modules/@colbymchenry/codegraph-<platform>-<arch>/node{.exe}`、`.../runtime/node{.exe}`（候选路径在实现时用真实包内容确认）；
5. 仍不可用：保留宿主 node，标记 `supported:false`，UI 给出明确警告；MCP 仍尝试启动。

版本探测结果缓存 60 秒。Windows 下 `spawnSync` 统一 `windowsHide: true`。

### 5.3 版本与健康模型（新增 `version.ts` / `health.ts`）

```ts
const CODEGRAPH_MIN_VERSION = '1.6.3';
const CODEGRAPH_RECOMMENDED_VERSION = '1.6.7';
const CODEGRAPH_SUPPORTED_NODE = '>=20 <25';
```

复用 `packages/web/server/lib/version-order.ts` 的 `compareVersions`。

**健康探测**（仅当目录存在 `.codegraph/`）：

- 执行 `codegraph status --json <root>`（位置参数，1.6.0 实测没有 `-p`），超时 8 秒；
- 探测目标使用 `resolution.root`（最近索引根或 `viaSubScan` 根），不是会话目录；
- schema 宽松（`.passthrough()`），已知字段：`initialized`、`version`、`fileCount`、`nodeCount`、`edgeCount`、`lastIndexed`、`languages`；
- 陈旧判断：优先使用 CLI 明确字段（1.6.4+ 会报告索引由旧版本构建；具体字段名在实现时用 1.6.7 实测确认）；没有明确字段时为 `null`，不猜；
- 被跳过文件：把 CLI 输出中能识别的超大文件列表透传（字段名实现时确认），无法识别时为空数组；
- `.codegraph` 体积：有界递归 `stat`（最多 50,000 项），缓存 60 秒；
- 每个目录 single-flight，避免并发 `status` 进程。

**状态模型扩展**：

```ts
type CodeGraphRuntimeInfo = {
  found: boolean;
  source: CodeGraphRuntimeSource | null;
  version: string | null;
  minVersion: string;
  recommendedVersion: string;
  outdated: boolean;
  node: NodeRuntime;
  registry: { url: string | null; source: 'policy' | 'env' | 'profile' | 'npmrc' | 'default'; required: boolean };
};

type CodeGraphIndexHealth = {
  probedAt: number;
  initialized: boolean | null;
  indexVersion: string | null;
  stale: boolean | null;
  fileCount: number | null;
  nodeCount: number | null;
  edgeCount: number | null;
  lastIndexed: string | null;
  skippedFiles: string[];
  sizeBytes: number | null;
};

type CodeGraphStatus = {
  directory: string;
  resolution: CodeGraphResolution;
  phase: CodeGraphPhase;
  decision: CodeGraphDecision | null;
  error: string | null;
  runtime: CodeGraphRuntimeInfo;
  health: CodeGraphIndexHealth | null;
};
```

缓存：运行时 30 秒；健康 60 秒；`index` / `reindex` / `install` / `uninstall` 后主动失效。

### 5.4 安装 / 升级服务（新增 `install.ts`）

**托管路径**：

```
<dataDir>/tools/codegraph/
  current.json
  versions/<version>/...
  versions/.staging-<pid>-<random>/...
```

**安装流程**：

1. 解析 npm 命令：
   - Windows：`findWindowsPackageManagerShim('npm')`（复用 `package-manager-probe.ts`），经 `cmd.exe /d /s /c` 启动；
   - POSIX：PATH 上的 `npm`；
   - 找不到 → `npm-missing`，UI 显示指引，不提供安装按钮。
2. 解析镜像：
   - 新增 `resolveNpmRegistryInfo()`（放在 `npm/npm-registry-config.ts`），返回 `{ url, source }`：
     - `policy`：企业策略文件 `npmRegistry`；
     - `env`：`OPENCHAMBER_NPM_REGISTRY`；
     - `profile`：非企业模式的用户设置；
     - `npmrc`：`npm_config_registry` 或用户 `.npmrc`；
     - `default`：官方源；
   - 企业模式且解析结果为 `null` 或 `default` → 拒绝安装，错误码 `registry-required`；
   - 非企业模式 `null/default` → 不传 registry 相关参数，UI 显示“默认源”。
   - **配置隔离**：企业模式下 npm 的 scoped registry（`@colbymchenry:registry`）会覆盖 `--registry`。安装前在 staging 目录生成专用 `npmrc`：
     ```
     registry=<url>
     @colbymchenry:registry=<url>
     audit=false
     fund=false
     progress=false
     ```
     并以 `--userconfig <staging>/.npmrc --globalconfig <staging>/.npmrc` 启动，同时设置 `NPM_CONFIG_USERCONFIG` / `NPM_CONFIG_GLOBALCONFIG` / `NPM_CONFIG_REGISTRY`，清除 `npm_config_@colbymchenry:registry` 等 scoped 环境变量；`cwd` 设为 staging，避免读取项目 `.npmrc`。
   - **来源校验**：以 `--loglevel=http` 运行，解析 `http fetch GET <code> <url>` 行；任何请求的 host 不等于目标镜像 host 时，判定失败、删除 staging、保留旧版本。
3. 校验参数：
   - 版本必须匹配 `^\d+\.\d+\.\d+$`；
   - 镜像 URL 必须 `http/https`、无 userinfo（`readNpmRegistry` 已保证）；
   - 安装目录由服务端固定，不接受用户传路径。
4. 执行（`cwd = <staging>`，使用第 2 步生成的隔离 npmrc）：
   ```
   npm install --prefix <staging>
     --userconfig <staging>/.npmrc --globalconfig <staging>/.npmrc
     --registry <url>
     --ignore-scripts --no-audit --no-fund --loglevel=http
     --cache <staging>/.npm-cache
     @colbymchenry/codegraph@<version>
   ```
   环境额外注入 `npm_config_registry`、`npm_config_audit=false`、`npm_config_fund=false`、`npm_config_progress=false`、`NPM_CONFIG_USERCONFIG`、`NPM_CONFIG_GLOBALCONFIG`、`NO_COLOR=1`、`DO_NOT_TRACK=1`。
5. 验证：`<staging>/node_modules/@colbymchenry/codegraph/dist/bin/codegraph.js` 存在；用选定 node 执行 `--version`，必须返回目标版本。
6. 提交：
   - 将 staging 重命名为 `versions/<version>`；若目标已存在，先保留旧目录，成功后再删除；
   - 原子写 `current.json`；
   - 删除 `.npm-cache`；
   - 失效运行时缓存，重新解析；
   - 触发 `onRuntimeChanged()`。
7. 失败 / 取消：删除 staging；`current.json` 不变；旧版本继续可用。

**进程管理**：

- 单个安装任务并发互斥；重复请求返回 `409 install-in-progress`。
- 超时 10 分钟；取消时杀进程树（Windows `taskkill /PID <pid> /T /F`，POSIX 进程组）。
- stdout/stderr 合并为日志环（最多 200 行，每行 500 字符）；写入前脱敏 `_authToken`、`_auth`、`password` 形态的字符串。
- 状态：`idle | installing | done | failed | cancelled`，内存态；`done` 后 5 秒回到 `idle`，保留最后一次结果供 UI 展示。

**升级 / 卸载**：

- 升级 = 用新版本再走一次安装；成功后指针切换，旧版本目录保留，UI 可“清理旧版本”。
- 卸载只允许删除托管 `versions/*`；`current.json` 指向的版本需二次确认；全局/内置安装不允许卸载。
- 提交新版本后调用：

```ts
onRuntimeChanged: async () => {
  await managedConfigRuntime?.refreshManagedConfigFile();
  await stopGuestService('openchamber-builtin-codegraph');
  await restartOpenCode('codegraph-install');
}
```

`runtime.ts` 已导出 `restartOpenCode`，`managedConfigRuntime.refreshManagedConfigFile()` 与 `stopGuestService()` 也已存在；仅在托管 OpenCode（非 external）时重启，并做去抖。顺序很重要：先重写受管配置（让 `mcp.servers.codegraph` 出现/更新），再停止扩展服务（下次用新 CLI 环境重启），最后重启 OpenCode。

### 5.5 HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/codegraph/runtime` | 运行时信息 + 安装状态 + npm 可用性 + 镜像解析结果 |
| GET | `/api/codegraph/status?directory=` | 现有接口，响应增加 `runtime` / `health` |
| POST | `/api/codegraph/install` | `{ version?: string }`，202；冲突 409 |
| POST | `/api/codegraph/install/cancel` | 取消当前任务 |
| POST | `/api/codegraph/uninstall` | `{ version?: string }`，仅托管 |
| POST | `/api/codegraph/reindex` | `{ directory, root }` |
| POST | `/api/codegraph/cleanup` | `{ directory, root, confirm: true }` |
| POST | `/api/codegraph/index` | 现有接口不变 |
| POST | `/api/codegraph/decision` | 现有接口不变 |

**响应契约**：

```ts
// GET /api/codegraph/runtime
{
  runtime: CodeGraphRuntimeInfo,          // §5.3
  install: {
    state: 'idle' | 'installing' | 'done' | 'failed' | 'cancelled';
    jobId: string | null;
    version: string | null;
    startedAt: number | null;
    finishedAt: number | null;
    error: { code: string; message: string } | null;
    lines: string[];                      // 最近 200 行，已脱敏
  };
  npm: { found: boolean; command: string | null };
  managed: {
    activeVersion: string | null;
    versions: Array<{ version: string; sizeBytes: number | null }>;
  };
  policy: {
    enterpriseMode: boolean;
    installAllowed: boolean;
    reason: 'npm-missing' | 'registry-required' | 'not-allowed' | null;
  };
}

// POST /api/codegraph/install → 202
{ jobId: string; state: 'installing'; version: string; registry: { url: string | null; source: string } }

// POST /api/codegraph/install/cancel → 200
{ state: 'cancelled' | 'installing' | 'idle' }

// POST /api/codegraph/uninstall → 200
{ runtime: CodeGraphRuntimeInfo; managed: { activeVersion: string | null; versions: ... } }

// POST /api/codegraph/reindex | cleanup → 200
CodeGraphStatus                            // 现有形状 + runtime/health
```

所有写操作沿用现有 UI 会话鉴权；`directory` 必须是已配置项目（`isKnownDirectory` 当前只认 `settings.projects`，worktree 目录需先作为项目登记；本次不扩展该边界，见 §9）。

事件：

- `openchamber:codegraph-status`（现有）：按目录刷新状态；
- 新增 `openchamber:codegraph-runtime`，载荷：
  ```ts
  {
    state: 'installing' | 'done' | 'failed' | 'cancelled';
    jobId: string;
    version: string;
    phase: 'resolve' | 'download' | 'verify' | 'activate';
    elapsedMs: number;
    line?: string;                          // 节流到 500ms
  }
  ```

### 5.6 索引动作（`service.ts`）

- `reindex(directory, root)`：
  - `root` 必须是 `resolution.root` 或其中一个候选目录，否则 400；
  - 已索引 → `codegraph index <root>`（`index` 是重建，1.6.0 实测存在 `-f/--force`、`-q`、`-v`）；
  - 未索引 → `codegraph init <root> --yes`；
  - 复用 `phase` 状态机与 `onChange`，结束后失效该 root 的健康缓存。
- `cleanup(directory, { root, confirm })`：
  - 必须显式传 `root`（绝对路径），且 `root` 必须等于 `resolution.root` 或其中一个候选目录；只传 `directory + confirm` 时返回 400，避免一次确认删除多个候选；
  - 未确认 → 400；
  - 优先 `codegraph uninit <root> --force`（1.6.0 实测是 `-f/--force`，不是 `--yes`）；若命令不可用或非 0 退出，回退到受保护删除：仅当 `<root>/.codegraph` 的 realpath 位于 `<root>` 内且 basename 为 `.codegraph` 时 `fs.rm`；
  - 删除后清除该 root 的 decision 与健康缓存。
- 不实现自动 LRU。

**自动索引门禁**：现有 `GET /status` 在 `empty + eligible + decision===null + phase==='idle'` 时会 fire-and-forget 触发索引（`routes.ts:55-57`）。新增条件：

```ts
runtime.found && runtime.node.supported && install.state !== 'installing'
```

运行时从“不可用”变为“可用”时（安装成功或外部安装被探测到），清除所有因 `no-cli` 失败的 `phase` 并广播 `openchamber:codegraph-status`，让 UI 可以重试；安装进行中不触发自动索引。

### 5.7 MCP 环境

`codeGraphMcpServers` 的环境扩展为：

```ts
{
  DO_NOT_TRACK: '1',
  CODEGRAPH_TELEMETRY: '0',
  CODEGRAPH_MCP_TOOLS: 'explore',
  CODEGRAPH_EXPLORE_MAX_CHARS: String(exploreMaxChars), // 默认 8000
}
```

- `OPENCHAMBER_CODEGRAPH_EXPLORE_MAX_CHARS` 可覆盖；
- 保持只开 `explore`，不放开 `impact/callers`（原设计风险项，需先量上下文膨胀）。

### 5.8 UI

**设置 → OpenChamber → 代码图谱** 行（`OpenChamberToolsSettings.tsx`）扩展为状态机：

| 状态 | 展示 / 动作 |
| --- | --- |
| 未安装，npm 可用 | “本机未检测到 CodeGraph CLI” + 目标版本/镜像 + “安装 CodeGraph” |
| 未安装，npm 不可用 | 说明需要 npm（桌面版）或改用全局安装；不提供按钮 |
| 未安装，企业模式缺镜像 | “企业模式需要配置 npmRegistry”；不提供按钮 |
| 安装中 | 已用时间 + 日志展开 + 取消 |
| 已安装 | 版本、来源（托管/全局/内置/自定义）、Node 状态 |
| 版本过低 | “低于支持版本 1.6.3”，托管可升级，全局给命令提示 |
| 索引陈旧 | “索引由旧版本构建，需要重建” + “重建索引” |
| 体积超阈值 | “索引 2.3 GB，超过 2 GB” + “清理索引” |

- 安装前弹确认框：包名、版本、镜像、目标目录、预计磁盘占用（约 300 MB）。
- 安装进度用模态框展示日志尾部与已用时间；不承诺百分比（npm 在非 TTY 下没有可靠进度）。
- 事件订阅：`openchamber:codegraph-runtime`；首屏 `GET /api/codegraph/runtime`。
- 代码地图面板在无 CLI 时显示“未安装，请在设置中安装”，不触发索引弹窗。

**i18n**：在 `codegraph.i18n.ts` 增加上述文案，15 个 locale 全部补齐真实翻译。

### 5.9 内置扩展功能面

**服务端新增端点**（`packages/extensions/codegraph/service/main.ts`）：

| 路径 | CLI | 说明 |
| --- | --- | --- |
| `/node` | `codegraph node <symbol> --json -p <dir>` | 符号定义 + 源码片段（`-p/--path`、`-f/--file`、`--offset`、`--limit`、`--symbols-only`） |
| `/cycles` | `codegraph cycles --json -p <dir>` | 循环依赖（**1.6.3+**；1.6.0 无此命令） |
| `/implementations` | `codegraph implementations <symbol> --json -p <dir>` | 实现列表（**1.6.3+**） |
| `/files` | `codegraph files --json -p <dir>` | 增加 `tests=include/exclude/only`（**1.6.3+** 支持测试标记） |

- 所有端点沿用 Bearer、绝对目录校验、`execFile` 无 shell、`DO_NOT_TRACK=1`；
- 超时按端点区分：`status/query/node` 20 秒；`impact/cycles/implementations` 60 秒，可用 `OPENCHAMBER_CODEGRAPH_TIMEOUT_MS` 覆盖；
- 输出统一 `{ ok, data }` / `{ ok:false, error }`；
- `status` 端点区分三种结果，不再把 CLI 失败伪装成“未建索引”：
  - `{ ok:true, data:{ availability:'ready'|'not-indexed', ... } }`
  - `{ ok:true, data:{ availability:'no-cli' } }`
  - `{ ok:false, error:{ code:'cli-failed', message } }`
- 版本低于 1.6.3 时，面板隐藏 `cycles`/`implementations`/测试筛选入口。

**面板**：

- 新增标签页：符号（现有）、文件（现有 `/files`）、循环依赖（`/cycles`）；
- 符号详情：点击结果行 → `/node` → 展示带行号源码；
- 影响面画布增加返回栈；
- 不实现“在宿主编辑器打开文件”（guest 无该能力，列为非目标）。

**候选项目注入（P0-b）**：

- 注入点放在 **web 服务端**，不依赖扩展服务的运行时机（该服务默认按需启动，面板不开就不运行）。
- 扩展 manifest 增加 `capabilities: ["sessions", "instructions"]` 与 `contributes.instructions: true`，使内置扩展在 `createGuestAgentContext` 的授权集合里；内置扩展的能力默认全量授予（`catalog.ts:703-704`）。
- 在 `runtime.ts` 构造 `createGuestAgentContext` 时，把 `instructions.forDirectory` 包装成组合提供者：
  ```ts
  forDirectory: async (directory, guestIds) => {
    const base = await guestInstructions.forDirectory(directory, guestIds);
    const extra = directory && guestIds.has('openchamber-builtin-codegraph')
      ? [{ guestId: 'openchamber-builtin-codegraph', text: await codegraphInstructionText(directory) }]
      : [];
    return [...base, ...extra.filter((entry) => entry.text)];
  }
  ```
- `codegraphInstructionText(directory)` 复用 `resolveCodeGraphProject`（10 秒缓存，按目录）：
  - `resolution.kind === 'candidates'`：列出候选相对路径，并说明使用 `codegraph_explore` 时传 `projectPath`；
  - `resolution.kind === 'indexed' && viaSubScan`：说明实际索引根绝对路径；
  - 其它情况：返回空字符串；
  - 文本 ≤4096 字符（`SERVICE_INSTRUCTIONS_MAX`）。
- 由于 `guestAgentContext` 在 `runtime.ts` 中构造早于 codegraph wiring，使用惰性绑定（`let codeGraphInstructions: ((dir: string) => Promise<string>) | null = null`），后续赋值，不调整现有初始化顺序。
- host 回调不可用（开发态）时静默跳过。

### 5.10 安全与合规

- 安装只从解析后的镜像拉取；企业模式无镜像 → 拒绝。
- `--ignore-scripts`：上游包无 postinstall，禁止脚本执行。
- 版本、URL、目录全部服务端校验；不经 shell 拼接未校验值（Windows 下对每个参数做严格校验后再交给 `cmd /c`）。
- 安装/卸载路径限制在 `<dataDir>/tools/codegraph/versions/*`，用 realpath 防符号链接逃逸。
- 日志脱敏。
- 遥测双关：`DO_NOT_TRACK=1` + `CODEGRAPH_TELEMETRY=0`。
- 不修改全局 npm 配置，不写用户 `.npmrc`。

### 5.11 失败与降级矩阵

| 情况 | 行为 |
| --- | --- |
| 无 npm | 安装按钮禁用，说明桌面版需先安装 Node/npm 或手工全局安装 |
| 企业模式无镜像 | 安装禁用，错误 `registry-required` |
| 安装进行中 | 不自动索引，状态显示安装进度 |
| npm 实际请求到非目标镜像 host | 判定失败、删除 staging、保留旧版本 |
| 安装失败 / 超时 | staging 删除，旧版本继续可用，显示日志尾部 |
| 安装后版本不符 | 视为失败，不切换指针 |
| CLI 低于 1.6.3 | 功能可用，标记 `outdated`，隐藏 1.6.3+ 的功能入口，提示升级 |
| 宿主 Node ≥25 且无自带 Node | `node.supported=false`，仍尝试启动，UI 警告 |
| `status --json` 失败 | `health=null`，不推断为“没有索引” |
| 索引探测超时 | 保留旧缓存，UI 标记“健康信息暂不可用” |
| OpenCode 为 external | 不自动重启；提示用户自行重启 |
| 索引体积超大 | 警告 + 手动清理，不自动删除 |

## 6. 分期与验收

### 阶段 1：运行时与状态基础

- `provider.ts`：托管目录、新增全局根、PATH 派生；
- `node-runtime.ts`：Node 选择与版本守卫；
- `version.ts` / `health.ts`：版本比较、健康探测、体积统计；
- `service.ts` / `routes.ts`：`reindex`、状态扩展；
- `types.ts` / `api.ts` / `useCodeGraphStore.ts`：新字段；
- 设置行显示版本/来源/健康；
- MCP 环境加 `CODEGRAPH_EXPLORE_MAX_CHARS`、`CODEGRAPH_TELEMETRY`。

验收：托管指针解析、Node 回退、陈旧索引提示、重建成功、`check:changed` 通过。

### 阶段 2：安装 / 升级 / 卸载

- `install.ts` + 路由 + 事件；
- 设置行安装状态机、确认框、进度模态；
- 安装成功自动重启 OpenCode；
- 企业模式镜像校验与 fail-closed。

验收：在无 CLI 的临时数据目录下，用假 npm 完成安装 → 指针生成 → 解析成功；断网/无镜像时按钮禁用；取消不留 staging。

### 阶段 3：资源治理

- 体积展示、阈值告警、清理入口；
- 跳过文件展示。

验收：>2 GB 时告警；清理后 `.codegraph` 消失且 decision 清除；不自动删除。

### 阶段 4：面板与 Agent 集成

- `/node`、`/cycles`、`/implementations`、`/files?tests=`；
- 面板新标签与符号详情；
- 候选项目上下文注入（web 端 `forDirectory` 组合提供者）；
- 影响面返回栈。

验收：候选项目打开后，会话上下文出现 `projectPath` 提示；面板能展示符号源码与循环依赖；无 CLI 时面板显示安装提示。

## 7. 测试策略

- 单元（vitest，server）：
  - 解析顺序、托管指针损坏回退、PATH 派生；
  - Node 版本判定与回退；
  - 版本比较、健康 schema 容错、缓存与 single-flight；
  - 安装参数构造、版本/镜像校验、staging 提交/回滚、日志脱敏；
  - 路由校验、409 并发、`registry-required`、`npm-missing`。
- UI（`bun:test` + `react-dom/server`）：
  - 设置行各状态渲染；
  - i18n key 覆盖 15 locale；
  - store 对 `runtime` 事件的合并。
- 扩展：
  - 假 CLI 驱动新端点形状；
  - 候选/单根/无候选三种 instructions 文本；
  - 无 CLI 空态。
- 真实 CLI 测试：保留现有 `scripts/codegraph-extension.test.mjs` 的 opt-in 端到端；安装测试默认用假 npm，不访问网络。
- 基线：`ui-suite-baseline-failures`；`check:changed` 的 file-size 项若仍因 `runtime.ts` 超限，按既有方式记录。

## 8. 留给实现确认的事项（不要猜，先实测）

已用本机 1.6.0 实测确认、不需要再猜的：

- `status` 只接受位置参数 `status --json [path]`，没有 `-p`；
- `uninit` 的非交互参数是 `-f/--force`，不是 `--yes`；
- `index` 存在，支持 `-f/--force`、`-q`、`-v`；
- `node` 支持 `-p/--path`、`-f/--file`、`--offset`、`--limit`、`--symbols-only`；
- `files` 支持 `-p`、`--filter`、`--pattern`、`--format`、`--max-depth`、`--no-metadata`、`-j`；
- `cycles` / `implementations` 在 1.6.0 **不存在**，按 release notes 从 1.6.3 起提供，因此最低版本取 1.6.3。

仍需实测确认：

1. `codegraph status --json` 在 1.6.7 中表示“索引由旧版本构建”和“被跳过文件”的准确字段名。
2. 平台包内自带 Node 的实际路径（下载/解包一次 `@colbymchenry/codegraph-win32-x64@1.6.7` 确认）。
3. `cycles` / `implementations` 在 1.6.7 的准确参数（`-p` 还是位置参数）与 JSON 形状。
4. `files --tests` / `--no-tests` 在 1.6.3+ 的准确 flag 形状。
5. 内置扩展服务的 `extraEnv` 注入点：确认 `beginGuestServiceHost` 扩展后不影响现有 socket/OpenCode 环境构造。
6. 桌面版无 npm 时的 UI 文案与检测方式（`npm --version` 探测）。
7. external OpenCode 模式下跳过自动重启的判定来源（`state.isExternalOpenCode`）。

## 9. 已知限制

- `isKnownDirectory` 仍只认 `settings.projects`；会话 worktree 目录若未登记为项目，代码地图/重建接口会 404。本次不扩展该边界（涉及 git worktree 枚举与清理授权，单独处理）。
- 不做自动 LRU；体积只告警 + 手动清理。
- 不实现“在宿主编辑器打开文件”（guest 无该能力）。

## 10. 交付物

- 本设计文档；
- 实施计划（由 `superpowers:writing-plans` 产出）；
- 分阶段代码与测试；
- 更新 `docs/investigations/codegraph-and-open-code-review.md` 中“最新版本”的过时结论；
- 交付文档补充：企业模式安装前置条件（npmRegistry）、最低版本、桌面版 npm 要求。
