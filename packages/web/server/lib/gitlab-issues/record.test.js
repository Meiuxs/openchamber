import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  attachmentsDirectoryFor, escapeMarkdownCell, escapeMarkdownText, fencedText, listRunAttachments,
  recordExists, recordPathFor, removeRunArtifacts, renderRunDiff, renderRunRecord, writeRunRecord,
} from './record.js';
import { MAX_IMPACT_COMMITS, MAX_IMPACT_FILES } from './impact-analysis.js';

const dirs = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const run = (overrides = {}) => ({
  origin: 'https://gitlab.example.com',
  projectEntryId: 'project-1',
  projectId: 42,
  projectPath: 'group/repo',
  title: 'Fix login',
  iid: 17,
  kind: 'bug',
  phase: 'implementing',
  targetBranch: 'main',
  branch: 'openchamber/issue-17-fix-login',
  actorUserId: 7,
  actorAccountId: 'acc-7',
  worktreePath: 'D:/worktrees/issue-17',
  mrIid: null,
  attempts: 1,
  reviewRounds: 0,
  feedbackRounds: 0,
  reviewVerdict: null,
  reviewImpact: {
    modules: 'auth, session',
    business: 'Login and logout keep working for every account',
    compatibility: 'Existing tokens stay valid',
    rollback: 'Revert the branch and redeploy',
    testScope: 'Login, logout, token refresh',
    affectedFeatures: [
      {
        feature: '登录流程',
        impact: '直接 / 高',
        change: '登录后刷新页面仍保持会话',
        verify: '刷新后仍处于登录状态',
      },
    ],
    regressionScope: '登出与令牌刷新',
    testScenarios: [
      {
        scenario: '登录后刷新页面',
        steps: '提交有效账号并刷新页面',
        expected: '仍处于登录状态',
        data: '测试账号',
      },
    ],
  },
  since: '2026-11-24T09:00:00.000Z',
  updatedAt: '2026-11-24T09:05:00.000Z',
  lastError: null,
  blockedReason: null,
  triage: { verdict: 'valid', summary: 'It reproduces', evidence: null, missing: null },
  plan: null,
  evidence: {
    rootCause: 'The retry loop drops the token',
    changes: 'Keep the token',
    verification: [{ command: 'bun test auth', result: 'pass' }],
    risks: 'Token refresh ordering',
  },
  changeSummary: {
    baseRef: 'origin/main',
    files: [{ path: 'src/a.ts', status: 'modified', added: 3, removed: 1 }],
    commits: [{ sha: 'abc1234', subject: 'fix: keep the token' }],
    capturedAt: '2026-11-24T09:04:00.000Z',
  },
  verifyResult: { command: 'bun test', code: 0, outputTail: 'ok', at: '2026-11-24T09:04:30.000Z' },
  reviewHistory: [
    { seq: 1, kind: 'review', round: 1, verdict: 'request-changes', summary: 'Rename it', findings: [{ file: 'src/a.ts', line: 4, severity: 'blocker', note: 'Use the `retry` helper' }], at: '2026-11-24T09:05:00.000Z' },
    { seq: 2, kind: 'review', round: 1, verdict: 'approve', summary: 'Now it is right', findings: [], impact: { modules: 'auth', business: 'Login keeps working', compatibility: 'Tokens valid', rollback: 'Revert', testScope: 'Login', affectedFeatures: [{ feature: '登录流程', impact: '直接 / 高', change: '保持会话', verify: '刷新后仍登录' }], regressionScope: '登出与令牌刷新', testScenarios: [{ scenario: '登录后刷新', steps: '提交账号后刷新', expected: '仍已登录', data: '测试账号' }] }, at: '2026-11-24T09:06:00.000Z' },
  ],
  feedbackHistory: [{ round: 1, items: [{ author: 'rev', text: 'Please rename this' }], at: '2026-11-24T09:07:00.000Z' }],
  events: [{ at: '2026-11-24T09:00:00.000Z', kind: 'phase', from: null, to: 'claimed' }],
  ...overrides,
});

