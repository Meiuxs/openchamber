# GitLab Issue 模板 v2 与自动化校验影响分析

日期：2026-12-20
范围：OpenChamber 内网 GitLab issue 模板、创建入口、认领校验、提示词契约、审核与交付展示。
基准：worktree 分支 `Meiuxs/gitlab-template-v2`，基于 `ae0a9cb07`，提交位于本地分支，未推送、未合并。

## 1. 修改摘要

本次修改把 issue 模板从“只读类型和目标分支”升级为结构化契约 v2，并在不破坏既有安全流程的前提下，把契约透传到创建校验、认领校验、验收清单、提示词和审核：

- 模板协议新增可选表头 `来源:`、`优先级:`、`影响模块:`，正文按 H2 小节读取 `验收标准`、`期望结果`、`不做的范围`、`影响模块`、`审查要求`/`审查规则`；验收标准优先，缺失时回退期望结果。
- 新增内部 Bug/Feature 模板和严格必填小节；外部模板保持轻量必填并补充频率、环境版本/运行端/分支@commit、证据脱敏、验收优先说明。
- 认领、服务端创建路由、UI 提交前、`create-issue.mjs` 四处共用相同的必填小节与占位判定；占位“待补充”被拒绝。
- 认领阶段缺失小节以 `invalid-template` 阻塞并评论缺失项；解析出的来源、优先级、影响模块、不做的范围写入台账，并以 `<issue-contract untrusted="true">` 不可信数据块传入判定、方案、实现、审核、复核、反馈提示词；范围外改动作为审核 blocker finding。
- 交付说明、MR 描述和 runs 接口最小必要地展示来源、优先级、影响模块、不做的范围。
- `AI.md` 从 issue 模板目录移到 `docs/gitlab-mr-templates/AI.md`，明确自动 MR 描述以 `mr-description.ts` 渲染为准。

### 文件清单

模板与文档：

- 修改 `docs/gitlab-issue-templates/Bug.md`、`docs/gitlab-issue-templates/Feature.md`
- 新增 `docs/gitlab-issue-templates/Internal-Bug.md`、`docs/gitlab-issue-templates/Internal-Feature.md`、`docs/gitlab-issue-templates/README.md`
- 移动 `docs/gitlab-issue-templates/AI.md` 到 `docs/gitlab-mr-templates/AI.md`
- 修改 `docs/gitlab-issue-spec/gitlab-issue-automation-spec.md`
- 新增 `docs/gitlab-issue-spec/gitlab-issue-template-v2-impact-analysis.md`
- 修改 `packages/web/server/lib/gitlab-issues/DOCUMENTATION.md`
- 修改 `.agents/skills/gitlab-issue-create/SKILL.md`、`.opencode/commands/gitlab-issue-auto.md`

服务端与脚本：

- 新增 `packages/web/server/lib/gitlab-issues/issue-sections.ts`
- 新增 `packages/web/server/lib/gitlab-issues/template-schema.ts`
- 修改 `packages/web/server/lib/gitlab-issues/review-policy.ts`、`review-rules.ts`
- 修改 `packages/web/server/lib/gitlab-issues/gitlab.ts`、`ledger.ts`、`claim.ts`
- 修改 `packages/web/server/lib/gitlab-issues/prompts.ts`、`stage-prompts.ts`、`review-prompts.ts`、`dispatcher.ts`
- 修改 `packages/web/server/lib/gitlab-issues/routes.ts`、`record.ts`、`mr-description.ts`
- 重写 `.agents/skills/gitlab-issue-create/scripts/create-issue.mjs`

UI 与 i18n：

- 修改 `packages/ui/src/lib/gitlab-issues/issueTemplates.ts`
- 修改 `packages/ui/src/components/gitlab-issues/GitlabIssueDialog.tsx`
- 修改 `packages/ui/src/lib/i18n/messages/gitlab-issue.i18n.ts`（17 个 locale 新增 `gitlabIssue.error.missingSections`）

测试：

