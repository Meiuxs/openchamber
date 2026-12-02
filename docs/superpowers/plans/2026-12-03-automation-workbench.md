# 自动化值守工作台 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把“自动化运行”页改成一个值守工作台：左侧按“等待你 / 已阻塞 / 进行中”分组，右侧直接显示“现在怎么样、要你做什么”，并在同一页处理完，不再跳归档页或看板。

**Architecture:** 新增 `components/gitlab-runs/workbench/` 目录，`runCopy.ts` 是四态、结论、动作、排序的唯一判定来源；`AutomationWorkbench` 负责数据、范围、tab、选中与记忆；列表与详情各自是纯展示组件。侧栏入口与 store 的 `automationWorkbenchMemory` 取代归档页与会话归档状态。看板压缩为只读摘要。

**Tech Stack:** React 19 + TypeScript、Zustand、Tailwind、`bun:test` + `react-dom/server` / `happy-dom`、i18n 字典（15 个 locale）。

**Spec:** `docs/superpowers/specs/2026-12-03-automation-workbench-design.md`

## Global Constraints

- 范围只含 `packages/ui` 的 Web / Electron 共享界面；不改移动端、VS Code、服务端台账、dispatcher 状态机、GitLab 标签语义。
- 主界面文案不得出现 `worktree`、`运行台账`/`ledger`、raw phase、`触发者`/`triggerer`、`实例`/`instance`、`标签事件`/`label events`。`ai-ready`、`ai-blocked`、`/ai-approve` 等用户要亲自操作的字样允许出现。
- i18n：`gitlabRuns.*` 与 `sourceBoard.*` 的 **15 个 locale 必须全部提供真实译文**；非英文值不得等于英文值（`gitlab-runs.i18n.test.ts`、`source-board.i18n.test.ts` 会逐键检查），且新键在每种语言中追加在块尾、顺序与英文一致。
- 只改前端信息架构；轮询节奏保持 10 秒、不可见时停止。
- 不新增服务端字段；不显示“已合并 / 未合并”。
- 测试一律用隔离运行器：`node scripts/run-isolated-tests.mjs <目录> [...]`（它只接受目录）。
- 类型检查：`bun run --cwd packages/ui type-check`；lint：`bun run --cwd packages/ui lint`。
- 提交时只 `git add` 明确路径；禁止 `git add -A`。仓库里有 `.opencode`、`.superpowers` 等本地文件。
- 计划中的所有中文是**文案意图**；写入 `en` 字典的英文值以各任务给出的原文为准，其它 14 个 locale 写对应语言的真实译文。

## Review Focus

以下五类输入不会被“正常路径”的测试覆盖，但最可能让值守的人踩坑；每一类都在 owning task 里加一条测试：

1. **旧台账的时间字段为 null**（`since`、`updatedAt`、`blockedFrom` 都可能缺）→ 排序不能把它顶到最前，年龄不能渲染 `NaN` 或空串。Owner: Task 1 / Task 5。
2. **全局范围里 `projectEntryId` 为 null 的 run** 执行写操作 → 不能猜一个目录提交，必须给出可读错误并保留列表。Owner: Task 9。
3. **服务端新增了未知的 `blockedReason`** → 不能套用“同一错误出现两次”的文案，也不能没有下一步。Owner: Task 1。
4. **作用域里的项目已被删除/解绑**（`gitlabRunsPageProjectId` 指向的项目不在 `useProjectsStore` 里）→ 不能崩溃或无限加载，要显示未连接/空态。Owner: Task 11。
5. **只有 `record-write-failed` 的“已阻塞”组** → 组标题仍然出现，但计数为 0、行内没有按钮、排在组尾。Owner: Task 5 / Task 11。
6. **`mrUrl` 存在但 `issueState` 为 null**（GitLab 读不到 issue 状态）→ 历史结论是“已创建 MR”，不能写成“Issue 已关闭”。Owner: Task 1 / Task 10。

---

### Task 0: 提交设计与计划

**Files:**
- Add: `docs/superpowers/specs/2026-12-03-automation-workbench-design.md`
- Add: `docs/superpowers/plans/2026-12-03-automation-workbench.md`

**Interfaces:**
- Consumes: 无
- Produces: 本计划与设计文档进入版本库，后续每个任务只提交代码路径。

- [ ] **Step 1: 只暂存这两个文档并提交**

```bash
git add "docs/superpowers/specs/2026-12-03-automation-workbench-design.md" "docs/superpowers/plans/2026-12-03-automation-workbench.md"
git commit -m "docs(automation): add the on-duty workbench design and implementation plan"
```

---

### Task 1: `runCopy` 四态 / 结论 / 动作 / 排序

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/runCopy.ts`
- Test: `packages/ui/src/components/gitlab-runs/workbench/runCopy.test.ts`
- Create (test fixture, test-only import): `packages/ui/src/components/gitlab-runs/workbench/runFixture.ts`
- Modify: `packages/ui/src/components/gitlab-runs/runModel.ts`（`guideKey` 的未知原因回落到新键 `gitlabRuns.guide.unknown`）

**Interfaces:**
- Consumes: `runModel.ts` 的 `Run`、`RunAction`、`guideKey`、`formatAge`。
- Produces（后续任务按这些签名调用）:

```ts
export type RunState = 'waiting' | 'blocked' | 'active' | 'done';
export type WorkbenchTab = 'workbench' | 'history';
export type WorkbenchLayout = 'split' | 'stacked';
export type RunIntent = RunAction | 'open-issue' | 'view-comments';
export type RunConclusion = 'not-an-issue' | 'issue-closed' | 'mr-opened' | 'no-mr';
export type RunActionPlan = { primary: RunIntent | null; secondary: RunIntent | null; more: readonly RunIntent[] };
export type NextStep = { key: I18nKey };

export const LIST_MIN_WIDTH = 440;
export const SPLIT_MIN_WIDTH = 1100;

