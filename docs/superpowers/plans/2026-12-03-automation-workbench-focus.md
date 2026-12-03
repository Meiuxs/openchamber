# 自动化工作台聚焦改版 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 列表两行封顶、详情改为纵向流程日志、自动化会话列表与侧栏普通会话同构。

**Architecture:** 新增纯函数 `timelineOf(run)` 把 `railOf` + `sessionGroupsOf` + `run.events` 合成一条带状态与时间的节点序列；新增 `RunTimeline` 取代详情里的 `RunRail` 与 `RunSessions`；`RunRow` 删掉行内操作与下一步；`SessionsTab` 去掉 run 卡片，改为按项目分组的扁平行 + `⋯` 菜单。

**Tech Stack:** React 19 + TypeScript、Tailwind、`bun:test` + `react-dom/server` / `happy-dom`、i18n（15 个 locale）。

**Spec:** `docs/superpowers/specs/2026-12-03-automation-workbench-focus-design.md`

## Global Constraints

- 只改 `packages/ui` 的共享界面；不改服务端台账、dispatcher、会话隐藏策略。
- 自动化会话继续 `metadata.hidden: true`；归档只经 ledger 的 `sessions` 按 ID 打开。
- 主界面文案不得出现 `worktree`、`ledger`、`triggerer`、`instance`、`label events`。
- i18n：15 个 locale 全部提供真实译文，非英文值不得等于英文；新键在所有 locale 中顺序一致。
- `gitlabRuns.workbench.*` 键数量从 44 变为 45，同步 `workbench-terms.test.ts`。
- 测试用隔离运行器：`node scripts/run-isolated-tests.mjs <目录>`；类型检查 `bun run --cwd packages/ui type-check`；lint `bun run --cwd packages/ui lint`。
- 提交只 `git add` 明确路径；禁止 `git add -A`。

## Review Focus

1. **没有事件的旧台账**：`run.events` 为空时时间线仍列出全部节点，只是时间为空，不崩、不伪造。
2. **构建不认识的阶段**：ledger 里出现本版本没有的 stage 时，它的会话追加在轨道之后，不丢。
3. **blocked 但没有 blockedFrom**：不知道阻塞在哪个节点时不高亮任何节点，头部仍显示阻塞，不猜第 1 个节点。
4. **标题读取失败**：`useSessionTitles` 返回 `null` 时行仍显示阶段名，不出现空白行，也不把占位写回。
5. **已删除会话**：行保留并标灰，只有“查看运行”；删除会话不删除 run。
6. **超长标题 + 无分支**：列表第二行仍只有一行，不换行撑高。

---

### Task 1: i18n 新增流程日志标题

**Files:**
- Modify: `packages/ui/src/lib/i18n/messages/gitlab-runs.i18n.ts`
- Modify: `packages/ui/src/lib/i18n/messages/workbench-terms.test.ts:54`

**Interfaces:**
- Produces: `gitlabRuns.workbench.timeline`，值 `Flow log`（en），插入位置在每种 locale 的 `gitlabRuns.workbench.sessions` 之后。

- [ ] **Step 1: 先改计数测试**

`workbench-terms.test.ts` 的注释与断言改为 45。

- [ ] **Step 2: 运行确认失败**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/lib/i18n/messages`
Expected: FAIL，`expected 44 to be 45`。

- [ ] **Step 3: 在 15 个 locale 插入新键**

各 locale 值：en `Flow log`、de `Ablaufprotokoll`、fr `Journal du flux`、nl `Proceslog`、es `Registro del flujo`、ja `フローログ`、pt-BR `Registro do fluxo`、uk `Журнал етапів`、ko `흐름 로그`、pl `Dziennik przepływu`、zh-CN `流程日志`、zh-TW `流程日誌`、tr `Akış günlüğü`、ar `سجل المسار`、he `יומן הזרימה`。

- [ ] **Step 4: 通过并提交**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/lib/i18n/messages`
Expected: PASS。

```bash
git add packages/ui/src/lib/i18n/messages/gitlab-runs.i18n.ts packages/ui/src/lib/i18n/messages/workbench-terms.test.ts
git commit -m "feat(automation): name the flow log section"
```