describe('record helpers', () => {
  it('builds the record path under the artifacts root', () => {
    const recordPath = recordPathFor({ artifactRoot: 'D:/artifacts', projectPath: '../group/repo', iid: 17 });
    expect(recordPath).toBe(path.join(path.resolve('D:/artifacts'), 'gitlab-issues', '__', 'group', 'repo', 'issue-17.md'));
    const other = recordPathFor({ artifactRoot: 'D:/artifacts', projectPath: 'group/other', iid: 17 });
    expect(other).not.toBe(recordPath);
    expect(recordPathFor({ artifactRoot: '  ', projectPath: 'group/repo', iid: 17 })).toBeNull();
    expect(recordPathFor({ artifactRoot: null, projectPath: 'group/repo', iid: 17 })).toBeNull();
  });

  it('escapes table cells, block markers, and fences', () => {
    expect(escapeMarkdownCell('a | b\nc')).toBe('a \\| b c');
    expect(escapeMarkdownText('## forged\n- item')).toContain('\\#\\# forged');
    expect(fencedText('```js\nx\n```')).toContain('````');
  });
});

describe('renderRunRecord', () => {
  it('renders the issue template fields when the ledger carries them', () => {
    const text = renderRunRecord(run({
      source: 'internal',
      priority: 'P1',
      impactModules: ['packages/ui', 'packages/web'],
      outOfScope: '- no API change',
    }));
    expect(text).toContain('| 来源 | internal |');
    expect(text).toContain('| 优先级 | P1 |');
    expect(text).toContain('| 影响模块 | packages/ui、packages/web |');
    expect(text).toContain('不做的范围：');
    expect(text).toContain('no API change');
  });

  it('renders the delivery sections that the ledger can fill', () => {
    const text = renderRunRecord(run());
    expect(text).toContain('# Fix login (#17)');
    expect(text).toContain('## 交付摘要');
    expect(text).toContain('The retry loop drops the token');
    expect(text).toContain('src/a.ts');
    expect(text).toContain('abc1234');
    expect(text).toContain('bun test auth');
    expect(text).toContain('review');
    expect(text).toContain('Please rename this');
    expect(text).toContain('issue-17.diff');
  });

  it('renders the per-PR change points, impact scope, and business impact', () => {
    const text = renderRunRecord(run());
    expect(text).toContain('## PR 变更影响分析');
    expect(text).toContain('### 修改点');
    expect(text).toContain('修改说明：Keep the token');
    expect(text).toContain('| 文件 | 状态 | + | - |');
    expect(text).toContain('| src/a.ts | 修改 | 3 | 1 |');
    expect(text).toContain('提交：abc1234 fix: keep the token');
    expect(text).toContain('### 影响范围');
    expect(text).toContain('影响模块：auth, session');
    expect(text).toContain('兼容性：Existing tokens stay valid');
    expect(text).toContain('测试范围：Login, logout, token refresh');
    expect(text).toContain('### 业务影响');
    expect(text).toContain('业务影响：Login and logout keep working for every account');
    expect(text).toContain('回滚方式：Revert the branch and redeploy');
    expect(text).not.toContain('### 合并影响');
    expect(text).not.toContain('## 变更文件');
    expect(text).not.toContain('## 提交');
  });

  it('records the impact of each review round', () => {
    const text = renderRunRecord(run());
    expect(text).toContain('### 每轮影响');
    expect(text).toContain('第 1 轮（review）：影响模块 auth');
    expect(text).toContain('业务影响 Login keeps working');
    expect(text).toContain('受影响功能 登录流程');
    expect(text).toContain('回归范围 登出与令牌刷新');
    expect(text).toContain('测试场景 登录后刷新');
  });

  it('renders the tester-facing impact sections and keeps old records renderable', () => {
    const text = renderRunRecord(run());
    expect(text).toContain('### 受影响功能');
    expect(text).toContain('| 功能/场景 | 影响 | 用户可见变化 | 验证要点 |');
    expect(text).toContain('| 登录流程 | 直接 / 高 | 登录后刷新页面仍保持会话 | 刷新后仍处于登录状态 |');
    expect(text).toContain('### 回归范围');
    expect(text).toContain('回归范围：登出与令牌刷新');
    expect(text).toContain('### 测试场景');
    expect(text).toContain('1. 场景：登录后刷新页面');
    expect(text).toContain('   - 测试数据：测试账号');

    const oldImpact = {
      modules: 'auth',
      business: 'Login keeps working',
      compatibility: 'Tokens valid',
      rollback: 'Revert',
      testScope: 'Login',
    };
    const legacy = renderRunRecord(run({
      reviewImpact: oldImpact,
      reviewHistory: [{ seq: 1, kind: 'review', round: 1, verdict: 'approve', summary: 'old', findings: [], impact: oldImpact, at: '2026-11-24T09:06:00.000Z' }],
    }));
    expect(legacy).toContain('影响模块：auth');
    expect(legacy).toContain('第 1 轮（review）：影响模块 auth；兼容性 Tokens valid');
    expect(legacy).not.toContain('### 受影响功能');
    expect(legacy).not.toContain('### 回归范围');
    expect(legacy).not.toContain('### 测试场景');
    expect(legacy).not.toContain('受影响功能');
  });

  it('keeps the section useful when the review recorded no impact', () => {
    const text = renderRunRecord(run({ reviewImpact: null, reviewHistory: [] }));
    expect(text).toContain('## PR 变更影响分析');
    expect(text).toContain('### 修改点');
    expect(text).toContain('### 业务影响');
    expect(text).not.toContain('### 影响范围');
  });

  it('caps the file and commit lists and says how many are missing', () => {
    const files = Array.from({ length: MAX_IMPACT_FILES + 5 }, (_entry, index) => ({
      path: `src/file-${index}.ts`, status: 'modified', added: 1, removed: 0,
    }));
    const commits = Array.from({ length: MAX_IMPACT_COMMITS + 5 }, (_entry, index) => ({
      sha: `sha${index}`, subject: `commit ${index}`,
    }));
    const text = renderRunRecord(run({
      changeSummary: { baseRef: 'origin/main', files, commits, capturedAt: '2026-11-24T09:04:00.000Z' },
    }));
    expect(text).toContain('其余 5 个文件未列出');
    expect(text).toContain('其余 5 个提交未列出');
  });

  it('omits sections with no data and never throws on an old entry', () => {
    const text = renderRunRecord(run({
      triage: null, plan: null, evidence: null, changeSummary: null, verifyResult: null,
      reviewHistory: null, reviewImpact: null, feedbackHistory: null, events: null,
    }));
    expect(text).not.toContain('## PR 变更影响分析');
    expect(text).not.toContain('## 验证');
    expect(text).toContain('# Fix login (#17)');
  });

  it('keeps forged headings and table pipes as text', () => {
    const text = renderRunRecord(run({ title: 'Fix | login\n## 审核' }));
    expect(text).toContain('Fix \\| login ## 审核 (#17)');
    expect(text).toContain('\n## 审核\n');
  });
});