export const stateOf: (run: Run) => RunState;
export const isRunInTab: (run: Run, tab: WorkbenchTab) => boolean;
export const isAutoRetrying: (run: Run) => boolean;
export const actionsOf: (run: Run) => RunActionPlan;
export const conclusionOf: (run: Run) => RunConclusion;
export const completionAt: (run: Run) => string | null;
export const compareRunsInGroup: (state: RunState, a: Run, b: Run) => number;
export const sortRunsOfGroup: (state: RunState, runs: readonly Run[]) => Run[];
export const layoutOf: (width: number) => WorkbenchLayout;
export const formatDuration: (iso: string | null, now: number) => string;
export const ageKeyOf: (state: RunState) => I18nKey;
export const nextStepOf: (run: Run) => NextStep | null;
export const commentUrlOf: (run: Run) => string | null;
export const labelChangeOf: (action: RunAction) => { add: string[]; remove: string[] } | null;
export const actionErrorKeyOf: (failure: unknown) => I18nKey | null;
export const filterRuns: (runs: readonly Run[], options: {
  query: string;
  projectFilter: string;                        // '__all__' 或项目 id
  projectLabelOf: (run: Run) => string;
}) => Run[];
```

- `runFixture.ts`:

```ts
export const makeRun: (overrides?: Partial<Run>) => Run;
```
以 `runModel.test.ts:7-43` 的全字段对象为默认值，`key: 'run-1'`、`phase: 'implementing'`、`since: '2026-11-15T09:40:00.000Z'`。

- [ ] **Step 1: 写失败测试**（断言即规格，逐条实现）

`runCopy.test.ts` 覆盖：
- `stateOf`：`waiting-approval → waiting`；`blocked → blocked`；`implementing/mr-open/addressing/claimed/... → active`；`done → done`。
- 派生结束：`phase:'blocked', blockedReason:'not-an-issue', issueState:{state:'closed',labels:[]}` → `'done'`；同一 run 但 `state:'opened'` → `'blocked'`；`issueState:null` → `'blocked'`。
- `isRunInTab`：`'workbench'` 对前三种为 true、对 done 为 false；`'history'` 相反。
- `actionsOf`：等待你是 `approve/reject`；进行中 `primary:null` 且 `more:['cancel']`；已结束全空；`missing-credential → take/reset`；`invalid-template → open-issue/reset`；`not-an-issue → open-issue/null`；`record-write-failed → 全空`；未知 reason → `view-comments` 且 `more` 为空。
- `issueUrl:null` 时任何 `open-issue` 都不出现；只剩 `reset` 时它升级为 primary。
- `mrUrl:null && issueUrl:null` 时 `view-comments` 也不出现。
- `conclusionOf`：`outcome:'not-an-issue'` → `'not-an-issue'`；`triageVerdict:'not-an-issue'` → 同；`blockedReason:'not-an-issue'` → 同（派生结束的 run 没有 outcome/triageVerdict）；`mrUrl + issueState.state==='closed'` → `'issue-closed'`；`mrUrl + issueState:null` → `'mr-opened'`；无 MR → `'no-mr'`。
- `completionAt`：`since` 优先，缺失回退 `updatedAt`，都缺返回 null。
- 排序：waiting/active 按 `since` 升序、null 排最后；blocked 按 `updatedAt` 降序、null 最后；done 按 `completionAt` 降序、null 最后；同一时间按 `key` 升序保证稳定。
- `layoutOf(1099)==='stacked'`、`layoutOf(1100)==='split'`。
- `formatDuration('2026-11-15T09:40:00.000Z', Date.parse('2026-11-15T09:52:00.000Z'))` 含 `12`；null → `''`；未来时间不产生负数。
- `ageKeyOf` 四个状态各返回 `gitlabRuns.workbench.age.*`。
- `nextStepOf`：waiting → `todo.waiting`；blocked 非自动重试 → `guideKey(reason)`；`record-write-failed` → `autoRetrying`；active → `todo.active`；done → null。
- `actionErrorKeyOf`：`new Error('insufficient-access')` → `error.insufficientAccess`；`account-unbound`、`phase-mismatch` 同理；`new DOMException('x','TimeoutError')` 与 `new TypeError('fetch failed')` → `error.timeout`；`new Error('boom')` → null。
- `labelChangeOf('reset')` → `{add:['ai-ready'], remove:['ai-blocked']}`；`'cancel'` → `{add:['ai-blocked'], remove:['ai-working']}`；评论类动作 → null。
- `filterRuns`：`query` 匹配标题、`#iid`、项目名（大小写不敏感）；`projectFilter` 按 `projectEntryId` 过滤；空 query + `'__all__'` 原样返回。
- Review Focus #1：`since:null` 的 run 排序不排到有时间的 run 前面；`formatDuration(null, now) === ''`。
- Review Focus #3：未知 reason 返回 `gitlabRuns.guide.unknown`（通过 `nextStepOf`）。

- [ ] **Step 2: 运行测试确认失败**

Run: `bun test packages/ui/src/components/gitlab-runs/workbench/runCopy.test.ts`
Expected: FAIL，`Cannot find module './runCopy'`。

- [ ] **Step 3: 实现 `runCopy.ts`**

判定表（**逐字**实现，顺序即优先级）：

```ts
const BLOCKED_ACTIONS: Record<string, { primary: RunIntent | null; secondary: RunIntent | null }> = {
  'missing-credential': { primary: 'take', secondary: 'reset' },
  rejected: { primary: 'open-issue', secondary: 'reset' },
  'review-rejected': { primary: 'reset', secondary: 'view-comments' },
  'branch-missing': { primary: 'reset', secondary: 'open-issue' },
  'invalid-template': { primary: 'open-issue', secondary: 'reset' },
  timeout: { primary: 'reset', secondary: null },
  cancelled: { primary: 'reset', secondary: 'open-issue' },
  'verification-failed': { primary: 'reset', secondary: 'view-comments' },
  'repeated-error': { primary: 'reset', secondary: 'view-comments' },
  'mr-closed': { primary: 'reset', secondary: 'open-issue' },
  'label-events-unavailable': { primary: 'view-comments', secondary: 'reset' },
  'session-failed': { primary: 'reset', secondary: null },
  'notes-limit': { primary: 'reset', secondary: 'open-issue' },
  'worktree-missing': { primary: 'reset', secondary: null },
  'feedback-limit': { primary: 'reset', secondary: 'view-comments' },
  'insufficient-info': { primary: 'open-issue', secondary: 'reset' },
  'not-an-issue': { primary: 'open-issue', secondary: null },
  'record-write-failed': { primary: null, secondary: null },
};
```

- `stateOf`：`waiting-approval`、`blocked`（含派生结束判定）、`done`，其余 `active`。
- 可用性过滤：`open-issue` 需要 `run.issueUrl`；`view-comments` 需要 `commentUrlOf(run)`（`mrUrl ?? issueUrl`）；过滤后重新分配 primary/secondary。
- 未知 reason 的 primary 是 `view-comments`，不用 `BLOCKED_ACTIONS` 的默认值。
- 所有新键字面量用 `as I18nKey`（与 `runModel.ts` 的现有写法一致），因为字典键要到 Task 2 才加入；Task 2 会加一条测试确认这些字面量真的存在于字典中，避免拼写错误变成运行时裸键。
- `formatDuration` 用 `Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow' })`，分钟取整后最小 1。
- `guideKey` 的 fallback 改成 `'gitlabRuns.guide.unknown'`（Task 2 加键）。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun test packages/ui/src/components/gitlab-runs/workbench/runCopy.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/workbench/runCopy.ts packages/ui/src/components/gitlab-runs/workbench/runCopy.test.ts packages/ui/src/components/gitlab-runs/workbench/runFixture.ts packages/ui/src/components/gitlab-runs/runModel.ts
git commit -m "feat(automation): add the workbench state, conclusion and action model"
```

---

### Task 2: 文案键、旧文案重写与禁用词测试

**Files:**
- Modify: `packages/ui/src/lib/i18n/messages/gitlab-runs.i18n.ts`
- Modify: `packages/ui/src/lib/i18n/messages/source-board.i18n.ts`
- Test: `packages/ui/src/lib/i18n/messages/workbench-terms.test.ts`

**Interfaces:**
- Consumes: Task 1 需要的 `gitlabRuns.guide.unknown` 与 `gitlabRuns.workbench.*` 键名。
- Produces: 所有字典键存在且翻译完整；后续组件直接 `t('gitlabRuns.workbench.x')`。

- [ ] **Step 1: 重写 6 个泄漏术语的旧键（15 个 locale 全改）**

英文新值：

| key | 新英文值 |
|---|---|
| `gitlabRuns.page.error.detail` | `The run record could not be read.` |
| `gitlabRuns.archive.delete.message` | `The session of issue #{iid} is deleted from this machine. Its temporary workspace is removed once no automation session of this run needs it. The run stays in the list.` |
| `gitlabRuns.archive.delete.worktreeFailed` | `The session is deleted, but its temporary workspace could not be removed` |
| `gitlabRuns.guide.missing-credential` | `The person who started this run has no bound account on this GitLab server. Bind one and reset the run, or a Developer replies /ai-take to take it over.` |
| `gitlabRuns.guide.label-events-unavailable` | `This GitLab server cannot confirm who added the label. Ask an administrator to check the server, then reset the run.` |
| `gitlabRuns.guide.worktree-missing` | `The temporary workspace this run needs is gone, so the feedback round cannot start from the reviewed branch. Reset the run to start over.` |

- [ ] **Step 2: 在 15 个 locale 的块尾按同一顺序追加 44 个新键**

英文原文（写入 `en`；其余 14 个 locale 写真实译文，值不得与英文相同）：

