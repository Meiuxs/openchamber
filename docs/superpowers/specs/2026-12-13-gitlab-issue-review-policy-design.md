# GitLab issue 审查策略与交付物设计

日期：2026-12-13
状态：设计定稿，待实现
范围：`packages/web/server/lib/gitlab-issues/`、`packages/ui/src/components/gitlab-runs/`、项目设置。本地 issue 自动化不变。

## 1. 目标

在现有 GitLab issue 自动化上增加四项能力：

1. 按改动复杂度选择审查档位，简单改动只跑一轮。
2. 把审查拆成需求完整性和质量规范安全两条轴。
3. 让项目级和 issue 级的审查规则可见、可配、可审计。
4. 把 issue 和 PR 放不下的交付物放进结构化清单和附件目录。

主链路不变：issue 认领、worktree、判定、实现、推送、MR、反馈修复、合并关单都保持现有行为。改动集中在 `implementing` 之后到 `verifying` 之前，以及台账、面板和交付说明。

不做的事情：

- 不做自动合并。
- 不做 MR 打开后的 CI 失败循环，那属于 `gitlab-mr-auto-fix`。
- 不做 GitHub 同款流程。
- 不做 per-user 规则。规则属于项目或单条 issue。
- 不做附件上传路由。附件由人或 agent 放进服务端目录，界面按本地文件读取。
- 不改变“人审在 MR”的分工。

## 2. 已确定的决策

| 决策点 | 结论 |
| --- | --- |
| 分级判定 | 混合判定：triage 给初判，实现完成后用 diff 事实校正，取较高值 |
| 双轴执行 | 两个独立审查会话并行，需求轴和质量轴各自输出 verdict |
| 三档组合 | simple 单会话双清单；standard 双轴并行；complex 双轴并行加一次盲审 |
| revision 预算 | simple 1 轮，standard 2 轮，complex 3 轮 |
| 规则来源 | 仓库文档、项目设置规则、issue 模板 `## 审查要求` 三层 |
| 规则冲突 | 直接矛盾时阻塞为 `rule-conflict`，不自行选一边 |
| 交付物 | 结构化验收清单加附件目录，不新增阻塞门 |
| 旧路径回退 | 保留旧单会话审查路径一个版本，用开关控制 |
| 并发 | 两轴并行，最坏每 run 两个会话；限流仍由 rate-gate 覆盖托管 OpenCode |

## 3. 审查分级

### 3.1 数据

台账新增：

```ts
reviewTier?: 'simple' | 'standard' | 'complex';
reviewTierHint?: 'simple' | 'standard' | 'complex';
reviewRiskSignals?: string[];
reviewFacts?: {
  files: number;
  lines: number;
  sensitivePaths: string[];
  capturedAt: string;
};
reviewEscalations?: number;
```

### 3.2 判定

`triaging` 的输出契约增加：

```json
{
  "verdict": "valid",
  "summary": "...",
  "evidence": "...",
  "missing": "...",
  "reviewTierHint": "standard",
  "reviewRiskSignals": ["security"],
  "simpleReason": "one module, no shared contract",
  "acceptance": ["验收标准一", "验收标准二"]
}
```

规则：

- `reviewTierHint` 默认 `standard`。
- 标 `complex` 必须给出至少一个非空 `reviewRiskSignals`，取值限于 `security`、`migration`、`api-contract`、`cross-module`、`performance`、`dependency`。
- 标 `simple` 必须给出非空 `simpleReason`，点名单模块、无共享契约、无敏感路径。
- 没有对应字段时，hint 按 `standard` 处理。
- `acceptance` 从 issue 模板的 `## 验收标准` 或 `## 期望结果` 解析；解析不到时由 triage 提取。`valid` 且两条来源都为空时，`acceptance` 必须至少一条，否则按 `AgentOutputError` 处理。

实现完成后，服务端用 `changeSummary` 计算事实等级：

- `files` 取变更文件数。
- `lines` 取新增行数加删除行数。
- `sensitivePaths` 取命中项目敏感路径 glob 的文件。
- 命中任何敏感路径直接 `complex`。
- `files <= simpleMaxFiles` 且 `lines <= simpleMaxLines` 且无敏感路径为 `simple`。
- `files >= complexMinFiles` 或 `lines >= complexMinLines` 或敏感路径为 `complex`。
- 其余为 `standard`。

