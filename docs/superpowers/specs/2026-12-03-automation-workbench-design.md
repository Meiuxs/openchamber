# 自动化值守工作台设计

**日期：** 2026-12-03
**状态：** 已按一轮设计评审修订，未开始实现。
**范围：** `packages/ui` 的 Web / Electron 桌面共享界面。移动端、VS Code、服务端台账、状态机、标签语义均不改。

## 1. 目标

把现在的“运行流水线”翻译成值守队列：操作员打开界面就知道**哪里需要我、下一步做什么**，并在同一个界面里处理完，不必在运行页、会话归档页和看板之间来回跳。

可验证的成功标准：

- 打开侧栏“自动化运行”，列表顶部是第一个非空分组，10 秒内能判断当前需要处理的事项。
- 任意一条需要处理的行，不点开就能看到“下一步”和主操作。
- 处理完一条不需要退回列表：列表常驻，详情在右栏。
- 界面主文案不出现 `worktree`、`运行台账`、raw phase、`触发者`、`实例`、`标签事件`。用户需要亲自操作的 GitLab 标签（`ai-ready`）允许出现。
- 同一个功能只有一个处理入口：侧栏工作台。看板只做只读摘要与跳转。

## 2. 非目标

- 不改服务端台账字段、读取/写入接口、dispatcher 状态机、GitLab 标签语义。
- 不做自动合并，不改“人审在 MR”的分工。
- 不做移动端页面；不做 VS Code 页面（VS Code 布局没有 full-page surface）。
- 不做侧栏待处理角标、实时通知、批量操作。
- 不做键盘导航（`↑/↓`、`Enter`、`/`），记入后续。
- 不做事件时间线渲染；过程信息由紧凑轨道、会话和 GitLab 评论覆盖。
- 不做看板内的写操作。
- 不改变轮询节奏：页面可见时每 10 秒一次。

## 3. 现状与问题

从值守操作员视角，当前实现有六个问题：

1. **入口倒挂。** 侧栏常驻的是二级归档“自动化会话”（`useSidebarPages.ts:77-83`），真正的“自动化运行”主页面只能从项目菜单（`SessionProjectScroller.tsx:442`）、命令面板（`CommandPalette.tsx:250`）或归档里的“查看运行”进入。
2. **同一批 run，三个界面三种粒度。** 看板卡片（`SourceBoardGitlabRun.tsx`）、运行页（`GitlabRunsPanel.tsx` → `RunDetail.tsx`）、会话归档（`AutomationSessionsView.tsx`）各说各话；看板里还有一个完整的内嵌 runs tab（`SourceBoardView.tsx:1070-1078`）。
3. **详情是报告堆叠。** `RunDetail.tsx:221-379` 是 5 张摘要卡 + 6 个锚点 + 6 个纵向区块；空区块显示“无”；“现在怎么样、要我做什么”分散在徽章、指引和摘要卡里。
4. **状态语言是内部流水线。** `runModel.ts` 有 12 个 phase、4 个过滤桶、反馈轮次；用户要自己翻译成“等我 / 在跑 / 卡住 / 结束”。
5. **操作与术语泄漏实现。** 确认框直接展示 `+ ai-ready − ai-blocked`（`GitlabRunsPanel.tsx:238-249`）；删除确认写 `worktree`；`重置 / 取消运行 / 接管` 的差别不直观。
6. **已有更好的设计但实现走散。** `docs/gitlab-issue-spec/work-panel-mockup-v2.html` 原本就是“等待你 / 已阻塞 / 进行中 / 历史”的值守分组，每行给“下一步：…”，并用紧凑轨道标出阻塞发生在哪一步。

## 4. 信息架构

### 4.1 入口

- 侧栏条目由“自动化会话”改为“自动化运行”，图标沿用 robot，id 改为 `automation-runs`。
- 读取持久化的 `pageOrder` / `hiddenPages` 时，把旧 id `automation-sessions` 映射为 `automation-runs`，避免用户设置丢失。
- 移除独立归档页与 `isAutomationSessionsPageOpen` / `automationSessionsPageOpenCount` 状态。
- 保留项目菜单 `onOpenGitlabRuns` 与命令面板 `open-gitlab-runs`；命令面板保持“当前项目”范围（与同组的“新建 issue”一致），侧栏入口负责全局默认。
- 看板不再提供内嵌 runs tab；`GitlabRunsPanel` 的 `embedded` 模式一并移除。
- 统一入口动作：