```
gitlabRuns.workbench.tab.workbench            Workbench
gitlabRuns.workbench.tab.history              History
gitlabRuns.workbench.updated                  Updated {time}
gitlabRuns.workbench.refresh                  Refresh
gitlabRuns.workbench.more                     More
gitlabRuns.workbench.age.waiting              Waiting {duration}
gitlabRuns.workbench.age.blocked              Blocked {duration}
gitlabRuns.workbench.age.active               This step {duration}
gitlabRuns.workbench.age.done                 Finished {time}
gitlabRuns.workbench.next                     Next: {guide}
gitlabRuns.workbench.stuckAt                  Stuck at {phase}
gitlabRuns.workbench.autoRetrying             Retrying automatically
gitlabRuns.workbench.movedToHistory           Moved to history
gitlabRuns.workbench.notInList                Not in this list
gitlabRuns.workbench.gone                     This run has left the list
gitlabRuns.workbench.empty.active             No runs in progress right now
gitlabRuns.workbench.empty.history            No finished runs yet
gitlabRuns.workbench.bindAccount              Bind an account
gitlabRuns.workbench.openSettings             Open settings
gitlabRuns.workbench.globalHint               Do not see a project? Check its GitLab connection.
gitlabRuns.workbench.now                      Now
gitlabRuns.workbench.todo.waiting             Approve the plan to start implementing; rejecting stops this run.
gitlabRuns.workbench.todo.active              Nothing to do; the automation is running.
gitlabRuns.workbench.todo.done                This run has finished; read its delivery report.
gitlabRuns.workbench.report                   Delivery report
gitlabRuns.workbench.report.implementation    Implementation
gitlabRuns.workbench.report.inComments        The evidence is in the issue comments.
gitlabRuns.workbench.report.none              This run left no delivery report.
gitlabRuns.workbench.sessions                 Sessions
gitlabRuns.workbench.detail.empty             Select a run on the left.
gitlabRuns.workbench.back                     Back to runs
gitlabRuns.workbench.conclusion.notAnIssue    Not an issue
gitlabRuns.workbench.conclusion.issueClosed   Issue closed
gitlabRuns.workbench.conclusion.mrOpened      MR opened
gitlabRuns.workbench.conclusion.noMr          No MR
gitlabRuns.workbench.filter.hasMr             Has MR
gitlabRuns.workbench.confirm.reveal           Show what will be posted
gitlabRuns.workbench.confirm.account          Act as
gitlabRuns.workbench.action.viewComments      View comments
gitlabRuns.workbench.error.insufficientAccess This account has no Developer access to this project. Use another account or ask an administrator.
gitlabRuns.workbench.error.accountUnbound     The account binding has expired. Bind the account again.
gitlabRuns.workbench.error.phaseMismatch      This run was already handled. The list has been refreshed.
gitlabRuns.workbench.error.timeout            The request timed out and its outcome is unknown. The list has been refreshed; check before trying again.
gitlabRuns.guide.unknown                      The run is blocked and the reason is unknown. Read the comments on GitLab.
```

`source-board.i18n.ts` 的 15 个 locale 块尾各追加一个键：

```
sourceBoard.gitlabRun.viewRun   View full run
```

- [ ] **Step 3: 写禁用词测试 `workbench-terms.test.ts`**

```ts
const SCANNED_GROUPS = [
  'gitlabRuns.workbench.', 'gitlabRuns.caption.', 'gitlabRuns.phase.',
  'gitlabRuns.action.', 'gitlabRuns.guide.', 'gitlabRuns.page.',
  'gitlabRuns.filter.', 'gitlabRuns.archive.delete.', 'gitlabRuns.detail.',
  'sourceBoard.gitlabRun.',
];
const BANNED = [/worktree/i, /ledger/i, /triggerer/i, /label[ -]events?/i, /instance/i];
const BANNED_CJK = [/运行台账/, /触发者/, /实例/, /标签事件/];
```

对 `gitlabRunsI18n` 的 15 个 locale 与 `sourceBoardI18n` 的 15 个 locale，逐键检查前缀匹配的值：英文正则对**所有**语言生效（英文技术词常被直接抄进其它语言）；`BANNED_CJK` 只对 `zh-CN` / `zh-TW` 生效。`workbench-terms.test.ts` 还需断言：每个 `gitlabRuns.workbench.*` 键在 15 个 locale 中都存在，且中文值不是英文原样。再加一条防拼写错误：`ageKeyOf` 的四个返回值、以及 `nextStepOf` 在 waiting/active/blocked/record-write-failed/未知原因五种输入下的 `key`，都必须 `in gitlabRunsI18n.en`。

- [ ] **Step 4: 跑 i18n 三个测试**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/lib/i18n/messages`
Expected: PASS（`gitlab-runs.i18n.test.ts`、`source-board.i18n.test.ts`、`workbench-terms.test.ts`）。若 `gitlab-runs.i18n.test.ts` 报键顺序不一致，说明某个 locale 的新键没有按英文顺序追加。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/lib/i18n/messages/gitlab-runs.i18n.ts packages/ui/src/lib/i18n/messages/source-board.i18n.ts packages/ui/src/lib/i18n/messages/workbench-terms.test.ts
git commit -m "feat(automation): add workbench copy and remove implementation terms"
```

---

### Task 3: store 记忆、入口动作与侧栏条目

**Files:**
- Modify: `packages/ui/src/stores/ui/types.ts`
- Modify: `packages/ui/src/stores/ui/initialState.ts`
- Modify: `packages/ui/src/stores/ui/navigationActions.ts`
- Modify: `packages/ui/src/components/session/sidebar/pages/useSidebarPages.ts`
- Modify: `packages/ui/src/components/layout/MainLayout.tsx`
- Modify: `packages/ui/src/stores/useSessionDisplayStore.ts`
- Modify: `packages/ui/src/stores/useSessionDisplayStore.test.ts`（版本断言 + 新迁移用例）
- Modify: `packages/ui/src/components/session/sidebar/projects/SessionProjectScroller.tsx:441-442`
- Modify: `packages/ui/src/components/ui/CommandPalette.tsx:250`
- Test: `packages/ui/src/stores/ui/automationWorkbench.test.ts`（新建）
- Test: `packages/ui/src/components/session/sidebar/pages/SidebarPageRow.test.tsx`

**Interfaces:**
- Consumes: 现有 `gitlabRunsPageProjectId` 作为“打开标记 + 范围”。
- Produces:

```ts
// types.ts
export type AutomationWorkbenchTab = 'workbench' | 'history';
export type AutomationWorkbenchMemory = {
  tab: AutomationWorkbenchTab;
  selectedKey: string | null;
  scrollTop: number;
  lastScope: string | null;   // 上次范围：项目 id 或 '__all__'
  lastProjectId: string | null; // 供“本项目”切换，切到全局后仍记得
  removedSessionIds: string[];
};
// UIStore 新增字段
automationWorkbenchMemory: AutomationWorkbenchMemory;
// UIStore 新增动作
openAutomationWorkbench: (options?: { scope?: string | null; selectedKey?: string | null }) => void;
closeAutomationWorkbench: (options?: { clearMemory?: boolean }) => void;
setAutomationWorkbenchScope: (scope: string) => void;
setAutomationWorkbenchMemory: (patch: Partial<AutomationWorkbenchMemory>) => void;
```

语义（测试逐条固定）：
- `openAutomationWorkbench()`：`scope = options.scope ?? memory.lastScope ?? '__all__'`；`selectedKey` 在 options 显式给出时覆盖，否则沿用记忆；写入 `lastScope`；scope 是真实项目 id 时同时写 `lastProjectId`；把 `gitlabRunsPageProjectId` 设为该 scope，并执行与旧 `setGitlabRunsPageProjectId` 相同的互斥关闭。
- `closeAutomationWorkbench({clearMemory:true})`（默认）：仅当 `gitlabRunsPageProjectId !== null` 时生效；置空并重置记忆。
- `closeAutomationWorkbench({clearMemory:false})`：仅置空，记忆保留；未打开时什么都不做。
- `setAutomationWorkbenchScope(scope)`：设置打开字段与 `lastScope`/`lastProjectId`，清空 `selectedKey`；`tab` 不变。
- `setAutomationWorkbenchMemory(patch)`：浅合并。
- 记忆**不进入** `persistence.ts` 的 `partialize`，刷新即失效。

- [ ] **Step 1: 写 store 测试（happy-dom 先行，沿用 `SidebarPageRow.test.tsx:7-28` 的安装器）**