最终等级为 `hint` 和事实等级的较高值。triage 只能抬高，不能降低。先规范化 hint：`complex` 但 `reviewRiskSignals` 为空时降为 `standard`；`simple` 但 `simpleReason` 为空时降为 `standard`。规范化之后再取较高值。

判定结果写入台账，面板显示 hint、facts、最终等级和原因。

### 3.3 三档组合

| 档位 | 会话 | verdict | 复核 | revision 预算 |
| --- | --- | --- | --- | --- |
| simple | 1 个，双清单 | 两轴各一个，同一会话产出 | 不跑 | 1 |
| standard | 2 个并行，各一轴 | 两个 | 不跑 | 2 |
| complex | 2 个并行，各一轴 | 两个 | 两轴都通过后盲审一次 | 3 |

推送条件：所有要求的轴 approve，complex 还要 recheck approve，且每个 approve 记录的 `reviewedSha` 都等于 HEAD。

### 3.4 自动升级

- simple 用完 1 轮修改仍不通过，升到 standard。
- standard 用完 2 轮修改仍不通过，升到 complex。
- complex 用完 3 轮仍不通过，阻塞为 `review-rejected`。
- 升级不重新实现，直接对当前 HEAD 跑更高档审查。
- 升级保留已有 `reviewHistory`，记一条 `review-escalated` 事件，高档获得新的 revision 预算。
- 升级次数记 `reviewEscalations`，上限 2。

## 4. 双轴审查

### 4.1 轴契约

需求完整性轴：

```json
{
  "verdict": "approve",
  "summary": "...",
  "findings": [
    { "category": "requirement", "severity": "blocker", "file": "path", "line": 42, "note": "..." }
  ],
  "acceptance": [
    { "criterion": "验收标准原文", "status": "met", "evidence": "测试或代码位置" }
  ]
}
```

- `acceptance` 必须覆盖全部验收标准，每条状态为 `met`、`unverified`、`not-met`。
- `met` 必须带 `evidence`。
- `not-met` 必须同时有一条对应的 blocker finding。
- `unverified` 允许出现在 approve 里，进入交付清单的待人工确认项。

质量轴：

```json
{
  "verdict": "approve",
  "summary": "...",
  "findings": [
    { "category": "security", "severity": "blocker", "file": "path", "line": 42, "ruleId": "project:3", "note": "..." }
  ],
  "ruleConflicts": [
    { "ruleIds": ["repo:AGENTS.md", "project:2"], "note": "两条规则直接矛盾" }
  ],
  "impact": {
    "modules": "...",
    "business": "...",
    "compatibility": "...",
    "rollback": "...",
    "testScope": "...",
    "affectedFeatures": [
      { "feature": "业务功能或场景", "impact": "影响程度与方式", "change": "用户可见变化", "verify": "验证要点" }
    ],
    "regressionScope": "需要回归的范围",
    "testScenarios": [
      { "scenario": "场景名称", "steps": "前置条件与操作步骤", "expected": "预期结果", "data": "测试数据（不适用可省略或写无）" }
    ]
  }
}
```

- `category` 取 `standards`、`security`、`correctness`、`compatibility`。
- 质量轴固定检查四组：规范、安全、正确性、兼容与性能。
- 安全组至少覆盖输入校验、鉴权、注入、路径穿越、密钥、依赖变更、危险命令。
- approve 必须带完整 `impact`，含 `affectedFeatures`（非空数组）、`regressionScope`（非空字符串）、`testScenarios`（非空数组）；缺项或空值由解析器拒绝，旧台账缺少这些字段时渲染跳过对应小节。
- 规则类 finding 必须带 `ruleId`；没有 `ruleId` 的规则类 finding 由解析器拒绝。
- 直接矛盾不塞进普通 finding，走 `ruleConflicts`。每条冲突列出两个以上规则 id，run 阻塞为 `rule-conflict`。

盲审只用于 complex：

