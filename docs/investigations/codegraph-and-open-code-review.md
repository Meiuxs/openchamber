# CodeGraph 与 Open Code Review 调研报告

> 调研日期：2026-11-28
> 调研方法：官方仓库 / README / 官方文档 + **本机已安装版本的源码与类型定义**（`~/.codegraph`、`~/.codegraph` 安装目录）+ npm registry 元数据 + GitHub API。
> 标注约定：
> - `【官方】` = 官方 README / 官方文档原文
> - `【源码】` = 本人从已安装发行版的 `.d.ts` / `.js` / `schema.sql` 或仓库源码文件里直接读到
> - `【实测】` = 在本机（`D:\Code\openchamber`）实际运行命令得到的数字
> - `【待确认】` = 有依据但未验证到一手来源
>
> 目标场景前提：要嵌入到 Node/Bun + Electron 应用（OpenChamber），并且**要内网离线迁移**。

---

## 1. 项目身份确认

### 1.1 CodeGraph —— 确认是 `colbymchenry/codegraph`

同名项目至少有 5 个，且都在做「SQLite 代码图谱 + MCP」。判定依据不是搜索排名，而是**本机装的就是它**：

| 候选 | 仓库 | 语言 / License | 星数 | 与描述特征的匹配 |
|---|---|---|---|---|
| **colbymchenry/codegraph** ✅ | github.com/colbymchenry/codegraph | TypeScript + Rust 内核 / MIT | 78,978 | 完全匹配：`.codegraph/codegraph.db`、`codegraph_explore`、`codegraph init`、MCP |
| andysom25/codegraph | github.com/andysom25/codegraph | TypeScript / 未核实 | 低 | 也是 SQLite 图谱 + MCP，但包名不同（`@andysom25/codegraph`） |
| codegraph-ai/CodeGraph | github.com/codegraph-ai/CodeGraph | / 未核实 | 中 | 42 个 MCP 工具、RocksDB（`~/.codegraph/graph.db`），**不是 SQLite**，特征不符 |
| isink17/codegraph | github.com/isink17/codegraph | Go | 低 | 单二进制，无 native kernel 特征 |
| JohnXu22786/codegraph | github.com/JohnXu22786/codegraph | Python | 低 | stdlib SQLite，特征不符 |

**决定性证据（本机）**：
- `~/AppData/Roaming/npm/node_modules/@colbymchenry/codegraph` 存在【实测】
- `~/AppData/Local/codegraph/current/lib/package.json` 里 `"name": "@colbymchenry/codegraph"`, `"version": "1.6.0"`, `"license": "MIT"`, `"repository": "git+https://github.com/colbymchenry/codegraph.git"`【源码】
- `.codegraph/daemon.pid` 内容：`{"version":"1.6.0","socketPath":"\\\\.\\pipe\\codegraph-a47e41d8838d7402"}`【实测】
- `.codegraph/codegraph.db` = 913 MB + `-wal` 396 MB【实测】

> 注：npm 上最新版是 **1.6.5**（`@colbymchenry/codegraph`），本机装的是 1.6.0，daemon.log 里提示可升级 1.6.2。以下源码结论基于 **1.6.0**，1.6.5 可能有细节差异。

### 1.2 Open Code Review —— 确认是 `alibaba/open-code-review`（CLI 名 `ocr`）

| 候选 | 仓库 | 语言 / License | 星数 | 判断 |
|---|---|---|---|---|
| **alibaba/open-code-review** ✅ | github.com/alibaba/open-code-review | **Go** / **Apache-2.0** | **56,952**（fork 4,707） | 官方源，创建 2026-05-18，最后推送 2026-11-26，未归档 |
| schumannx/open-code-review | 同上描述 | — | — | README 与描述逐字雷同，属 fork/镜像 |
| MaurizioCasciano/Open-Code-Review | 同上描述 | — | — | 同上，镜像 |
| OpenContractor/code-review | 同上描述 | — | — | 同上，镜像 |

判定依据：GitHub API 返回的 `homepage` 为 `open-codereview.ai`，`language: Go`，`license: Apache-2.0`，且存在完整工程结构（`cmd/`、`internal/`、`acp/`、`action.yml`、`skills/`、`.claude-plugin/`）。其余同名仓库只是复制描述。

**它不是 OpenCode 生态的项目**（与 sst/opencode 无组织关系），只是 README 里把 OpenCode 列为可集成的宿主 agent 之一。

**版本**：npm `@alibaba-group/open-code-review` 最新 **1.14.4**，`bin: { ocr: "bin/ocr.js" }`，各平台真二进制作为 `optionalDependencies`（darwin/linux/win32 × x64/arm64）。【实测 npm registry】

---

## 2. CodeGraph 技术档案

### 2.1 一句话

把仓库全量预索引成 SQLite 知识图谱（符号 + 关系 + 文件），通过 **MCP stdio** 暴露给 AI 编码 agent，核心只推一个工具 `codegraph_explore`，返回符号原文 + 调用链 + 影响面。

### 2.2 协议 / 部署形态

| 项 | 结论 | 来源 |
|---|---|---|
| 对外协议 | **MCP over stdio**（JSON-RPC 2.0，换行分隔） | 【源码】`dist/mcp/transport.d.ts`：`StdioTransport` / `SocketTransport`，均为 newline-delimited JSON-RPC 2.0 |
| 进程内共享 | **后台守护进程**（detached），通过 Unix domain socket / **Windows 命名管道** 多路复用多个 MCP 客户端会话 | 【源码】`dist/mcp/index.d.ts` 注释：Direct / Proxy / Daemon 三种模式，`net.createServer`；【实测】pipe 名 `\\.\pipe\codegraph-<16hex>` |
| HTTP | **没有**。全仓 `http.createServer` 命中 0，只有 `net.createServer` | 【源码】对 `dist/mcp/daemon.js` 的 grep |
| 守护进程生命周期 | 按需拉起、客户端引用计数 + 空闲超时（本机 300000 ms）自动退出；PID/版本/PID 锁写 `.codegraph/` | 【实测】`daemon.log` 首行；【源码】`daemon-paths.d.ts` |
| 降级 | 守护进程起不来 / 无 `.codegraph/` / `CODEGRAPH_NO_DAEMON=1` → 自动回退到**进程内直连 stdio** | 【源码】`mcp/index.d.ts` 决策顺序注释 |
| 安装形态 | ① 自带 Node 运行时的安装脚本（89 MB `node.exe` + 33.8 MB 原生内核）；② npm 全局包 | 【实测】`current/node.exe` 88 MB |

