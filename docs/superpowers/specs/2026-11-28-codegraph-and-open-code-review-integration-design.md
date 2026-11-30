# CodeGraph 与 Open Code Review 接入 OpenChamber —— 分析与 UX 设计

日期：2026-11-28
范围：把两个开源项目产品化地接进 OpenChamber（不是接进 OpenChamber 的开发者工作流）
状态：方案设计，未动代码

---

## 0. 结论

两个项目不该用同一种方式接。它们落在 OpenChamber 架构的不同层：

| | 本质 | 正确的接入层 | 一句话 |
| --- | --- | --- | --- |
| **CodeGraph** | agent 的“眼睛”：本地代码知识图谱 | **OpenCode 能力面**（受管 MCP）+ **轻 UI 面** | 它替 agent 省钱、省钱、少读文件；UI 只是把它的价值显性化 |
| **Open Code Review (OCR)** | 确定性的评审引擎：diff → 规则 → 行级 finding | **服务端审核门** + **评审 UI 面** | 它替人把关；UI 要做的只有两件事：让 finding 可点击、可交给 agent |

一句话总结：**CodeGraph 是喂给 agent 的上下文，OCR 是挡在合并前的门。前者接入点是 MCP，后者接入点是 `Finding` 契约。**

**当前落地状态：**

- **CodeGraph：做。** 默认开启，代码地图做成内置扩展。
- **OCR：暂不接入，只保留契约。** 部署条件（模型出口 / Git 2.41）未确定，先固定执行器接口、`Finding` 映射和适配层边界，具备条件时再启用，不提前写接入代码。

三个必须在一开始就否掉的做法：

1. **不要把 CodeGraph 做成“用户自己在设置里装的一个扩展”。** 索引是重资产（本仓库实测 913 MB 数据库 + 397 MB WAL），需要配额、清理、按项目隔离、生命周期管理。这些是服务端职责，不是 iframe 扩展能承担的。
2. **不要让 OCR 自己改代码或推送。** 与仓库既有边界冲突：agent 不推送、服务端校验 diff 后由触发者凭据推送。OCR 只产出 finding。
3. **不要再造一个“聊天式代码面板”。** 两个工具的价值都在既有 surface 的上下文里：代码地图挨着 Files/Git，评审挨着 Diff/Walkthrough。

---

## 1. 先厘清：OpenChamber 能从哪里接

OpenChamber 不是 agent runtime，是 OpenCode 的多端 UI + 本地服务端。所以“接入”有三个平面，选错平面就是白做：

```
┌──────────────────────────── OpenChamber ─────────────────────────────┐
│ ① UI 平面（React）                                                     │
│    packages/ui/src/lib/surfaces/registry.ts   —— 右栏 surface 注册表    │
│    packages/ui/src/lib/surfaces/modes.ts      —— surface mode 枚举      │
│    components/{review,comments,views/walkthrough,layout,...}           │
│                                                                        │
│ ② 扩展平面（SDK，iframe 隔离）                                          │
│    packages/sdk/DOCUMENTATION.md   —— panel/tools/status/page/blocks    │
│    packages/sdk/GUEST_SERVICES.md  —— 本地服务（可 exec 二进制）        │
│    packages/extensions/            —— 应用自有内置扩展 registry.json    │
│                                                                        │
│ ③ 服务端平面（Node/Bun）                                                │
│    packages/web/server/lib/opencode/mcp.ts      —— 受管 MCP 配置写入     │
│    packages/web/server/lib/opencode/config-files.ts —— opencode.json     │
│    packages/web/server/lib/gitlab-issues/       —— 已有审核门（Finding） │
│    packages/web/server/lib/enterprise-mode.ts   —— 企业模式策略           │
└──────────────────────────────┬───────────────────────────────────────┘
                               │ 受管 opencode.json / 本地子进程
┌──────────────────────────────▼───────────────────────────────────────┐
│ OpenCode runtime：MCP servers / plugins / skills / sessions            │
└──────────────────────────────────────────────────────────────────────┘
```

关键事实（有代码依据，不是推测）：