- 修改 `packages/web/server/lib/gitlab-issues/gitlab.test.js`、`review-policy.test.js`、`prompts.test.js`、`dispatcher.test.js`、`integration.test.js`、`routes.test.js`、`record.test.js`、`mr-description.test.js`
- 新增 `packages/web/server/lib/gitlab-issues/create-issue-script.test.js`
- 修改 `packages/ui/src/lib/gitlab-issues/issueTemplates.test.ts`、`packages/ui/src/lib/i18n/messages/gitlab-issue.i18n.test.ts`

## 2. 业务影响

### 2.1 外部用户在网页/面板建单

- 影响类型：行为变化（新建 issue 校验更严格，默认填充模板）。
- 受影响角色与前置条件：使用 OpenChamber GitLab issue 对话框建单的用户；项目已绑定 GitLab 和 bot 账号。
- 行为变化：
  - 打开对话框时默认选中内置 Bug 模板并填入正文骨架（原来正文为空）。
  - 提交前按外部 Bug/Feature 必填小节校验；缺失或只有 HTML 注释、“待补充”等占位时，在表单内直接显示缺失小节，不发请求。
  - 服务端创建路由同样校验；缺失返回 400 `{ "error": "missing-sections", "missing": [...] }` 并显示同样文案。
  - 路由新增接受可选 `source`、`priority`、`impactModules` 并写入 issue 表头；非法值分别返回 `invalid-source`、`invalid-priority`、`invalid-impact-modules`。UI 对话框当前不提交这些字段，保持外部来源和未设置优先级。
- 风险与缓解：用户可能因未填写某个外部必填小节而无法提交；模板注释和本地化错误信息直接列出缺失项，UI 默认模板已包含全部小节，降低首次使用阻力。

### 2.2 内部用户使用 UI、GitLab 模板、命令、skill 与脚本

- 影响类型：新增能力 + 行为变化。
- 受影响角色与前置条件：内部团队、自动化任务、维护 GitLab issue 模板的仓库管理员。
- 行为变化：
  - 新增 `Internal-Bug.md`、`Internal-Feature.md`，带 `来源: internal`、`优先级:`、`影响模块:`，正文必填更严格；需要按 README 复制到目标仓库 `.gitlab/issue_templates/` 才会在 GitLab 新建页出现。
  - UI 仍只内置外部 Bug/Feature 两个模板，没有新增内部 UI 模板或来源/优先级输入框；内部建单通过 GitLab 内部模板、API 或脚本完成，避免 17 个 locale 增加模板名和设置存储 schema 变化。
  - `create-issue.mjs` 新增 `--source`、`--priority`、`--impact-modules`；默认 `external`，`internal`/`automation` 要求严格内部小节；默认生成骨架但发送前必须通过必填校验，禁止空正文和“待补充”等占位；`--body-file` 是填充正文的主路径。
  - `.opencode/commands/gitlab-issue-auto.md` 与 `SKILL.md` 更新为禁止写“待补充”，缺信息时停下报告，不再指导 agent 用占位值绕过校验。
- 风险与缓解：旧脚本调用方式仍兼容（只传 `--kind`、`--title`、`--body-file` 时默认 external）；严格来源需要提供完整内部小节，否则脚本以缺失列表非零退出，避免创建后才发现被认领阻塞。

### 2.3 认领与 `ai-blocked` 恢复

- 影响类型：行为变化 + 兼容性风险。
- 受影响角色与前置条件：给 issue 添加 `ai-ready` 的触发者、维护者、已有旧 issue 的项目。
- 行为变化：
  - 认领解析模板 v2 字段并校验必填小节；缺项或只有占位内容时添加 `ai-blocked`，评论列出缺失小节并提示按模板补齐后重新添加 `ai-ready`，台账写 `phase=blocked`、`blockedReason=invalid-template`，并记录已解析的 `source`、`priority`、`impactModules`、`outOfScope`。
  - 缺 `类型:`/`目标分支:` 的原有阻塞原因和评论保持；目标分支合法但不存在仍为 `branch-missing`；来源/优先级非法为 `invalid-template`。
  - 恢复机制不变：人工移除 `ai-blocked` 并保留/重新添加 `ai-ready` 后，台账删除旧 blocked 条目，下一轮重新认领并按补齐后的 issue 重新校验。
- 风险与缓解：使用旧自定义模板或正文不完整的旧 issue 在重新认领时可能首次被 `invalid-template` 阻塞；外部轻量必填与原 Bug/Feature 模板小节一致，常规旧 issue 不受影响。阻塞评论直接列出缺失项，维护者补齐即可恢复，不需要改代码或清数据。