**重要**：守护进程 socket 是**私有的**——协议本身是标准 MCP 方法（`initialize` / `tools/list` / `tools/call`），但 socket 路径与握手是内部约定，没有文档化的「给第三方客户端连」的 API。想复用得自己按命名规则拼 pipe 名，属于非受支持用法。

### 2.3 数据模型

**节点 23 种**（顺序是 native kernel 的线协议，只能追加不能重排）：
`file, module, class, struct, interface, trait, protocol, function, method, property, field, variable, constant, enum, enum_member, type_alias, namespace, parameter, import, export, route, component, union`【源码】`dist/types.d.ts`

**边 12 种**：
`contains, calls, imports, exports, extends, implements, references, type_of, returns, instantiates, overrides, decorates`【源码】同上

**边还有 `provenance`**：`'tree-sitter' | 'scip' | 'heuristic'`，以及 `line`/`column`/`metadata`。

**语言 42 个**：TypeScript/JavaScript/TSX/JSX/ArkTS、Python、Go、Rust、Java、C、C++、C#、Razor、PHP、Ruby、Swift、Kotlin、Dart、Svelte、Vue、Astro、Liquid、Pascal、Scala、Lua、Luau、ObjC、R、Solidity、Nix、YAML、Twig、XML、Properties、CFML/CFScript/CFQuery、COBOL、VB.NET、Erlang、Terraform，加 `unknown`【源码】`types.d.ts` 的 `LANGUAGES`。
（README 宣传「20+ languages」，实际枚举 41 种 + unknown；`【待确认】` 并非每种都有同等解析质量。）

### 2.4 存储：SQLite 具体 schema

`.codegraph/codegraph.db`，WAL 模式，FTS5 全文索引。后端**唯一**：Node 内置 `node:sqlite` 的 `DatabaseSync`，包了一层 better-sqlite3 形状的适配器（`SqliteBackend = 'node-sqlite'`）。**没有 better-sqlite3，没有 WASM 回退。**【源码】`dist/db/sqlite-adapter.d.ts`

表结构【源码】`dist/db/schema.sql`：

| 表 | 关键列 |
|---|---|
| `schema_versions` | version, applied_at, description（迁移用） |
| `nodes` | id(PK, file+qualifiedName 的 hash), kind, name, qualified_name, file_path, language, start_line/end_line, start_column/end_column, docstring, signature, visibility, is_exported/async/static/abstract, decorators(JSON), type_parameters(JSON), return_type, updated_at |
| `edges` | id, source→nodes(id), target→nodes(id), kind, metadata(JSON), line, col, provenance；唯一索引 `(source,target,kind,IFNULL(line,-1),IFNULL(col,-1))` |
| `files` | path(PK), content_hash, language, size, modified_at, indexed_at, node_count, errors(JSON), generated |
| `unresolved_refs` | from_node_id, reference_name, reference_kind, line, col, candidates(JSON), file_path, language, status(pending/failed), name_tail |
| `nodes_fts` | FTS5 外部内容表，覆盖 name/qualified_name/docstring/signature，3 个触发器同步 |
| `name_segment_vocab` | (segment, name) WITHOUT ROWID，camelCase 拆词用于自然语言 prompt 匹配 |
| `project_metadata` | key/value，版本与溯源信息 |

索引覆盖：kind、name、lower(name)、qualified_name、file_path、language、(file_path,start_line)；边只建 `(source,kind)` / `(target,kind)` 复合索引。

**体积实测**（本仓库，含大量生成代码与 node_modules 排除后的 7,812 个文件）：
```json
{"fileCount":7812,"nodeCount":135207,"edgeCount":632360,
 "dbSizeBytes":957796352,"walSizeBytes":0,
 "backend":"node-sqlite","journalMode":"wal","state":"complete"}
```
→ **约 958 MB**（`edge` 平均 4.7 条/节点）。这是本报告最关键的体积数据：对单仓库接近 1 GB。

### 2.5 索引方式

- **原生 Rust 内核**：`codegraph-kernel.node`（33.8 MB，按平台预编译，放 `kernel/` 或 `prebuilds/<platform>-<arch>/`），tree-sitter 语法**编译进内核**，每个文件只跨一次边界。加载失败会打印 `[codegraph-kernel] ... falling back to the wasm path` 并降级。【源码】`dist/extraction/kernel/loader.js`、`kernel/index.js`【官方】README
- **内核是纯 N-API 插件**：对二进制 `codegraph-kernel.node` 做符号扫描，命中完整 `napi_*` 符号表（`napi_module_register`、`napi_create_threadsafe_function`、`napi_call_threadsafe_function` 等）——即 ABI 跨 Node/Electron 大版本稳定，无需 electron-rebuild。【实测】
- **WASM 回退**：`web-tree-sitter` + `tree-sitter-wasms`（package.json 依赖），覆盖内核不支持的语言和解析失败的文件。【源码】`lib/package.json` dependencies
- **引用解析**（从「未解析引用」到「边」）：三策略——框架特化模式（React / Express / Laravel）、import 解析、名字匹配；大批量时分批 `resolveReferencesBatched` 控制内存。【源码】`index.d.ts` 注释
- **框架感知**：能产出 `route` 节点、路由清单 `getRoutingManifest()`、主路由文件探测；能识别生成文件（`*.pb.go`、`*.g.dart` 或文件头 banner）和 ambient declaration。这些直接影响 `explore` 排序质量。