- **agent 的工具来自 OpenCode，不来自 OpenChamber 扩展。** 扩展的 `contributes.tools` 只是“渲染规则”（`packages/sdk/API.md:570`），工具本身必须通过 OpenCode 的 MCP 配置或 OpenCode plugin 注入。
- **扩展的本地服务可以 `exec` 具名二进制**（`GUEST_SERVICES.md` *Permissions: exec vs sockets*），所以面板读 CodeGraph 是可行的；但服务进程拥有用户全权限，且不继承宿主环境变量。
- **OpenChamber 已经在管理 MCP**：`packages/web/server/lib/opencode/mcp.ts` 会写 `opencode.json` 的 mcp 段，UI 里也有 MCP 列表。
- **已有产品化的评审面**：`components/review/`（变更请求评审，草稿在 host 侧）、`components/comments/InlineCommentInput.tsx`（行内评论，与 Diff/Walkthrough 共用）、`components/views/walkthrough/`（AI 分阶段讲解 diff）。
- **已有结构化 finding 契约**：`packages/web/server/lib/gitlab-issues/prompts.ts:27`

```ts
export interface Finding {
  file: string;
  line?: number | undefined;
  severity: 'blocker' | 'minor';
  note: string;
}
```

这两点决定了整个方案的形状：OCR 的输出天然能落进这个契约；CodeGraph 的输出天然能落进 agent 的上下文。

---

## 2. CodeGraph 技术档案

**身份确认：`@colbymchenry/codegraph`，npm 最新 1.6.5（本机 1.6.0），MIT，仓库 `github.com/colbymchenry/codegraph`。**
（依据：本机安装目录 `~/.local/share/codegraph/current/lib/package.json` 的 `name`/`repository`/`license` 字段；`AGENTS.md` 里项目已把它当开发者工具使用。）

| 维度 | 事实 |
| --- | --- |
| 索引方式 | 原生 Rust + tree-sitter 内核（`.node`），WASM 是降级路径（`web-tree-sitter` + `tree-sitter-wasms`） |
| 存储 | SQLite：`nodes`（符号）、`edges`（关系）、`files`、`unresolved_refs`，外加 `nodes_fts`（FTS5 全文索引） |
| 关系类型 | 定义、调用、引用、继承等；`edges.provenance` 区分解析来源 |
| 常驻形态 | daemon（Windows 命名管道 `\\.\pipe\codegraph-<hash>`），带文件 watcher 自动增量同步 |
| MCP | `codegraph serve --mcp`（stdio）。**默认只暴露 `codegraph_explore`**；`search / callers / callees / impact / node / files / status / context` 需要 `CODEGRAPH_MCP_TOOLS` 显式开启 |
| 库 API | 有。`dist/index.d.ts` 导出 `CodeGraph` 类（`init/open/indexAll/sync/watch/searchNodes/getCallers/getImpactRadius/buildContext/close`）与 `MCPServer` |
| 存储依赖 | 只认 Node 内置 `node:sqlite`，没有 better-sqlite3，也没有 WASM 回退 |
| 跨进程 | **没有 HTTP 服务**；走 Unix socket / Windows 命名管道 + JSON-RPC 2.0 |
| CLI 可编程面 | `callers|callees|impact|query|status` 支持 `--json`；`context --format json`；`files --json` |
| 运行环境 | Node `>=20 <25`；本项目要求 `>=24.14.0`，兼容 |
| 数据外发 | **遥测默认开启**，端点 `https://telemetry.getcodegraph.com/v1/events`；用 `DO_NOT_TRACK=1` 或 `CODEGRAPH_TELEMETRY=0` 关闭 |
| 体积 | 本仓库两次实测：DB 913 MB + WAL 397 MB（5,189 文件 / 106,055 符号），另一轮 958 MB / 7,812 文件 / 135,207 节点 / 632,360 边。按 **≈1 GB/项目** 规划；安装体另含 88 MB node.exe 与 34 MB 原生内核 |

> 内网结论：这是最“干净”的一类依赖——100% 本地、MIT、无原生依赖。唯一必须做的是**关遥测**，且要在所有拉起它的进程里都设上环境变量，不能只在安装器里设一次。

---

## 3. Open Code Review 技术档案

**身份确认：`alibaba/open-code-review`（OCR），Apache-2.0，Go 单二进制 CLI。**
已有详细的内网与 GitLab 融入分析：`docs/open-code-review内网可用性与融入分析.md`（2026-11-16）。本节只补产品化的部分。