断言：默认 `lastScope:null`；`open()` → `'__all__'`；`setScope('p1')` → `lastProjectId:'p1'`；`close(false)` 后 `open()` 恢复 `'p1'` 与选中；`close(true)` 后 `open()` 回到 `'__all__'` 且无选中；未打开时 `close(true)` 不清记忆。

- [ ] **Step 2: 跑测试确认失败**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/stores/ui`
Expected: FAIL，`openAutomationWorkbench is not a function`。

- [ ] **Step 3: 实现 store、侧栏与入口**

- `initialState.ts`：加 `createInitialAutomationWorkbenchMemory()` 与默认值；把字段加入 `Pick` 列表。
- `navigationActions.ts`：加入 4 个动作；`openAutomationWorkbench` 复制 `setGitlabRunsPageProjectId` 的互斥关闭写法。`setGitlabRunsPageProjectId` **暂留**，因为旧 `GitlabRunsPanel` 与归档页还在用它；Task 11 重写面板后删除。
- `useSidebarPages.ts`：`BuiltinPageId` 改 `'automation-runs'`；标签 `t('gitlabRuns.page.title')`；`open` 取 `gitlabRunsPageProjectId !== null`；toggle 为“打开 → `closeAutomationWorkbench({clearMemory:true})`，关闭 → `openAutomationWorkbench()`”。
- `useSessionDisplayStore.ts`：`version` 12 → 13；`migrateSessionDisplayState` 里 `version < 13` 时把 `pageOrder` / `hiddenPages` 中的 `'automation-sessions'` 映射为 `'automation-runs'`。同步改 `useSessionDisplayStore.test.ts:124` 的版本断言为 13，并加一条迁移用例：`migrateSessionDisplayState({ pageOrder:['automation-sessions'], hiddenPages:['automation-sessions','archive'] }, 12)` 返回 `{ pageOrder:['automation-runs'], hiddenPages:['automation-runs','archive'] }`。
- `SessionProjectScroller.tsx` 与 `CommandPalette.tsx`：改调 `openAutomationWorkbench({ scope: project.id })`。
- `MainLayout.tsx`：Cmd+W 的 close-tab 目标改为 `closeAutomationWorkbench({clearMemory:true}); closeMainSurfaces();`；session 变化仍只 `closeMainSurfaces()`（记忆保留）。此时 `isAutomationSessionsPageOpen` 分支保持不动，Task 5 删除。

- [ ] **Step 4: 更新侧栏测试**

`SidebarPageRow.test.tsx`：把第 57、90、93 行三处期望数组里的 `'Automation sessions'` 全部改为 `'Automation runs'`；`renderPages` 里为 `automation-runs` 行补一条“点开 → `gitlabRunsPageProjectId === '__all__'`，再点 → null”的断言。

- [ ] **Step 5: 跑 store 与侧栏测试**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/stores packages/ui/src/components/session/sidebar/pages`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/stores/ui/types.ts packages/ui/src/stores/ui/initialState.ts packages/ui/src/stores/ui/navigationActions.ts packages/ui/src/stores/ui/automationWorkbench.test.ts packages/ui/src/stores/useSessionDisplayStore.ts packages/ui/src/stores/useSessionDisplayStore.test.ts packages/ui/src/components/session/sidebar/pages/useSidebarPages.ts packages/ui/src/components/session/sidebar/pages/SidebarPageRow.test.tsx packages/ui/src/components/layout/MainLayout.tsx packages/ui/src/components/session/sidebar/projects/SessionProjectScroller.tsx packages/ui/src/components/ui/CommandPalette.tsx
git commit -m "feat(automation): make the runs workbench the sidebar entry and keep its session memory"
```

---

### Task 4: 看板只读摘要、移除内嵌 runs tab

**Files:**
- Modify: `packages/ui/src/components/sourceBoard/SourceBoardGitlabRun.tsx`（整体重写）
- Modify: `packages/ui/src/components/sourceBoard/SourceBoardView.tsx`
- Modify: `packages/ui/src/components/sourceBoard/boardRepository.ts:34-54`
- Modify: `packages/ui/src/components/sourceBoard/boardRepository.test.ts:191-217`
- Modify: `packages/ui/src/stores/useSourceBoardStore.ts:14-19,48-52`
- Delete: `packages/ui/src/components/gitlab-runs/SessionTrail.tsx`
- Delete: `packages/ui/src/components/gitlab-runs/GitlabRunsPanel.embedded.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `nextStepOf`、Task 3 的 `openAutomationWorkbench`、Task 2 的 `sourceBoard.gitlabRun.viewRun`。
- Produces: 看板卡片只读；`SourceBoardTab` 不再含 `'runs'`；持久化的 `runs` tab 自动回落为 `repository`。

- [ ] **Step 1: 更新 `boardRepository.test.ts`**

把 `keeps a chosen runs tab...` 改为：

```ts
test('retires the runs tab and keeps the repository list', () => {
  // `runs` is no longer a board tab; a stored choice was already coerced to
  // `repository` by the store, and the resolver only sees repository/tracker.
  expect(tab({ chosen: 'repository', hasRepository: true })).toBe('repository');
});
```
并删除 `boardRepository.ts` 里的 `chosen === 'runs'` 分支；`useSourceBoardStore.ts` 的 `SourceBoardTab` 去掉 `'runs'`，`isSourceBoardTab` 同步去掉。

- [ ] **Step 2: 重写 `SourceBoardGitlabRun.tsx`**

保留：`useGitlabRuns(directory, { pollWhileActive: true })`、按 `iid`/`mrIid` 选 run、`isActiveRun` 过滤。
删除：`useRunAccounts`、`requestRunAction`、`useSessionUIStore` 的写操作按钮、`RunRail`、`SessionTrail`、`busy`、`toast`、`Button`、`RunAction`。
渲染（`div` 内）：

1. `sourceBoard.gitlabRun.title` + `t(phaseLabelKey(phase))` + `formatAge(run.since ?? run.updatedAt)`。
2. `nextStepOf(run)` 的单行文案（`line-clamp-1`），键来自 Task 1。
3. `run.sessionId` 存在时的“打开会话”按钮（`setCurrentSession`）。
4. “查看完整运行”按钮：

```ts
useUIStore.getState().openAutomationWorkbench({
  scope: run.projectEntryId ?? '__all__',
  selectedKey: run.key,
});
```

- [ ] **Step 3: 从 `SourceBoardView.tsx` 删除 runs tab**

删除 `GitlabRunsPanel` import、`onSelectRuns` prop 与其传参、`runsTab`/`runsView`、`kindItems` 里的 runs 项、`kindSwitch` 的 `id === 'runs'` 分支、移动端与桌面端所有 `runsView` 三元分支，以及 `tab === 'runs'` 的比较。

- [ ] **Step 4: 跑看板测试与类型检查**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/sourceBoard`
Expected: PASS。
Run: `bun run --cwd packages/ui type-check`
Expected: 无错误。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/sourceBoard/SourceBoardGitlabRun.tsx packages/ui/src/components/sourceBoard/SourceBoardView.tsx packages/ui/src/components/sourceBoard/boardRepository.ts packages/ui/src/components/sourceBoard/boardRepository.test.ts packages/ui/src/stores/useSourceBoardStore.ts
git rm packages/ui/src/components/gitlab-runs/SessionTrail.tsx packages/ui/src/components/gitlab-runs/GitlabRunsPanel.embedded.test.tsx
git commit -m "refactor(automation): make the board a read-only run summary"
```

---

### Task 5: 删除归档页与归档 store 状态

**Files:**
- Delete: `packages/ui/src/components/gitlab-runs/AutomationSessionsView.tsx`
- Delete: `packages/ui/src/components/gitlab-runs/AutomationSessionsView.delete.test.tsx`（Task 7 用 `RunSessions.delete.test.tsx` 重建）
- Modify: `packages/ui/src/stores/ui/types.ts`（删 `isAutomationSessionsPageOpen`、`automationSessionsPageOpenCount`、`setAutomationSessionsPageOpen`）
- Modify: `packages/ui/src/stores/ui/initialState.ts`（删字段与 Pick 项）
- Modify: `packages/ui/src/stores/ui/navigationActions.ts`（删动作；12 处互斥写入里的 `isAutomationSessionsPageOpen: false` 一并删掉）
- Modify: `packages/ui/src/components/layout/MainLayout.tsx`（删 `loadAutomationSessionsView`、selector、`isSurfacePageOpen` 项、`OnDemand` 行）