### 2.6 增量同步

- 原生 OS 事件：FSEvents / inotify / ReadDirectoryChangesW，默认 **2 s 防抖**（`CODEGRAPH_WATCH_DEBOUNCE_MS` 可调）。【源码】`index.d.ts` 注释【官方】README
- 三层新鲜度：防抖重同步 → 工具输出里的「按文件 stale banner」→ 服务连接时 catch-up reconcile。
- 暴露给调用方的状态：`isWatching()` / `isWatcherDegraded()` / `getWatcherDegradedReason()` / `getPendingFiles()`（含 `firstSeenMs`/`lastSeenMs`/`indexing`）/ `waitUntilWatcherReady()`。
- 写锁：路径级 `FileLock` + 索引互斥锁；**两个进程同时写同一项目会冲突**（README 列为已知限制）。

### 2.7 MCP 工具（API 具体形状）

工具定义在 `dist/mcp/tools.js`，共 8 个，**默认 MCP 面只暴露 `codegraph_explore`**，其余需要 `CODEGRAPH_MCP_TOOLS` 环境变量启用。【源码】`tools.js`【官方】README

所有工具都接受可选 `projectPath`（跨项目查询），均为 `READ_ONLY_ANNOTATIONS`。

| 工具 | 入参 | 出参（文字，非结构化 JSON） |
|---|---|---|
| `codegraph_explore` | `query`(必填), `maxFiles`(默认12), `projectPath` | 按文件分组的**带行号原文**（`<n>\t<line>`，可直接用于 Edit）+ 调用路径 + 影响面 |
| `codegraph_node` | `symbol`, `includeCode`, `file`, `offset`, `limit`, `symbolsOnly`, `line`, `projectPath` | 双模式：读文件（等价 Read）/ 读单个符号 + caller-callee 轨迹 |
| `codegraph_search` | `query`(必填), `kind`(enum: function/method/class/interface/type/variable/route/component), `limit`(10) | 仅位置，无代码 |
| `codegraph_callers` | `symbol`(必填), `file`, `limit`(20) | 调用者列表 |
| `codegraph_callees` | 同上 | 被调用列表 |
| `codegraph_impact` | `symbol`(必填), `file`, `depth`(2) | 受影响符号 |
| `codegraph_status` | `projectPath` | 索引健康（files/nodes/edges） |
| `codegraph_files` | `path`, `pattern`, `format`(tree/flat/grouped), `includeMetadata` | 文件树 |

**注意**：MCP 工具返回的是**给人/agent 读的文本**，不是 JSON schema 化的结构化结果。要结构化数据必须走库 API 或 CLI 的 `--json`（见下）。

### 2.8 CLI

`codegraph --help`（v1.6.0 实测）：`init, uninit, index, sync, status, query, explore, context, node, files, daemon|daemons, unlock, callers, callees, impact, affected, install, uninstall, telemetry, upgrade, version`，另有**隐藏命令 `serve --mcp`**（安装器写进 MCP 配置的就是 `args: ["serve","--mcp"]`）。【源码】`dist/bin/codegraph.js` 第 1705–1760 行

`status --json` 输出字段（实测）：`initialized, version, projectPath, indexPath, lastIndexed, fileCount, nodeCount, edgeCount, dbSizeBytes, walSizeBytes, backend, journalMode, nodesByKind, languages, pendingChanges{added,modified,removed}, worktreeMismatch, index{builtWithVersion, builtWithExtractionVersion, currentExtractionVersion, reindexRecommended, state, pendingRefs}`。

### 2.9 可编程 API（库嵌入面）

`package.json` 里 `main: dist/index.js`、`types: dist/index.d.ts` —— **它就是一个正经的 npm 库**，不是只能当 CLI。导出的核心类与方法（`dist/index.d.ts`，节选）：

```ts
class CodeGraph {
  static init(root, {index?, onProgress?}): Promise<CodeGraph>
  static open(root, {sync?, readOnly?}): Promise<CodeGraph>
  static openSync(root): CodeGraph
  static initSync(root): CodeGraph
  static recreate(root): Promise<CodeGraph>
  static isInitialized(root): boolean
  close(); uninitialize(); clear(); optimize()

  indexAll(opts?): Promise<IndexResult>
  indexFiles(paths): Promise<IndexResult>
  sync(opts?): Promise<SyncResult>
  watch(opts?): boolean; unwatch(); isWatching(); isWatcherDegraded()
  getPendingFiles(); getChangedFiles(); getLastIndexedAt(); getIndexState(); isIndexStale()

  getNode(id); getNodesInFile(p); getNodesByKind(k); getNodesByName(n)
  getNodesByNamePrefix(p, limit?); getNodesByNameSubstring(s, opts?)
  searchNodes(q, SearchOptions): SearchResult[]
  getSegmentMatches(words, limit?)

  getOutgoingEdges(id); getIncomingEdges(id); getFile(p); getFiles()
  getContext(id): Context; traverse(id, opts): Subgraph
  getCallGraph(id, depth?); getTypeHierarchy(id); findUsages(id)
  getCallers(id, depth?); getCallees(id, depth?); getImpactRadius(id, depth?)
  findPath(a, b, edgeKinds?); getAncestors(id); getChildren(id)
  getFileDependencies(p); getFileDependents(p); findCircularDependencies()
  findDeadCode(kinds?); getNodeMetrics(id); getCode(id): Promise<string|null>

  findRelevantContext(query, opts): Promise<Subgraph>
  buildContext(input, opts): Promise<TaskContext|string>   // format: 'markdown' | 'json'
  getStats(); getBackend(); getJournalMode()
  extractFromSource(filePath, source): ExtractionResult
  resolveReferences(onProgress?); resolveReferencesBatched(...)
}
```
另有具名导出：`MCPServer`（可编程起 MCP 服务）、`QueryBuilder`、`FileWatcher`、`DatabaseConnection`、`getDatabasePath`、`getCodeGraphDir`、`detectLanguage`、`initGrammars`、`Logger`/`setLogger` 等，以及全部类型 `Node/Edge/FileRecord/Subgraph/Context/GraphStats/...`。