### 2.4 Bug 直通路径

- 影响类型：行为增强，流程不变。
- 受影响角色与前置条件：外部/内部 Bug 的触发者、自动实现会话、审核者。
- 行为变化：
  - 认领后仍走只读判定（triage）；正文 `验收标准` 优先、`期望结果` 回退生成验收清单，AI triage 的 `acceptance` 只在正文无有效条目时采用，不混入也不覆盖正文。
  - `<issue-contract untrusted="true">` 随提示词传入 triage、实现、审核、复核，包含来源、优先级、影响模块、不做的范围和验收标准。
  - 审核 requirements 轴新增“范围外改动是 blocker finding”检查项；实现提示词要求留在契约范围内。
- 风险与缓解：正文验收与旧行为最大的差异是验收标准不再由 AI 追加/覆盖；当正文两节均缺失时仍回退 triage，避免没有验收依据。安全流程（触发者校验、分支前缀、推送凭据、证据/审核闸门、不可信包裹与闭合标签转义）未放宽。

### 2.5 Feature `/ai-approve` 路径

- 影响类型：行为增强，流程不变。
- 受影响角色与前置条件：Feature 提交者、`/ai-approve` 审批者、方案/实现会话。
- 行为变化：
  - triage 和 plan 提示词收到结构化契约，plan 明确不得规划 `不做的范围` 或声明模块外的工作；`/ai-approve` 后实现提示词同样要求遵守契约。
  - 方案评论、审批命令解析、触发者绑定在审批时重绑、`waiting-approval` 队列与并发策略保持原样。
- 风险与缓解：契约块只增加约束，不改变审批命令或状态机；内部 Feature 必填小节更严格，缺失会在认领阶段被拦截而不是进入方案评审。

### 2.6 审核双轴、验收清单与复核

- 影响类型：行为增强。
- 受影响角色与前置条件：requirements/quality 审核轴、独立复核、反馈修复轮。
- 行为变化：
  - 验收清单来自正文（`验收标准` 优先于 `期望结果`），只在正文为空时使用 triage acceptance；后续重建清单沿用既有合并保留状态逻辑。
  - 审核、复核、反馈提示词都带 `<issue-contract untrusted="true">`；requirements 检查清单明确范围外改动是 blocker；单轮审核提示词也新增相同规则。
  - 审查要求/审查规则小节在剥离 HTML 注释后提取，模板提示注释不会被误当作规则；`<issue-contract>` 已加入闭合标签转义集合，不能提前结束不可信块。
- 风险与缓解：若 issue 正文写了过窄的 `影响模块` 或 `不做的范围`，审核可能把原本必要的跨模块改动判为 blocker；提示词允许实现阶段在出现 blocker 级理由时提出偏离，审核结果仍由现有 reviewer/人工合并流程把关。

### 2.7 交付说明与 MR 描述

- 影响类型：展示增强，兼容旧记录。
- 受影响角色与前置条件：评审者、交付查看者、创建 MR 的流程。
- 行为变化：
  - `record.ts` 渲染交付说明时，表头在存在值时增加来源、优先级、影响模块，摘要增加不做的范围。
  - `mr-description.ts` 在 `Closes #<iid>` 后按需输出优先级、影响模块、不做的范围；缺失时不输出空行。
  - 手动 MR 模板 `AI.md` 移到 `docs/gitlab-mr-templates/AI.md` 并注明自动 MR 描述以 `mr-description.ts` 渲染为准；旧路径不再保留。
- 风险与缓解：旧台账没有这些字段时渲染结果与修改前一致；MR 描述新增行只出现在新解析出字段的 issue 上，GitLab 12.7 API 兼容逻辑未改动。

### 2.8 面板 runs 接口

- 影响类型：接口字段扩展，兼容旧记录。
- 受影响角色与前置条件：GitLab runs 面板及调用 `/api/gitlab-issues/runs` 的客户端。
- 行为变化：每个 run view 新增 `source`、`priority`、`impactModules`、`outOfScope`；旧记录分别返回 `null`、`null`、`[]`、`null`，不改变既有字段和错误语义。
- 风险与缓解：字段为附加字段，现有面板忽略未知字段不会出错；后续面板可按需展示，本次不改面板前端布局。