**Interfaces:**
- Consumes: Task 3 的侧栏入口已经不再指向归档页。
- Produces: 归档 surface 与其状态完全消失；`automationSessionRemoval.ts` 仍保留给 Task 7。

- [ ] **Step 1: 删除文件与字段**

按 Files 清单删除。注意 `closeMainSurfaces` 的条件与写入对象、`isChatCoveredByPage` 不涉及该字段，无需改。

- [ ] **Step 2: 类型检查与侧栏测试**

Run: `bun run --cwd packages/ui type-check`
Expected: 无错误（若还有引用，逐个清掉）。
Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/session/sidebar/pages packages/ui/src/stores/ui`
Expected: PASS。

- [ ] **Step 3: 提交**

```bash
git add packages/ui/src/stores/ui/types.ts packages/ui/src/stores/ui/initialState.ts packages/ui/src/stores/ui/navigationActions.ts packages/ui/src/components/layout/MainLayout.tsx
git rm packages/ui/src/components/gitlab-runs/AutomationSessionsView.tsx packages/ui/src/components/gitlab-runs/AutomationSessionsView.delete.test.tsx
git commit -m "refactor(automation): retire the automation session archive"
```

---

### Task 6: 列表与行

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/RunRow.tsx`
- Create: `packages/ui/src/components/gitlab-runs/workbench/RunList.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/RunList.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `stateOf`、`sortRunsOfGroup`、`isAutoRetrying`、`nextStepOf`、`ageKeyOf`、`formatDuration`、`actionsOf`、`labelChangeOf` 之外的展示数据；Task 2 的键。
- Produces:

```ts
export const RunRow: React.FC<{
  run: Run;
  state: RunState;
  now: number;
  selected: boolean;
  showProject: boolean;
  projectLabel: string;
  accountCount: number;
  onSelect: () => void;
  onIntent: (run: Run, intent: RunIntent) => void;
  onOpenSession: (run: Run, sessionId: string) => void;
  onBindAccount: () => void;
}>;

export const RunList: React.FC<{
  runs: readonly Run[];           // 已按搜索/项目筛过的 run；done 由本组件忽略
  now: number;
  showProject: boolean;
  projectLabelOf: (run: Run) => string;
  selectedKey: string | null;
  accountCountOf: (run: Run) => number;
  onSelect: (key: string) => void;
  onIntent: (run: Run, intent: RunIntent) => void;
  onOpenSession: (run: Run, sessionId: string) => void;
  onBindAccount: () => void;
}>;
```

搜索框与项目下拉属于页头共用区，由 Task 11 的壳渲染；过滤用 Task 1 的 `filterRuns`。

- [ ] **Step 1: 写失败测试（`renderToStaticMarkup`，行组件无 hooks 依赖）**

`RunList.test.tsx`：
- 三分组顺序 waiting → blocked → active；组标题带数量；空组无标题。
- 等待你按 `since` 升序；阻塞按 `updatedAt` 降序；进行中按 `since` 升序。
- `record-write-failed`：出现在已阻塞组末尾、文本 `Retrying automatically`、**不含**任何按钮文本（`Approve`/`Reset`/`Take over`/`Cancel run`/`Bind an account`），且组标题数量只数真正的阻塞。
- 只有 `record-write-failed` 时组标题仍出现且计数为 `0`（Review Focus #5）。
- 全局范围显示项目 chip（`title={run.origin}`）；单项目范围不显示。
- 行第 3 行：等待你/已阻塞有 `Next:`；进行中不渲染 `Next:`，有 `run.sessionId` 时渲染 `Open session`；`sessionId:null` 时不渲染该行。
- 阻塞行显示 `Stuck at <phase>`；`blockedFrom:null` 时不渲染这段（Review Focus #1 的展示面）。
- `issueUrl:null` 时“Issue #5”链接不渲染；`mrUrl:null` 时 `MR !` 不渲染。
- 主操作是 `RunAction` 且 `accountCount===0` 时只显示 `Bind an account`；等待你行的 `Reject`、阻塞行的 `Reset`、进行中行的 `Cancel run` 都不得出现；外链 `open-issue` 仍可出现。
- 进行中行的 `More` 展开后只有 `Cancel run`，并且它是唯一写操作（没有主/次按钮）。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/ui/src/components/gitlab-runs/workbench/RunList.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `RunRow.tsx`**

- 根节点用 `<div role="button" tabIndex={0}>`（**不能**用 `<button>` 包链接/按钮）；`onClick` 选中，`onKeyDown` 处理 Enter/Space。
- 行内 `<a>`、操作按钮、`<details>` 的 `onClick` 都 `stopPropagation()`。
- 三行结构按设计 5。
- 动作：主/次操作按 `actionsOf(run)` 渲染，`onIntent` 上报；`accountCount === 0` 时**丢弃全部 `RunAction` intent**（primary/secondary/more），主操作位置只渲染 `Bind an account`，外链 intent（`open-issue` / `view-comments`）仍然显示。
- 状态点颜色：waiting → warning，blocked → error，active → info，done → success；`record-write-failed` 用中性 `text-muted-foreground`。
- “更多”：`actionsOf(run).more` 非空时渲染 `<details><summary>{t('gitlabRuns.workbench.more')}</summary>…</details>`，条目为 `t('gitlabRuns.action.cancelRun')`，点击 `stopPropagation` 后 `onIntent(run, 'cancel')`。`more` 为空时不渲染。

- [ ] **Step 4: 实现 `RunList.tsx`**

- 忽略 `done`（历史 tab 负责）。
- 分组与计数用 `sortRunsOfGroup`；`blockedReal` 与 `retrying` 分开；`retrying` 渲染在 blocked 组末尾。
- 组标题：`caption.waiting` / `caption.blocked` / `caption.active`；有实际成员才渲染，数量为 0 时不显示数字。

- [ ] **Step 5: 跑测试**

Run: `bun test packages/ui/src/components/gitlab-runs/workbench/RunList.test.tsx`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/workbench/RunRow.tsx packages/ui/src/components/gitlab-runs/workbench/RunList.tsx packages/ui/src/components/gitlab-runs/workbench/RunList.test.tsx
git commit -m "feat(automation): group runs by what the operator has to do"
```

---

### Task 7: 会话折叠区与删除

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/RunSessions.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/RunSessions.delete.test.tsx`

**Interfaces:**
- Consumes: `sessionTrailOf`、`clockOf`、`phaseLabelKey`、`SessionDot`（`RunRail.tsx`）、`removeAutomationSession`、`automationSessionRemoval` 的类型、Task 2 的 `archive.delete.*` 新文案。
- Produces:

```ts
export const RunSessions: React.FC<{
  run: Run;
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
  onOpenSession: (sessionId: string) => void;
}>;
```

- [ ] **Step 1: 把旧删除测试改写成 `RunSessions.delete.test.tsx`**

保留 `AutomationSessionsView.delete.test.tsx` 的 happy-dom 安装器、`removeProjectWorktree` / `useConfirmDialog` mock 和 spy。改动：不 mock `useGitlabRuns` / `useRunAccounts`，直接：

```tsx
<RunSessions
  run={target}
  runs={[target]}
  projects={[{ id: 'project-1', path: '/repo' }]}
  removedSessionIds={new Set()}
  onSessionRemoved={(id) => removed.push(id)}
  onOpenSession={() => undefined}