`buildContext` 的 `TaskContext` 是**结构化 JSON**：`{query, subgraph{nodes:Map, edges[], roots[], confidence?}, entryPoints[], codeBlocks[{content,filePath,startLine,endLine,language,node?}], relatedFiles[], summary, stats{...}}`——这是嵌入时最合适的产物格式。

**引擎注入钩子**：`setLogger` / `silentLogger`，可完全静音（Electron 主进程里很重要）。

### 2.10 配置格式

项目根 `codegraph.json`（`PROJECT_CONFIG_FILENAME`）【源码】`dist/project-config.d.ts`：

| 键 | 含义 |
|---|---|
| `extensions` | `Record<string, string>` 扩展名 → 语言覆盖 |
| `include` / `exclude` | gitignore 风格白/黑名单，`exclude` 优先 |
| `includeIgnored` | 把被 `.gitignore` 忽略的路径重新纳入 |
| `deprioritize` | 排序降权（不是排除） |
| `webRoot` | README 提到；`【待确认】` 未在 1.6.0 的 `.d.ts` 里确认 |

零配置默认可用。环境变量：`CODEGRAPH_WATCH_DEBOUNCE_MS`、`CODEGRAPH_NO_DAEMON`、`CODEGRAPH_DIR`、`CODEGRAPH_MCP_TOOLS`、`CODEGRAPH_TELEMETRY`、`DO_NOT_TRACK`、`CODEGRAPH_SYNTH_MIN_INTERVAL_MS`。

### 2.11 许可证

**MIT**（npm 元数据 + `lib/package.json` + GitHub API `license.spdx_id = MIT`）。可商用、可闭源分发、可修改，仅需保留版权与许可声明。

### 2.12 离线 / 内网

**结论：可用，但必须先关掉两个外呼。**

1. **遥测默认开启**。本机 `~/.codegraph/telemetry.json`：
   ```json
   {"enabled": true, "consent_source": "default-notice", "first_run_notice_shown": true, ...}
   ```
   `~/.codegraph/telemetry-queue.jsonl` 里已有排队的 `cli_command` 事件。README 称只上报匿名用量/语言计数，不含代码/路径/查询/IP。【实测】【官方】
   关闭方式：`codegraph telemetry off` / `CODEGRAPH_TELEMETRY=0` / `DO_NOT_TRACK=1` / `--no-telemetry`。
2. **升级检查**：`~/.codegraph/update-check.json`（`latest: "v1.6.5"`），会访问网络。`codegraph upgrade` 内网必然失败，但失败不影响主功能。【实测】
3. 索引与查询**本身 100% 本地**，不需要任何 API key，不需要外部服务。【官方】

### 2.13 已知限制（官方自陈 + 源码可见）

- `【官方】` 在**上下文窗口**这一维度上，CodeGraph 反而**更耗**（返回大段原文）。
- `【官方】` 合成边（synthesized edges）会被 `CODEGRAPH_SYNTH_MIN_INTERVAL_MS` 节流，可能滞后且输出不提示。
- `【官方】` ObjC 支持不完整，`.mm` 可能解析不全。
- `【官方】` **单文件 > 4 MB 跳过**。
- `【官方】` benchmark 是单问题测试，「88% 更少工具调用 / 53% 更快 / 62% 更少 token / 44% 更便宜」只对特定用例成立。
- `【官方】` WSL2 访问 Windows 盘可能 `Transport closed`；同一项目两个写者会冲突。
- `【源码】` Node 引擎要求 `node >=20.0.0 <25.0.0`；库模式需 **Node ≥ 22.5**（`node:sqlite` 起点）。
- `【源码】` `reopenIfReplaced()` 在 Windows 上不生效（无法 unlink 打开中的文件）。
- `【实测】` 本仓库索引 958 MB / 13.5 万节点 —— 大仓 + 生成代码会迅速上 GB，WAL 曾泄漏到 396 MB（`#1431`，1.6.x 在修）。

---

## 3. Open Code Review 技术档案

### 3.1 一句话

阿里开源的 **Go 编写的代码评审 CLI**（`ocr`），「确定性流水线 + LLM Agent」混合架构：流水线负责选文件/分组/配规则/定位校验，Agent 负责读全文件、搜代码库、产出逐行结构化 finding；输出 text / **JSON** / **SARIF**。

### 3.2 评审流水线

```
触发（CLI / CI / skill / ACP / delegate）
  → git diff 解析（internal/diff, internal/gitcmd；--from/--to 走 merge-base，或 --commit / 工作区 / --scan 全文件）
  → 文件筛选与排除（gitignore 风格 exclude + rule.json excludes + 支持文件判定）
  → 分组打包成 review unit（例如 message_en.properties + message_zh.properties 绑成一个单元）
  → 规则匹配（模板引擎，internal/config/rules + template；按文件路径/特征挂规则）
  → 每个 group 一个 sub-agent（并发，默认 8；internal/reviewtask/pool.go）
      工具面：file_read、code_search、读其它变更文件、MCP 外部工具
      多轮：effort = low/medium/high → 1/2/3 轮
  → 定位（positioning）+ 反思（reflection）两个独立模块校验行号与内容
  → 过滤器后处理（REVIEW_FILTER_TASK，可 --no-filter 关闭）
  → 结构化 comments → text / json / sarif
  → 会话持久化（~/.opencodereview/sessions/*.jsonl）
```
【官方】README + `pages/src/content/docs/en/architecture.md`【源码】`internal/` 目录：`agent, behaviortask, diff, gitcmd, llm, llmloop, mcp, model, reviewtask, scan, session, suggestdiff, tool, viewer, workflow, config, delegate, telemetry`