| 维度 | 事实 |
| --- | --- |
| 形态 | 本地 CLI，无服务端、无数据库、无租户 |
| 模式 | `review`（工作区/分支/单提交）、`scan`（全仓）、`delegate`（只出文件清单与规则分组） |
| 机器输出 | `--format json --audience agent` → `status / llm / summary / comments / warnings / session_id`；也支持 **SARIF 2.1.0**（CI 直接用） |
| 评论对象 | `LlmComment`：`path, content, start_line, end_line, existing_code, suggestion_code, thinking, category, severity` |
| 可嵌入性 | **不能当库嵌入**（Go，逻辑全在 `internal/`）。注意：**它是 MCP client，不是 MCP server** |
| 规则 | 四层：`--rule` → 仓库 `.opencodereview/rule.json` → 用户 → 内置 `system_rules.json` |
| 模型 | 必须支持**原生 function calling**；可指向任意 OpenAI 兼容网关 |
| 硬约束 | Git >= 2.41（源码用了 `--end-of-options` 等），与宿主 2.20 兼容要求冲突 |
| 已知取舍 | Recall 有意压低，通过 ≠ 无缺陷 |

产品化缺口只有一个：**它是 CLI，不是服务**。所以需要一层“执行器 + 结果适配”，这层不属于 OCR，属于我们。

---

## 4. 接入设计

### 4.1 CodeGraph：受管 MCP（P0）+ 代码地图（P1）

#### P0：全局一条 MCP + 每个项目一份索引

CodeGraph 本身就是按“全局安装、多项目”设计的：MCP 是全局一条，`.codegraph/` 是每项目一份。OpenChamber 只负责两件事——把条目写进托管配置、打开项目时把索引准备好。

```
安装 / 启动（一次）
  托管配置 opencode.managed.json 加：
    mcp.servers.codegraph = {
      type: "local",
      command: [<node>, <pkg>/dist/bin/codegraph.js, "serve", "--mcp"],
      environment: { DO_NOT_TRACK: "1", CODEGRAPH_MCP_TOOLS: "explore" }
    }
        │
        ▼
打开项目 D
  ① 向上找最近的 .codegraph/          → 有，直接用
  ② D 是 Git 仓库 / 有工作区清单
        ├ 恰好 1 个子项目已索引 → 不建父索引，MCP 用 --path 指向它
        ├ 多个                 → 不建父索引；候选注入会话上下文
        └ 0 个                 → codegraph init D --yes（后台，带进度）
  ③ D 不是 Git 仓库，也没有工作区清单
        ├ 不扫描已有索引（上游本来也不会扫）
        ├ 只发现“像项目”的直接子目录（有 package.json / go.mod / …）
        ├ 在 UI 里列给你勾选
        └ 你确认后，逐个 codegraph init <子目录> --yes
  ④ D 是 home / 文件系统根 → 拒绝
        │
        ▼
MCP 进程按 rootUri → workspaceFolders → --path → roots/list → cwd 的顺序解析项目，
打开最近的 .codegraph/；之后 watcher 增量同步，不需要我们再管
```

**关键是两个“扫描”要分开：**

| | 做什么 | 非 Git 项目里 |
| --- | --- | --- |
| 找已有索引 | 看子目录下有没有 `.codegraph/` | **不做** |
| 找候选子项目 | 看子目录里有没有项目清单 | **做，但结果只给人看** |

未确认之前**不建任何索引**。这既符合“非 Git 不自动扫”的要求，也避免在父目录建一份把子项目全索进去的索引。

`codegraph init [path] --yes` 是非交互的（官方说明用于 scripts / CI / container bootstraps），索引默认就建。已初始化时只提示一句，不重建。

#### 非 Git 项目：发现候选，自动弹给你选

```
┌ 代码图谱 ─────────────────────────────────────┐
│ 本项目不是 Git 仓库，未发现可用索引。            │
│                                              │
│ [ 索引整个项目 ]   [ 选择子目录… ]             │
│                                              │
│ 发现 3 个像独立项目的子目录：                   │
│ ☑ packages/api    go.mod        1,204 文件    │
│ ☐ packages/web    package.json  3,881 文件    │
│ ☐ tools/cli       Cargo.toml      210 文件    │
│                                              │
│              [ 为所选目录建立索引 ]            │
└──────────────────────────────────────────────┘
```

- 候选判定只看项目清单（`package.json`、`go.mod`、`Cargo.toml`、`pom.xml`、`pyproject.toml`…），不读已有索引。
- 只列**直接子目录**，不递归——非 Git 目录下的层级由你自己决定，不由我们猜。
- 用户不选就不建；此时 agent 明确显示“本项目未启用代码图谱”，不是“查不到”。
- 建完后把结果注入会话上下文：`本项目下有以下 CodeGraph 索引：packages/api。查询时用 projectPath 指定。`
- 用户也可以选“索引整个项目”，那就是显式地在父目录建一份（会包含子目录），风险由用户自己承担，UI 要说清楚。