| 入口 | 范围 | 行为 |
|---|---|---|
| 侧栏“自动化运行” | 本会话上次范围，默认 `__all__` | 打开工作台 |
| 项目菜单 | 该项目 | 打开工作台 |
| 命令面板 | 当前项目 | 打开工作台 |
| 看板“查看完整运行” | run 所属项目 | 打开工作台并选中该 run |

- 侧栏 toggle 需要自定义：关闭时清空记忆；打开时用上次范围。

### 4.2 页面形态

- 全屏 surface，沿用 `gitlabRunsPageProjectId` 作为打开标记与范围（项目 id 或 `'__all__'`）。
- 宽屏左右分栏：列表约 40%，详情约 60%；**列表最小宽度 440px**。
- 容器宽度小于约 1100px（40% 会低于列表最小宽度）时退化为“列表 → 详情”两级：列表占满，选中后整页显示详情，详情头部有返回。
- 分栏比例固定，不做拖拽调整。
- 页面记忆放在一个 `automationWorkbenchMemory` 对象里（仅本会话）：`{ tab, selectedKey, scrollTop, lastScope }`。
- 关闭语义：
  - `closeAutomationWorkbench({ clearMemory: false })`：因打开会话、或 MainLayout 的 session 变化离开时调用，保留记忆。
  - `closeAutomationWorkbench({ clearMemory: true })`：用户点 X、再点侧栏条目、关闭页面时调用，清空记忆。
  - 打开会话即使当前会话未变化，也必须显式调用 `clearMemory: false` 的关闭。

### 4.3 页面结构

页头一行：标题“自动化运行” + 范围切换（全部项目 / 本项目）+ `每 10 秒自动刷新 · 最后更新 x 秒前` + 手动刷新 + 关闭。

页头下方两个模式：

- **工作台**（默认）：三个纵向分组，组标题带数量。
- **历史**：已结束的 run 列表。

列表头（两个模式共用）：搜索框（标题 / `#iid` / 项目名）+ 全局范围下的项目筛选下拉。搜索命中跨三个分组；无命中显示“没有匹配的运行”。

工作台三个分组：

| 分组 | 判定 | 排序 |
|---|---|---|
| 等待你 | `phase === 'waiting-approval'` | `since` 从早到晚（等得最久在前） |
| 已阻塞 | `phase === 'blocked'`，且不属于下面的“自动重试中” | `updatedAt` 从新到旧 |
| 进行中 | 其余未结束（`claimed`、`triaging`、`planning`、`preparing`、`implementing`、`reviewing`、`rechecking`、`verifying`、`mr-open`、`addressing`） | 当前环节 `since` 从早到晚 |

- `record-write-failed` 是调度器每个 tick 自动重试的瞬态：渲染在“已阻塞”组末尾，用中性色和“自动重试中”标签，**不计入组标题数量**，不给按钮。
- 空分组不渲染标题，不显示“暂无”。
- 三个分组都为空且没有历史时，显示引导：给 GitLab issue 加 `ai-ready` 标签 / 连接 GitLab / 绑定账号。
- 三个分组都为空但已有历史时，只显示一行“当前没有进行中的运行”，不显示引导按钮。
- 全局范围下，项目名作为 chip 显示在行内，tooltip 带实例 host；不做“按项目分组”开关。
- 全局范围页头常驻一条低强调提示：“看不到某个项目？检查它的 GitLab 连接”，链接到设置。全局视图不逐个探测项目 bot 状态。

## 5. 列表行

工作台行最多三行：

1. 状态点 + `#iid` + 类型 chip（缺陷 / 需求）+ 标题 +（全局范围）项目 chip。
2. 状态文案 + 具体环节 + 年龄 +（有则）分支（截断 + title）+（有则）MR 链接。
3. 仅“等待你 / 已阻塞”显示：`下一步：<现有 guide 文案，单行截断>` + 主操作 + `更多`；进行中显示当前会话小圆点和“打开会话”，没有当前会话时不渲染这一行。

阻塞行在第 2 行额外显示“卡在：<blockedFrom 环节>”。只有阻塞行需要这个过程提示，不恢复完整轨道。