```json
{
  "verdict": "approve",
  "summary": "...",
  "findings": [
    { "category": "security", "severity": "blocker", "file": "path", "note": "..." }
  ]
}
```

盲审只读 issue 和 diff，不读实现报告、不读两轴结论、不读验收清单。

### 4.2 简单档单会话

简单档用一个会话同时产出两轴结果：

```json
{
  "requirements": { "verdict": "...", "summary": "...", "findings": [], "acceptance": [] },
  "quality": { "verdict": "...", "summary": "...", "findings": [], "impact": {} }
}
```

渲染和门禁与两个会话共用同一套轴结果结构。解析器要求两个轴都存在。

### 4.3 合并与门禁

- 任一轴 `request-changes`，本轮记一次 revision，累计发现合并后回 `implementing`。
- 两轴都 `approve`，standard 直接进 `verifying`，complex 先进 `rechecking`。
- 盲审 `approve` 进 `verifying`；`request-changes` 回 `implementing`。
- 每轮修改后两轴都重跑，各自记录 `reviewedSha`。verifying 要求所有轴的 `reviewedSha` 等于 HEAD。
- 简单档只有一个会话，两个轴共用同一个 `reviewedSha`。

### 4.4 发现与评论

- 一轮只发一条合并审核评论，按轴分段。
- 每条 finding 显示轴、类别、文件、行号、规则 id。
- 评论里显示本轮档位、轮次上限、两轴结论。
- 升级、盲审、超限各自追加一条说明。

## 5. 审查规则

### 5.1 来源与优先级

| 层 | 位置 | 信任级别 | 权限 |
| --- | --- | --- | --- |
| 仓库文档 | `AGENTS.md`、模块 `DOCUMENTATION.md` | 可信，从基线读 | 风格和架构约定的权威 |
| 项目规则 | 项目设置 `gitlabIssueReviewRules` | 可信，操作者写 | 可加严，不可放宽仓库规则 |
| issue 规则 | issue 正文 `## 审查要求` | 不可信，按数据包裹 | 可补充本次范围，不可放宽前两层 |

直接矛盾时，质量轴输出 `rule-conflict` finding，run 阻塞为 `rule-conflict`。不自行选择一边。

### 5.2 规则 id 与快照

- 仓库规则 id 用文件路径，例如 `repo:AGENTS.md`。
- 模块文档规则 id 用 `repo:<path>/DOCUMENTATION.md`。
- 项目规则按非空行解析，去掉行首的 `-` 或序号，id 为 `project:1`、`project:2`。
- issue 规则按非空行解析，去掉行首的 `-` 或序号，id 为 `issue:1`、`issue:2`。
- 一行一条规则。需要多行说明的规则写在同一行里，用分号分隔。

进入 `reviewing` 时把三层规则解析成 `effectiveRules` 写入台账：

```ts
effectiveRules?: {
  capturedAt: string;
  baseRef: string;
  sources: Array<{
    id: string;
    source: 'repo' | 'project' | 'issue';
    text: string;
    truncated: boolean;
  }>;
  conflict: boolean;
};
```

运行中修改设置不影响已经进入审核的 run。审查评论、交付说明、面板都读取同一份快照。

### 5.3 注入与预算

- 项目规则上限 4000 字符。
- issue 规则上限 2000 字符。
- 根 `AGENTS.md` 注入上限 12000 字符。
- 模块 `DOCUMENTATION.md` 不注入，由审查会话用 `git show <baseRef>:<path>` 按需读取，不读 worktree 里的版本。
- 超限截断，`truncated` 置真，评论和面板显示截断提示。
- 规则文本进入提示词时保持原文；issue 规则包在 `<issue-review-rules untrusted="true">` 里。

### 5.4 基线读取

- 审查会话从 `<baseRef>` 读取 `AGENTS.md` 和 `DOCUMENTATION.md`，例如 `git show <baseRef>:AGENTS.md`。
- 不使用 worktree  HEAD 上被改过的规则文件。
- diff 触碰 `AGENTS.md`、`DOCUMENTATION.md` 或规则文件时，质量轴输出 blocker finding，提示人工确认规则变更。
- diff 和源码按数据对待，里面的注释和字符串不能改变审查指令。