### 2.9 旧 issue 与进行中 run 兼容

- 影响类型：兼容性说明。
- 受影响角色与前置条件：升级前已存在/已认领/已阻塞的 run。
- 行为变化：
  - 已进入执行阶段的 run 不在每轮重新校验模板，继续按原状态机执行；旧台账条目缺少 `source`/`priority`/`impactModules`/`outOfScope` 时按可选字段读取。
  - 旧 issue 再次认领时才应用 v2 必填小节校验；可选表头缺失按 `external`、优先级未设置、影响模块空处理。
  - `buildIssueContract` 优先使用 run 上的字段，缺失时尝试从 issue 正文解析，使旧 run 也能向提示词提供正文验收和范围。
- 风险与缓解：旧的、只有 `类型:`/`目标分支:` 或正文不完整的 issue 在人工重置后重新认领可能被 `invalid-template` 阻塞；需在 issue 中补齐对应外部必填小节。已运行中的任务不受影响。

### 2.10 未选模板或缺项的行为变化汇总

- 影响类型：行为变化。
- 受影响角色与前置条件：不选模板直接写正文、使用旧自定义模板或占位的提交者。
- 行为变化：
  - UI 不再默认空正文，而是默认选中内置 Bug 模板；用户改为不选模板手写或删除必填小节时，提交前被拦截。
  - 服务端创建路由不再接受缺少必填小节的正文；原来可创建但可能在认领时无人察觉失败，现在创建阶段即返回 400 和缺失列表。
  - 认领阶段对缺失小节或占位内容明确 `invalid-template` 阻塞并评论，不再继续派发会话。
  - 脚本对空正文、骨架和“待补充”均拒绝发送。
- 风险与缓解：对“先建空 issue 再慢慢补”的流程是行为收紧；外部模板的必填集与旧 Bug/Feature 模板章节一致，且错误信息直接给出缺失小节和模板位置，便于快速补齐。

### 2.11 后续新增的结构化影响分析与测试指引

- 影响类型：展示增强 + 审核输出契约收紧（仅对 `approve`）。
- 受影响角色与前置条件：审核者、测试人员、依赖交付说明/MR 描述/审核评论执行验证的人员；旧台账记录保持兼容。
- 字段定义：`ReviewImpact` 在原有 `modules`、`business`、`compatibility`、`rollback`、`testScope` 之外新增可选字段：
  - `affectedFeatures`：受影响业务功能/场景数组，每项必填 `feature`、`impact`、`change`、`verify`。
  - `regressionScope`：本次改动之外需要回归的范围。
  - `testScenarios`：测试场景数组，每项必填 `scenario`、`steps`、`expected`，可选 `data`（不适用可省略或写“无”）。
- 校验：单轴 `review` 与双轴 `quality` 轴的 `approve` 要求三个新字段都存在且有效；缺失、空数组、非数组、嵌套必填为空或空白均以 `AgentOutputError` 拒绝，不静默填充默认值。`request-changes` 与独立复核不要求 `impact`。新字段在类型上保持可选，旧 ledger 记录和旧审核历史缺少这些字段时解析与渲染不报错。
- 渲染：
  - `impact-analysis.ts` 的 `renderImpactAnalysis` 在原有 `### 修改点`、`### 影响范围`、`### 业务影响` 之后追加 `### 受影响功能`（表格：功能/场景、影响、用户可见变化、验证要点）、`### 回归范围`、`### 测试场景`（编号列出场景、步骤、预期与可选测试数据）；MR 描述与交付说明共用该渲染，旧记录跳过空章节。
  - `prompts.ts` 的 `formatReviewComment` 与 `review-prompts.ts` 的 `formatAxisReviewComment` 在 `### 影响分析` 中追加受影响功能名、回归范围摘要与测试场景名，过长时截断并注明完整内容见 MR 描述。
  - `record.ts` 的 `renderImpactHistory` 在“每轮影响”行末追加受影响功能、回归范围、测试场景摘要，保持原有行前缀格式。
  - `prompts.ts` 与 `review-prompts.ts` 的 JSON 示例及测试人员指引同步更新。

