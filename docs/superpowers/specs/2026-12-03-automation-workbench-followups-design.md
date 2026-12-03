# 自动化工作台后续三项修正 — 设计

**日期：** 2026-12-03
**基线：** `docs/superpowers/specs/2026-12-03-automation-workbench-design.md` 已实现并合入 main。

## 问题

值守者在使用已合并的工作台后反馈三件事：

1. 流程轨道只有数字方块，没有文字，无法对应到具体阶段。
2. 详情下方的会话/日志列表是平铺的一行行，没有按阶段组织，看不出“哪个节点的日志”。
3. 自动化会话没有重命名入口；它们被隐藏出主会话列表后，也没有任何侧栏入口，只能从某条 run 里点进去才能找到。

## 决策

### 1. 轨道节点显示文字

`RunRail` 从“数字 + 仅屏幕阅读器文字”改为“数字 + 节点下方可见阶段名”。

- 每个节点仍保留序号/勾选/错误图标；文字用现有 `gitlabRuns.phase.*`，不新增文案。
- 当前节点加粗并使用当前状态色；已完成节点弱化；阻塞节点用错误色。
- 节点按等宽列排布，连接线画在节点层，文字在第二行，允许两行并居中；窄屏由容器自身滚动或换行，不截断到不可读。
- 容器不再 `aria-hidden`：文字就是给所有人看的。当前节点带 `aria-current="step"`。

### 2. 详情里的节点日志按阶段分组

`RunSessions` 从平铺列表改为“按轨道阶段分组的日志”。

- 阶段顺序取 `railOf(run)`；`addressing` 沿用 `railStopOf` 归到 `mr-open`。
- 每组左侧是带序号的节点徽标，与上方轨道序号一一对应；组内是该阶段的会话，按 `sessionTrailOf` 的时间顺序。
- 同一阶段有多个会话（多轮 review / feedback）时，每行显示 `Round N`。
- 每行保留开始时间、运行状态点，并把操作排成固定位置：打开日志、重命名、删除。删除确认与“已删除”标记沿用现有逻辑。
- 没有会话的阶段不单独成组，避免十行“无日志”噪声；轨道本身仍然表达完整流程。

### 3. 自动化会话归档 + 按项目归类 + 重命名

不恢复旧的独立“自动化会话”整页（那会重新造成入口倒挂、两套 surface 互斥逻辑），而是在现有工作台内增加第三个标签页 **Sessions**，并给它一个侧栏入口。

- `WorkbenchTab` 扩展为 `workbench | history | sessions`；标签文案新增 `gitlabRuns.workbench.tab.sessions`。
- Sessions 标签页按“项目 → issue/run → 会话”组织：
  - 全局范围（`__all__`）显示项目分组；项目范围只显示当前项目，不重复项目头。
  - run 头可点击选中，右侧详情照常显示该 run。
  - 会话行提供打开、重命名、删除；已删除的会话保留行并标灰。
- 侧栏新增内置页 `automation-sessions`，图标 `chat-history`，文案 `gitlabRuns.archive.title`（Automation sessions）：
  - 点击以全局范围打开工作台并切到 Sessions 标签；
  - “Automation runs”入口则固定切回 Workbench 标签；
  - 两个入口的选中态都从同一个 `gitlabRunsPageProjectId + tab` 推导，不会出现两个同时高亮。
- 会话仍保持 `metadata.hidden: true`，不进入主会话列表和事件流；归档只通过 ledger 的 `sessions` 索引按 ID 打开，目录提示用 run 的 `worktreePath`。这保留了“主列表只放用户自己的会话”的既有决策。

### 重命名

新增共享的 `SessionRenameDialog`：