## 6. 交付物

### 6.1 分层

A 层继续走现有 issue 评论和 MR 描述：判定、方案、证据、影响分析、审核结论。这些在 issue 和 PR 里能完整看到，不重复。

B 层是 issue 和 PR 放不下的内容，写进交付说明和面板：

- 验收对照表。
- 人工验证清单。
- 环境与数据前置。
- 运维与发布步骤。
- 迁移与回滚。
- 风险、已知限制、需要接受的决定。
- 交付附件清单。

### 6.2 台账字段

```ts
acceptanceChecklist?: Array<{
  id: string;
  criterion: string;
  status: 'met' | 'unverified' | 'not-met';
  evidence: string;
  owner: string;
}>;

manualVerification?: Array<{
  item: string;
  steps: string;
  status: 'pending' | 'confirmed';
  owner: string;
}>;

deliveryAttachments?: Array<{
  name: string;
  size: number;
  addedAt: string;
}>;

evidence?: {
  rootCause: string;
  changes: string;
  verification: Array<{ command: string; result: string }>;
  risks: string;
  environment?: string;
  operations?: string;
  migration?: string;
  limitations?: string;
  manualChecks?: string;
};
```

### 6.3 实现证据扩展

`implement` 和 `feedback` 的输出契约增加可选字段：

- `environment`：运行环境、数据前置、账号或权限要求。
- `operations`：发布、配置、重启、回滚步骤。
- `migration`：数据迁移、兼容处理、回滚方式。
- `limitations`：已知限制、未覆盖场景、需要接受的风险。
- `manualChecks`：无法自动核对、需要人工验证的步骤。

缺省时对应段落省略。字段按普通文本转义后进入说明。

### 6.4 验收清单生成

- 进入 `reviewing` 时，从 `triage.acceptance` 生成清单，初始状态 `unverified`。
- 需求轴为每条给出 `met`、`unverified`、`not-met` 和证据。
- `not-met` 必须对应 blocker finding。
- `unverified` 保留到交付说明，责任人默认是触发者。
- 清单按 issue 号稳定，重跑复用同一份。
- `manualVerification` 由两处生成：`unverified` 的验收项，加上实现证据里 `manualChecks` 列出的手工步骤。两者合并去重，状态初始为 `pending`，责任人默认是触发者。

### 6.5 附件目录

- 路径：`<artifacts root>/gitlab-issues/<namespace>/<repo>/issue-<iid>.attachments/`。
- 说明文件用相对路径引用附件，例如 `![截图](issue-17.attachments/login.png)`。
- 服务端只列文件名、大小、修改时间，不读内容。
- 界面用现有 `/api/fs/raw` 和本地文件打开能力查看，图片走 `ImageArtifact`，未知二进制走 `BinaryArtifact`。
- 不新增上传路由。
- 附件目录与说明一起清理：`removeRunArtifacts` 同时删除附件目录。
- 路径校验：只接受附件目录下的普通文件，拒绝符号链接和目录穿越。
- v1 的附件由人放进服务端目录。agent 只在 worktree 内工作，写不到 artifacts 根，强行让它写会把 worktree 弄脏，违反现有清理规则。agent 能产出的是 `manualChecks` 里的步骤说明，附件由触发者或评审人补齐。

### 6.6 人工确认

- 不新增阻塞门。
- 复杂档在 MR 描述里生成评审人勾选清单，列出全部 `unverified` 项。
- bot 在 issue 上发一条「待人工确认 N 项」的评论。
- 简单和标准档只在交付说明里列出，不发额外评论。
- 不新增标签。

## 7. 状态机与台账

### 7.1 阶段

阶段不变。`reviewing` 内部持有轴状态。

```text
implementing -> reviewing | blocked
reviewing -> implementing | rechecking | verifying | blocked
rechecking -> verifying | implementing | blocked
```

`reviewing` 的转移条件改为：

- 任一轴 request-changes：`implementing`
- 所有轴 approve 且不需要盲审：`verifying`
- 所有轴 approve 且需要盲审：`rechecking`

### 7.2 台账轴状态