## 3. 代码影响

### 3.1 新增纯函数模块与数据契约

- `packages/web/server/lib/gitlab-issues/issue-sections.ts`
  - `stripHtmlComments`（:10）、`extractIssueSections`（:19）、`sectionText`（:52）、`isPlaceholderContent`（:67）、`parseAcceptanceSections`（:89）。
  - 数据契约：返回 `{ headings, sections }`；HTML 注释不参与小节内容；占位判定覆盖空内容、`待补充`/`待填写`/`待完善`/`待定`/`todo`/`tbd` 等及列表/引用包裹形式；验收顺序固定为 `验收标准` → `期望结果`，不合并。
  - 调用方：`template-schema.ts`、`review-policy.ts`、`review-rules.ts`；无外部副作用。
- `packages/web/server/lib/gitlab-issues/template-schema.ts`
  - 类型守卫与规范化：`isIssueKind`（:29）、`isIssueSource`（:33）、`isIssuePriority`（:37）、`normalizeIssueSource`（:41）、`normalizeIssuePriority`（:48）、`splitImpactModules`（:56）。
  - 必填集合与校验：`requiredSectionsFor`（:82）、`missingRequiredSections`（:86）；外部/内部必填集合按 `kind` 和 `source` 选择，`automation` 复用内部严格集合；HTML 注释不计为填写内容。
  - 解析与契约：`parseIssueTemplate`（:117）返回 `ParsedIssueTemplate`（`kind`、`targetBranch`、`source`、`priority`、`impactModules`、`sections`、`acceptanceCriteria`、`outOfScope`、`reviewRules`、`missingSections`）；`buildIssueContract`（:172）优先使用 run 字段、缺失时回退解析 issue 正文，返回 `IssueContract`（`source`、`priority`、`impactModules`、`outOfScope`、`acceptanceCriteria`）。
  - `TemplateError` 从 `gitlab.ts` 迁入，`gitlab.ts` 继续 re-export 以兼容既有导入和测试。
  - 调用方与依赖方：`gitlab.ts`（re-export、`buildIssueDescription`）、`claim.ts`、`routes.ts`、`dispatcher.ts`、测试；`ledger.ts` 的 `RunEntry` 类型来自该模块的 `IssueSource`/`IssuePriority`。

### 3.2 服务端模块改动

- `review-policy.ts:219`：`parseAcceptanceCriteria` 改为委托 `parseAcceptanceSections`；调用方 `dispatcher.ts` 的 triage 验收生成与 `review-policy.test.js`。
- `review-rules.ts:28`：`extractIssueRulesSection` 先剥离 HTML 注释再提取 `审查要求`/`审查规则`；调用方 `template-schema.ts` 的 `parseIssueTemplate` 与既有规则装配测试。
- `gitlab.ts:54`：`buildIssueDescription` 新增可选 `source`、`priority`、`impactModules` 参数，只在非默认值存在时写表头；调用方 `routes.ts` 创建路由和测试；原 `parseIssueTemplate` 行为通过 re-export 调用新实现，旧格式 `类型:`/`目标分支:` 与裸值目标分支兼容。
- `ledger.ts`：`RunEntry` 新增可选字段 `source`、`priority`、`impactModules`、`outOfScope`；旧 JSON 台账无需迁移，读取时保持缺省，`ledger.ts` 序列化逻辑不删除未知字段的现有行为不变。
- `claim.ts:124`：构造 `templateFields`；`:130` 在分支检查前新增 `missingSections` 分支，添加 `ai-blocked`、评论列出缺失小节、写入 `blocked` 与 `invalid-template`、保留已解析字段；分支缺失、标签事件不可用、凭据缺失和成功认领的 `ledger.put` 均带 `templateFields`。调用方 `dispatcher.ts` 认领循环；下游 `record.ts`、`mr-description.ts`、`routes.ts` 消费这些字段。
- `prompts.ts`：
  - `IssueInput` 新增 `contract`；`defuseClosers`（:102）扩展转义 `issue-contract` 闭合标签。
  - `issueContractBlock`（:117）生成 `<issue-contract untrusted="true">` 数据块，仅输出非空字段并追加不可信数据与硬边界说明；`:201`、`:229` 在单轮审核提示词中注入契约块和范围外 blocker 规则。
  - 调用方：`stage-prompts.ts`、`review-prompts.ts`、`dispatcher.ts`、`prompts.test.js`。
