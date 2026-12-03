# 自动化工作台后续三项修正 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让值守者能读懂流程节点、按节点查看日志、在侧栏找到自动化会话并按项目归档，同时能重命名会话。

**Architecture:** `RunRail` 增加可见文字标签；新增纯函数 `sessionGroupsOf` 把会话按轨道阶段分组，详情与会话归档共用；工作台增加第三个 `sessions` 标签页，侧栏新增一个入口打开同一工作台的该标签；标题由 `useSessionTitles` 按需读取并缓存，重命名走共享对话框与 `renameUnlistedSession`（不把隐藏会话写进主列表）。

**Tech Stack:** React 19 + TypeScript、Zustand、Tailwind、`bun:test` + `react-dom/server` / `happy-dom`、i18n 字典（15 个 locale）。

**Spec:** `docs/superpowers/specs/2026-12-03-automation-workbench-followups-design.md`

## Global Constraints

- 只改 `packages/ui` 的 Web / Electron 共享界面；不改服务端台账、dispatcher、会话隐藏策略。
- 自动化会话继续 `metadata.hidden: true`，不进入主会话列表和事件流；归档只通过 ledger 的 `sessions` 按 ID 打开。
- 主界面文案不得出现 `worktree`、`ledger`/`运行台账`、`triggerer`/`触发者`、`instance`/`实例`、`label events`/`标签事件`。
- i18n：15 个 locale 全部提供真实译文；非英文值不得等于英文值（`gitlab-runs.i18n.test.ts` 逐键检查）；新键在所有 locale 中保持相同顺序。
- `gitlabRuns.workbench.*` 的键数量会从 43 变为 44，必须同步 `workbench-terms.test.ts`。
- 测试用隔离运行器：`node scripts/run-isolated-tests.mjs <目录>`；类型检查 `bun run --cwd packages/ui type-check`；lint `bun run --cwd packages/ui lint`。
- 提交只 `git add` 明确路径；禁止 `git add -A`。

## Review Focus

1. **项目范围内切到 Sessions**：`useGitlabRuns` 只在全局范围请求 `includeDone`，项目范围拿不到已完成 run。Sessions 必须强制切到全局，否则归档会静默丢掉历史会话。Owner: Task 6。
2. **台账没有会话标题**：标题必须按 ID 读取（`useSessionTitles`，每会话一次）；未读到时用阶段名占位，不能把占位当标题回写。Owner: Task 3 / Task 4。
3. **隐藏会话不在全局 store**：`updateSessionTitle` 在会话未被持有时会 `upsertSession`，把隐藏会话放进侧栏读的 `activeSessions`。必须走 `renameUnlistedSession`：显式 `directory` + 不 upsert；保存成功后用 `rememberSessionTitle` 让两个界面立即可见。Owner: Task 3 / Task 5。
4. **已删除会话**：两个标签页共用同一个 `removedSessionIds`；删除中禁用按钮，已删除行不可打开/重命名。Owner: Task 4 / Task 5。
5. **窄屏**：Sessions 列表在选中 run 后仍然挂载（沿用现有 hidden 列），返回时滚动位置不丢；轨道文字允许两行，不横向溢出。Owner: Task 1 / Task 6。
6. **i18n 顺序与数量**：15 个 locale 的新键顺序必须一致；`workbench.*` 计数同步为 44。Owner: Task 3 / Task 7。
7. **标签被侧栏切换**：tab 若留在 `WorkbenchBody` 的局部 state，已挂载的工作台不会响应侧栏入口。tab 必须放进 `useUIStore.automationWorkbenchMemory`。Owner: Task 6 / Task 7。
8. **作用域记忆**：归档入口以全局打开，但不能覆盖 `lastScope/lastProjectId`；用 `rememberScope: false`。Owner: Task 7。

---

### Task 0: 提交设计与计划

**Files:**
- Add: `docs/superpowers/specs/2026-12-03-automation-workbench-followups-design.md`
- Add: `docs/superpowers/plans/2026-12-03-automation-workbench-followups.md`

- [ ] **Step 1: 只暂存这两个文档并提交**

```bash
git add "docs/superpowers/specs/2026-12-03-automation-workbench-followups-design.md" "docs/superpowers/plans/2026-12-03-automation-workbench-followups.md"
git commit -m "docs(automation): plan the labeled rail, node sessions and session archive"
```