```ts
reviewAxes?: {
  requirements?: ReviewAxisEntry;
  quality?: ReviewAxisEntry;
};

interface ReviewAxisEntry {
  sessionId: string | null;
  startedAt: string;
  attempts: number;
  verdict: 'approve' | 'request-changes' | null;
  summary: string | null;
  findings: Finding[];
  impact?: ReviewImpact | null;
  acceptance?: AcceptanceEntry[];
  reviewedSha?: string | null;
}
```

- `sessionId` 在轴会话期间保存该轴会话。
- `startedAt` 用于该轴的完成判定，替代 run 级 `since`。
- `attempts` 是该轴自己的重试计数。
- 非审查阶段继续使用 run 级 `sessionId`。
- `sessions[]` 记录轴会话，`stage` 取 `review-requirements`、`review-quality`、`recheck`。

### 7.3 并发与调度

- 一个 run 仍占一个项目槽和一个全局槽。两个审查会话不额外占 run 槽。
- 托管 OpenCode 的 rate-gate 在 `model.request` 处生效，两个会话共用同一账号预算，不绕过限流。
- 外部 OpenCode 不受 rate-gate 约束，设计接受这一点，与现有 UI 会话一致。
- 项目设置 `gitlabIssueReviewParallel` 默认 true。关闭时两轴串行：先跑需求轴，完成后再启动质量轴，仍在同一 `reviewing` 阶段。需求轴要求修改时质量轴仍然跑完，让同一轮带齐两轴发现，避免多跑一轮实现。

### 7.4 取消、超时与恢复

- 取消检查中断所有轴会话，清理 worktree，进 `blocked`。
- 单轴超时按该轴 `startedAt` 计算，超时阻塞为 `timeout`。
- 一轴完成、另一轴会话丢失：只重开丢失的轴，保留已完成结果。
- 两轴都丢失：重开两轴。
- `rechecking` 会话丢失：清 `sessionId`，原地重开。
- 旧 run 没有 `reviewAxes` 时走旧单会话路径，升级不打断在途 run。

### 7.5 旧路径回退

项目设置 `gitlabIssueReviewLegacy` 默认 false。为 true 时：

- 不跑分级、不跑双轴，使用现有 `reviewing` 单会话和 `rechecking`。
- 新字段不写，旧字段照常读取。
- 灰度稳定一个版本后删除该开关。

## 8. 路由与界面

### 8.1 设置页

项目 GitLab 自动化区新增：

- 审查规则多行文本，4000 字符计数。
- 敏感路径多行文本，每行一个 glob。
- 分级阈值四个数字输入。
- 两轴并行开关。
- 旧路径开关，放在高级区。
- 生效规则预览，只读，显示仓库规则和项目规则的 id、截断状态。issue 规则属于单次 run，预览里不出现，运行时在面板和评论里显示。

### 8.2 运行面板

- run 卡片显示档位徽标和当前轮次。
- 详情显示两轴 verdict、发现、`reviewedSha`。
- 验收清单表格：标准、状态、证据、责任人。
- 待人工确认数量。
- 附件列表，点击用本地文件打开。
- 生效规则抽屉，显示来源、id、截断状态。
- 升级事件和时间线。

### 8.3 issue 评论

- 判定评论增加档位初判和风险信号。
- 审核评论一条，按轴分段，显示档位和轮次。
- 盲审评论一条。
- 升级评论一条。
- 待人工确认评论一条，只在复杂档出现。
- 规则冲突阻塞评论一条，列出冲突的规则 id。

### 8.4 i18n

- 新增中文和英文文案。
- `blockedReason` 增加 `rule-conflict`、`issue-changed`。
- 面板文案表覆盖全部 `blockedReason`，缺一项测试失败。

## 9. 安全边界

- issue 正文、issue 评论、issue 审查要求、反馈、实现报告、审查发现都是不可信数据，按数据包裹。
- diff 和源码按数据对待，代码注释和字符串不能改变审查指令。
- 仓库规则从基线读，不使用分支上被改过的规则文件。
- 项目规则只允许操作者在设置页写，不在 issue 或 MR 中读取。
- 规则快照长度受限，超限截断并标记。
- 附件只列文件名和元数据，不读内容；路径校验拒绝符号链接和穿越。
- 审查会话没有推送凭据，不能改 worktree。
- 盲审不读实现报告和两轴结论，保持独立。