- `stage-prompts.ts`：`buildTriagePrompt`（:20）、`buildPlanPrompt`（:87）、`buildImplementPrompt`（:121）、`buildFeedbackPrompt`（:210）在 issue 数据块后注入契约块，并在 plan/implement/feedback 指令中要求尊重 `Out of scope` 和 `Impact modules`。调用方 `dispatcher.ts` 的各会话阶段提示词构造。
- `review-prompts.ts`：`requirementsChecklist`（:70）新增范围外 blocker 检查；`buildRequirementsReviewPrompt`（:94）、`buildQualityReviewPrompt`（:140）注入契约块。调用方 `dispatcher.ts` 双轴审核与复核流程。
- `dispatcher.ts`：
  - `issueInputFor`（:214）统一构造带 `contract` 的 `IssueInput`，triage/plan/review/recheck/双轴审核/实现/反馈提示词均通过它传入契约（:793–:858）。
  - triage 验收（:983、:990）先读 issue 正文验收，只有正文无有效条目时才使用 `triage.acceptance`。
  - 所有新增逻辑只读取已有 ledger/issue 数据，不改变推送、分支、凭据、标签和状态机安全校验；文件行数保持不高于基线 1888 行（当前 1886 行）。
- `routes.ts`：
  - POST `/api/gitlab-issues` 新增 `source`/`priority`/`impactModules` 解析与 400 错误（:169–:182）；创建前调用 `missingRequiredSections`（:200–:202）返回 400 `missing-sections` 与 `missing` 列表；调用 `buildIssueDescription` 写入可选表头（:236）。
  - `toRunView`（:357）补充 `source`、`priority`、`impactModules`、`outOfScope`（:384–:387），旧记录返回默认值。
  - 调用方：UI 对话框、面板 runs 客户端、路由测试；依赖 `template-schema.ts`、`gitlab.ts`。
- `record.ts:171–:173`、`:190`：交付说明表头与摘要展示新字段；调用方 `record-writer.ts` 与交付说明测试。
- `mr-description.ts:29–:38`：MR 描述范围行展示优先级、影响模块、不做的范围；调用方 MR 创建/更新流程与 `mr-description.test.js`。

### 3.3 UI 与脚本

- `packages/ui/src/lib/gitlab-issues/issueTemplates.ts`：
  - `BUG_BODY`/`FEATURE_BODY` 与 `docs/gitlab-issue-templates/{Bug,Feature}.md` 正文同步（不含服务端表头）。
  - `REQUIRED_SECTIONS`（:178）、`missingIssueSections`（:233）按外部必填小节和占位判定返回缺失列表；调用方 `GitlabIssueDialog.tsx` 与测试。
  - 不新增内部 UI 模板，`BUILTIN_ISSUE_TEMPLATES` 仍为 `builtin-bug`、`builtin-feature` 两个条目。
- `packages/ui/src/components/gitlab-issues/GitlabIssueDialog.tsx`：
  - 默认选中内置模板（:117 附近的初始化 effect，依赖 `projectId` 和 `templates`）。
  - `submit`（:191）提交前调用 `missingIssueSections`；服务端返回 `missing-sections` 且带 `missing` 时（:215、:218）使用本地化缺失提示；`selectTemplate`（:168）保持模板切换行为。
- `packages/ui/src/lib/i18n/messages/gitlab-issue.i18n.ts`：17 个 locale 增加 `gitlabIssue.error.missingSections`（含 `{sections}` 占位）。
- `.agents/skills/gitlab-issue-create/scripts/create-issue.mjs`：
  - `sectionsFor`（:63）返回外部/内部章节骨架；`parseArgs`（:72）支持 `--source`、`--priority`、`--impact-modules`；`normalizeSource`（:134）、`normalizePriority`（:140）校验取值。
  - `missingSections`（:181）与 `buildBody`（:206）提供可测试的纯函数；无 `--body-file` 时生成骨架，但发送前必填校验拒绝空正文和占位。
  - 调用方：SKILL/命令文档与 agent 会话；脚本保留主入口 guard，可被测试直接 import。