**触发时机（自动弹）**：项目打开后，三个条件同时满足时自动弹出一次——

1. CodeGraph 已启用；
2. 该项目没有可用的 `.codegraph/`（向上找不到）；
3. 这个项目上没有保存过“已处理”的决定。

决定的保存粒度是**每个项目一份**：

```
indexed   → 已按选择建好，注入过会话上下文
skipped   → 用户点了“不用了”，不再弹
dismissed → 关掉但没决定，下次打开再弹
```

弹窗是**非阻塞**的：聊天可以照常进行，关掉不丢状态。用户选了 `skipped` 之后只能从设置页手动重新打开，避免每次都打扰。

**与弹窗同时发生的上下文注入**：用户选完并建好索引后，把结果写进会话上下文；选了 `skipped` 则写“本项目未启用代码图谱”，让 agent 知道是“没有”而不是“查不到”。

#### 索引解析规则（源码事实）

向上：`findNearestCodeGraphRoot(searchFrom)`，找到即用。

向下（仅在向上失败时）：

- 门槛 `eligibleForSubprojectScan(base)`：父目录有 `.git`，或有工作区清单（`package.json / pnpm-workspace.yaml / lerna.json / nx.json / turbo.json / go.work / go.mod / Cargo.toml / pom.xml / build.gradle / settings.gradle / pyproject.toml / composer.json / Gemfile / rush.json / WORKSPACE`）。**纯文件夹（非 Git、无清单）不会下扫。**
- 扫描范围：深度 ≤ 4，最多 64 个候选，跳过 `node_modules / .git / dist / build / out / target / vendor / coverage / .venv / __pycache__ / .idea / .vscode …`，遇到已索引目录即停止下降。
- 结果：恰好 1 个 → 自动 adopt 为默认项目；0 个 → 无默认项目；多个 → 无默认项目，候选写进错误信息。

跨项目查询：所有 MCP 工具都接受 `projectPath` 参数（“All tools support cross-project queries via the optional projectPath parameter”）。所以“多个子项目”在能力上是通的，缺的只是 agent 不知道路径。

#### 为什么必须“先探再建”

在父目录直接 `init` 会把子项目一并索进去，与子项目自己的索引重叠，产生两份不一致的权威数据。所以“没索引就建”是错的：

- **Git 项目**：先向上找，再向下探；只有确认没有可用索引，才在项目根建。
- **非 Git 项目**：不向下探已有索引，也不自动建任何东西；只发现候选子目录，等你勾选后再逐个建。

#### 候选注入

CodeGraph 只在**报错信息**里列出候选（`formatKnownSubprojects`），模型不一定会踩那个错。OpenChamber 应在会话开始时主动注入一行：

> 本项目下有以下 CodeGraph 索引：`packages/api`、`packages/web`。查询子项目时用 `projectPath` 指定。

这同时满足仓库的两条约束：优先权威状态、部分结果必须显式说明。

#### 内置机制（代码级）

- 托管配置文件：`packages/web/server/lib/opencode/managed-config-file.ts`，写 `opencode.managed.json`，经 `OPENCODE_CONFIG` 传给 OpenCode；用户已设 `OPENCODE_CONFIG` 时改走 `OPENCODE_CONFIG_CONTENT`（第 175–191 行）。
- **当前 `ManagedConfigFile` 只有 `plugins / skills / commands / permissions / policies`，没有 `mcp`。** 需要扩展：
  1. `managed-plugin-config.ts`：加 `appendManagedMcp(content, name, entity)`，合并进 `mcp.servers`
  2. `managed-config-file.ts`：`ManagedConfigFile` 加 `mcp?`；依赖加 `listManagedMcpServers?`；文件分支与 `OPENCODE_CONFIG_CONTENT` 分支各写一遍
  3. `lib/codegraph/provider.ts`（新）：生成条目
  4. `web/server/runtime.ts`：注入 provider；开关变更时调 `refreshManagedConfigFile()`
- 桌面端 node 用 `process.execPath` + `ELECTRON_RUN_AS_NODE=1`，与扩展本地服务同一套做法。

#### 工程要点

