# GitLab Issue 审查策略实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按 `docs/superpowers/specs/2026-12-13-gitlab-issue-review-policy-design.md` 实现审查分级、双轴审查、可配置规则和交付物分层。

**Architecture:** 纯逻辑先落在新的 `review-policy.ts` 和 `review-rules.ts`，台账只加可选字段，dispatcher 在 `reviewing` 阶段内持有两轴会话状态，UI 读取同一份轴结果和规则快照。

**Tech Stack:** TypeScript server modules, Node test runner, React UI, i18n fragments.

**Spec:** `docs/superpowers/specs/2026-12-13-gitlab-issue-review-policy-design.md`

## Global Constraints

- 不新增阶段，`reviewing` 内持有轴状态。
- 台账新增字段全部可选，旧记录照常读取。
- 仓库规则从基线读，issue 规则按不可信数据处理。
- 不新增附件上传路由。
- 每个任务结束跑该任务的测试；提交前跑 `bun run check:changed`。
- 源码和注释用英文，界面文案跟随现有 i18n 结构。

## Review Focus

- 两轴并行时一轴完成、另一轴会话丢失的恢复。
- 两轴 approve 的 `reviewedSha` 与 HEAD 不一致时拒绝推送。
- 旧 run 没有 `reviewAxes` 时不被打断。
- issue 正文在实现期间被改，验收清单失效。
- 规则截断后审查仍能引用未截断的 id。

---

### Task 1: 审查策略纯逻辑

**Files:**
- Create: `packages/web/server/lib/gitlab-issues/review-policy.ts`
- Test: `packages/web/server/lib/gitlab-issues/review-policy.test.js`

**Interfaces:**
- Produces:
  - `normalizeTierHint(input: { hint?: string; riskSignals?: string[]; simpleReason?: string }): 'simple'|'standard'|'complex'`
  - `classifyReviewTier(input: { hint: Tier; files: number; lines: number; sensitivePaths: string[]; thresholds: TierThresholds }): Tier`
  - `matchSensitivePaths(paths: string[], globs: string[]): string[]`
  - `parseRuleLines(text: string, prefix: 'project'|'issue'): Array<{ id: string; text: string }>`
  - `truncateRuleText(text: string, max: number): { text: string; truncated: boolean }`
  - `parseAcceptanceCriteria(description: string): string[]`
  - `buildAcceptanceChecklist(criteria: string[], fallback: string[]): AcceptanceChecklistEntry[]`

- [ ] **Step 1: 写失败测试**