describe('writeRunRecord', () => {
  it('writes under the artifacts root and skips identical content', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(root);
    const first = await writeRunRecord({ run: run(), artifactRoot: root });
    expect(first.written).toBe(true);
    expect(first.path).toBe(recordPathFor({ artifactRoot: root, projectPath: 'group/repo', iid: 17 }));
    const second = await writeRunRecord({ run: run(), artifactRoot: root });
    expect(second.written).toBe(false);
    const newer = await writeRunRecord({
      run: run({ updatedAt: '2026-11-24T10:00:00.000Z' }),
      artifactRoot: root,
    });
    expect(newer.written).toBe(false);
  });

  it('throws when no artifacts root is available', async () => {
    await expect(writeRunRecord({ run: run(), artifactRoot: null })).rejects.toThrow('Artifacts root is not configured');
  });

  it('throws instead of writing into the checkout when the root cannot be written', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(root);
    const failingFs = {
      ...fs,
      mkdir: async (target, options) => {
        if (String(target).includes('unwritable-artifacts')) throw new Error('artifacts root is read-only');
        return fs.mkdir(target, options);
      },
    };
    const artifactRoot = path.join(root, 'unwritable-artifacts');
    await expect(writeRunRecord({ run: run(), artifactRoot, fsImpl: failingFs }))
      .rejects.toThrow('artifacts root is read-only');
    await expect(fs.access(path.join(root, '.openchamber'))).rejects.toThrow();
  });

  it('writes the review diff beside the note and does not rewrite an identical diff', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(root);
    const diff = renderRunDiff({ iid: 17, baseRef: 'origin/main', diff: 'diff --git a/src/a.ts b/src/a.ts\n' });
    let diffWrites = 0;
    const fsImpl = {
      ...fs,
      writeFile: async (file, data, options) => {
        if (String(file).includes('issue-17.diff')) diffWrites += 1;
        return fs.writeFile(file, data, options);
      },
    };
    const first = await writeRunRecord({ run: run(), artifactRoot: root, diff, fsImpl });
    expect(first.diffPath).toBe(path.join(path.dirname(first.path), 'issue-17.diff'));
    expect(await fs.readFile(first.diffPath, 'utf8')).toBe(diff);
    const second = await writeRunRecord({ run: run(), artifactRoot: root, diff, fsImpl });
    expect(second.written).toBe(false);
    expect(diffWrites).toBe(1);
  });

  it('keeps the note when the diff cannot be written', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(root);
    const failingFs = {
      ...fs,
      writeFile: async (file, data, options) => {
        if (String(file).includes('issue-17.diff')) throw new Error('disk is read-only');
        return fs.writeFile(file, data, options);
      },
    };
    const result = await writeRunRecord({
      run: run(), artifactRoot: root, diff: 'diff --git a/src/a.ts b/src/a.ts\n', fsImpl: failingFs,
    });
    expect(result.written).toBe(true);
    expect(result.diffPath).toBeNull();
    expect(result.diffError).toContain('disk is read-only');
    expect(await fs.readFile(result.path, 'utf8')).toContain('# Fix login (#17)');
  });

  it('finds the record only under the current artifacts root', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(root);
    const result = await writeRunRecord({ run: run(), artifactRoot: root });
    expect(await recordExists(recordPathFor({ artifactRoot: root, projectPath: 'group/repo', iid: 17 }))).toBe(result.path);
    const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(otherRoot);
    expect(await recordExists(recordPathFor({ artifactRoot: otherRoot, projectPath: 'group/repo', iid: 17 }))).toBeNull();
    expect(await recordExists(null)).toBeNull();
  });

  it('removes the note and the diff for a pruned run', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(root);
    const diff = renderRunDiff({ iid: 17, baseRef: 'origin/main', diff: 'diff --git a/src/a.ts b/src/a.ts\n' });
    const result = await writeRunRecord({ run: run(), artifactRoot: root, diff });
    await removeRunArtifacts({ artifactRoot: root, projectPath: 'group/repo', iid: 17 });
    await expect(fs.access(result.path)).rejects.toThrow();
    await expect(fs.access(result.diffPath)).rejects.toThrow();
    await expect(removeRunArtifacts({ artifactRoot: null, projectPath: 'group/repo', iid: 17 })).resolves.toBeUndefined();
  });
});