---

### Task 1: 轨道节点显示阶段名

**Files:**
- Modify: `packages/ui/src/components/gitlab-runs/RunRail.tsx`
- Test: `packages/ui/src/components/gitlab-runs/RunRail.test.tsx` (new)

**Interfaces:**
- Consumes: `railOf`, `railStopOf`, `phaseLabelKey`, `useI18n`.
- Produces: `RunRail({ run })` 的 DOM：每个节点带可见阶段名，当前节点 `aria-current="step"`。

- [ ] **Step 1: 写失败测试**

```tsx
test('names every stop and marks the current one', () => {
  const html = renderToStaticMarkup(<I18nProvider><RunRail run={makeRun({ phase: 'reviewing' })} /></I18nProvider>);
  expect(html).toContain('Claimed');
  expect(html).toContain('Implementing');
  expect(html).toContain('Merge request open');
  expect(html).toContain('aria-current="step"');
});
test('draws a blocked run at the stop it was blocked from', () => {
  const html = renderToStaticMarkup(<I18nProvider><RunRail run={makeRun({ phase: 'blocked', blockedFrom: 'reviewing' })} /></I18nProvider>);
  expect(html).toContain('aria-current="step"');
});
```

- [ ] **Step 2: 运行确认失败** — `bun test packages/ui/src/components/gitlab-runs/RunRail.test.tsx`，旧组件不含可见阶段名。

- [ ] **Step 3: 改 `RunRail`**

每个 stop 用一个等宽列：数字/勾/错误图标在上，阶段名在下，两行内居中；连接线仍按完成状态着色。容器去掉 `aria-hidden`；当前列加 `aria-current="step"`，标签在当前/阻塞时用对应状态色。文字用 `t(phaseLabelKey(stop))`。

- [ ] **Step 4: 通过并提交**

```bash
bun test packages/ui/src/components/gitlab-runs/RunRail.test.tsx
git add packages/ui/src/components/gitlab-runs/RunRail.tsx packages/ui/src/components/gitlab-runs/RunRail.test.tsx
git commit -m "feat(automation): label every stop on the run rail"
```

---

### Task 2: 会话按轨道阶段分组

**Files:**
- Modify: `packages/ui/src/components/gitlab-runs/runModel.ts` — export `RunSession`.
- Create: `packages/ui/src/components/gitlab-runs/sessionGroups.ts`
- Test: `packages/ui/src/components/gitlab-runs/sessionGroups.test.ts` (new)

**Interfaces:**
- Consumes: `railOf`, `railStopOf`, `sessionTrailOf`, `RunSession`.
- Produces:
```ts
export type SessionGroupEntry = { session: RunSession; round: number | null };
export type SessionGroup = { stage: string | null; number: number | null; sessions: SessionGroupEntry[] };
export const sessionGroupsOf = (run: Run): SessionGroup[];
```
`number` 是 rail 上的 1-based 序号；`round` 只在该阶段有多个会话时给出。

- [ ] **Step 1: 写失败测试**：bug run 的 `implementing -> reviewing -> reviewing -> mr-open` 按轨道顺序分组；reviewing 两条 `round` 为 1、2；`addressing` 归到 `mr-open` 且 number 相同；无会话返回 `[]`。
- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现**：按 `railStopOf(session.stage ?? 当前阶段)` 归组，按 `railOf(run).indexOf(stage)` 排序，未知阶段排最后；组内保持 `sessionTrailOf` 顺序。
- [ ] **Step 4: 通过并提交**。

---

### Task 3: 重命名对话框与 i18n

**Files:**
- Modify: `packages/ui/src/lib/i18n/messages/gitlab-runs.i18n.ts`（15 locale）
- Modify: `packages/ui/src/lib/i18n/messages/workbench-terms.test.ts`（43 → 44）
- Create: `packages/ui/src/components/gitlab-runs/workbench/SessionRenameDialog.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/SessionRenameDialog.test.tsx` (new)