```js
test('normalizeTierHint drops an unsupported complex hint', () => {
  assert.equal(normalizeTierHint({ hint: 'complex', riskSignals: [] }), 'standard');
  assert.equal(normalizeTierHint({ hint: 'complex', riskSignals: ['security'] }), 'complex');
  assert.equal(normalizeTierHint({ hint: 'simple', simpleReason: '' }), 'standard');
});

test('classifyReviewTier raises a simple hint when the diff is large', () => {
  assert.equal(classifyReviewTier({
    hint: 'simple', files: 12, lines: 400, sensitivePaths: [],
    thresholds: { simpleMaxFiles: 3, simpleMaxLines: 60, complexMinFiles: 10, complexMinLines: 300 },
  }), 'complex');
});

test('matchSensitivePaths matches a nested auth file', () => {
  assert.deepEqual(matchSensitivePaths(['packages/web/server/lib/auth/session.ts'], ['**/auth/**']),
    ['packages/web/server/lib/auth/session.ts']);
});

test('parseAcceptanceCriteria reads the feature section', () => {
  assert.deepEqual(parseAcceptanceCriteria('## 验收标准\n\n- 登录成功\n- 失败有提示\n\n## 不做的范围\n- x'),
    ['登录成功', '失败有提示']);
});

test('buildAcceptanceChecklist falls back to triage criteria', () => {
  assert.deepEqual(buildAcceptanceChecklist([], ['报告成立']).map((e) => e.criterion), ['报告成立']);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/review-policy.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: 实现纯函数**

实现要点：

- `matchSensitivePaths` 把 glob 转成正则：`**` 匹配任意段，`*` 匹配段内字符，`?` 匹配单字符。
- `parseAcceptanceCriteria` 识别 `## 验收标准` 和 `## 期望结果`，取到下一个 `##` 为止，保留 `-` 或 `1.` 开头的条目。
- `buildAcceptanceChecklist` 去重，id 用 `a1`、`a2`，状态 `unverified`，owner 空字符串。
- `classifyReviewTier` 先看敏感路径，再看阈值，最后与规范化 hint 取较高值。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/review-policy.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/review-policy.ts packages/web/server/lib/gitlab-issues/review-policy.test.js
git commit -m "feat(gitlab-issues): add review policy primitives"
```

---

### Task 2: 台账与状态机字段

**Files:**
- Modify: `packages/web/server/lib/gitlab-issues/ledger.ts`
- Modify: `packages/web/server/lib/gitlab-issues/machine.ts`
- Modify: `packages/web/server/lib/gitlab-issues/claim.ts`
- Modify: `packages/web/server/lib/gitlab-issues/feedback-flow.ts`
- Test: `packages/web/server/lib/gitlab-issues/ledger.test.js`
- Test: `packages/web/server/lib/gitlab-issues/machine.test.js`

**Interfaces:**
- Produces types `ReviewTier`, `ReviewAxisEntry`, `ReviewAxes`, `EffectiveRules`, `AcceptanceChecklistEntry`, `ManualVerificationEntry`, `DeliveryAttachment`.
- Adds `BLOCKED_REASONS.RULE_CONFLICT = 'rule-conflict'` and `BLOCKED_REASONS.ISSUE_CHANGED = 'issue-changed'`.

- [ ] **Step 1: 写失败测试**

```js
test('ledger round-trips review axes and effective rules', () => {
  const entry = { ...minimalRun(), reviewTier: 'standard', reviewAxes: { requirements: { ...axis(), verdict: 'approve' } } };
  assert.deepEqual(readRun(JSON.parse(JSON.stringify(entry))).reviewAxes.requirements.verdict, 'approve');
});