describe('delivery record verification sections', () => {
  it('renders the acceptance table, manual items, and the evidence extras', () => {
    const text = renderRunRecord(run({
      acceptanceChecklist: [
        { id: 'a1', criterion: '登录成功', status: 'met', evidence: 'login.test.js:12', owner: 'sam' },
        { id: 'a2', criterion: '登出后会话失效', status: 'unverified', evidence: '', owner: 'sam' },
      ],
      manualVerification: [
        { item: '登出后会话失效', steps: '在浏览器点登出', status: 'pending', owner: 'sam' },
      ],
      evidence: {
        rootCause: 'x', changes: 'y', verification: [], risks: 'z',
        environment: '需要测试账号', operations: '重启服务', migration: '无数据迁移',
        limitations: '仅覆盖桌面端', manualChecks: '登出后会话失效',
      },
      deliveryAttachments: [{ name: 'login.png', size: 2048, addedAt: '2026-12-13T00:00:00.000Z' }],
    }));
    expect(text).toContain('## 验收对照');
    expect(text).toContain('登录成功');
    expect(text).toContain('待人工确认');
    expect(text).toContain('## 人工验证');
    expect(text).toContain('在浏览器点登出');
    expect(text).toContain('## 环境与数据前置');
    expect(text).toContain('需要测试账号');
    expect(text).toContain('重启服务');
    expect(text).toContain('无数据迁移');
    expect(text).toContain('仅覆盖桌面端');
    expect(text).toContain('## 交付附件');
    expect(text).toContain('issue-17.attachments/login.png');
  });

  it('leaves the new sections out when the run carries nothing for them', () => {
    const text = renderRunRecord(run());
    expect(text).not.toContain('## 验收对照');
    expect(text).not.toContain('## 人工验证');
    expect(text).not.toContain('## 交付附件');
  });

  it('lists the diff report page and its failure reason in the attachments section', () => {
    const uploaded = renderRunRecord(run({
      diffReportName: 'diff-report.html',
      diffReportUrl: 'https://gitlab.example.com/uploads/abc/diff-report.html',
    }));
    expect(uploaded).toContain('## 交付附件');
    expect(uploaded).toContain('- 改动汇报页：[diff-report.html](https://gitlab.example.com/uploads/abc/diff-report.html)');

    const local = renderRunRecord(run({ diffReportName: 'diff-report.html', diffReportUrl: null }));
    expect(local).toContain('diff-report.html`（本机交付附件）');

    const failed = renderRunRecord(run({ diffReportError: '改动汇报页收集失败：boom' }));
    expect(failed).toContain('- 改动汇报页未生成：改动汇报页收集失败：boom');
  });
});