---

### Task 2: 时间线模型

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/runTimeline.ts`
- Test: `packages/ui/src/components/gitlab-runs/runTimeline.test.ts` (new)

**Interfaces:**
- Consumes: `railOf`, `railStopOf`, `sessionTrailOf`, `SessionGroupEntry`, `sessionGroupsOf`。
- Produces:
```ts
export type TimelineStopState = 'done' | 'current' | 'blocked' | 'pending';
export type TimelineStop = {
  stage: string | null;          // null: a stage this build does not place on the rail
  index: number | null;          // 1-based rail number; null off-rail
  state: TimelineStopState;
  at: string | null;             // ISO time the stop was entered, null when the record has none
  sessions: SessionGroupEntry[];
};
export const timelineOf = (run: Run): TimelineStop[];
```

- [ ] **Step 1: 写失败测试**

```ts
const events = [
  { at: '2026-11-15T09:12:00.000Z', kind: 'phase', to: 'claimed' },
  { at: '2026-11-15T09:20:00.000Z', kind: 'phase', to: 'implementing' },
] as Run['events'];

test('names every rail stop and marks the one the run is in', () => {
  const stops = timelineOf(makeRun({ phase: 'implementing', events }));
  expect(stops.map((stop) => stop.stage)).toEqual(railOf(makeRun({ phase: 'implementing' })));
  expect(stops[0].at).toBe('2026-11-15T09:12:00.000Z');
  expect(stops.find((stop) => stop.stage === 'implementing')?.state).toBe('current');
  expect(stops.filter((stop) => stop.state === 'done')).toHaveLength(3);
});

test('marks the stop a blocked run was blocked from, not a stop of its own', () => {
  const stops = timelineOf(makeRun({ phase: 'blocked', blockedFrom: 'reviewing', events }));
  expect(stops.find((stop) => stop.stage === 'reviewing')?.state).toBe('blocked');
  expect(stops.some((stop) => stop.stage === 'blocked')).toBe(false);
});

test('guesses no stop when the ledger does not say where it blocked', () => {
  const stops = timelineOf(makeRun({ phase: 'blocked', blockedFrom: null }));
  expect(stops.some((stop) => stop.state === 'blocked' || stop.state === 'current')).toBe(false);
});

test('keeps a stage this build does not know after the rail, with its sessions', () => {
  const stops = timelineOf(makeRun({
    sessions: [{ sessionId: 'future', stage: 'future-stage', at: '2026-11-15T09:40:00.000Z' }],
  }));
  const last = stops[stops.length - 1];
  expect(last.stage).toBe('future-stage');
  expect(last.index).toBeNull();
  expect(last.sessions.map((entry) => entry.session.sessionId)).toEqual(['future']);
});

test('leaves the clock empty rather than inventing one', () => {
  expect(timelineOf(makeRun({ phase: 'claimed', events: [] }))[0].at).toBeNull();
});
```

- [ ] **Step 2: 运行确认失败**

Run: `bun test --conditions=openchamber-source packages/ui/src/components/gitlab-runs/runTimeline.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `timelineOf`**

状态推导：`done` 全部完成；`blocked` 用 `blockedFrom` 在轨道上的下标，之前为 done、该节点为 blocked、其余 pending，下标为 -1 时不高亮任何节点；其它情况 `index < currentIndex` 为 done、等于为 current。时间优先取 `run.events` 中第一条带 `at` 且 `railStopOf(to|phase)` 命中该节点的记录，否则取该节点最早会话的开始时间。未知阶段组按 `sessionGroupsOf` 顺序追加。

- [ ] **Step 4: 通过并提交**

Run: `bun test --conditions=openchamber-source packages/ui/src/components/gitlab-runs/runTimeline.test.ts`
Expected: PASS。

```bash
git add packages/ui/src/components/gitlab-runs/runTimeline.ts packages/ui/src/components/gitlab-runs/runTimeline.test.ts
git commit -m "feat(automation): model the run as a timeline of stops"
```