- 新增 `packages/web/server/lib/codegraph/`：`resolve.ts`（先探再建的状态机：`absent → indexing → ready → partial → failed`）、`mcp-entry.ts`（生成受管条目）、`quota.ts`。
- **走子进程，不走库嵌入。** 库嵌入并非不可行：`codegraph-kernel.node` 是纯 N-API 插件（符号表含 `napi_module_register` / `napi_create_threadsafe_function`），ABI 跨 Node/Electron 大版本稳定，加载失败也只降级到 WASM，唯一未知是 Electron 45 是否暴露 `node:sqlite`。不选它的真正理由是**索引要共用**：agent 的 MCP server 和 UI 面板必须看同一份 SQLite，各开一份既浪费又会出现两份权威状态。
- `DO_NOT_TRACK=1` 必须覆盖**所有** spawn 点（索引、daemon、MCP），不是只设一次。
- `CODEGRAPH_MCP_TOOLS` 默认只开 `explore`；开启 `impact/callers` 要在真实仓库上量一次上下文膨胀。
- 索引状态走权威事件流，不能靠前端轮询文件大小猜；索引中允许多项目并行，但要给出“部分就绪”。
- 企业模式：内置 MCP 不受 `allowedExtensions` 限制（它不是用户安装的扩展），但策略里要有 `codegraph: off` 的硬开关。
- 不能因为索引失败阻塞会话启动；失败降级为“无图谱”，并且**不能伪装成空结果**。

#### P1：代码地图 surface

两种实现路径，推荐前者：

1. **内置扩展（`packages/extensions` + registry）**：panel + local service，把 `codegraph callers|callees|impact --json` 读成图；iframe 隔离、可独立版本化、不污染 core。
2. **core surface**：能力更强（能直接跳 editor、能嵌进 diff），但要改 `registry.ts` + `modes.ts` + 12 个语言的 i18n，成本高一个量级。

先做 1，等交互稳定后再决定是否下沉到 2。

数据流：

```
panel(iframe) ──serviceRequest /graph?symbol=X──► service(host runtime)
                                                   └─ exec codegraph impact --json
                                                      └─ 只读 .codegraph/codegraph.db
```

---

### 4.2 Open Code Review：审核门（P0）+ 评审面（P1）

> **当前状态：只留接口，不接入。** 部署条件（独立模型出口 / Git ≥ 2.41 运行环境）未确定，因此本节的 P0/P1 都**不排期、不写接入代码**。保留的只有三样东西，作为将来启用时的接缝：
>
> 1. `OcrExecutor` 接口形状（`review(mode, range) → Promise<OcrResult>`）；
> 2. `LlmComment → Finding` 的字段映射（见下表）；
> 3. 适配层位置 `packages/web/server/lib/ocr/`，以及“fail closed”的判定规则。
>
> 将来启用时再决定走完整流水线还是委托模式。**在那之前，现有审核会话保持不变。**

#### P0：服务端审核门（复用已有结论）

在 `reviewing` 阶段用 `ocr review --format json --audience agent` 替换“让模型自己读 diff”的审核会话，结果映射：

```
OCR comments[] ──► Finding[]  ──► 现有 approve / request-changes 契约
path            ──► file
start_line      ──► line
content         ──► note
severity 高/中   ──► blocker
severity 低      ──► minor（可按项目丢弃）
status partial/failed / warnings 非空 ──► fail closed，进 blocked
```

这是已有文档 §5.2 的方案，不变。**新增的只有 UI 面。**

#### P1：评审 surface

这里是最容易做错的地方。评审面不是“再放一个 finding 列表”，而是把 finding 放回它该在的三处上下文：

1. **右栏 surface「评审」**：本次运行的分组清单（按文件/严重度），点击跳到行。
2. **Diff 行内标记**：gutter 点 + 行下小卡，复用 `components/comments/InlineCommentInput.tsx` 的交互语言，但**只读**，主操作是「交给 agent 修复」。
3. **Chat 里的工具卡**：`ocr_review` 作为一个工具结果，用 `contributes.tools` 的 `output: "table"` 渲染（无需 iframe）。

“交给 agent 修复”的语义要钉死：把选中的 finding 作为**结构化上下文**附加到下一条消息，不是自动改文件。这与既有“agent 不推送”的边界一致。

#### P2：CI 并行增量

目标仓库的 GitLab CI 跑 OCR，与 OpenChamber 无关。已有文档 §5.3，不动代码。

---

### 4.3 协同：评审时用图谱算影响面

这是两个工具放在一起才有的价值，也是唯一值得做“联合功能”的地方：

> OCR 报出 `src/auth/session.ts:42` 的问题后，用 `codegraph impact` 算出这个符号的调用面，在评审卡片上补一行“影响 7 个调用点，其中 3 个在本次 diff 之外”。

