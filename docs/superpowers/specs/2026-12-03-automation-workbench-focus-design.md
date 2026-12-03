# 自动化工作台聚焦改版 — 设计稿

**日期：** 2026-12-03
**状态：** 已实现（2026-12-03）
**基线：** `2026-12-03-automation-workbench-followups-design.md` 已合入 main。
**可视化预览：** 同目录 `2026-12-03-automation-workbench-focus.html`，用浏览器打开（支持深色与窄屏）。

## 反馈

1. 右侧详情一整块占据全部视线，读列表和读详情互相干扰（截图红框）。
2. 左侧列表信息密度过高：一行里同时有状态、阶段、时长、分支、链接、“下一步”整句和操作按钮；“已阻塞”重复出现，“卡在校验”与“校验”重复。
3. 自动化会话要“和侧边栏正常用户的会话一样”，方便归档和查看。

## 方向

一句话：**列表只负责扫读，详情只负责处理，会话列表回归普通会话的样子。**

- 列表：两行封顶，只保留“是什么、在哪一步、多久了”；所有判断与操作移入详情。
- 详情：把横向轨道换成**纵向流程日志**，节点与它开启的会话合成一条时间线，视线只上下移动。
- 会话：Sessions 标签页改成与侧栏普通会话同构的扁平行（按项目分组），整行打开，`⋯` 里重命名/查看运行/删除。

## 1. 列表行（RunRow）

### 结构

```text
● #5  [缺陷]  Sidebar project entry silently replaced the "new GitLab issue" shortcut…   openchamber
已阻塞 · 校验 · 18天 · ai-fixer/issue-5-sidebar-project-…
```

- 行 1：状态点、`#iid`、类型徽标、标题（单行截断）、全局范围时的项目徽标。
- 行 2：状态词（**只出现一次**）、当前节点、纯时长、分支（可截断）。
- 选中：左侧 2px 状态色条 + 浅底，替代仅背景变色。

### 移除

- 行内“下一步：……”整句 → 详情“当前”块已有同一条 guide，且带按钮。
- 行内操作按钮（重置/查看评论/更多/打开会话/绑定账号）→ 全部只在详情出现。
- 行内 `卡在 X` → 与“当前节点”重复；详情里用一次“阻塞于 X”。
- 行内议题/MR 链接 → 详情头部已有；行内保留会与标题抢注意力。
- 时长不再拼状态：`formatDuration` 直接输出 `18天`，不再用 `ageKeyOf` 的 `已阻塞 {duration}`。

### 密度

- 行高从三行降到两行，`px-3 py-2`，行间距由列表容器的 `gap` 控制。
- 活跃运行保留 `SessionDot` 吗？不：状态点已表达运行中；会话入口在详情。

## 2. 详情：纵向流程日志（RunTimeline）

### 结构（自上而下）

1. **头部**：标题、`#iid`、项目、状态药丸、时长、议题/MR 链接、分支、交付说明。
2. **当前块**：状态句（`todo` / `guide`）+ 主/次/更多操作按钮。
3. **流程日志**（新）：`railOf(run)` 的每个节点一行。

```text
✓ 1  已认领          09:12
✓ 2  准备            09:13
✓ 3  判定            09:18     └ 判定 issue #5 · 第 1 轮   [打开] [重命名]
✓ 4  实现            09:26     └ 实现 issue #5 · 第 1 轮   [打开] [重命名]
✓ 5  复核            09:48     └ 复核 issue #5 · 第 1 轮   [打开] [重命名]
✓ 6  复核中          09:52
⚠ 7  校验  阻塞 18天            └ 修复校验失败 · 第 1 轮   运行中  [打开] [重命名] [删除]
○ 8  已建 MR         —
```

- 节点列：序号/勾选/错误图标 + 节点名 + 状态（完成/当前/阻塞/待办）+ 进入时间。
- 当前节点高亮；阻塞节点用错误色；未知阶段排在轨道之后，不丢弃。
- 每个节点下的会话来自 `sessionGroupsOf`：标题（未读到时用节点名）、`Round N`、时间、状态点、打开/重命名/删除。
- 会话在节点下缩进，用一条竖线连到节点，避免再出现一层卡片边框。
- 交付报告折叠区放在时间线之后。

### 删除

- 详情里的横向 `RunRail` 移除（它只在这一处使用）；`SessionDot` 保留。
- `RunSessions` 的独立“会话”折叠区由流程日志吸收，避免同一批会话出现两次。
- `gitlabRuns.workbench.stuckAt` 只在详情头部用一次：`阻塞于 校验`。

## 3. 会话归档（SessionsTab）

### 与侧栏普通会话同构

- 按项目分组；组头是项目名 + 会话数，组内是**扁平会话行**，不再套 run 卡片。
- 行结构对齐侧栏会话行：

```text
实现 issue #5 · 第 1 轮                                    2分钟前   ●
#5 缺陷 · Sidebar project entry silently replaced… · 实现
```

  - 主行：会话标题（单行截断）。
  - 次行：`#iid 类型 · run 标题 · 节点`。
  - 右侧：相对时间 + 运行状态点。
- 交互对齐普通会话：
  - 整行点击打开会话（目录用 run 的 `worktreePath`）。
  - hover / 键盘聚焦出现 `⋯` 菜单：重命名、查看运行、删除。
  - 已删除的会话保留行并标灰，菜单只剩“查看运行”。
- 顶部保留搜索与项目筛选；搜索匹配会话标题、run 标题、`#iid`。
- 侧栏入口 `Automation sessions` 保持，一键到这张列表；工作台标签仍叫“会话”。

### 标题加载

- 会话标题继续用 `useSessionTitles` 按需读取并缓存（ledger 不存标题）。
- 列表首帧用节点名占位，标题到达后就地替换，不跳动布局（固定行高）。

## 涉及文件

- `packages/ui/src/components/gitlab-runs/workbench/RunRow.tsx` — 两行化，移除行内操作与下一步。
- `packages/ui/src/components/gitlab-runs/workbench/RunTimeline.tsx` — 新增，纵向流程日志。
- `packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.tsx` — 用时间线替换 `RunRail` 与 `RunSessions` 折叠区。
- `packages/ui/src/components/gitlab-runs/workbench/SessionsTab.tsx` — 扁平会话行 + 整行打开 + `⋯` 菜单。
- `packages/ui/src/components/gitlab-runs/RunRail.tsx` — 仅保留 `SessionDot`（或拆分到 `SessionDot.tsx`）。
- `packages/ui/src/components/gitlab-runs/sessionGroups.ts` — 时间线与归档共用。
- i18n：新增 `gitlabRuns.workbench.timeline`（“流程日志”）；`archive.sessionsCount`、`archive.round` 等复用。

## 验收

- 列表每行不超过两行；“已阻塞”只出现一次；行内没有操作按钮。
- 详情只有一个纵向流程日志，节点与其会话同组；当前/阻塞/完成可区分。
- 会话列表与侧栏普通会话同构：整行打开、`⋯` 菜单、项目分组、时间与状态点。
- 重命名在详情与归档都能用，成功后立即显示。
- 窄屏（<600px）下详情与列表各自单列，无横向滚动。