### 3.3 输出格式（关键接入面）

`--format text|json|sarif`（默认 text）。**SARIF 2.1.0** 可直接喂 GitHub Code Scanning。`--output` 写文件，`-` 表示 stdout；`--audience agent` 抑制进度条，保证 stdout 只有一个可解析文档。【官方】cli-reference

**JSON envelope（官方示例 + 字段表逐字核对）**：
```json
{
  "status": "success | completed_with_warnings | completed_with_errors | skipped",
  "llm": { "provider": "anthropic", "model": "claude-opus-4-6" },
  "message": "可选，人类可读",
  "summary": {
    "files_reviewed": 9, "comments": 1,
    "total_tokens": 21344, "input_tokens": 18012, "output_tokens": 3332,
    "cache_read_tokens": "可选", "cache_write_tokens": "可选",
    "elapsed": "1m12s"
  },
  "comments": [
    {
      "path": "src/foo.go",
      "content": "并发访问 map 未加锁 —— 用 sync.RWMutex 包裹。",
      "start_line": 42,
      "end_line": 47,
      "existing_code": "m[k] = v",
      "suggestion_code": "mu.Lock(); defer mu.Unlock(); m[k] = v",
      "thinking": "Looking at line 42, the map …",
      "category": "bug | security | performance | maintainability | test | style | documentation | other",
      "severity": "critical | high | medium | low"
    }
  ],
  "warnings": [ "…子 agent 失败时出现" ],
  "session_id": "可选，用于 --resume",
  "resume": { "resumed_from", "reused_files", "rerun_files", "previous_model", "current_model" }
}
```
- `comments[]` 的字段定义**在源码里逐一对应**：`internal/model/review.go` 的 `LlmComment`（`path, content, suggestion_code, existing_code, start_line, end_line, thinking, category, severity`，全部 `omitempty` 除 path/content/行号）。【源码】
- **排序**：text / JSON / SARIF 一律 `low → medium → high → critical`；severity 缺失的排最前。【官方】
- **退出码**：`0` = 完成/跳过（含零 finding、非致命 warning、纯预算导致的 partial）；`1` = 致命错误或运营性失败（超时、provider 错误、配置错误）。【官方】
- **空结果语义**：无文件可评时输出 `status: "skipped"` 信封，区分「没改动」与「没问题」。【官方】

### 3.4 模型调用方式（BYOK / 自建）

配置在 **`~/.opencodereview/config.json`**（不是项目内）。三种写法：TUI（`ocr config provider` / `ocr config model`）、`ocr config set <key> <value>`、手改 JSON。【官方】configuration

- 协议：`anthropic` / `anthropic-bedrock` / `openai`（chat completions）/ `openai-responses`。
- **内置 provider 26 个**（官方表格）：anthropic, bedrock, chatgpt, openai, openai-responses, openrouter, gemini, dashscope, dashscope-tokenplan, volcengine, deepseek, tencent-tokenhub, hy-tokenplan, iflytek, kimi, kimi-global, z-ai, mimo, minimax, minimax-cn, baidu-qianfan, siliconflow, siliconflow-cn, novita, xai。
- **任意 base URL 覆盖**（内网关键）：
  ```bash
  ocr config set providers.litellm.url https://gateway.internal:8000/v1
  ```
  官方明确举了「自建 LiteLLM 网关」的例子 → **内网可接自建 vLLM / LiteLLM / 网关**。【官方】
- 环境变量：`OCR_LLM_URL`、`OCR_LLM_TOKEN`、`OCR_LLM_MODEL`、`OCR_LLM_PROTOCOL`、`OCR_LLM_AUTH_HEADER`、`OCR_LLM_EXTRA_HEADERS`、`OCR_LLM_TIMEOUT`、`OCR_USE_ANTHROPIC`。CI 场景全靠这套（action.yml 逐个映射）。
- 其它可调：`extra_body`（默认 `{"thinking":{"type":"disabled"}}` 以兼容各家）、`reasoning_effort`（仅 OpenAI 兼容协议）、`--max-tokens` / `--max-tokens-budget`（输入 200k 模板默认）。
- **Delegation 模式**：不由 OCR 调模型，而是把「选文件 + 规则 + 覆盖要求 + 结构化报表」交给宿主 agent 自己做，用宿主自己的凭证（Claude Code / Codex / Cursor / OpenCode / Kimi Code）。`ocr delegate preview` / `ocr delegate rule`。【官方】

### 3.5 规则引擎

- **不是 AST / grep DSL**，而是**自然语言规则 + 模板化匹配**：
  - 项目级 `.opencodereview/rule.json`（实测仓库自带一份），结构【源码】：
    ```json
    { "rules": [
        { "path": "internal/llm/providers.go",
          "rule": "自然语言形式的强制要求（## 风格一致性 / ## 文档同步 / ## 测试覆盖）",
          "merge_system_rule": true }
      ] }
    ```
    即：`path`（glob）+ `rule`（给 LLM 的指令文本）+ `merge_system_rule`（是否并入系统提示）。另有 `excludes` 段与 `--exclude` 合并。
  - 全局 `rule.json`，`--rule <path>` 可整份覆盖。
  - `ocr rules check <file>` 打印「该文件命中了哪条规则、来自哪里」。
  - 内置多语言规则集：NPE、线程安全、XSS、SQL 注入等。
  - `--no-filter` 跳过最后一道 LLM 过滤。
- 所以「规则」的可编程性在于**写 prompt + 选路径**，不是写检测器代码。

### 3.6 CI 集成