年龄文案：

- 等待你：`已等待 12 分钟`。
- 已阻塞：`已阻塞 12 分钟`。
- 进行中：`本环节 12 分钟`。
- 历史：`完成于 …`。

列表行不放完整轨道、不放会话轨迹；轨道和会话属于详情。

点行：宽屏选中并在右栏显示；窄屏进入详情页。

链接“有则显示，无则不留空位”：`issueUrl` / `mrUrl` 为空时不渲染空按钮。

历史行字段：标题、`#iid`、项目、结论、完成时间、MR 链接、交付说明（若有）。

**历史结论只显示台账能证实的值**：

| 判定 | 结论 |
|---|---|
| `outcome === 'not-an-issue'` 或 `triageVerdict === 'not-an-issue'` | 非问题 |
| 有 `mrUrl` 且 `issueState.state === 'closed'` | Issue 已关闭（MR 合并状态未知） |
| 有 `mrUrl` | 已创建 MR（合并状态未知） |
| 无 MR | 未创建 MR |

台账没有 merged 字段，因此不显示“已合并 / 未合并”。

**派生结束态：** 当 `phase === 'blocked'`、`blockedReason === 'not-an-issue'`、且 `issueState.state === 'closed'` 时，UI 把它显示为“已结束 · 非问题”并放进历史。原因是服务端在人工关闭 issue 后不会把 blocked run 迁到 done（`dispatcher.ts:1308-1311`）。台账不变；若 issue 被重新打开，下一次轮询会回到“已阻塞”。

## 6. 状态与文案

### 6.1 四态与环节名

四态：等待你 / 已阻塞 / 进行中 / 已结束。

环节名继续以 `gitlabRuns.phase.*` 为唯一来源，不在 `runCopy.ts` 里复制一套：

| phase | 文案 |
|---|---|
| claimed | 已接收 |
| triaging | 判断需求 |
| planning | 制定方案 |
| waiting-approval | 等你批准 |
| preparing | 准备环境 |
| implementing | 正在实现 |
| reviewing | 正在审核 |
| rechecking | 正在复核 |
| verifying | 正在验证 |
| mr-open | 已提交合并请求 |
| addressing | 正在处理反馈 |
| done | 已结束 |
| blocked | 已阻塞 |

`addressing` 属于“进行中”，详情轨道仍画在 `mr-open` 处（沿用 `railStopOf`）。

### 6.2 阻塞原因映射

行内用现有 `gitlabRuns.guide.*` 文案的单行截断；详情显示全文。下表给出短句意图与动作映射，**不新增“短原因 / 下一步”键**，避免同一句话维护两份。需要先重写泄漏内部术语的 guide 文案（见 6.3）。“修复位置”决定主操作：应用内可直接解决的才把“重新开始”当主操作，需要先去 GitLab / 找管理员的，把外部动作当主操作、重新开始当次操作。

| blockedReason | 行内原因 | 下一步 | 修复位置 | 主操作 | 次操作 |
|---|---|---|---|---|---|
| missing-credential | 发起运行的人没有绑定账号 | 绑定账号后重新开始，或直接接管 | 应用内 | 接管 | 重新开始 |
| rejected | 方案被驳回 | 修改 issue 或方案后重新开始 | GitLab | 打开 Issue | 重新开始 |
| review-rejected | 审核三轮未通过 | 按审核意见修改后重新开始 | 应用内 | 重新开始 | 查看评论 |
| branch-missing | 目标分支不存在 | 修正 issue 模板后重新开始 | 应用内 | 重新开始 | 打开 Issue |
| invalid-template | 模板缺少类型 | 修正模板后重新开始 | GitLab | 打开 Issue | 重新开始 |
| timeout | 阶段超时 | 重新开始 | 应用内 | 重新开始 | — |
| cancelled | 标签被改动或 issue 被关闭 | 重新开始 | 应用内 | 重新开始 | 打开 Issue |
| verification-failed | 结果未通过服务端校验 | 检查评论后重新开始 | 应用内 | 重新开始 | 查看评论 |
| repeated-error | 同一错误出现两次 | 检查评论后重新开始 | 应用内 | 重新开始 | 查看评论 |
| mr-closed | 合并请求被关闭未合并 | 重新开始以新建合并请求 | 应用内 | 重新开始 | 打开 Issue |
| label-events-unavailable | 无法确认是谁加的标签 | 联系管理员开启后重新开始 | 管理员 | 查看评论 | 重新开始 |
| session-failed | 会话没有输出就结束 | 重新开始 | 应用内 | 重新开始 | — |
| notes-limit | 评论过多无法解析 | 人工处理分支后重新开始 | 应用内 | 重新开始 | 打开 Issue |
| worktree-missing | 临时工作区丢失 | 重新开始 | 应用内 | 重新开始 | — |
| feedback-limit | 反馈修复已达五轮 | 人工处理后重新开始 | 应用内 | 重新开始 | 查看评论 |
| insufficient-info | 报告信息不足 | 补充复现步骤、版本或期望结果后重新开始 | GitLab | 打开 Issue | 重新开始 |
| not-an-issue | 判定为非问题 | 打开 Issue 并关闭 | GitLab | 打开 Issue | — |
| record-write-failed | 交付说明写入失败 | 自动重试中，无需操作 | 自动 | 无 | 无 |
| 未知 | 运行受阻 | 原因未知，请打开评论查看 | 未知 | 查看评论 | — |