这一行会显著改变评审者的判断（是“改一行”还是“改一个契约”）。实现上**两边代码都不用改**：OCR 支持 `mcp_servers.<name>.command`，可以把 CodeGraph 的 MCP server 直接挂成评审 agent 的工具。CodeGraph 未启用时静默省略，不阻塞。

---

## 5. UX 设计图

### 5.1 入口位置：右栏 rail 新增两个 surface

```
┌─────────────┬──────────────────────────────┬──────────┐
│  Sessions   │                              │ ◧ 代码地图 │ ← 新增
│             │                              │ ⌕ 评审     │ ← 新增
│  ● main     │        Chat / Diff           │ ───────── │
│  ○ feat/x   │                              │ ▤ Git     │
│             │                              │ ▣ Files   │
│             │                              │ ▸ Terminal│
└─────────────┴──────────────────────────────┴──────────┘
```

- 只读能力、无副作用 → 不需要新的权限弹窗。
- 与既有 surface 一样可拖动、可换位、可在设置里隐藏。
- 「评审」surface 仅在有结果或正在运行时显示（`availability: 'has-content'`），避免空面板。

### 5.2 代码地图面板

```
┌ 代码地图 ──────────────────────────── ⚙ ┐
│ ┌ 搜索符号 ─────────────────────────┐  │
│ │ handleReviewSubmit            ⌘K  │  │
│ └───────────────────────────────────┘  │
│                                        │
│ ● handleReviewSubmit  fn  review/…:42  │
│   ├ 定义   components/review/…:42      │
│   ├ 调用者 3                            │
│   │   ↳ ChangeRequestReviewCard:88     │
│   │   ↳ ReviewSubmitButton:61          │
│   │   ↳ review.test.ts:14              │
│   └ 被调用 2                            │
│                                        │
│ ┌ 影响面 ────────────────────────────┐ │
│ │ 深度 2 · 7 个符号 · 4 个文件        │ │
│ │ ▸ 其中 3 个不在本次 diff 内         │ │
│ └───────────────────────────────────┘ │
│                                        │
│ 索引：5,189 文件 · 106,055 符号 · 就绪 │
└────────────────────────────────────────┘
```

要点：
- 顶部永远有索引状态（`索引中 62%` / `就绪` / `未建立`）；索引中允许搜索已迁入部分，并明确标注“部分结果”。
- 点击符号 → 打开编辑器对应行（扩展可用 `openFile`/`attach` 能力）。
- 不画“全图节点连线”：力学图在大仓库里没有可读性，也会拖垮 iframe。用**列表 + 可展开的调用树**。

### 5.3 评审面板

```
┌ 评审 ───────────────────── ☑ 仅看 blocker ┐
│ 分支 feature/auth · 3 个文件 · 11 条      │
│ 模型 qwen3-coder · 1m42s · 已完成          │
│                                           │
│ ▼ src/auth/session.ts              4 条   │
│   ● 42  blocker  令牌过期未校验，直接读账户  │
│        └ 影响 7 个调用点（3 个在 diff 外） │
│        [ 跳到行 ]  [ 交给 agent 修复 ]     │
│   ● 58  minor    会话 ID 未做常量时间比较    │
│   …                                        │
│ ▼ src/api/login.ts                 2 条   │
│   ● 31  blocker  错误响应泄露内部堆栈        │
└────────────────────────────────────────────┘
```

- 严重度用色点，不用整行染色（避免和 diff 的增删色打架）。
- 「交给 agent 修复」是**附加到下一条消息**，不是立刻执行；点完后输入框里出现一个可删除的 finding chip（与现有 `@`/附件 chip 同一套语言）。
- 空结果必须说清楚：“未发现问题（该工具 Recall 偏低，不等于无缺陷）”——这是防止误读的关键文案。

### 5.4 Diff 行内标记

```
 40 │   const token = readToken(req);
 41 │
 42 │ ● const user = await accounts.get(token.id);   ← gutter 点
 43 │   +──────────────────────────────────────────+
    │   │ blocker · 令牌过期未校验                   │
    │   │ [ 交给 agent 修复 ]                        │
    │   +──────────────────────────────────────────+
 44 │
```

### 5.5 Chat 工具卡

```
┌ ⌕ 评审 · feature/auth ──────────── 11 条 ┐
│ 严重度   文件                  问题        │
│ blocker  src/auth/session.ts   令牌未校验  │
│ blocker  src/api/login.ts      堆栈泄露    │
│ minor    src/auth/session.ts   非恒时比较  │
└ 展开全部 ▸ ──────────────────────────────┘
```