## 4. 兼容与迁移

- 模板表头兼容：原 `类型:`、`目标分支:` 必填格式完全兼容；目标分支反引号包裹与裸值都接受；旧 issue 不写可选表头时按 `external`、优先级未设置、影响模块空处理。
- 模板章节兼容：外部 Bug 必填 5 节、外部 Feature 必填 4 节，与原模板章节一致；旧模板若本来就包含这些章节不会新增阻塞。内部严格集合只作用于 `source=internal|automation`。
- 台账兼容：新字段均为可选，旧 `gitlab-issue-runs.json` 直接读取，无需数据迁移；旧 run 的提示词契约会尝试从 issue 正文补充。
- 模板部署迁移：目标仓库按 `docs/gitlab-issue-templates/README.md` 复制四份 issue 模板到 `.gitlab/issue_templates/`；手动 MR 模板从 `docs/gitlab-issue-templates/AI.md` 改为 `docs/gitlab-mr-templates/AI.md` 复制到 `.gitlab/merge_request_templates/AI.md`。自动 MR 描述仍由 `mr-description.ts` 渲染，不需要改目标仓库模板。
- UI 自定义模板：已保存的内置模板覆盖仍会优先生效（用户自定义正文继续保留）；未修改的内置模板自动更新为 v2 正文。使用旧自定义模板且缺少外部必填小节的提交会在 UI 和服务端被拦截，需要补齐对应章节。
- 回滚影响：代码回滚后新增可选表头字段会被旧解析器忽略（旧解析器只读类型和目标分支）；新增台账字段对旧代码是未知属性；但已创建的 `invalid-template` 阻塞需按旧流程人工重置。无需数据库或配置文件迁移。

## 5. 验证结果

已执行：

- `bunx vitest run packages/web/server/lib/gitlab-issues`：16 个测试文件、301 个测试全部通过。新增用例覆盖模板 v2 解析与兼容、可选表头、内部必填小节、占位拒绝、验收标准优先与回退、正文验收优先于 triage、contract 数据块与闭合标签转义、范围外审核规则、认领 `invalid-template` 阻塞与台账字段、创建路由 400 `missing-sections` 与非法参数、run view 新字段、交付说明/MR 描述新字段、脚本参数与模板同步。
- `bun test packages/ui/src/lib/gitlab-issues/issueTemplates.test.ts packages/ui/src/lib/i18n/messages/gitlab-issue.i18n.test.ts`：10 个测试通过、900 个断言通过。覆盖 UI 内置正文与 docs 同步、外部必填/占位校验、17 个 locale 的 key 集合与 `{sections}` 占位。
- `bun run type-check`：通过（7,422 个文件、9 个项目无类型错误）。
- `bun run type-check:ui`：通过（6,500 个文件、2 个项目无类型错误）。
- `bun run lint`：通过（UI、web、electron 均退出码 0，仅有既有 `react-hooks/exhaustive-deps` warning，本次改动未新增 error）。
- `bun run docs:validate`：通过（911 pages、66 sidebar links、5052 page links）。
- `node scripts/fork-deltas.mjs --check --base HEAD`：通过，无未记录的上游文件足迹增长。
- `bun run check:changed -- --base HEAD`：lint（含新增文件的 anti-slop ratchet）、文件大小检查通过；仅剩既有的无关失败 `dead code`（未修改的 `packages/ui/src/lib/i18n/messages/fork.i18n.ts` 中 `ForkMessageLocale`、`ForkMessageKey`、`ForkMessages` 三个未使用导出类型），不属于本次改动。

遗留与说明：

- 未执行内网 GitLab 12.7 实例的 canary（本环境不联网，未修改或连接外部实例）；模板复制、真实认领和 MR 创建仍需在内网环境按 spec 第 10 节验证。
- 本地为运行测试执行了 worktree 内的离线依赖安装，仅生成/使用被忽略的 `node_modules`；未修改锁文件，未推送远端，未改动主工作区。
- 手动 MR 模板旧路径 `docs/gitlab-issue-templates/AI.md` 已删除；历史计划文档 `docs/superpowers/plans/2026-11-12-gitlab-issue-automation.md` 仍记录当时的旧路径，属于历史计划不随本次修改。