/>
```

断言：目录来自 `run.worktreePath`、`deleteSessions(['ses-stage'])`、成功 toast、`removed` 收到 id；再用 `removedSessionIds={new Set(['ses-stage'])}` 重渲染，断言 `Deleted` 出现且删除按钮消失。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/ui/src/components/gitlab-runs/workbench/RunSessions.delete.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `RunSessions.tsx`**

- 行：阶段名、`clockOf(at)`、当前会话的 `SessionDot`（`session.sessionId === run.sessionId ? run.sessionStatus : null`）、打开按钮、删除按钮（`aria-label` 含 `#{iid}`）。
- 删除流程照抄 `AutomationSessionsView.tsx:78-113`：`useConfirmDialog` → `removeAutomationSession` → 成功/失败 toast；`removedSessionIds` 由 props 提供，成功后调 `onSessionRemoved`；`removingSessionIds` 留在组件内。
- 已删除的行：`line-through` + `archive.deleted` 文案，不可点。

- [ ] **Step 4: 跑测试**

Run: `bun test packages/ui/src/components/gitlab-runs/workbench/RunSessions.delete.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/workbench/RunSessions.tsx packages/ui/src/components/gitlab-runs/workbench/RunSessions.delete.test.tsx
git commit -m "feat(automation): keep run sessions and their cleanup in the workbench"
```

---

### Task 8: 交付报告与详情面板

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/RunReport.tsx`
- Create: `packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/RunReport.test.tsx`
- Rename: `packages/ui/src/components/gitlab-runs/RunDetail.layout.test.tsx` → `workbench/RunDetailPane.layout.test.tsx`（`git mv`）
- Rename: `packages/ui/src/components/gitlab-runs/RunDetail.record.test.tsx` → `workbench/RunDetailPane.record.test.tsx`（`git mv`）
- Modify: `packages/ui/src/components/gitlab-runs/useRunFiles.ts`（`export type ChangedFile`）

**Interfaces:**
- Consumes: `RunRail`、`useRunFiles`、Task 1 的 `stateOf/actionsOf/ageKeyOf/formatDuration/nextStepOf/commentUrlOf`、Task 7 的 `RunSessions`。
- Produces:

```ts
export const RunReport: React.FC<{
  run: Run;
  files: readonly ChangedFile[];   // useRunFiles 的返回类型
  filesLoading: boolean;
  onOpenSession: (sessionId: string) => void;
}>;

export const RunDetailPane: React.FC<{
  run: Run;
  projectLabel: string;
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  tab: WorkbenchTab;
  onSelectTab: (tab: WorkbenchTab) => void;
  accountCount: number;
  now: number;
  stacked: boolean;
  onBack: () => void;
  onIntent: (run: Run, intent: RunIntent) => void;
  onBindAccount: () => void;
  onOpenSession: (sessionId: string) => void;
  onOpenSettings: () => void;
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
}>;
```

- [ ] **Step 1: 写 `RunReport.test.tsx`（静态渲染）**

- 五段全有数据 → 五个标题都出现（`Requirements and design`、`Implementation`、`Code review report`、`Impact analysis`、`Test verification`）。
- 只有 triage → 其它段落标题不出现，也不出现 `None`。
- `triage:null && triageVerdict:'valid'` → 出现 `Valid` 与 `The evidence is in the issue comments.`。
- 五段全空 → 出现 `This run left no delivery report.`，且不出现任何段落标题。
- 变更文件列表显示 `+n`/`−n`。

- [ ] **Step 2: 实现 `RunReport.tsx`**

五段按设计 7.3；每段在无数据时返回 `null`。沿用旧 `RunDetail.tsx:237-379` 的字段与 i18n 键（`detail.triage.*`、`detail.plan.*`、`detail.review.*`、`detail.impact.*`、`detail.tests.*`、`detail.evidence.*`、`detail.files.total`、`detail.added/modified`）。`RunReport` 只渲染内容，折叠由 `RunDetailPane` 用 `<details open={state === 'done'}>` 包裹。

同时把 `useRunFiles.ts` 的 `type ChangedFile` 改为 `export type ChangedFile`，供 `RunReport` 的 props 使用。

- [ ] **Step 3: 写 `RunDetailPane` 测试（改写两个旧测试文件）**

两个文件先 `git mv` 到 `workbench/` 并改名为 `RunDetailPane.layout.test.tsx` / `RunDetailPane.record.test.tsx`；测试里 `mock.module('../useRunFiles', …)` 与 `mock.module('./RunSessions', …)`（返回 `null`），避免静态渲染拉起删除流程。

`RunDetailPane.layout.test.tsx` 保留分支断言：`title="${branch}"`、`>${branch}</code>`；删除账号徽章断言（账号改到确认框），改为断言固定头含标题、`#1`、项目名、状态 pill、`Delivery note`。
`RunDetailPane.record.test.tsx` 保留 `Delivery note` 有/无两条。
再补：
- 派生结束（`blocked + not-an-issue + issueState.closed`）：状态 pill 显示 `Done` 且同一行含 `Not an issue`。
- waiting 状态：`Approve` + `Reject` 可见；`Now` 段出现 `Approve the plan to start implementing; rejecting stops this run.`。
- `accountCount:0` 且 primary 是 `RunAction`：出现 `Bind an account`，不出现 `Approve`。
- `record-write-failed`：不出现任何动作按钮，出现 `Retrying automatically`。
- `tab:'workbench'` 但 run 是 done：出现 `Moved to history` chip。
- 五段全空的 done run：折叠区展开并显示 `This run left no delivery report.`。

- [ ] **Step 4: 实现 `RunDetailPane.tsx`**

- 固定头：返回（`stacked` 时）/ 标题 / `#iid` / 项目名 / 状态 pill + `ageKeyOf` 文案 / 事实行（kind、Issue、MR、branch、Delivery note）。`conclusionOf(run)==='not-an-issue'` 时 pill 追加 `· {t('gitlabRuns.workbench.conclusion.notAnIssue')}`。
- `Now`：一句话状态（waiting/blocked/active/done 用 `ageKeyOf` + 阶段名组合）、`RunRail`、`todo.waiting|active|done` 或阻塞的完整 `guideKey` 文案。
- 按钮按 `actionsOf` 渲染并上报 `onIntent`；`accountCount === 0` 时丢弃全部 `RunAction` intent（primary/secondary/more），主操作位置只渲染 `Bind an account`，外链 intent 保留。
- 折叠区：`RunReport`（`<details open={state==='done'}>`）+ `RunSessions`（`<details open>`）。
- 去掉六段锚点导航与五张摘要卡。
- 受限账号/多账号不再在头部解释，全部交给确认框。

- [ ] **Step 5: 跑测试**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs`
Expected: PASS（旧 `RunDetail.tsx` 仍在，但两个测试已指向新面板；`runModel`、`polling`、`automationSessionRemoval` 不受影响）。

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/workbench/RunReport.tsx packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.tsx packages/ui/src/components/gitlab-runs/workbench/RunReport.test.tsx packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.layout.test.tsx packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.record.test.tsx packages/ui/src/components/gitlab-runs/useRunFiles.ts
git add -u packages/ui/src/components/gitlab-runs/RunDetail.layout.test.tsx packages/ui/src/components/gitlab-runs/RunDetail.record.test.tsx
git commit -m "feat(automation): read a run as Now plus a delivery report"
```

---

### Task 9: 确认框、账号选择与错误映射

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/AccountChoice.tsx`
- Create: `packages/ui/src/components/gitlab-runs/workbench/ActionDialog.tsx`
- Create: `packages/ui/src/components/gitlab-runs/workbench/useRunActionRequest.ts`
- Test: `packages/ui/src/components/gitlab-runs/workbench/ActionDialog.test.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/useRunActionRequest.test.tsx`（纯函数 `actionErrorKeyOf` 已在 Task 1 覆盖；这里测目录解析失败与重试刷新）

**Interfaces:**
- Consumes: `useRunAccounts`、`requestRunAction`、`runActionKind`、`runActionCommand`、`runActionKind`、Task 1 的 `labelChangeOf` / `actionErrorKeyOf`、Task 2 的 `confirm.*` / `error.*` 键。
- Produces:

```ts
export type AccountOption = { accountId: string; username: string };
/** `useRunAccounts` 返回值的结构子集，避免组件层依赖身份模块的具体类型。 */
export type RunAccount = { reference: { accountId: string }; username: string };