### 5.6 设置

```
设置 → 集成 → 内置集成
┌ 代码地图 (CodeGraph) ──────────── [ 已启用 ] ┐
│ 状态  ● 就绪  5,189 文件 / 106,055 符号       │
│ 磁盘  913 MB（上限 2 GB）      [ 重建索引 ]   │
│ 遥测  已关闭（内网强制）                       │
└──────────────────────────────────────────────┘
┌ 代码评审 (Open Code Review) ───── [ 已启用 ] ┐
│ 执行  内网容器 ocr-runner:1.6（Git 2.41）     │
│ 模型  内网网关 qwen3-coder（原生 tool calling）│
│ 规则  仓库 .opencodereview/rule.json          │
│ 范围  ☑ 提交前  ☑ 审核门  ☐ MR 打开后         │
└──────────────────────────────────────────────┘
```

这两个卡片都放在 **Built-in integrations**，与既有内置扩展账户卡同级；用户侧**不暴露** OCR 的 provider 端点（企业模式边界）。

---

## 6. 工程改造清单

### CodeGraph

| 位置 | 改动 | 风险 |
| --- | --- | --- |
| `packages/web/server/lib/codegraph/`（新） | 索引状态机、配额、MCP 条目生成 | 中 |
| `packages/web/server/lib/opencode/mcp.ts` | 支持“内置 MCP”标记与开关，禁止用户删除 | 低 |
| `packages/web/server/lib/enterprise-mode.ts` | `codegraph` 策略开关 | 低 |
| `packages/extensions/` + `registry.json` | 代码地图内置扩展 | 中 |
| `packages/ui/src/lib/surfaces/*` | 若走 core surface：mode 枚举 + 注册表 + 12 语言 i18n | 高 |

### OCR

| 位置 | 改动 | 风险 |
| --- | --- | --- |
| `packages/web/server/lib/gitlab-issues/` | OCR 执行器 + Finding 适配（已有方案） | 中 |
| `packages/web/server/lib/ocr/`（新） | 通用执行器：二进制解析、超时、容器调用、JSON 校验 | 中 |
| `packages/ui/src/lib/surfaces/registry.ts` | 评审 surface（或先做内置扩展面板） | 中 |
| `packages/ui/src/components/diff/*` | 行内 finding 标记 | 中 |
| `packages/sdk` 扩展 tools 渲染 | `ocr_review` 的表格卡规则 | 低 |

### 共用

- 12 个语言的 i18n 键（内置扩展面板不受“全语言”约束，core surface 受）。
- `bun run check:changed` 门禁；新增可执行包源码要加类型检查与 lint 覆盖。
- 测试基线参考 `ui-suite-baseline-failures`。

---

## 7. 分期与验收

| 阶段 | 内容 | 周期 | 验收底线 |
| --- | --- | --- | --- |
| P0-a | CodeGraph 受管 MCP + 索引管理器 + 非 Git 项目的候选发现弹窗 | 1–2 周 | 断网可索引；遥测确认零请求；索引失败不阻塞会话；跳过决定按项目持久化 |
| P1-a | 代码地图内置扩展 | 2–3 周 | 索引中就绪状态真实；大仓库（>50 万行）不卡 UI |
| P2 | 影响面联动（CodeGraph 内） | 按需 | 图谱未启用时联动静默降级 |
| 暂停 | OCR 审核门 / 评审面 / CI | — | 条件未定，只保留 `OcrExecutor` 接口与 `Finding` 映射，不写接入代码 |

---

## 8. 风险清单