- 标题来自 `useSessionTitles` 的按需读取（`opencodeClient.getSession(id, run.worktreePath)`，按会话缓存一次）；ledger 不存标题，归档不能假装知道。
- 保存走新增的 `session-actions.renameUnlistedSession(id, title, directory)`：
  - 直接带 `run.worktreePath` 调用 `opencodeClient.renameSession`，不依赖 `setSessionDirectory`——后者只作用于当前会话，对隐藏会话是空操作。
  - 随后写 `user.work.title` 元数据，但**不调用 `upsertSession`**。隐藏会话一旦被 upsert 进 `useGlobalSessionsStore.activeSessions`，就会出现在主会话列表里，违背“主列表只放用户自己的会话”的决策。
  - 服务端拒绝时向上抛出，对话框保留输入并显示失败，用户可重试。
- 成功/失败都走 toast；失败不关闭对话框。
- 工作台详情里的会话行和 Sessions 标签页共用这个对话框。

### 标签与作用域

- 标签状态放进 `useUIStore.automationWorkbenchMemory.tab`，不再由 `WorkbenchBody` 的局部 state 持有：侧栏入口可能在工作台已挂载时要求切到 Sessions。
- Sessions 归档读取含已完成 run 的全局 ledger（`includeDone` 只在全局读取时生效）。因此进入 Sessions 标签会把作用域切到 `__all__`；反过来把作用域切回项目时，标签退回 Workbench。
- `openAutomationWorkbench` 增加 `tab` 与 `rememberScope`：归档入口用 `rememberScope: false` 以全局范围打开，但保留用户原来的项目作用域，供 “Automation runs” 入口继续落回。

### 已删除会话

`removedSessionIds` 继续放在工作台内存里，两个标签页共用同一份集合；删除后两侧同时标灰。刷新整页后仍会重新出现——这是现有局限，不在本次修正范围内。

## 涉及文件

- `packages/ui/src/components/gitlab-runs/RunRail.tsx` — 可见标签。
- `packages/ui/src/components/gitlab-runs/workbench/RunSessions.tsx` — 按阶段分组、重命名入口。
- `packages/ui/src/components/gitlab-runs/workbench/SessionRenameDialog.tsx` — 新增。
- `packages/ui/src/components/gitlab-runs/workbench/SessionsTab.tsx` — 新增，项目/run/会话归档。
- `packages/ui/src/components/gitlab-runs/workbench/sessionArchive.ts` — 新增，归档分组纯函数。
- `packages/ui/src/components/gitlab-runs/workbench/sessionGroups.ts` — 新增，按轨道分组会话的纯函数。
- `packages/ui/src/components/gitlab-runs/workbench/useSessionTitles.ts` — 新增，标题按需读取与缓存。
- `packages/ui/src/components/gitlab-runs/workbench/useRemoveAutomationSession.ts` — 新增，两处共用的删除流程。
- `packages/ui/src/sync/session-actions.ts` — 新增 `renameUnlistedSession`，不把隐藏会话写进全局列表。
- `packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.tsx` — 第三个标签与内容分支。
- `packages/ui/src/components/gitlab-runs/workbench/runCopy.ts` — `WorkbenchTab` 扩展。
- `packages/ui/src/stores/ui/types.ts`、`navigationActions.ts` — tab 记忆与打开参数。
- `packages/ui/src/components/session/sidebar/pages/useSidebarPages.ts` — 新入口。
- `packages/ui/src/lib/i18n/messages/gitlab-runs.i18n.ts` — 15 个 locale 的新键。
- 测试：`RunRail.test.tsx`、`RunSessions.test.tsx`、`SessionRenameDialog.test.tsx`、`SessionsTab.test.tsx`、`AutomationWorkbench.test.tsx`、`runCopy.test.ts`、`SidebarPageRow.test.tsx`、i18n 测试。

## 验收

- 轨道每个节点都能读到阶段名，当前/阻塞/完成状态仍可区分。
- 详情日志按轨道顺序分组，序号与轨道一致，多轮会话有轮次。
- Sessions 标签页在全局范围按项目分组，项目内按 run 分组。
- 两个侧栏入口分别打开对应标签，选中态互斥。
- 会话可以在详情和归档两处重命名；成功后标题可见（已加载/已重命名时）。
- `bun test` 隔离运行、`type-check`、`lint` 通过；合并到 main 后推 `fork`。