## 10. 配置

| 键 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `gitlabIssueReviewRules` | string | 空 | 项目审查规则，最大 4000 字符 |
| `gitlabIssueSensitivePaths` | string | 内置列表 | 每行一个 glob，命中即 complex |
| `gitlabIssueSimpleMaxFiles` | number | 3 | simple 文件上限 |
| `gitlabIssueSimpleMaxLines` | number | 60 | simple 增删行上限 |
| `gitlabIssueComplexMinFiles` | number | 10 | complex 文件下限 |
| `gitlabIssueComplexMinLines` | number | 300 | complex 增删行下限 |
| `gitlabIssueReviewParallel` | boolean | true | 两轴并行，关闭则串行 |
| `gitlabIssueReviewLegacy` | boolean | false | 使用旧单会话审查路径 |

内置敏感路径：

```text
**/auth/**
**/security/**
**/migrations/**
**/package.json
**/bun.lock
**/pnpm-lock.yaml
**/package-lock.json
**/.github/**
**/.gitlab-ci.yml
**/Dockerfile
```

`gitlabIssueSecondReview` 保留为盲审总开关。关闭时 complex 也不跑盲审。

`gitlabIssueReviewModel`、`gitlabIssueReviewVariant`、`gitlabIssueReviewAgent`、`gitlabIssueVerifyCommand`、`gitlabIssueAutoCloseNotAnIssue` 保留。

## 11. 兼容与灰度

- 台账新增字段全部可选，旧记录照常读取和渲染。
- 在途 `reviewing` run 没有 `reviewAxes` 时走旧路径。
- 升级时先开新路径的项目，观察一个版本；面板显示档位分布、升级率、两轴通过率、待人工确认数量。
- `gitlabIssueReviewLegacy` 作为排障回退，稳定后删除。
- 旧交付说明缺新段落时省略，不补造。

## 12. 测试

### 12.1 单元测试

- 分级阈值、hint 与事实取高、敏感路径、hint 降级规则。
- 自动升级路径和上限。
- 轴输出解析：verdict、findings、category、ruleId、acceptance、impact。
- 简单档双轴输出必须同时存在。
- `request-changes` 必须有 blocker；`approve` 不能带 blocker。
- 验收清单覆盖全部标准，`not-met` 必须有 finding。
- 规则解析、id 生成、截断、快照、冲突检测。
- 基线读取规则文件。
- 附件路径校验和清理。

### 12.2 集成测试

- 每档一条完整假 GitLab run。
- 两轴一通过一要求修改，回灌实现后两轴重跑。
- complex 两轴通过后盲审，盲审拒绝回灌。
- 一轴会话丢失，只重开该轴。
- 旧路径开关下行为不变。
- 规则冲突阻塞。
- issue 正文变化阻塞。

### 12.3 界面测试

- 设置页规则输入、计数、截断预览。
- 面板档位、轴结论、验收清单、附件、规则抽屉。
- 文案表覆盖全部 `blockedReason`。

### 12.4 canary

- 简单 bug 只跑一轮并建 MR。
- 标准 feature 双轴通过。
- 复杂改动触碰敏感路径，跑双轴加盲审，交付说明含验收对照和附件。
- 旧路径开关回退一次。

## 13. 实施顺序

1. 台账、配置、规则解析与快照，单元测试。
2. 分级判定与三档组合，单元测试和 dispatcher 集成测试。
3. 双轴会话、并行、恢复、门禁，dispatcher 集成测试。
4. 交付物清单、附件目录、说明和 MR 描述渲染。
5. 设置页、面板、i18n。
6. 完整审查、`bun run check:changed`、单元测试、集成测试、合并到主分支。

## 14. 非目标

- 不做自动合并。
- 不做 CI 失败修复。
- 不做 GitHub。
- 不做 per-user 规则。
- 不做附件上传路由。
- 不改变 MR 人工评审分工。
- 不做跨仓库规则同步。