| 风险 | 等级 | 处置 |
| --- | --- | --- |
| CodeGraph 遥测默认开启，内网会外发 | **高** | 所有 spawn 点强制 `DO_NOT_TRACK=1`；加一条断网测试 |
| 索引体积失控（本仓库 1.3 GB） | **高** | 单项目配额 + LRU + 索引前排除（`node_modules`/构建产物/生成代码） |
| OCR 需要 Git 2.41，宿主必须 2.20 | **高** | 独立容器/sidecar，禁止替换宿主 git（已有结论） |
| 多项目 = 多份索引占磁盘；daemon 也是每项目一个 | 中 | 额度按项目统计 + LRU 回收；项目关闭后按空闲停止 daemon |
| OCR `partial` 被误读为通过 | 中 | 适配层 fail closed，测试钉死该分支 |
| 评审面空结果被误读为“无缺陷” | 中 | 文案明确 Recall 取舍 |
| 把 finding“一键修复”做成自动改文件 | 中 | 只做“附加到下一条消息” |
| CodeGraph 默认只给 agent 一个工具（`explore`） | 中 | 用 `CODEGRAPH_MCP_TOOLS` 显式开启 `impact/callers`，并按项目测量上下文膨胀 |
| 想把 CodeGraph 当库嵌进 Electron | 低 | 内核是 N-API、失败降级 WASM；只剩 `node:sqlite` 一个未知。但索引必须共用，仍走子进程 |
| 父目录建索引会与子项目索引重叠 | **高** | 先探再建：向上找到就停，向下探到子索引就不在父目录建 |
| 纯文件夹（非 Git、无清单）的父目录不自动发现子索引 | — | 有意为之：只发现候选子目录，由用户勾选后再建 |
| 用户不确认就永远没有索引 | 中 | 明确显示“本项目未启用代码图谱”，不伪装成“查不到” |
| 多个子项目时 agent 不知道选哪个 | 中 | 会话上下文里列出候选并说明 `projectPath` 用法 |
| 两个项目的 star/镜像仓库有明显营销痕迹 | 低 | 决策依据放在内网 PoC 与源码审计，不放在 star 数 |

---

## 9. 需要你拍板的 5 件事

按仓库 `AGENTS.md`，以下都是产品决策，必须先定再动代码：

1. ~~CodeGraph 是默认开启还是默认关闭？~~ **已定：默认开启。** 打开项目即按第 4.1 节的分支处理索引。
2. ~~代码地图放内置扩展还是 core surface？~~ **已定：内置扩展**（`packages/extensions` + registry），先不做 core surface。
3. **OCR 的模型出口：部署条件待确认。** 若无法提供独立的内网模型网关，退到委托模式（`ocr delegate preview/rule`），评审推理复用 OpenCode 已有 provider，不新增出口；若连 Git 2.41 运行环境也无法提供，则 OCR 整体不接，保留现有审核会话。
4. ~~评审面的默认入口是右栏 surface 还是 Diff 工具栏按钮？~~ **暂停**：OCR 未接入前不存在评审面；启用时再定。
5. ~~P0 是否只做 agent 能力、不做任何 UI？~~ **已定：非 Git 项目的候选发现做成自动弹窗**，因此 P0-a 包含这一小块 UI；其余能力仍不做面板。

---

## 10. 来源

- CodeGraph 包元数据（本机）：`~/.local/share/codegraph/current/lib/package.json`
- CodeGraph 仓库：https://github.com/colbymchenry/codegraph
- CodeGraph 上游核实报告：`docs/investigations/codegraph-and-open-code-review.md`
- CodeGraph 库 API：`dist/index.d.ts` 的 `CodeGraph` / `MCPServer`
- CodeGraph 遥测说明：https://github.com/colbymchenry/codegraph/blob/main/TELEMETRY.md
- CodeGraph SQLite schema：`dist/db/schema.sql`（nodes / edges / files / unresolved_refs / nodes_fts）
- CodeGraph MCP 工具清单：`dist/**` 中的 `codegraph_*` 符号
- Open Code Review：https://github.com/alibaba/open-code-review
- OCR 评论模型源码：`internal/model/review.go`（`LlmComment`）
- OCR 本地分析：`docs/open-code-review内网可用性与融入分析.md`
- OpenChamber 架构：`AGENTS.md`、`packages/sdk/DOCUMENTATION.md`、`packages/sdk/API.md`、`packages/sdk/GUEST_SERVICES.md`
- OpenChamber surface 注册：`packages/ui/src/lib/surfaces/registry.ts`、`modes.ts`
- CodeGraph 项目解析源码：`dist/directory.js`（`resolveServerRoot` / `findIndexedSubprojectRoots` / `eligibleForSubprojectScan`）、`dist/mcp/engine.js`
- CodeGraph 工具参数：`dist/mcp/tools.js`（所有工具支持 `projectPath`）
- CodeGraph CLI：`init [path] --yes`、`serve --mcp [--path]`
- OpenChamber 托管配置：`packages/web/server/lib/opencode/managed-config-file.ts`、`managed-plugin-config.ts`
- OpenChamber MCP 管理：`packages/web/server/lib/opencode/mcp.ts`（用户自建 MCP 的读写路径，内置条目要绕开它）
- OpenChamber Finding 契约：`packages/web/server/lib/gitlab-issues/prompts.ts:27`