- `issueUrl` 为空时，“打开 Issue”不渲染；行内只保留 `#iid` 文本和“查看评论”若有。
- 未知 reason 不回落成“同一错误出现两次”，避免编造原因。

### 6.3 术语边界

两层语言：

- 主界面只使用操作员语言。禁止出现 `worktree`、`运行台账`、raw phase、`触发者`、`实例`、`标签事件`。用户要亲自操作的 GitLab 标签（`ai-ready`）可以出现。
- 确认框写明后果，并提供“查看将发布的内容”展开真实的评论命令或标签增删。原因是这些内容会实际写到 GitLab，不能隐藏。

需要重写的既有文案：

- `gitlabRuns.page.error.detail`：改为“运行记录读取失败”。
- `gitlabRuns.archive.delete.message`：改为“临时工作区”，不出现 worktree。
- `gitlabRuns.guide.missing-credential`：改为“发起运行的人没有绑定账号”。
- `gitlabRuns.guide.label-events-unavailable`：改为“这台 GitLab 无法确认是谁加的标签”。

### 6.4 i18n

- 分组标题复用 `gitlabRuns.caption.*`；空态复用 `gitlabRuns.event.none`；环节继续用 `gitlabRuns.phase.*`；动作继续用 `gitlabRuns.action.*`。
- 新增键只包含 workbench 壳、四态、错误映射、历史结论、账号选择与看板链接。工作台与运行相关键放 `gitlab-runs.i18n.ts`，前缀 `gitlabRuns.workbench.*`；只有看板专属的“查看完整运行”等键放 `source-board.i18n.ts`。阻塞行与详情的“下一步”复用 `gitlabRuns.guide.*`。
- **15 个 locale 必须全部提供真实译文**：`gitlab-runs.i18n.test.ts:22-26` 要求非英文值不得等于英文，`messages.test.ts:146-152` 要求键集合完全一致。不能用英文占位。
- 移除 `AutomationSessionsView` 后，只清理它独占的键；`archive.delete.*` 等被详情复用的键保留并改文案。
- 新增一个文案测试，扫描主界面字典里禁止出现的内部术语。

## 7. 详情

详情替换现有 `RunDetail`，结构为“固定头 + 现在 + 两个折叠区”。

### 7.1 固定头

- 标题、`#iid`、项目名。
- 状态 pill + 年龄。
- 事实行：类型（缺陷 / 需求）、Issue 链接、MR 链接、分支、交付说明（有则显示）。
- 阻塞时长解释放在“现在”块，不与事实行抢宽度。

### 7.2 现在

- 一句话状态，例如“审核中，已进行 12 分钟”。
- 紧凑 `RunRail`，显示运行走到哪一步；阻塞时标在 `blockedFrom` 处。
- “需要你做什么”：
  - 等待你：“批准方案后开始实现，驳回则停止。”
  - 已阻塞：6.2 的下一步短句 + 长解释。
  - 进行中：“无需操作，自动化正在跑。”
  - 已结束：“运行已结束，查看交付报告。”
- 主 / 次操作按钮（规则见第 8 节）。
- 没有可用账号时，不显示写操作，主操作位置给“绑定账号”，深链到设置 → Git 身份。
- 多账号时，写操作仍显示；账号在确认框里选择（见第 8 节）。