---

### Task 3: 拆出 SessionDot，移除 RunRail

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/SessionDot.tsx`
- Modify: `packages/ui/src/components/gitlab-runs/workbench/RunRow.tsx:17`、`workbench/RunSessions.tsx:23`
- Delete: `packages/ui/src/components/gitlab-runs/RunRail.tsx`、`RunRail.test.tsx`

**Interfaces:**
- Produces: `export const SessionDot = ({ status }: { status: 'busy' | 'idle' | null }) => JSX.Element | null`。

- [ ] **Step 1: 迁移并删除**

把 `SessionDot` 原样移到 `SessionDot.tsx`（保留 `useWaitingBlink`），更新两处 import，删除 `RunRail.tsx` 与它的测试。

- [ ] **Step 2: 运行确认没有断链**

Run: `bun test --conditions=openchamber-source packages/ui/src/components/gitlab-runs/workbench/RunSessions.test.tsx packages/ui/src/components/gitlab-runs/sessionGroups.test.ts`
Expected: PASS；`grep -r "RunRail" packages/ui/src` 只剩 `SessionDot` 相关 import。

- [ ] **Step 3: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/SessionDot.tsx packages/ui/src/components/gitlab-runs/workbench/RunRow.tsx packages/ui/src/components/gitlab-runs/workbench/RunSessions.tsx packages/ui/src/components/gitlab-runs/RunRail.tsx packages/ui/src/components/gitlab-runs/RunRail.test.tsx
git commit -m "refactor(automation): keep only the session dot from the rail"
```

---

### Task 4: 详情里的流程日志

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/RunTimeline.tsx`
- Delete: `workbench/RunSessions.tsx`、`workbench/RunSessions.test.tsx`、`workbench/RunSessions.delete.test.tsx`
- Create: `workbench/RunTimeline.test.tsx`、`workbench/RunTimeline.delete.test.tsx`
- Modify: `workbench/RunDetailPane.tsx:18,206,260-274`

**Interfaces:**
- Consumes: `timelineOf`、`SessionDot`、`clockOf`、`phaseLabelKey`、`useSessionTitles`、`useRemoveAutomationSession`、`SessionRenameDialog`。
- Produces:
```ts
export const RunTimeline: React.FC<{
  run: Run;
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
  onOpenSession: (sessionId: string) => void;
}>;
```
DOM：`<li data-timeline-stop={stage ?? 'unknown'} data-state={state}>`；会话行保留 `data-session-id`。

- [ ] **Step 1: 写失败测试（移植 RunSessions 的两个测试文件）**

`RunTimeline.test.tsx` 断言：节点按 `railOf` 顺序出现且带状态；`blockedFrom` 的节点 `data-state="blocked"`；同一节点的两个会话显示 `Round 1` / `Round 2`；标题已知时替换阶段名；重命名按钮把 `sessionId`、`currentTitle`、`titleKnown`、`worktreePath` 交给对话框（沿用原 mock）。

`RunTimeline.delete.test.tsx` 直接沿用原 `RunSessions.delete.test.tsx`，只把组件名与 import 换成 `RunTimeline`。

- [ ] **Step 2: 运行确认失败**

Run: `bun test --conditions=openchamber-source packages/ui/src/components/gitlab-runs/workbench/RunTimeline.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现组件并接入详情**

- 标题 `<h3>` 用 `t('gitlabRuns.workbench.timeline')`，副标题显示节点与会话数（复用 `gitlabRuns.archive.sessionsCount`）。
- 节点：`Icon check` / 序号 / `Icon error-warning`，阶段名；blocked 节点加 `t('gitlabRuns.caption.blocked')`；时间用 `clockOf(stop.at)`。
- 会话行沿用 `RunSessions` 的行结构（标题回退阶段名、Round、`clockOf`、`SessionDot`、打开/重命名/删除、已删除标灰），删除后仍受 `removedSessionIds` 控制。
- 空会话不再渲染 `event.none`：时间线本身就是流程。
- `RunDetailPane`：删除 `RunRail` 与 `RunSessions` 的 import；Now 块不再画轨道；“流程日志”作为 `mt-3` 的 section 放在 Now 之后、交付报告之前。