**Interfaces:**
- Produces:
```ts
export type RenameTarget = {
  sessionId: string;
  directory: string | null;
  iid: number;
  currentTitle: string | null;
  titleKnown: boolean;
};
export const SessionRenameDialog: React.FC<{
  target: RenameTarget | null;
  onClose: () => void;
  onRenamed?: (sessionId: string, title: string) => void;
}>;
```
- 新增键（顺序固定）：`gitlabRuns.workbench.tab.sessions`、`gitlabRuns.session.rename`、`.title`、`.field`、`.save`、`.cancel`、`.done`、`.failed`、`.loadFailed`、`.aria`。
- 标题由调用方的 `useSessionTitles` 提供；对话框不自带读取。

- [ ] **Step 1: 写失败测试**（happy-dom）：
  - `target` 非空时输入框预填 `currentTitle`，显示 `#{iid}` 的重命名说明；
  - 点 Save → `renameUnlistedSession(id, 'new', worktreePath)` 被调用（标题 trim），`onClose` 被调用；
  - 保存拒绝 → toast.error、`role="alert"` 显示失败、输入保留、不关闭；
  - `titleKnown: false` → 显示“标题读取失败”且空标题时 Save 禁用。
- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现 i18n**：在每种 locale 的 `gitlabRuns.workbench.tab.history` 后插入 `tab.sessions`，在 `gitlabRuns.workbench.sessions` 后插入 9 个 `session.rename.*`；非英文值与英文不同。
- [ ] **Step 4: 实现保存路径**：在 `session-actions.ts` 新增 `renameUnlistedSession`：
  - `opencodeClient.renameSession(id, title, directory)`，目录显式传入；
  - 复用元数据写入循环，但 `listed: false` 时不调 `useGlobalSessionsStore.upsertSession`，避免隐藏会话进入主列表；
  - 失败向上抛。
- [ ] **Step 5: 实现对话框**：按 `sessionId` 重置输入；保存成功后 `rememberSessionTitle` + toast + `onRenamed` + `onClose`；空标题禁用 Save。
- [ ] **Step 6: 通过并提交**：`session-actions.test.ts`、两个对话框测试、i18n 测试、workbench-terms。

---

### Task 4: 详情日志按节点分组并支持重命名

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/useRemoveAutomationSession.ts`
- Modify: `packages/ui/src/components/gitlab-runs/workbench/RunSessions.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/RunSessions.test.tsx` (new)
- Modify: `RunSessions.delete.test.tsx`（仅在需要时）

**Interfaces:**
- `useRemoveAutomationSession({ runs, projects, removedSessionIds, onSessionRemoved })` 返回 `{ remove(run, sessionId), removing, dialog }`；确认文案与现有 `archive.delete.*` 一致。
- `RunSessions` 用 `sessionGroupsOf(run)` 渲染 `<ol>`：每组左侧是 `number` 徽标 + 阶段名；组内每行时间、`SessionDot`、打开、重命名、删除；`round` 非空时显示 `Round N`。

- [ ] **Step 1: 写失败测试**（静态渲染）：阶段标签按轨道顺序出现；reviewing 两条包含 `Round 1` / `Round 2`；重命名按钮的 aria-label 含 `#iid`；已删除行显示 `Deleted` 且没有打开/重命名按钮。
- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现共享删除 hook，重构 `RunSessions`**，保留现有删除行为与确认弹窗。
- [ ] **Step 4: 通过并提交**。

---