test('machine has no new phases', () => {
  assert.equal(PHASES.REVIEWING, 'reviewing');
  assert.equal(BLOCKED_REASONS.RULE_CONFLICT, 'rule-conflict');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/ledger.test.js packages/web/server/lib/gitlab-issues/machine.test.js`
Expected: FAIL on missing fields/reasons.

- [ ] **Step 3: 加字段和初始值**

- `RunEntry` 增加 spec 第 3、6、7 节的字段，全部可选。
- `claim.ts` 的 `baseEntry` 增加 `reviewTier: null`、`reviewTierHint: null`、`reviewRiskSignals: []`、`reviewFacts: null`、`reviewAxes: null`、`reviewEscalations: 0`、`acceptanceChecklist: []`、`manualVerification: []`、`deliveryAttachments: []`、`effectiveRules: null`、`issueBodyHash: null`。
- `feedback-flow.ts` 进入 `addressing` 时清空 `reviewAxes`、`acceptanceChecklist` 状态保留、`reviewRounds: 0`、`rechecked: false`。
- `ledger.ts` 的读取不校验新字段，写出时原样保留。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/ledger.test.js packages/web/server/lib/gitlab-issues/machine.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/ledger.ts packages/web/server/lib/gitlab-issues/machine.ts packages/web/server/lib/gitlab-issues/claim.ts packages/web/server/lib/gitlab-issues/feedback-flow.ts packages/web/server/lib/gitlab-issues/ledger.test.js packages/web/server/lib/gitlab-issues/machine.test.js
git commit -m "feat(gitlab-issues): add review tier and axis ledger fields"
```

---

### Task 3: 设置字段贯通

**Files:**
- Modify: `packages/web/server/lib/settings/settings-normalization-runtime.ts`
- Modify: `packages/web/server/lib/fork/settings-normalization.ts`
- Modify: `packages/web/server/lib/gitlab-issues/gitlab.ts`
- Modify: `packages/ui/src/lib/settings/forkProjectSettings.ts`
- Modify: `packages/ui/src/stores/useProjectsStore.ts`
- Modify: `packages/ui/src/lib/api/types.ts`
- Test: `packages/web/server/lib/fork/__tests__` existing settings test, `packages/ui/src/stores/useProjectsStore.test.ts`

**Interfaces:**
- `resolveProjectConfig` returns `reviewRules`, `sensitivePaths`, `simpleMaxFiles`, `simpleMaxLines`, `complexMinFiles`, `complexMinLines`, `reviewParallel`, `reviewLegacy`.
- Sanitizers clamp: rules 4000 chars, sensitive paths 200 lines of 200 chars, thresholds 1..1000, booleans preserved.

- [ ] **Step 1: 写失败测试**

```js
test('resolveProjectConfig keeps review rules and clamps thresholds', () => {
  const config = resolveProjectConfig({ gitlabIssueReviewRules: ' no console ', gitlabIssueSimpleMaxFiles: 0 });
  assert.equal(config.reviewRules, 'no console');
  assert.equal(config.simpleMaxFiles, 1);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/gitlab.test.js`
Expected: FAIL, fields undefined.

- [ ] **Step 3: 实现字段**

- `SettingsProject` 增加字段。
- `applyForkProjectFields` 增加字段，空字符串删除，布尔保留。
- UI schema、store、types 同步。
- `resolveProjectConfig` 给默认值：`reviewRules: ''`、`sensitivePaths: DEFAULT_SENSITIVE_PATHS`、阈值 3/60/10/300、`reviewParallel: true`、`reviewLegacy: false`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/gitlab.test.js packages/ui/src/stores/useProjectsStore.test.ts`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/settings/settings-normalization-runtime.ts packages/web/server/lib/fork/settings-normalization.ts packages/web/server/lib/gitlab-issues/gitlab.ts packages/ui/src/lib/settings/forkProjectSettings.ts packages/ui/src/stores/useProjectsStore.ts packages/ui/src/lib/api/types.ts
git commit -m "feat(settings): add review policy fields"
```

---

### Task 4: triage 输出与验收标准

**Files:**
- Modify: `packages/web/server/lib/gitlab-issues/prompts.ts`
- Modify: `packages/web/server/lib/gitlab-issues/gitlab.ts`
- Modify: `packages/web/server/lib/gitlab-issues/dispatcher.ts`
- Test: `packages/web/server/lib/gitlab-issues/prompts.test.js`
- Test: `packages/web/server/lib/gitlab-issues/gitlab.test.js`

**Interfaces:**
- `TriageResult` 增加 `reviewTierHint?`, `reviewRiskSignals?`, `simpleReason?`, `acceptance?`.
- `parseAgentOutput(text, 'triage')` 校验 hint 枚举、risk signals 枚举、valid 的 acceptance 非空。
- `parseAcceptanceCriteria` 从 `gitlab.ts` 导出。

- [ ] **Step 1: 写失败测试**

```js
test('triage requires acceptance for a valid verdict', () => {
  assert.throws(() => parseAgentOutput('```json\n{"verdict":"valid","summary":"x"}\n```', 'triage'),
    /acceptance/);
});

test('triage normalizes an invalid hint', () => {
  const result = parseAgentOutput('```json\n{"verdict":"valid","summary":"x","acceptance":["a"],"reviewTierHint":"complex","reviewRiskSignals":[]}\n```', 'triage');
  assert.equal(result.reviewTierHint, 'standard');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/prompts.test.js`
Expected: FAIL.

- [ ] **Step 3: 实现**

- triage prompt 要求 `acceptance`、`reviewTierHint`、`reviewRiskSignals`、`simpleReason`。
- 解析器做规范化，写入 `run.triage`、`run.reviewTierHint`、`run.reviewRiskSignals`。
- `claim.ts` 记录 `issueBodyHash`，用 `node:crypto` 的 `createHash('sha256')`。
- 进入 `reviewing` 前比对 hash，不一致时 `blockWithComment` 为 `issue-changed`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/prompts.test.js packages/web/server/lib/gitlab-issues/gitlab.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/prompts.ts packages/web/server/lib/gitlab-issues/gitlab.ts packages/web/server/lib/gitlab-issues/dispatcher.ts packages/web/server/lib/gitlab-issues/prompts.test.js packages/web/server/lib/gitlab-issues/gitlab.test.js
git commit -m "feat(gitlab-issues): extract acceptance criteria and tier hint"
```

---

### Task 5: 规则装配与双轴提示词

**Files:**
- Create: `packages/web/server/lib/gitlab-issues/review-rules.ts`
- Modify: `packages/web/server/lib/gitlab-issues/prompts.ts`
- Test: `packages/web/server/lib/gitlab-issues/review-rules.test.js`
- Test: `packages/web/server/lib/gitlab-issues/prompts.test.js`

**Interfaces:**
- `buildEffectiveRules(input: { repoDocs: Array<{ id: string; text: string }>; projectRules: string; issueRules: string }): EffectiveRules`
- `renderRulesBlock(rules: EffectiveRules): string`
- `buildRequirementsReviewPrompt`, `buildQualityReviewPrompt`, `buildSimpleReviewPrompt`, `buildRecheckPrompt`
- `parseAgentOutput(text, 'review-requirements'|'review-quality'|'review-both'|'recheck')`

- [ ] **Step 1: 写失败测试**

```js
test('effective rules keep source ids and mark truncation', () => {
  const rules = buildEffectiveRules({ repoDocs: [{ id: 'repo:AGENTS.md', text: 'a'.repeat(13000) }], projectRules: 'p1', issueRules: 'i1' });
  assert.equal(rules.sources[0].truncated, true);
  assert.deepEqual(rules.sources.map((s) => s.id).slice(1), ['project:1', 'issue:1']);
});

test('quality review requires a rule id on a rule finding', () => {
  assert.throws(() => parseAgentOutput('```json\n{"verdict":"request-changes","summary":"x","findings":[{"category":"standards","severity":"blocker","file":"a","note":"n"}]}\n```', 'review-quality'), /ruleId/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/review-rules.test.js packages/web/server/lib/gitlab-issues/prompts.test.js`
Expected: FAIL.

- [ ] **Step 3: 实现**

- `review-rules.ts` 按 spec 5.2、5.3 生成快照。
- 需求轴、质量轴、简单档、盲审四个 prompt，固定检查清单写进 prompt。
- 解析器校验 category、severity、ruleId、acceptance、impact、ruleConflicts。
- 规则冲突时 `request-changes` 并带 `ruleConflicts`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/review-rules.test.js packages/web/server/lib/gitlab-issues/prompts.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/review-rules.ts packages/web/server/lib/gitlab-issues/prompts.ts packages/web/server/lib/gitlab-issues/review-rules.test.js packages/web/server/lib/gitlab-issues/prompts.test.js
git commit -m "feat(gitlab-issues): add review rules and dual-axis prompts"
```

---

### Task 6: dispatcher 双轴会话

**Files:**
- Modify: `packages/web/server/lib/gitlab-issues/dispatcher.ts`
- Test: `packages/web/server/lib/gitlab-issues/dispatcher.test.js`

**Interfaces:**
- `startSession(run, context, stage)` 支持 `review-requirements`、`review-quality`、`review-both`、`recheck`。
- `handleReviewing` 启动并轮询两轴，写 `run.reviewAxes`。
- `sessionStatusOf` 在 `reviewing` 返回两轴中任一 busy 的状态。

- [ ] **Step 1: 写失败测试**

```js
test('standard tier starts two review axes', async () => {
  const run = await runToReviewing({ reviewTier: 'standard' });
  assert.equal(run.reviewAxes.requirements.sessionId.startsWith('ses_'), true);
  assert.equal(run.reviewAxes.quality.sessionId.startsWith('ses_'), true);
});

test('one lost axis reopens without losing the finished axis', async () => {
  const run = await runToReviewing({ reviewTier: 'standard' });
  await finishAxis(run, 'requirements', approve);
  await loseSession(run, 'quality');
  const next = await tick();
  assert.equal(next.reviewAxes.requirements.verdict, 'approve');
  assert.notEqual(next.reviewAxes.quality.sessionId, null);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/dispatcher.test.js`
Expected: FAIL.

- [ ] **Step 3: 实现**

- 启动前生成 `effectiveRules`、`acceptanceChecklist`，写入台账。
- `reviewParallel` 为 true 时同一 tick 启动两轴；false 时先需求轴，完成后启动质量轴。
- 每轴用 `startedAt` 判定完成，`attempts` 独立。
- 一轴完成写 verdict；两轴完成后合并转移。
- 取消、超时、恢复遍历所有轴。
- 旧 run 没有 `reviewAxes` 且 `reviewLegacy` 为 false 时，仍走旧 `startSession('review')`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/dispatcher.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/dispatcher.ts packages/web/server/lib/gitlab-issues/dispatcher.test.js
git commit -m "feat(gitlab-issues): run review axes in the reviewing phase"
```

---

### Task 7: 分级、升级与推送门

**Files:**
- Modify: `packages/web/server/lib/gitlab-issues/dispatcher.ts`
- Test: `packages/web/server/lib/gitlab-issues/dispatcher.test.js`
- Test: `packages/web/server/lib/gitlab-issues/integration.test.js`

**Interfaces:**
- `resolveReviewTier(run, context)` 使用 `classifyReviewTier`。
- `advanceReviewTier(run)` simple→standard→complex，上限 2 次。
- verifying 要求每个存在的轴的 `reviewedSha === HEAD`。

- [ ] **Step 1: 写失败测试**

```js
test('a simple run that fails once escalates to standard', async () => {
  const run = await runToReviewing({ reviewTier: 'simple', reviewRounds: 1 });
  await finishAxis(run, 'both', requestChanges);
  const next = await tick();
  assert.equal(next.reviewTier, 'standard');
  assert.equal(next.reviewEscalations, 1);
});

test('verifying refuses a stale axis sha', async () => {
  const run = await runToVerifying({ reviewAxes: { requirements: { reviewedSha: 'old' } } });
  assert.equal(await tick(run), 'verification-failed');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/dispatcher.test.js`
Expected: FAIL.

- [ ] **Step 3: 实现**

- 实现完成时计算 facts，写 `reviewTier`、`reviewFacts`。
- 每轮 request-changes 后按预算升级。
- 升级不重开实现会话，直接重跑 review。
- verifying 读取所有轴 sha，任一不等于 HEAD 时阻塞 `verification-failed`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/dispatcher.test.js packages/web/server/lib/gitlab-issues/integration.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/dispatcher.ts packages/web/server/lib/gitlab-issues/dispatcher.test.js packages/web/server/lib/gitlab-issues/integration.test.js
git commit -m "feat(gitlab-issues): tier review depth and gate on reviewed sha"
```

---

### Task 8: 交付物台账、说明与 MR

**Files:**
- Modify: `packages/web/server/lib/gitlab-issues/prompts.ts`
- Modify: `packages/web/server/lib/gitlab-issues/ledger.ts`
- Modify: `packages/web/server/lib/gitlab-issues/record.ts`
- Modify: `packages/web/server/lib/gitlab-issues/mr-description.ts`
- Modify: `packages/web/server/lib/gitlab-issues/record-writer.ts`
- Test: `packages/web/server/lib/gitlab-issues/record.test.js`
- Test: `packages/web/server/lib/gitlab-issues/mr-description.test.js`

**Interfaces:**
- Evidence optional fields `environment`, `operations`, `migration`, `limitations`, `manualChecks`.
- `renderRunRecord` adds `验收对照`, `人工验证`, `环境与数据前置`, `运维与发布`, `迁移与回滚`, `风险与已知限制`, `交付附件`.
- `buildMrDescription` adds the acceptance checklist and the manual-reviewer checklist.

- [ ] **Step 1: 写失败测试**

```js
test('record renders the acceptance table and manual items', () => {
  const text = renderRunRecord({ ...run, acceptanceChecklist: [{ id: 'a1', criterion: '登录成功', status: 'unverified', evidence: '', owner: 'alice' }] });
  assert.match(text, /验收对照/);
  assert.match(text, /登录成功/);
});

test('MR description lists unverified items', () => {
  assert.match(buildMrDescription(runWithUnverified), /待人工确认/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/record.test.js packages/web/server/lib/gitlab-issues/mr-description.test.js`
Expected: FAIL.

- [ ] **Step 3: 实现**

- 实现和反馈输出接受可选字段，解析器校验字符串。
- 进入 reviewing 时生成 `acceptanceChecklist` 和 `manualVerification`。
- record 按现有转义规则渲染新段落，空段落省略。
- MR 描述带验收对照和复杂档勾选清单。
- 复杂档在两轴 approve 后发一条待人工确认评论。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/record.test.js packages/web/server/lib/gitlab-issues/mr-description.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/prompts.ts packages/web/server/lib/gitlab-issues/ledger.ts packages/web/server/lib/gitlab-issues/record.ts packages/web/server/lib/gitlab-issues/mr-description.ts packages/web/server/lib/gitlab-issues/record-writer.ts packages/web/server/lib/gitlab-issues/record.test.js packages/web/server/lib/gitlab-issues/mr-description.test.js
git commit -m "feat(gitlab-issues): render acceptance and manual delivery items"
```

---

### Task 9: 附件目录

**Files:**
- Modify: `packages/web/server/lib/gitlab-issues/record.ts`
- Modify: `packages/web/server/lib/gitlab-issues/record-writer.ts`
- Modify: `packages/web/server/lib/gitlab-issues/routes.ts`
- Test: `packages/web/server/lib/gitlab-issues/record.test.js`
- Test: `packages/web/server/lib/gitlab-issues/routes.test.js`

**Interfaces:**
- `attachmentsDirectoryFor(recordPath)` returns `<dir>/issue-<iid>.attachments`.
- `listAttachments(dir)` returns `{ name, size, addedAt }[]`, rejects symlinks and traversal.
- `toRunView` adds `attachments` and `recordDirectory`.

- [ ] **Step 1: 写失败测试**

```js
test('listAttachments ignores symlinks and directories', async () => {
  const entries = await listAttachments(dirWithPngAndSymlink);
  assert.deepEqual(entries.map((e) => e.name), ['login.png']);
});

test('removeRunArtifacts removes the attachment directory', async () => {
  await removeRunArtifacts({ artifactRoot, projectPath: 'g/r', iid: 7 });
  assert.equal(await exists(attachmentsDir), false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/web/server/lib/gitlab-issues/record.test.js packages/web/server/lib/gitlab-issues/routes.test.js`
Expected: FAIL.

- [ ] **Step 3: 实现**

- 列表只返回普通文件，路径必须在附件目录内。
- 说明用相对路径引用附件。
- 清理时递归删除附件目录，失败只记 warn。
- 路由只暴露文件名和大小，不返回绝对路径。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test packages/web/server/lib/gitlab-issues/record.test.js packages/web/server/lib/gitlab-issues/routes.test.js`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/web/server/lib/gitlab-issues/record.ts packages/web/server/lib/gitlab-issues/record-writer.ts packages/web/server/lib/gitlab-issues/routes.ts packages/web/server/lib/gitlab-issues/record.test.js packages/web/server/lib/gitlab-issues/routes.test.js
git commit -m "feat(gitlab-issues): list delivery attachments"
```

---

### Task 10: 面板与设置界面

**Files:**
- Modify: `packages/ui/src/components/sections/projects/GitlabIssuesSection.tsx`
- Modify: `packages/ui/src/components/gitlab-runs/runModel.ts`
- Modify: `packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.tsx`
- Modify: `packages/ui/src/components/gitlab-runs/workbench/RunReport.tsx`
- Modify: `packages/ui/src/lib/i18n/messages/gitlab-runs.i18n.ts`
- Modify: `packages/ui/src/lib/i18n/messages/*.settings.ts`
- Test: `packages/ui/src/components/gitlab-runs/runModel.test.ts`
- Test: `packages/ui/src/components/gitlab-runs/workbench/RunDetailPane.layout.test.tsx`

**Interfaces:**
- `RunView` adds `reviewTier`, `reviewAxes`, `acceptanceChecklist`, `manualVerification`, `attachments`, `effectiveRules`, `reviewEscalations`.
- Settings section adds rules textarea, sensitive paths, four thresholds, parallel toggle, legacy toggle.

- [ ] **Step 1: 写失败测试**

```ts
test('run model reads the review tier and axes', () => {
  const run = parseRunView({ reviewTier: 'complex', reviewAxes: { requirements: { verdict: 'approve' } } });
  expect(run.reviewTier).toBe('complex');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/ui/src/components/gitlab-runs/runModel.test.ts`
Expected: FAIL.

- [ ] **Step 3: 实现**

- 设置页用现有 `SettingsFieldRow`、`Textarea` 模式。
- 面板显示档位徽标、两轴结论、验收清单、附件链接、规则抽屉。
- 新文案进 `gitlab-runs.i18n.ts` 和各 locale 的 settings 片段。
- `blockedReason` 文案补 `rule-conflict`、`issue-changed`。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun test packages/ui/src/components/gitlab-runs`
Expected: PASS.

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/sections/projects/GitlabIssuesSection.tsx packages/ui/src/components/gitlab-runs packages/ui/src/lib/i18n/messages
git commit -m "feat(gitlab-runs): show review tiers, axes and delivery items"
```

---

### Task 11: 完整验证与合并

**Files:**
- Modify: `packages/web/server/lib/gitlab-issues/DOCUMENTATION.md`
- Modify: `packages/ui/src/components/gitlab-runs/DOCUMENTATION.md`
- Modify: `docs/gitlab-issue-spec/gitlab-issue-automation-spec.md`
- Test: all touched test files.

- [ ] **Step 1: 更新模块文档**

按 `openchamber-change-discipline` 的 Module Documentation 结构写 Ownership、Invariants、Decisions，记录分级、双轴、规则快照、附件四个非显然选择。

- [ ] **Step 2: 跑聚焦测试**

```bash
node --test packages/web/server/lib/gitlab-issues/*.test.js
bun test packages/ui/src/components/gitlab-runs
```

- [ ] **Step 3: 跑完整门禁**

```bash
bun run check:changed
```

修掉新发现，不碰既有 backlog。

- [ ] **Step 4: 跑集成测试**

```bash
node --test packages/web/server/lib/gitlab-issues/integration.test.js
```

- [ ] **Step 5: 审查**

用 `review-changes` agent 或独立审查会话看完整 diff，按 `openchamber-change-discipline` 的 Answering Review Findings 处理。

- [ ] **Step 6: 提交并合并**

```bash
git add docs packages packages/ui
git commit -m "feat(gitlab-issues): tiered dual-axis review with configurable rules"
git -C D:/Code/openchamber merge Meiuxs/自动审查优化
```

合并前确认主工作区没有其他会话的未提交改动；有冲突时按 `upstream-merge` 的冲突规则处理。