### 7.3 交付报告（折叠区）

- 五段摘要：
  1. **需求判定**：`triage`（结论 / 依据 / 缺少信息）+ `plan.dataFlow`。`triage` 为空但 `triageVerdict` 存在时，显示结论 + “判定依据在 issue 评论”。
  2. **实现**：`plan.files`、`plan.risks`、`plan.outOfScope`、`evidence.rootCause`、`evidence.changes`、变更文件列表（沿用 `useRunFiles`，含增删行数）。
  3. **审核**：`reviewVerdict` + `reviewFindings`。
  4. **影响**：`reviewImpact` 的模块 / 业务 / 兼容性 / 回滚 / 测试范围。
  5. **验证**：`plan.verification` + `evidence.verification` 的命令与结果。
- 没有内容的段落直接不渲染，不显示“无”。
- 五段全空时不渲染折叠区，改显示一行：“这次运行没有留下交付报告”，并按情况给“打开 Issue / 查看评论 / 打开会话”。
- 外层可折叠：进行中 / 等待你 / 已阻塞默认收起；已结束默认展开（无报告时显示上面的说明）。
- 去掉现有六段锚点导航。

### 7.4 会话（折叠区）

- 列出本次 run 的所有会话（`sessionTrailOf`）：环节、开始时间、状态点、打开。
- 打开会话会切到聊天；工作台记忆保留，返回时恢复。
- 删除会话 / 清理临时工作区保留在这里：确认后调用现有 `removeAutomationSession`，临时工作区仅在本次 run 没有其它会话需要且没有其它 run 指向时删除。
- 已删除的会话显示“已删除”且不可点。`removedSessionIds` 放在本会话的工作台记忆里；刷新整页后无法知道已删除，会重新显示为可点——这是已知限制，台账不带删除标记。
- 删除确认和失败提示使用 workbench 新键，不出现 `worktree`。

### 7.5 选中项消失

- 选中以 `key` 为准，在所有 run 中查找，不限于当前 tab。
- 只有在**成功加载**（`runs !== null`、`!loading`、`!error`）且范围未变时才判定消失。
- 状态迁移：

| 情况 | 列表 | 详情 | 提示 |
|---|---|---|---|
| run 仍在，只是换组 / 换 tab | 正常移动 | 保留并更新状态；详情显示“已移至历史 / 不在当前列表”的 chip，可一键切 tab | 无 |
| run 从台账消失 | 正常 | 清空 | “这条运行已离开当前列表” |
| 用户切换范围导致不在范围内 | 正常 | 清空 | 无 |
| 首次加载（`runs === null`） | 正常 | 空详情占位 | 无 |
| 读取失败（保留旧列表） | 保留 | 保留 | 错误条 |
| 窄屏下选中项消失 | 回到列表 | — | 轻提示 |

- 列表滚动位置保留。
- 未选中时右栏显示空详情占位：说明从左侧选择一条运行。

## 8. 操作

每个状态只显示允许的动作，每行最多一个主按钮。动作表以 6.2 的“主操作 / 次操作”为准，并按状态汇总：

| 状态 | 主操作 | 次操作 | 更多 |
|---|---|---|---|
| 等待你 | 批准方案 | 驳回 | — |
| 已阻塞 | 按 6.2 | 按 6.2 | — |
| 进行中 | — | — | 停止这次运行 |
| 已结束 | — | — | — |

- 始终保留文字链接“打开会话”“在 GitLab 打开”，有则显示。
- 所有写操作都弹确认：
  - 确认文案写后果与落款账号。
  - 原文 / 标签变更折叠在“查看将发布的内容”里。
  - 取消不改变任何状态。
- **账号解析**：
  - 只有一个可用账号：直接用。
  - 多个可用账号：确认框内提供 `@username` 选择器，默认第一个，按实例在本次会话内记住。
  - 没有可用账号：主操作位置给“绑定账号”，深链到设置 → Git 身份。
  - 全局范围的行按 run 的 origin 解析账号；页面级“无账号”横幅只在单项目范围显示。
- **写操作失败映射**：