describe('attachment directory', () => {
  it('lists regular files with size and time, and refuses anything else', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-attachments-'));
    dirs.push(root);
    const directory = attachmentsDirectoryFor({ artifactRoot: root, projectPath: 'group/repo', iid: 17 });
    await fs.mkdir(path.join(directory, 'nested'), { recursive: true });
    await fs.writeFile(path.join(directory, 'login.png'), 'png');
    await fs.writeFile(path.join(directory, 'report.pdf'), 'pdf');
    await fs.writeFile(path.join(directory, 'nested', 'deep.txt'), 'x');

    const listed = await listRunAttachments({ artifactRoot: root, projectPath: 'group/repo', iid: 17 });
    expect(listed.map((entry) => entry.name)).toEqual(['login.png', 'report.pdf']);
    expect(listed[0]).toMatchObject({ name: 'login.png', size: 3 });
    expect(listed[0].addedAt).toEqual(expect.any(String));

    const missing = await listRunAttachments({ artifactRoot: root, projectPath: 'group/other', iid: 99 });
    expect(missing).toEqual([]);
  });

  it('removes the record, the diff, and the attachment directory together', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-attachments-'));
    dirs.push(root);
    const result = await writeRunRecord({ run: run(), artifactRoot: root, diff: 'diff --git a/a b/a\n' });
    const directory = attachmentsDirectoryFor({ artifactRoot: root, projectPath: 'group/repo', iid: 17 });
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'login.png'), 'png');

    await removeRunArtifacts({ artifactRoot: root, projectPath: 'group/repo', iid: 17 });
    await expect(fs.access(result.path)).rejects.toThrow();
    await expect(fs.access(directory)).rejects.toThrow();
  });
});

describe('renderRunDiff', () => {
  it('labels the range, stamps the capture time, and truncates a diff that exceeds the cap', () => {
    const text = renderRunDiff({ iid: 17, baseRef: 'origin/main', diff: 'x'.repeat(20), maxChars: 8 });
    expect(text).toContain('# GitLab issue #17 review diff');
    expect(text).toContain('# Range: origin/main...HEAD');
    expect(text).toContain('# Captured: ');
    expect(text).toContain('xxxxxxxx');
    expect(text).toContain('[truncated after 8 characters');
  });
});