export const AccountChoice: React.FC<{
  options: readonly AccountOption[];
  value: string;
  onChange: (accountId: string) => void;
  label: string;
}>;

export type PendingRunAction = { run: Run; action: RunAction; kind: 'comment' | 'labels' };

export const ActionDialog: React.FC<{
  pending: PendingRunAction | null;
  accounts: readonly AccountOption[];
  accountId: string | null;
  submitting: boolean;
  onAccountChange: (accountId: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}>;

export const useRunActionRequest: (options: {
  projects: readonly ProjectEntry[];
  fallbackProject: ProjectEntry | null;
  accountsFor: (origin: string) => readonly RunAccount[];
  onRefresh: () => void;
}) => {
  request: (run: Run, action: RunAction) => void;
  dialog: React.ReactNode;
};
```

- [ ] **Step 1: 写 `ActionDialog.test.tsx`（静态渲染）**

- `accounts.length > 1`：出现账号 `<select>`，`label` 为 `Act as`，选项是 `@a` / `@b`。
- `accounts.length === 1`：不渲染选择器。
- 展开 `Show what will be posted`：评论动作出现 `/ai-approve`；`reset` 出现 `+ ai-ready` 与 `− ai-blocked`；`cancel` 出现 `+ ai-blocked` 与 `− ai-working`。
- 描述文案含 `as @a`（`confirm.comment` 的 `{account}` 被替换）。
- `submitting` 时确认按钮 disabled。

- [ ] **Step 2: 实现三个文件**

- `AccountChoice`：原生 `<select>`，`aria-label={label}`。
- `ActionDialog`：`Dialog` + 标题为动作标签（`actionLabel` 映射，沿用 `GitlabRunsPanel.tsx:230-236`）+ `DialogDescription` 用 `confirm.comment|labels`；`<details>` 的 summary 是 `workbench.confirm.reveal`，内容为命令或标签增删。
- `useRunActionRequest`：模块级 `const accountByHost = new Map<string, string>()` 记住每个实例的账号；`request` 取 `accountsFor(run.origin)`，为空则不打开（调用方已用 `accountCount` 把按钮换成绑定入口）；`submit` 时：
  - `const project = projects.find(p => p.id === pending.run.projectEntryId) ?? fallbackProject;`
  - 没有 project → `toast.error(t('gitlabRuns.page.error.detail'))` 并 `onRefresh()`，**不提交**（Review Focus #2）。
  - `await requestRunAction({directory: project.path, key, action, accountId})`；成功后记账号、关框、`onRefresh()`；失败后 `toast.error(t(actionErrorKeyOf(failure) ?? 'gitlabRuns.page.error.detail'), { description: mapped ? undefined : message })`、关框、`onRefresh()`。

- [ ] **Step 3: 写 `useRunActionRequest.test.tsx`**

happy-dom 下渲染一个最小宿主组件使用该 hook，mock `requestRunAction`：
- `projectEntryId:null` 且 `fallbackProject:null` 时不调用请求、给出错误 toast（Review Focus #2）。
- 成功时调用参数为 `{directory: project.path, key, action, accountId}`。
- 失败时刷新被调用。
- 多账号时默认取上一个同实例的账号（连续两次 request，第二个 run 同 origin 时 `accountId` 相同）。

- [ ] **Step 4: 跑测试**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/workbench/AccountChoice.tsx packages/ui/src/components/gitlab-runs/workbench/ActionDialog.tsx packages/ui/src/components/gitlab-runs/workbench/useRunActionRequest.ts packages/ui/src/components/gitlab-runs/workbench/ActionDialog.test.tsx packages/ui/src/components/gitlab-runs/workbench/useRunActionRequest.test.tsx
git commit -m "feat(automation): confirm actions with an account choice and mapped errors"
```

---

### Task 10: 历史 tab

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/HistoryTab.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/HistoryTab.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `stateOf`、`conclusionOf`、`completionAt`、排序；Task 2 的 `conclusion.*` / `filter.hasMr` / `empty.history` / `age.done` 键。
- Produces:

```ts
export type HistoryFilter = 'all' | 'not-an-issue' | 'has-mr' | 'no-mr';

export const HistoryTab: React.FC<{
  runs: readonly Run[];           // 已按搜索/项目筛过的 run
  showProject: boolean;
  selectedKey: string | null;
  projects: readonly ProjectEntry[];
  onSelect: (key: string) => void;
}>;
```

- [ ] **Step 1: 写失败测试（静态渲染）**

- 只列 `stateOf === 'done'`；按 `completionAt` 倒序。
- 结论文案：非问题 → `Not an issue`；`mrUrl + closed` → `Issue closed`；`mrUrl + issueState:null` → `MR opened`（Review Focus #6）；无 MR → `No MR`。
- 筛选互斥：`not-an-issue` 优先于 `has-mr`/`no-mr`；`has-mr` 只含有 `mrUrl` 的；`no-mr` 只含无 MR 的。
- 行内 `完成于` 用 `age.done`；有 MR 时给链接；不出现 `Merged`。
- 空历史显示 `No finished runs yet`，没有引导按钮。
- 有 `recordPath && projectDirectory` 时出现 `Delivery note` 链接。

- [ ] **Step 2: 实现 `HistoryTab.tsx`**

- 行结构与 RunRow 类似，但根节点是 `<div role="button">`，字段按设计 5 的历史行。
- 结论筛选条：`filter.all`、`workbench.conclusion.notAnIssue`、`workbench.filter.hasMr`、`workbench.conclusion.noMr`。
- `Delivery note` 点击 `useUIStore.getState().openContextFile(projectDirectory, recordPath)`。

- [ ] **Step 3: 跑测试**

Run: `bun test packages/ui/src/components/gitlab-runs/workbench/HistoryTab.test.tsx`
Expected: PASS。

- [ ] **Step 4: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/workbench/HistoryTab.tsx packages/ui/src/components/gitlab-runs/workbench/HistoryTab.test.tsx
git commit -m "feat(automation): list finished runs with provable conclusions"
```

---

### Task 11: 工作台壳、页头与接线

**Files:**
- Create: `packages/ui/src/components/gitlab-runs/workbench/WorkbenchHeader.tsx`
- Create: `packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.tsx`
- Test: `packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.test.tsx`
- Modify: `packages/ui/src/components/gitlab-runs/GitlabRunsPanel.tsx`（改为渲染 `AutomationWorkbench`，删除 `embedded`/`directory`/`projectId` props）
- Modify: `packages/ui/src/stores/ui/types.ts`、`packages/ui/src/stores/ui/navigationActions.ts`（删除已无调用者的 `setGitlabRunsPageProjectId`）
- Delete: `packages/ui/src/components/gitlab-runs/RunDetail.tsx`

**Interfaces:**
- Consumes: Task 3 的 store 动作与记忆；Task 6/7/8/9/10 的组件；`useGitlabRuns`、`useRunAccounts`、`useProjectsStore`、`useUIStore`。
- Produces: 唯一的工作台页面；`GitlabRunsPanel` 仍是 MainLayout 的加载入口。

- [ ] **Step 1: 写壳测试 `AutomationWorkbench.test.tsx`**

mock `@/components/gitlab-runs/useGitlabRuns` 与 `@/components/gitlab-runs/useRunAccounts`，并 mock `./RunSessions`（避免删除流程进静态渲染）。静态断言：
- 项目范围：bot invalid → 横幅；`runs:[]` `notBound:true` → `This project is not connected to GitLab.`（现有 `gitlabIssue.error.notGitlab`）。
- 全局范围：显示 `Do not see a project? Check its GitLab connection.` + `Open settings`；不显示 bot 横幅。
- 读取失败：错误条在列表之上，含 `Retry`。
- 三分组都空且有历史 → `No runs in progress right now`；三分组都空且无历史 → `No runs yet` + `Add the ai-ready label...` + `Bind an account`。
- 作用域项目已被删除（`gitlabRunsPageProjectId:'gone'` 不在 projects 里）→ 不抛错，显示 `No runs yet` 或未连接态（Review Focus #4）。
- happy-dom：记忆恢复 —— 先 `useProjectsStore.setState({ projects: [{ id: 'p1', path: '/repo' }] })`，再 `useUIStore.getState().openAutomationWorkbench({scope:'p1', selectedKey:'run-1'})`，把记忆 tab 设为 `'history'`，渲染后断言历史 tab 被选中且详情显示 `run-1`；finally 复原两个 store。
- happy-dom：选中项从台账消失 → 记忆 `selectedKey` 变 null 并出现 `This run has left the list` toast。

每个用例结束都要 `useUIStore.setState(初始快照)` 复原，store 是模块单例。

- [ ] **Step 2: 实现 `WorkbenchHeader.tsx`**

```ts
export const WorkbenchHeader: React.FC<{
  scope: 'global' | 'project';
  projectLabel: string;
  canUseProject: boolean;
  projectScopeId: string | null;
  onScopeChange: (scope: string) => void;
  updatedLabel: string;
  onRefresh: () => void;
  onClose: () => void;
  showGlobalHint: boolean;
  onOpenSettings: () => void;
}>;
```

一行：标题 `page.title`、范围切换（`page.scope.project` / `page.scope.global`，`canUseProject` 为 false 时禁用“本项目”）、`updated`、刷新（`workbench.refresh`）、关闭（`page.close`）。全局范围下方低强调 `globalHint` + `workbench.openSettings` 链接。

- [ ] **Step 3: 实现 `AutomationWorkbench.tsx`**

- 读取 `gitlabRunsPageProjectId`；`scope` 为 `'__all__'` 或项目 id。**项目 id 存在但不在 `useProjectsStore` 里时，不挂载 `WorkbenchBody`**（否则 `directory=null` 会被 `useGitlabRuns` 当成全局读取），改为渲染无数据的未连接态：标题 + 关闭 + `gitlabIssue.error.notGitlab`（Review Focus #4）。组件分层：`AutomationWorkbench` 只做作用域解析与分支；`WorkbenchBody` 持有数据 hooks、页头、列表与详情。
- 外层 `<WorkbenchBody key={gitlabRunsPageProjectId}>`：scope 变化时重挂载，避免旧列表触发“已离开列表”。
- 数据：`useGitlabRuns(directory, { includeDone: projectId === null })`；`useRunAccounts()`。
- 本地状态：`query`、`projectFilter`、`layout`（`ResizeObserver` + `layoutOf`，未测量时按 `split`）、`lastUpdated`（`runs` 变化时 `Date.now()`）、`useDurationTickerNow(true)` 驱动年龄与更新时间。
- 共用筛选行（列表头）：搜索框（`filter.search`）+ 全局范围的项目 `<select>`（选项来自 `allRuns` 的 `projectEntryId`，按 `projectLabelOf` 排序）；`visible = filterRuns(allRuns, { query, projectFilter, projectLabelOf })`，两个 tab 都用它。
- 分栏：`split` 时 `flex`，列表 `w-2/5 min-w-[440px]`、详情 `flex-1`（约 40/60），固定比例、不做拖拽；`stacked` 时整页二选一。
- 空态优先级：`visible.length === 0 && query.trim()` → `filter.empty`；否则工作台 tab 内三分组为空 → 有历史显示 `empty.active`，无历史显示引导（`page.empty.title` + `page.empty.description` + `bindAccount` / `openSettings` 按钮）；历史 tab 空 → `empty.history`。
- 记忆：初始 `tab/selectedKey/scrollTop` 来自 store；tab 条（`workbench.tab.workbench` / `workbench.tab.history`）切换、选中、滚动都写回 `setAutomationWorkbenchMemory`；`scrollTop` 写回用 `onScroll`，挂载后恢复一次。
- 选中项在所有 `runs` 中查找（不限 tab）；`runs !== null && !loading && !error && !selected && selectedKey` → 清空选中并 `toast.info(t('workbench.gone'))`；tab 不匹配时给 moved chip（由 pane 渲染）。
- 动作：`const { request, dialog } = useRunActionRequest({projects, fallbackProject: project, accountsFor, onRefresh: refresh})`；子组件的 `onIntent(run, intent)` 分支为——`intent` 是 `RunAction` → `request(run, intent)`；`open-issue` → `window.open(run.issueUrl, '_blank', 'noopener,noreferrer')`；`view-comments` → 同法打开 `commentUrlOf(run)`。
- 绑定账号：`closeAutomationWorkbench({clearMemory:false})` 后 `setSettingsPage('git'); setSettingsDialogOpen(true)`。
- 打开会话：先 `closeAutomationWorkbench({clearMemory:false})`，再 `useSessionUIStore.getState().setCurrentSession(id, run.worktreePath ?? undefined)`。
- 关页：`closeAutomationWorkbench({clearMemory:true})`。
- 范围切换：`setAutomationWorkbenchScope(scope)`。
- 详情：`stacked` 且未选中 → 列表；已选中 → 详情（`onBack` 清选中）；`split` → 左列表右详情/占位（`workbench.detail.empty`）。
- 横幅顺序：错误条（常驻）→ bot（仅项目范围）→ 无可用账号（仅项目范围，且 `runs[0]` 存在、`accountsFor(runs[0].origin).length===0`）。

- [ ] **Step 4: 改写 `GitlabRunsPanel.tsx`**

```tsx
export const GitlabRunsPanel: React.FC = () => <AutomationWorkbench />;
```
删除 `embedded` 及相关分支、`useRunAccounts`、`requestRunAction`、确认框、旧 `RunRow`、筛选状态。删除 `RunDetail.tsx`。

- [ ] **Step 5: 跑工作台测试与类型检查**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/gitlab-runs`
Expected: PASS。
Run: `bun run --cwd packages/ui type-check`
Expected: 无错误。

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/components/gitlab-runs/workbench/WorkbenchHeader.tsx packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.tsx packages/ui/src/components/gitlab-runs/workbench/AutomationWorkbench.test.tsx packages/ui/src/components/gitlab-runs/GitlabRunsPanel.tsx packages/ui/src/stores/ui/types.ts packages/ui/src/stores/ui/navigationActions.ts
git rm packages/ui/src/components/gitlab-runs/RunDetail.tsx
git commit -m "feat(automation): open the on-duty workbench from the runs page"
```

---

### Task 12: 全量验证与合并到 main

**Files:** 无新增。

- [ ] **Step 1: 全量 UI 测试**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src`
Expected: 全绿（基线：2026-12-03 为 1739/1739；若出现与本次无关的失败，先记录文件名与错误，再对照基线判断）。

- [ ] **Step 2: 类型检查与 lint**

Run: `bun run --cwd packages/ui type-check`
Expected: 无错误。
Run: `bun run --cwd packages/ui lint`
Expected: 无新增告警。

- [ ] **Step 3: 验收场景自查**

对照设计 §14 的 15 条逐条核对（静态/交互测试覆盖情况写进提交说明）；特别确认：
- 仍然搜不到 `worktree`、`运行台账`、`触发者`、`实例`、`标签事件`（`workbench-terms.test.ts` 已覆盖）。
- 看板没有任何写操作，也没有 runs tab。
- 侧栏只有“自动化运行”，归档页已不存在。

- [ ] **Step 4: 合并到 main 并推 fork**

```bash
git merge-base --is-ancestor main HEAD || git merge main
git branch -f main HEAD
git push fork main
```

Expected: `main` 快进到当前分支；`fork` 推送成功。**不**推送特性分支，**不**推送 upstream。

---

## 执行备注

- 测试文件位置：所有新组件测试放在 `packages/ui/src/components/gitlab-runs/workbench/`；`bun test <单文件>` 用于红/绿循环，目录级验证用隔离运行器。
- `runFixture.ts` 只被 `*.test.ts(x)` 引用；不要在组件里 import。
- 每个任务的提交只含该任务 Files 列出的路径；`git rm` 用于删除文件。
- 若 Task 2 的译文导致某个 i18n 测试失败，优先修正译文而不是改测试；唯一允许相同英文值的键是 `gitlabRuns.confirm.add` / `gitlabRuns.confirm.remove`（现有例外）。