| 服务端错误 | 提示与动作 |
|---|---|
| `insufficient-access` | “该账号在这个项目没有 Developer 权限，换账号或请管理员授权” |
| `account-unbound` | “账号绑定已失效，重新绑定” |
| `phase-mismatch` | “这条运行已被处理，已刷新”并自动 refresh |
| 超时 / 网络失败 | “请求超时，状态未知，已刷新，请确认后再试” |
| 其它 | 显示服务端错误的可读描述，并 refresh |

- `not-an-issue` 的“打开 Issue”是外链，不弹确认。
- “停止这次运行”收在 `更多`，确认后执行 cancel。
- `issueUrl` 为空时，“打开 Issue”不渲染。

## 9. 看板收编

`SourceBoardGitlabRun` 压缩为**只读摘要行**：

- 状态 + 具体环节 + 年龄。
- 下一步短句。
- “打开会话”（若有当前会话）。
- “查看完整运行”。

不提供任何写操作；批准 / 驳回 / 重置 / 接管全部只在工作台。移除 RunRail、SessionTrail、`requestRunAction` 和账号解析。

同时移除 `SourceBoardView` 的内嵌 `runs` tab，以及 `GitlabRunsPanel` 的 `embedded` 模式与相关测试。看板回到“Issue 和 PR”的浏览职责。

“查看完整运行”通过 `openAutomationWorkbench({ scope: run.projectEntryId ?? '__all__', selectedKey: run.key })` 打开工作台。

## 10. 历史与会话

- “历史”只列已结束的 run，范围跟随页头。
- 排序：完成时间倒序；完成时间取 `since`，缺失时回退 `updatedAt`。
- 搜索覆盖标题、`#iid`、项目名；全局范围另有项目筛选。
- 结论筛选（互斥，按优先级判定）：全部 / 非问题 / 有 MR / 无 MR。“非问题”优先于 MR 有无。行内结论仍按第 5 节的四种显示。
- 不再有全局会话平铺，也不做按会话阶段搜索；要看某次运行的会话，进该 run 的详情。
- 台账保留策略不变；被保留策略清掉的 run 自然从历史消失。

## 11. 刷新与恢复

- 页面可见时每 10 秒轮询；不可见时停止；恢复可见时立即读一次。
- 页头固定显示最后更新时间与手动刷新。
- 读取失败保留上次列表，显示错误条与“重试”；必须与“没有运行”区分；错误条常驻，不被其它横幅挤掉。
- 轮询参数：全局范围传 `includeDone: true` 才能拿到已结束 run；单项目范围该参数无效，服务端本就返回全部历史。
- 打开会话时关闭工作台 surface，但保留 `automationWorkbenchMemory`；再次打开恢复 tab、选中 run、滚动位置。
- 用户主动关闭清空记忆；MainLayout 因 session 变化关闭时保留记忆。

## 12. 空态、错误与账号状态

顶部横幅按优先级显示，最多两条：读取失败条永远保留；其它横幅排在其下。

1. 读取失败 → 保留列表 + “重试”（常驻，不可被挤掉）。
2. bot 凭据失效（仅单项目范围，现有数据只在该范围提供 bot 状态）→“去项目设置”。
3. 没有可用绑定账号（仅单项目范围）→“去绑定账号”。

其它状态：

- 单项目范围且未连接 GitLab：显示“这个项目未连接 GitLab”。
- 全局范围不显示未连接 GitLab 的项目；页头常驻“看不到某个项目？检查它的 GitLab 连接”。
- 工作台三分组都空：显示引导（`ai-ready` 标签 / 连接 GitLab / 绑定账号）。
- 历史为空：显示“还没有已结束的运行”，不显示引导按钮。
- 全局范围的行没有可用账号：主操作位置显示“绑定账号”，不显示页面级横幅。

## 13. 组件与文件影响

新增 / 重写：

- `components/gitlab-runs/workbench/AutomationWorkbench.tsx`：页面壳（页头、范围、tab、数据、选中、记忆）。
- `workbench/WorkbenchHeader.tsx`：范围切换、刷新、更新时间、关闭、全局连接提示。
- `workbench/RunList.tsx`、`workbench/RunRow.tsx`：搜索、项目筛选、三分组与行。
- `workbench/RunDetailPane.tsx`：固定头 + 现在 + 折叠区。
- `workbench/RunReport.tsx`：五段交付报告与无报告分支。
- `workbench/RunSessions.tsx`：会话列表、删除与“已删除”本地标记。
- `workbench/HistoryTab.tsx`：历史列表、结论筛选、搜索。
- `workbench/AccountChoice.tsx`：确认框里的账号选择器。
- `workbench/runCopy.ts`：四态判定、派生结束态、结论判定、阻塞原因到动作的映射、允许动作、排序与时间字段。单一来源，供列表、详情、看板共用；文案复用现有 guide / action / phase 键。