### Task 5: Sessions 标签页（按项目归档）

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/SessionsTab.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/SessionsTab.test.tsx` (new)

**Interfaces:**
- Produces:
```ts
export const SessionsTab: React.FC<{
  runs: readonly Run[];                 // 已按查询/项目筛过
  showProject: boolean;                 // 全局范围才显示项目分组
  projects: readonly ProjectEntry[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onOpenSession: (run: Run, sessionId: string) => void;
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
}>;
```
- 项目键取 `projectEntryId ?? '__other__'`；全局按项目名排序，组内 run 按 `updatedAt ?? since` 倒序；没有会话的 run 不出现。

- [ ] **Step 1: 写失败测试**（静态渲染）：两个项目的 run 分成两组且按名排序；run 卡显示 `#iid`、阶段、会话数；会话行显示阶段与时间；已删除行禁用；重命名按钮存在。
- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现**：复用 `sessionGroupsOf`（或直接 `sessionTrailOf` 平铺 + round）；标题优先取本地 `onRenamed` 覆盖，其次 `useGlobalSessionsStore.entityById`，否则阶段名；复用删除 hook 与重命名对话框。
- [ ] **Step 4: 通过并提交**。

---

### Task 6: 工作台接入 Sessions 标签

**Files:**
- Modify: `packages/ui/src/components/gitlab-runs/workbench/runCopy.ts`（`WorkbenchTab`、`isRunInTab`）
- Modify: `packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.tsx`
- Modify: `packages/ui/src/components/gitlab-runs/workbench/WorkbenchHeader.tsx`（`title`、`scopeLocked`）
- Test: `runCopy.test.ts`、`AutomationWorkbench.test.tsx`

**Interfaces:**
- `WorkbenchTab = 'workbench' | 'history' | 'sessions'`；`isRunInTab(run, 'sessions')` 为 `sessionTrailOf(run).length > 0`。
- `selectTab('sessions')` 写入 store；若当前不是全局，改用 `openAutomationWorkbench({ scope: '__all__', tab: 'sessions', rememberScope: false })`，既切全局又保留原项目记忆。
- tab 从 `useUIStore((state) => state.automationWorkbenchMemory.tab)` 读取，不在 `WorkbenchBody` 里用 `useState`。
- 标签文案：Workbench / History / Sessions（新键）；Sessions 激活时页头标题用 `gitlabRuns.archive.title`（`WorkbenchHeader` 的 `titleKey`），搜索框 placeholder 用 `gitlabRuns.archive.search`。
- 内容分支顺序：error / loading / filteredOut / sessions / history / 空台账 / RunList。
- 作用域切回项目时，store 把 sessions tab 退回 workbench（项目范围拿不到已完成 run）。

- [ ] **Step 1: 写失败测试**：
  - 从项目范围点 Sessions → `gitlabRunsPageProjectId === '__all__'`、`memory.tab === 'sessions'`，列表出现项目分组；
  - 页头显示 `Automation sessions`，不再显示项目/全局切换按钮；
  - `runCopy` 的 sessions 判定。
- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 通过并提交**。

---

### Task 7: 侧栏入口与打开参数

**Files:**
- Modify: `packages/ui/src/stores/ui/types.ts`、`packages/ui/src/stores/ui/navigationActions.ts`
- Modify: `packages/ui/src/components/session/sidebar/pages/useSidebarPages.ts`
- Modify: `packages/ui/src/components/session/sidebar/projects/SessionProjectScroller.tsx`、`packages/ui/src/components/sourceBoard/SourceBoardGitlabRun.tsx`、`packages/ui/src/components/ui/CommandPalette.tsx`
- Test: `packages/ui/src/components/session/sidebar/pages/SidebarPageRow.test.tsx`、`packages/ui/src/stores/ui/automationWorkbench.test.ts`

**Interfaces:**
- `AutomationWorkbenchTab` 增加 `'sessions'`；`openAutomationWorkbench(options?: { scope?; selectedKey?; tab?: AutomationWorkbenchTab; rememberScope?: boolean })`。
- 侧栏 `automation-runs` 的 open 状态 = `workbenchOpen && tab !== 'sessions'`；`automation-sessions` = `workbenchOpen && tab === 'sessions'`。
- runs 入口打开 `{ tab: 'workbench' }`；sessions 入口打开 `{ scope: '__all__', tab: 'sessions', rememberScope: false }`；两个入口再次点击都关闭工作台（`clearMemory: false`）。
- 其它调用方显式传 `tab: 'workbench'`，避免被记忆里的 sessions 带走。

- [ ] **Step 1: 写失败测试**：侧栏出现 `Automation sessions` 行；点击后全局范围 + sessions tab，两行选中态互斥；再点 runs 切回 workbench，再点关闭。
- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现 store 与侧栏**。
- [ ] **Step 4: 通过并提交**。

---

### Task 8: 全量验证与合并

- [ ] **Step 1:** `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs packages/ui/src/components/session/sidebar/pages packages/ui/src/stores/ui packages/ui/src/lib/i18n/messages`
- [ ] **Step 2:** `bun run --cwd packages/ui type-check`
- [ ] **Step 3:** `bun run --cwd packages/ui lint`，确认没有新增告警（`TurnChangedFilePills.tsx` 等既有告警不计）。
- [ ] **Step 4:** 全量隔离 UI 测试；确认与既有基线一致。
- [ ] **Step 5:** 合并到 main：在 `D:/Code/openchamber` fast-forward，`git push fork main`；不推特性分支、不推 upstream。