- **GitHub Action**：仓库根 `action.yml`（name: `OpenCodeReview PR Review`），核心 inputs【源码】：`llm_url`(必填), `llm_auth_token`(必填), `llm_model`(必填), `llm_use_anthropic`(必填), `llm_protocol`, `llm_auth_header`, `llm_extra_headers`, `llm_extra_body`(默认关 thinking), `llm_reasoning_effort`, `language`(默认 English), `llm_timeout`(300), `review_task_timeout`(15), `github_token`(默认 `${{ github.token }}`), `ocr_version`(默认 latest，**要求 ≥ v1.9.6**), `review_concurrency`, `background`, `rule`, `effort`(需 ≥ v1.10.0), `max_tokens_budget`, `stream_progress`。
- **GitLab CI / GitFlic CI / Gerrit** 均有官方配方；`examples/github_actions/ocr-review.yml`。
- 触发方式：`pull_request_target`（opened/synchronize/reopened）+ `issue_comment`（`/open-code-review` 或 `@open-code-review` 重跑）。
- 回帖逻辑：遍历 `comments[]`，有行号的发**行内 review comment**，无行号的折进 summary；批量 API 失败降级为普通 summary comment。【官方】integrations/ci.md
- 走 `npm install -g @alibaba-group/open-code-review` 装（runner 临时环境，无持久 `~/.opencodereview`）。
- **注意**：Action 是「跑 CLI + 解析 JSON + 调 GitHub API」，不是黑盒 service。

### 3.7 可扩展点

| 扩展点 | 说明 | 状态 |
|---|---|---|
| **Agent Skill** | `skills/open-code-review`、`skills/open-code-review-delegate`；`npx skills add alibaba/open-code-review` | 稳定 |
| **Delegation** | 宿主 agent 用 OCR 的 guardrail 自己评审 | 稳定 |
| **MCP（客户端）** | OCR 作为 MCP **client**，可挂外部 MCP server 给评审 agent 加工具（issue 查询、内部知识库、linter）。`ocr config set mcp_servers.<name>.command/args/env/tools`，支持 `type: remote` + `url`（Streamable HTTP）。**仅 `ocr review` 生效，`ocr scan` 不支持** | 稳定 |
| **ACP 适配器** | `acp/` 是**独立 Go module**，实现 ACP v1 stdio，暴露 `/review`、`/scan`，支持取消、结构化 findings。README 明确「experimental and unstable，只能本地编译」 | 实验 |
| **编辑器扩展** | `extensions/vscode`、`extensions/idea`、`extensions/frontend` | — |
| **插件** | `plugins/open-code-review`、`.claude-plugin`、`.kimi-plugin` | — |
| **OTel 遥测** | 三 exporter：`console` / `otlp`；**默认关闭** | 稳定 |

### 3.8 许可证

**Apache-2.0**（GitHub API + npm 元数据 + 源码文件头 `// SPDX-License-Identifier: Apache-2.0`）。可商用、可闭源分发，需保留 NOTICE/许可、标注修改。**无 copyleft 传染**。

### 3.9 离线 / 内网

**结论：天生适合内网。**
- 单 Go 二进制，**零运行时依赖**（npm 包只是壳，真二进制在平台 optionalDependencies 里）。
- 模型可完全指向自建网关（`providers.<name>.url`），文档自带 LiteLLM 例子。【官方】
- **遥测默认关闭**，需显式 `ocr config set telemetry.enabled true` 才外发；内网保持关闭即可。【官方】
- 唯一的强外部依赖是 **Git ≥ 2.41** 和模型端点。
- `ocr viewer` 默认只监听 `localhost:5483`，并有 Host 头白名单防 DNS rebinding。【官方】

### 3.10 已知限制

- `【官方】` 召回率是有意让步的（偏爱 precision，宁缺勿滥）。
- `【官方】` ACP 适配器实验性、不稳定、只能源码编译。
- `【源码】` 大量逻辑在 `internal/`，**没有公开 Go 包**，不能 `import` 当库用。
- `【官方】` `--effort high` 成本线性增长（15/30/45 分钟超时）。
- `【待确认】` 中文/多语言输出依赖 `language` 配置；`--format sarif` 与 `--preview` 不兼容。

---

## 4. 嵌入可行性矩阵

目标宿主：**Node/Bun + Electron（Electron ^45，本地 Node 24.19.0，`engines` 声明 `<25`）**。

### 4.1 CodeGraph

| 接入方式 | 可行性 | 关键事实 / 风险 |
|---|---|---|
| **库嵌入（`import { CodeGraph }`）** | ⚠️ **可行，只卡在 `node:sqlite` 一个点上** | ① 依赖 **Node 内置 `node:sqlite`**（唯一后端，无 better-sqlite3/WASM 回退）。Electron 是否暴露 `node:sqlite` 需在目标 Electron 里 `require('node:sqlite')` 验证 —— `【待确认】`，这是**唯一必验的阻塞项**。② 原生内核已确认是**纯 N-API 插件**（`napi_module_register` + threadsafe function 符号齐全），ABI 稳定，**不需要 electron-rebuild**；即便加载失败也会**自动降级到 WASM**（有日志），不会崩。<br>③ `engines: node >=20 <25` 与 Node 24 相符。 |
| **子进程（`codegraph serve --mcp`）** | ✅ **最稳** | 用发行版自带的 89 MB Node 运行时跑，完全不受 Electron ABI 影响。代价：多一个 ~100 MB 运行时 + 一个常驻进程。 |
| **MCP (stdio)** | ✅ | 标准 JSON-RPC 2.0，Electron 主进程可做 MCP client。默认只有 `codegraph_explore`，要全量工具需设 `CODEGRAPH_MCP_TOOLS`。 |
| **HTTP** | ❌ | 无 HTTP 服务。 |
| **本地 socket（守护进程）** | ⚠️ 非受支持 | 命名管道/Unix socket + 私有握手，无文档。可做但不建议当公开接入面。 |
| **CI** | ✅ | `codegraph affected --stdin` 等命令可做变更影响分析；但不是评审器。 |