复用：

- `useGitlabRuns`、`useRunAccounts`、`requestRunAction`、`useRunFiles`、`runModel.ts` 的 schema、`phaseLabelKey`、`railOf`、`railStopOf`、`sessionTrailOf`、`formatAge`。
- `RunRail` 保留给详情“现在”块。
- `automationSessionRemoval.ts` 保留，由 `RunSessions` 调用。
- 现有 `gitlabRuns.caption.*`、`gitlabRuns.phase.*`、`gitlabRuns.action.*`、`gitlabRuns.guide.*` 文案。

修改：

- `GitlabRunsPanel.tsx`：改为渲染 `AutomationWorkbench`，保持现有导出名以减少外部改动；移除 `embedded` 分支。
- `SourceBoardGitlabRun.tsx`：压缩为只读摘要行。
- `SourceBoardView.tsx`：移除内嵌 `runs` tab。
- `boardRepository.ts` 及其测试：移除 `runs` tab，处理持久化 tab 的迁移。
- `useSidebarPages.ts`：条目改为“自动化运行”，id `automation-runs`，自定义 toggle 读写 `gitlabRunsPageProjectId`。
- `useSessionDisplayStore`：把旧 id `automation-sessions` 映射为 `automation-runs`。
- `MainLayout.tsx`：移除 `loadAutomationSessionsView` 分支；session 变化关闭工作台时保留记忆。
- `navigationActions.ts`、`types.ts`、`initialState.ts`：移除 `isAutomationSessionsPageOpen` / `automationSessionsPageOpenCount`（13 处互斥写入点）；新增 `automationWorkbenchMemory`、`openAutomationWorkbench`、`closeAutomationWorkbench`。
- `SessionProjectScroller.tsx`、`CommandPalette.tsx`：改用 `openAutomationWorkbench`。
- `gitlab-runs.i18n.ts`、`source-board.i18n.ts`：15 个 locale 全部补新键；重写禁术语的旧键。
- 文案测试：新增禁用词扫描。

删除：

- `AutomationSessionsView.tsx` 及其测试。
- `SessionTrail.tsx`（只被看板使用）。
- `GitlabRunsPanel.embedded.test.tsx`。
- 归档相关的 store 字段与导航分支。

测试调整：

- 实际受影响且需要处理：`RunDetail.layout.test.tsx`、`RunDetail.record.test.tsx`、`AutomationSessionsView.delete.test.tsx`、`GitlabRunsPanel.embedded.test.tsx`、`boardRepository.test.ts`、`SidebarPageRow.test.tsx`。
- 保留：`runModel.test.ts`、`polling.test.ts`、`automationSessionRemoval.test.ts`。
- 新增 `runCopy` 映射测试：覆盖每个 `blockedReason`、每个 phase、四态、派生结束态、结论判定、排序、允许动作。
- 新增组件测试：分组与计数、搜索、选中项消失状态表、窄屏两级、记忆恢复、账号选择器、错误码映射、无报告分支。
- 新增文案测试：主界面字典不含禁用术语。

## 14. 验收场景