- [ ] **Step 4: 通过并提交**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs/workbench`
Expected: PASS（含布局测试）。

```bash
git add packages/ui/src/components/gitlab-runs/workbench/RunTimeline.tsx packages/ui/src/components/gitlab-runs/workbench/RunTimeline.test.tsx packages/ui/src/components/gitlab-runs/workbench/RunTimeline.delete.test.tsx packages/ui/src/components/gitlab-runs/workbench/RunSessions.tsx packages/ui/src/components/gitlab-runs/workbench/RunSessions.test.tsx packages/ui/src/components/gitlab-runs/workbench/RunSessions.delete.test.tsx packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.tsx
git commit -m "feat(automation): read a run as one vertical flow log"
```

---

### Task 5: 列表行两行化

**Files:**
- Modify: `workbench/RunRow.tsx`
- Modify: `workbench/RunList.tsx:20-42,63-77`
- Modify: `workbench/AutomationWorkbench.tsx:331-342`
- Test: `workbench/RunRow.test.tsx` (new)、`workbench/RunList.test.tsx`

**Interfaces:**
- `RunRow` 新签名：`{ run, state, now, selected, showProject, projectLabel, onSelect }`。
- `RunList` 去掉 `accountCountOf`、`onIntent`、`onOpenSession`、`onBindAccount`。

- [ ] **Step 1: 写失败测试**

`RunRow.test.tsx`：
```tsx
test('reads as two lines: what it is, then where it stands', () => {
  const html = renderRow(makeRun({ phase: 'blocked', blockedReason: 'timeout', blockedFrom: 'implementing', branch: 'ai/issue-5' }));
  expect(html).toContain('#5');
  expect(html).toContain('a run');
  expect(html.split('Blocked').length - 1).toBe(1);   // 状态只出现一次
  expect(html).not.toContain('Blocked 1');            // 时长不再拼状态
  expect(html).toContain('Implementing');
  expect(html).toContain('ai/issue-5');
});
test('leaves every decision to the detail pane', () => {
  const html = renderRow(makeRun({ phase: 'blocked', blockedReason: 'rejected', issueUrl: 'https://gitlab/issues/5' }));
  for (const gone of ['Next:', 'Stuck at', 'Issue #5', 'MR !', 'Open session', '>Reset</button>', '>More</summary>']) {
    expect(html).not.toContain(gone);
  }
});
test('marks the selected row for the eye, not only for a screen reader', () => {
  expect(renderRow(makeRun({}), { selected: true })).toContain('aria-current="true"');
  expect(renderRow(makeRun({}), { selected: true })).toContain('inset 2px 0 0');
});
```
`RunList.test.tsx` 删除“下一步/按钮/链接/卡在/账号”五组断言，保留分组、计数、排序、项目徽标测试，并把 `render` 的 props 收敛到 `onSelect`。

- [ ] **Step 2: 运行确认失败**

Run: `bun test --conditions=openchamber-source packages/ui/src/components/gitlab-runs/workbench/RunRow.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现**

行 1 保留状态点、`#iid`、kind、标题、项目徽标。行 2：`captionKey(state)`、`phaseLabelKey(phase)`、`formatDuration(ageAt, now)`、分支（`truncate`），容器 `flex-nowrap`、`whitespace-nowrap`，整行 `min-w-0`。选中时 `bg-[var(--surface-subtle)]` + `style={{ boxShadow: 'inset 2px 0 0 ' + stateColor }}`。删除所有按钮、链接、`nextStepOf`、`stuckAt`、`SessionDot` 与相关 props。