**成本估算（内网）**：嵌入体 ~190 MB（node.exe 88 MB + kernel 34 MB + JS/WASM），索引体积 ≈ 源仓库 × 大倍数（本仓库 7.8k 文件 → 958 MB）。索引建库是重 CPU/IO 的独立步骤，**不适合在 Electron 主进程首启动同步做**。

**配置/事件面**：`codegraph.json`（项目根，5 个键）；无「事件钩子」，只有 `watch({onChange...})` 式回调与 `setLogger`。跨进程通知只能靠守护进程/自己轮询 `getPendingFiles()`。

### 4.2 Open Code Review

| 接入方式 | 可行性 | 关键事实 / 风险 |
|---|---|---|
| **库嵌入** | ❌ | Go 实现，全部在 `internal/`，无公开包、无 C ABI。 |
| **子进程（CLI）** | ✅ **推荐** | `ocr review --format json --audience agent --provider <p> --model <m>`，stdout 是单个 JSON 文档，stderr 是进度。要能定位 `ocr` 二进制（或 `bin/ocr.js` 壳）。 |
| **HTTP** | ❌（无 findings API） | 只有 `ocr viewer` 的内嵌 HTTP 服务，路由是**纯 HTML 页面**：`GET /`、`/r/{repo}`、`/r/{repo}/compare`、`/r/{repo}/{sessionID}`、`/static/`。没有 `/api/*`。 |
| **会话 JSONL（事实上的接口）** | ✅ 可用但未承诺稳定 | 每次 review 都会写 `~/.opencodereview/sessions/*.jsonl`，viewer 就是「每次请求时懒扫描这些文件」。可作为结果旁路，但格式无 schema 承诺。 |
| **MCP** | ⚠️ 方向相反 | OCR 是 MCP **client**（给评审 agent 加工具），**不对外提供 MCP server**。想用 MCP 拿评审结果做不到。 |
| **ACP (stdio)** | ⚠️ 实验性 | `acp/` 独立模块，`make -C acp build` 出 `ocr-acp` 二进制，ACP v1 stdio，暴露 `/review`、`/scan`、取消、结构化 findings。README 自述 unstable，**且只支持本地编译**，内网分发需自己构建并维护。 |
| **GitHub Action** | ✅ | `action.yml` 现成，但要求 GitHub + `github.token`；内网 GitLab 需改用 GitLab CI 配方。 |

**成本估算（内网）**：Go 二进制约十几 MB（npm optionalDependency 分平台），**零运行时依赖**，非常轻。真正的成本是**模型推理**（默认每文件 2 轮 × 并发 8，`--effort high` 3 轮）。

**配置/事件面**：`~/.opencodereview/config.json`（全局，键为点分路径：`provider`、`model`、`providers.<n>.url/api_key/timeout_sec/extra_body`、`mcp_servers.<n>.command/args/env/tools/type/url`、`telemetry.*`、`language`、`effort`、`max_tokens`）；项目级 `.opencodereview/rule.json`（`rules[]`, `excludes`）；环境变量 `OCR_*`；无钩子，纯请求-响应。

### 4.3 两者组合的可能性（值得注意）

`codegraph_explore` 的输出就是「带行号的符号原文 + 调用链」，而 `ocr` 的 agent 本来就需要「读全文件 / 搜代码库」两个工具。理论上：
- 把 CodeGraph 当 `ocr` 的 MCP 外部工具（`ocr config set mcp_servers.codegraph.command ...`）→ **OCR 的 MCP client 能力可以直接吃 CodeGraph 的 MCP server**，这是一条真实可行、无需改码的组合路径。
- 两者都支持 stdio JSON-RPC，组合成本低；但注意 CodeGraph 默认只暴露 `codegraph_explore` 一个工具，对评审场景够用（够读、够追链），但缺 `codegraph_impact` 之类需要额外开 `CODEGRAPH_MCP_TOOLS`。

---

## 5. 来源清单

**CodeGraph**
- 仓库：https://github.com/colbymchenry/codegraph
- GitHub API 元数据：https://api.github.com/repos/colbymchenry/codegraph （stars 78,978 / forks 5,266 / MIT / TypeScript / pushed 2026-11-28）
- npm：https://www.npmjs.com/package/@colbymchenry/codegraph （最新 1.6.5 / MIT）
- 官网：https://colbymchenry.github.io/codegraph/
- 源码文件（本地已安装发行版，v1.6.0）：
  - `C:\Users\g00024788\AppData\Local\codegraph\current\lib\package.json`
  - `...\lib\dist\index.d.ts`（库 API）
  - `...\lib\dist\types.d.ts`（节点/边/语言枚举）
  - `...\lib\dist\db\schema.sql`（SQLite schema）
  - `...\lib\dist\db\sqlite-adapter.d.ts`（node:sqlite）
  - `...\lib\dist\mcp\tools.js`（8 个工具定义，第 840–1040 行）
  - `...\lib\dist\mcp\index.d.ts`（Direct/Proxy/Daemon 模式）
  - `...\lib\dist\mcp\transport.d.ts`（JSON-RPC 2.0 over stdio/socket）
  - `...\lib\dist\extraction\kernel\loader.js`（原生内核加载与 WASM 回退）
  - `...\lib\dist\project-config.d.ts`（codegraph.json 键）
  - `...\lib\dist\bin\codegraph.js`（CLI，含隐藏 `serve --mcp`）
- 本机运行数据：`D:\Code\openchamber\.codegraph\daemon.log`、`daemon.pid`、`codegraph status --json`
- 对比候选：https://github.com/andysom25/codegraph · https://github.com/codegraph-ai/CodeGraph · https://github.com/isink17/codegraph · https://github.com/JohnXu22786/codegraph