1. 侧栏点“自动化运行” → 默认全局，列表顶部是第一个非空分组；有等待审批的行直接看到“批准方案 / 驳回”。
2. 点“批准方案” → 确认框说后果与落款账号，展开能看到 `/ai-approve`；确认后列表刷新。
3. 一条 `missing-credential` 的阻塞行 → 行内显示原因、下一步和“接管 / 重新开始”；详情显示长解释。
4. 一条 `record-write-failed` → 显示“自动重试中”，中性色，没有按钮，不计入组标题数量。
5. 一条 `invalid-template` → 主操作是“打开 Issue”，次操作才是“重新开始”。
6. 一条 `not-an-issue` 且 issue 已关闭 → 显示为“已结束 · 非问题”并出现在历史。
7. 处理完一条后直接点下一条，详情在右栏切换，列表位置不变。
8. 打开会话 → 进入聊天；再点侧栏“自动化运行” → 回到原 tab、原选中、原滚动位置。
9. 看板某 issue 有运行 → 卡片只有摘要与“打开会话 / 查看完整运行”，没有写操作；内嵌 runs tab 已不存在。
10. 宽度缩到 800px → 列表占满；点一条进入详情，返回后列表位置保留。
11. 宽度 1000px → 仍为两级（低于 1100px），不出现被挤扁的三行列表。
12. 历史 tab → “非问题 / 有 MR / 无 MR”筛选正确；行内结论按第 5 节显示；有 MR 的给链接；不出现“已合并”。
13. 一条已结束但五段报告全空 → 显示“这次运行没有留下交付报告”和可用链接，不出现空白折叠区。
14. 断开 GitLab 绑定 → 单项目范围顶部横幅给“去绑定账号”；全局范围行内给“绑定账号”；读取失败时保留上次列表并给“重试”。
15. 同一实例有多个账号 → 确认框可选择 `@username`，选择在本次会话内按实例记住。

## 15. 分阶段交付

1. **入口与列表**：侧栏入口合并、移除归档页与看板 runs tab、四态分组、搜索与项目筛选、行内下一步与主操作、文案映射、i18n 全量键。
2. **详情**：左右分栏、固定头与“现在”块、五段报告折叠、无报告分支、会话区、记忆与关闭语义、选中项消失状态表。
3. **收编与清理**：看板只读摘要、历史 tab 与结论、账号选择器、错误码映射、删除归档与 `SessionTrail`、测试与文案扫描收尾。

## 16. 已知限制

- 台账没有 merged 字段，历史结论只能显示“非问题 / Issue 已关闭（MR 合并状态未知） / 已创建 MR / 未创建 MR”，不能区分已合并与未合并。若要显示，需要服务端加字段，属于后续。
- 服务端在人工关闭 `not-an-issue` 的 issue 后不会把 blocked run 迁到 done；UI 用 `issueState` 派生“已结束”展示，台账不变。若需要台账一致，属于服务端后续。
- 全局范围没有逐项目的 bot 状态；页头只给连接检查提示。
- 会话删除标记只在本会话的工作台记忆里；整页刷新后会重新显示为可点。
- 本轮不做角标与键盘导航。

## 17. 评审修订记录

本版按一轮独立评审做了以下调整：

1. 看板改为纯只读摘要，移除写操作与内嵌 runs tab，落实“唯一处理入口”。
2. 全局范围增加项目连接提示与项目 chip 的实例 tooltip；错误条常驻，不被其它横幅挤掉。
3. 写操作增加账号选择器与 `insufficient-access` / `account-unbound` / `phase-mismatch` / 超时的错误映射；不再指向不存在的“项目操作账号”设置。
4. 阻塞动作按“修复位置”区分主次：外部修复的以“打开 Issue / 查看评论”为主；`record-write-failed` 降为中性“自动重试中”，不计入数量。
5. 第四态改名“已结束”；历史结论改为台账可证的四种；`not-an-issue` 且 issue 已关闭时派生为已结束。
6. 已结束但无报告时给出明确说明与可用链接。
7. 时间字段改为 `since`（当前环节）语义；行内年龄写“本环节 / 已等待 / 已阻塞”。
8. 工作台增加搜索与全局项目筛选。
9. 术语边界与旧文案重写清单落地；新增禁用词测试。
10. 去掉事件时间线折叠区，保留详情里的紧凑轨道；降低实现与测试面积。
11. 列表最小宽度 440px、分栏阈值 1100px，避免三行列表被挤扁。
12. i18n 改为 15 个 locale 全部真实翻译，不允许英文占位。
13. 统一 `openAutomationWorkbench` / `closeAutomationWorkbench({ clearMemory })`，区分“打开会话”和“用户主动关闭”。
14. 范围改为 Web / Electron；移除 VS Code 的不实声明。
15. 测试清单按仓库实际存在的文件重写。
16. 阻塞行与详情的“下一步”复用现有 `gitlabRuns.guide.*`（单行截断），不再新增 36 个短原因/下一步键；只重写泄漏内部术语的 guide，i18n 面积从约 80 个键降到约 35 个。