- [ ] **Step 4: 通过并提交**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs/workbench`
Expected: PASS。

```bash
git add packages/ui/src/components/gitlab-runs/workbench/RunRow.tsx packages/ui/src/components/gitlab-runs/workbench/RunRow.test.tsx packages/ui/src/components/gitlab-runs/workbench/RunList.tsx packages/ui/src/components/gitlab-runs/workbench/RunList.test.tsx packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.tsx
git commit -m "feat(automation): cap the run row at what a scan needs"
```

---

### Task 6: 会话列表与侧栏同构

**Files:**
- Modify: `workbench/SessionsTab.tsx`
- Modify: `workbench/AutomationWorkbench.tsx:297-310`
- Test: `workbench/SessionsTab.test.tsx`

**Interfaces:**
- 新签名增加 `now: number`、`query: string`。
- 行 DOM：`<li data-archive-session={id} data-archive-run={key}>`；打开按钮带 `data-open-session`；`⋯` 菜单是 `<details>`，含重命名/查看运行/删除；已删除行没有 `data-open-session`，菜单只剩查看运行。

- [ ] **Step 1: 写失败测试**

在现有测试上改/加：
- 项目分组后仍是扁平行：`[data-archive-project]` 内直接是 `[data-archive-session]`，没有 `[data-archive-run]` 卡片包裹；行文本含 `#5`、run 标题、阶段名。
- 整行打开：点击 `[data-archive-session="review"] [data-open-session]` 触发 `onOpenSession(run, 'review')`。
- 菜单里才有删除：`[data-archive-session="impl"] details` 内出现 `Delete`；点开后再点触发 remove。
- 已删除：行有 `Deleted`、无 `data-open-session`、菜单没有 `Delete`，仍有 `View run`。
- 搜索：`query: 'Fix the login loop'` 且标题已知时只剩 `impl`；`query` 不匹配任何会话时显示 `No runs match`。

- [ ] **Step 2: 运行确认失败**

Run: `bun test --conditions=openchamber-source packages/ui/src/components/gitlab-runs/workbench/SessionsTab.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现**

按项目分组，组内直接 `flatMap` 出会话行；行主区是整行按钮（标题 + 次行 `#{iid} {kind} · {run.title} · {phase}`），右侧 `formatDuration(session.at, now)` 与 `SessionDot`（仅当 `session.sessionId === run.sessionId`），行尾 `<details>` 菜单。`AutomationWorkbench` 在 sessions 分支传 `runs={allRuns}`、`now`、`query`，并把 sessions 分支挪到 `filteredOut` 之前，让会话标题也能参与搜索。

- [ ] **Step 4: 通过并提交**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs/workbench`
Expected: PASS。

```bash
git add packages/ui/src/components/gitlab-runs/workbench/SessionsTab.tsx packages/ui/src/components/gitlab-runs/workbench/SessionsTab.test.tsx packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.tsx
git commit -m "feat(automation): list sessions the way the sidebar lists them"
```

---

### Task 7: 文档、全量验证与合并

**Files:**
- Modify: `packages/ui/src/components/gitlab-runs/DOCUMENTATION.md`
- Modify: `docs/superpowers/specs/2026-12-03-automation-workbench-focus-design.md`（状态改为“已实现”）

- [ ] **Step 1: 更新文档**

把 runs page 一节改成“两行扫读”；详情一节用流程日志替换 `RunRail`/`RunSessions` 的描述；归档一节写扁平行、`⋯` 菜单、搜索范围；删除已不存在的组件名。

- [ ] **Step 2: 全量隔离测试**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs packages/ui/src/components/session/sidebar/pages packages/ui/src/stores/ui packages/ui/src/lib/i18n/messages`
Expected: 全绿；与既有基线一致。

- [ ] **Step 3: 类型与 lint**

Run: `bun run --cwd packages/ui type-check`
Expected: 无错误。

Run: `bun run --cwd packages/ui lint`
Expected: 除既有 4 个无关文件告警外无新增。

- [ ] **Step 4: 提交并合并**

```bash
git add packages/ui/src/components/gitlab-runs/DOCUMENTATION.md docs/superpowers/specs/2026-12-03-automation-workbench-focus-design.md docs/superpowers/plans/2026-12-03-automation-workbench-focus.md
git commit -m "docs(automation): record the focused workbench layout"
```

在 `D:/Code/openchamber` fast-forward main，`git push fork main`；不推特性分支、不推 upstream。