**Open Code Review**
- 仓库：https://github.com/alibaba/open-code-review
- GitHub API 元数据：https://api.github.com/repos/alibaba/open-code-review （stars 56,952 / forks 4,707 / Apache-2.0 / Go / created 2026-05-18 / pushed 2026-11-26）
- npm：https://www.npmjs.com/package/@alibaba-group/open-code-review （最新 1.14.4 / bin `ocr`）
- 官网：https://open-codereview.ai
- 官方文档（仓库内 `pages/src/content/docs/en/`）：
  - cli-reference.md（JSON 信封、exit code、全部 flag）
  - configuration.md（`~/.opencodereview/config.json`、26 个内置 provider、URL 覆盖）
  - integrations/ci.md（GitHub Actions / GitLab CI）
  - integrations/acp.md
  - mcp.md（作为 MCP **client**）
  - telemetry.md（默认关闭、OTel）
  - viewer.md（内嵌 HTTP，localhost:5483）
  - architecture.md
- 仓库源码：
  - `action.yml`（Action inputs 全量）
  - `internal/model/review.go`（`LlmComment` 字段）
  - `internal/viewer/server.go`（路由，无 `/api`）
  - `.opencodereview/rule.json`（项目规则格式实例）
  - `acp/README.md`（ACP 实验性说明）
- 镜像/同描述仓库（非官方）：schumannx/open-code-review、MaurizioCasciano/Open-Code-Review、OpenContractor/code-review

---

## 6. 不确定项与需要确认的问题

### 6.1 必须实测才能定的（阻塞级）

1. **Electron 45 是否暴露 `node:sqlite`？**
   CodeGraph 库模式的唯一存储后端就是它。请在目标 Electron 主进程里跑：
   ```js
   try { const { DatabaseSync } = require('node:sqlite'); console.log('OK', typeof DatabaseSync) }
   catch (e) { console.log('NO', e.message) }
   ```
   若为 NO → CodeGraph **只能走子进程/MCP**，不能库嵌入。
2. **Bun 对 `node:sqlite` 的支持度**。Bun 有 `bun:sqlite`，`node:sqlite` 兼容层是否可用需实测；Electron 场景其实跑的是 Node，Bun 只在开发/服务端相关。
3. **Electron 里内核实际加载一次**。二进制符号已确认它是纯 N-API 插件（`napi_module_register` 等），ABI 稳定、无需 `electron-rebuild`，失败也会降级 WASM；剩下的只是 smoke test——启动后看 stderr 有没有 `falling back to the wasm path`。
4. **内网磁盘/内存预算**：单仓库索引接近 1 GB（7.8k 文件）。多仓库/大 monorepo 是否会到 5–10 GB、Win 上 WAL 膨胀（本次见到 396 MB WAL）是否已修 —— 1.6.5 的修复需要回归验证。

### 6.2 产品/法务需要确认的

5. **CodeGraph 遥测**：默认开启（`consent_source: default-notice`）。内网必须统一注入 `CODEGRAPH_TELEMETRY=0` / `DO_NOT_TRACK=1`，并确认 `upgrade` 检查的域名可被防火墙静默丢弃。
6. **分发形态**：内置 CodeGraph 发行版的 89 MB Node 运行时是否可接受？若不可接受，库模式需要自己解决 `node:sqlite` + kernel，工程风险显著上升。
7. **OCR 的模型端点**：内网是否有 OpenAI 兼容网关（vLLM / LiteLLM / 自研）？没有的话 OCR 完全不可用（它不自带模型）。
8. **OCR 的合规输出**：`thinking` 字段会把模型推理过程写进 JSON，是否需要脱敏？

### 6.3 未验证/存疑的点

9. `【待确认】` CodeGraph README 的 `codegraph.json: webRoot` 键在 1.6.0 的 `project-config.d.ts` 里没找到 —— 可能 1.6.5 新增，或仅特定框架路径使用。
10. `【待确认】` CodeGraph 声称「20+ languages」，而 `LANGUAGES` 枚举 41 项；各语言的实际解析质量（尤其 Java/COBOL/CFML 这类）无 benchmark 可查。
11. `【待确认】` OCR 的 SARIF 输出字段细节（ruleId、level 映射、physicalLocation 形状）文档没给完整示例，需要跑一次 `--format sarif` 取样。
12. `【待确认】` OCR 会话 JSONL 的结构 —— 可作为旁路接口，但官方没承诺 schema 稳定性；升级 1.14.x 小版本时要回归。
13. `【待确认】` OCR 的 ACP 适配器只支持源码编译；如果内网要分发，需要自建 Go 交叉编译流水线（Windows 用 Job Objects 收进程树，Linux 用 process group）。
14. `【存疑】` CodeGraph README 宣传的 79k stars、OCR 的 57k stars 数值真实（GitHub API 一致），但两者都出现大量同描述镜像仓库，营销痕迹明显；**不要把 star 数当质量证据**，应以内网 PoC 为准。
15. `【未确认】` CodeGraph 守护进程 socket 是否在多用户/多 Electron 实例下会互相抢占（`.codegraph/` 是 per-project 的，理论不会；但 Windows 命名管道是全局命名空间，pipe 名带项目 hash，冲突概率低 —— 未实测）。
16. `【未确认】` OCR 能否脱离 Git 仓库工作。`ocr review` 全部模式都绑 git（`Git >= 2.41` 是硬要求）；`ocr scan` 的官方描述是「读工作区当前文件、不需要 diff」，**但是否仍要求目录在 git 仓库内未说明**。若 OpenChamber 里存在非 git 的工作目录，需要实测 `cd /tmp/plain && ocr scan`。另外本次未找到「直接喂 diff 文本文件」的入口（只有 `--background-file`，那是需求上下文，不是 diff）。
