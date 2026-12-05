import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  escapeMarkdownCell, escapeMarkdownText, fencedText,
  recordExists, recordLocationFor, renderRunDiff, renderRunRecord, writeRunRecord,
} from './record.js';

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
    { seq: 2, kind: 'review', round: 1, verdict: 'approve', summary: 'Now it is right', findings: [], at: '2026-11-24T09:06:00.000Z' },
  ],
  feedbackHistory: [{ round: 1, items: [{ author: 'rev', text: 'Please rename this' }], at: '2026-11-24T09:07:00.000Z' }],
  events: [{ at: '2026-11-24T09:00:00.000Z', kind: 'phase', from: null, to: 'claimed' }],
  ...overrides,
});

describe('record helpers', () => {
  it('builds stable primary and fallback paths without escaping the checkout', () => {
    const location = recordLocationFor({ checkoutPath: 'D:/repo', projectPath: '../group/repo', iid: 17 });
    expect(location.primary).toBe(path.join('D:/repo', '.openchamber', 'issue-records', '__', 'group', 'repo', 'issue-17.md'));
    expect(location.fallback).toBe(path.join('D:/repo', '.git', 'openchamber', 'issue-records', '__', 'group', 'repo', 'issue-17.md'));
    const other = recordLocationFor({ checkoutPath: 'D:/repo', projectPath: 'group/other', iid: 17 });
    expect(other.primary).not.toBe(location.primary);
  });

  it('moves the primary record under the configured artifacts root', () => {
    const location = recordLocationFor({
      checkoutPath: 'D:/repo', projectPath: 'group/repo', iid: 17, artifactRoot: 'D:/artifacts',
    });
    expect(location.artifact).toBe(path.join(path.resolve('D:/artifacts'), 'gitlab-issues', 'group', 'repo', 'issue-17.md'));
    expect(location.primary).toBe(location.artifact);
    expect(location.legacyPrimary).toBe(path.join('D:/repo', '.openchamber', 'issue-records', 'group', 'repo', 'issue-17.md'));
    expect(location.legacyFallback).toBe(path.join('D:/repo', '.git', 'openchamber', 'issue-records', 'group', 'repo', 'issue-17.md'));
    expect(recordLocationFor({ checkoutPath: 'D:/repo', projectPath: 'group/repo', iid: 17, artifactRoot: '  ' }).artifact).toBeNull();
  });

  it('escapes table cells, block markers, and fences', () => {
    expect(escapeMarkdownCell('a | b\nc')).toBe('a \\| b c');
    expect(escapeMarkdownText('## forged\n- item')).toContain('\\#\\# forged');
    expect(fencedText('```js\nx\n```')).toContain('````');
  });
});

describe('renderRunRecord', () => {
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
    expect(text).toContain('src/a.ts（修改，+3/-1）');
    expect(text).toContain('abc1234 fix: keep the token');
    expect(text).toContain('### 影响范围');
    expect(text).toContain('影响模块：auth, session');
    expect(text).toContain('兼容性：Existing tokens stay valid');
    expect(text).toContain('测试范围：Login, logout, token refresh');
    expect(text).toContain('### 业务影响');
    expect(text).toContain('业务影响：Login and logout keep working for every account');
    expect(text).toContain('回滚方式：Revert the branch and redeploy');
    expect(text).not.toContain('### 合并影响');
  });

  it('keeps the section useful when the review recorded no impact', () => {
    const text = renderRunRecord(run({ reviewImpact: null }));
    expect(text).toContain('## PR 变更影响分析');
    expect(text).toContain('### 修改点');
    expect(text).toContain('### 业务影响');
    expect(text).not.toContain('### 影响范围');
  });

  it('omits sections with no data and never throws on an old entry', () => {
    const text = renderRunRecord(run({
      triage: null, plan: null, evidence: null, changeSummary: null, verifyResult: null,
      reviewHistory: null, reviewImpact: null, feedbackHistory: null, events: null,
    }));
    expect(text).not.toContain('## 变更文件');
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
  it('writes under the checkout, appends the exclude entry once, and skips identical content', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'record-checkout-'));
    dirs.push(checkout);
    const exclude = path.join(checkout, '.git', 'info', 'exclude');
    await fs.mkdir(path.dirname(exclude), { recursive: true });
    const first = await writeRunRecord({ run: run(), checkoutPath: checkout, excludePath: exclude });
    expect(first.written).toBe(true);
    expect(await fs.readFile(exclude, 'utf8')).toContain('.openchamber/issue-records/');
    const second = await writeRunRecord({ run: run(), checkoutPath: checkout, excludePath: exclude });
    expect(second.written).toBe(false);
    expect((await fs.readFile(exclude, 'utf8')).match(/\.openchamber\/issue-records\//g)).toHaveLength(1);
    const newer = await writeRunRecord({
      run: run({ updatedAt: '2026-11-24T10:00:00.000Z' }),
      checkoutPath: checkout,
      excludePath: exclude,
    });
    expect(newer.written).toBe(false);
  });

  it('falls back when the exclude file cannot be written', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'record-checkout-'));
    dirs.push(checkout);
    const exclude = path.join(checkout, '.git', 'info', 'exclude');
    await fs.mkdir(path.dirname(exclude), { recursive: true });
    const failingFs = {
      ...fs,
      readFile: async (file, encoding) => {
        if (String(file) === exclude) throw new Error('read-only');
        return fs.readFile(file, encoding);
      },
      writeFile: async (file, data, options) => {
        if (String(file) === exclude) throw new Error('read-only');
        return fs.writeFile(file, data, options);
      },
    };
    const result = await writeRunRecord({ run: run(), checkoutPath: checkout, excludePath: exclude, fsImpl: failingFs });
    expect(result.path).toContain(path.join('.git', 'openchamber', 'issue-records'));
  });

  it('falls back inside .git when no exclude path is available', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'record-checkout-'));
    dirs.push(checkout);
    const result = await writeRunRecord({ run: run(), checkoutPath: checkout, excludePath: null });
    expect(result.path).toContain(path.join('.git', 'openchamber', 'issue-records'));
    expect(await recordExists(recordLocationFor({ checkoutPath: checkout, projectPath: 'group/repo', iid: 17 }))).toBe(result.path);
  });

  it('writes the review diff beside the note and does not rewrite an identical diff', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'record-checkout-'));
    dirs.push(checkout);
    const exclude = path.join(checkout, '.git', 'info', 'exclude');
    await fs.mkdir(path.dirname(exclude), { recursive: true });
    const diff = renderRunDiff({ iid: 17, baseRef: 'origin/main', diff: 'diff --git a/src/a.ts b/src/a.ts\n' });
    let diffWrites = 0;
    const fsImpl = {
      ...fs,
      writeFile: async (file, data, options) => {
        if (String(file).includes('issue-17.diff')) diffWrites += 1;
        return fs.writeFile(file, data, options);
      },
    };
    const first = await writeRunRecord({ run: run(), checkoutPath: checkout, excludePath: exclude, diff, fsImpl });
    expect(first.diffPath).toBe(path.join(path.dirname(first.path), 'issue-17.diff'));
    expect(await fs.readFile(first.diffPath, 'utf8')).toBe(diff);
    const second = await writeRunRecord({ run: run(), checkoutPath: checkout, excludePath: exclude, diff, fsImpl });
    expect(second.written).toBe(false);
    expect(diffWrites).toBe(1);
  });

  it('writes the record and diff under the artifacts root without an exclude entry', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'record-checkout-'));
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(checkout, root);
    const exclude = path.join(checkout, '.git', 'info', 'exclude');
    await fs.mkdir(path.dirname(exclude), { recursive: true });
    const diff = renderRunDiff({ iid: 17, baseRef: 'origin/main', diff: 'diff --git a/src/a.ts b/src/a.ts\n' });
    const result = await writeRunRecord({ run: run(), checkoutPath: checkout, excludePath: exclude, artifactRoot: root, diff });
    expect(result.path).toBe(path.join(path.resolve(root), 'gitlab-issues', 'group', 'repo', 'issue-17.md'));
    expect(result.diffPath).toBe(path.join(path.resolve(root), 'gitlab-issues', 'group', 'repo', 'issue-17.diff'));
    expect(await fs.readFile(result.path, 'utf8')).toContain('# Fix login (#17)');
    expect(await fs.readFile(exclude, 'utf8').catch(() => '')).not.toContain('.openchamber/issue-records/');
    const location = recordLocationFor({ checkoutPath: checkout, projectPath: 'group/repo', iid: 17, artifactRoot: root });
    expect(await recordExists(location)).toBe(result.path);
    const movedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'record-artifacts-'));
    dirs.push(movedRoot);
    expect(await recordExists(recordLocationFor({
      checkoutPath: checkout, projectPath: 'group/repo', iid: 17, artifactRoot: movedRoot,
    }))).toBeNull();
  });

  it('falls back to the checkout when the artifacts root cannot be written', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'record-checkout-'));
    dirs.push(checkout);
    const exclude = path.join(checkout, '.git', 'info', 'exclude');
    await fs.mkdir(path.dirname(exclude), { recursive: true });
    const failingFs = {
      ...fs,
      mkdir: async (target, options) => {
        if (String(target).includes('unwritable-artifacts')) throw new Error('artifacts root is read-only');
        return fs.mkdir(target, options);
      },
    };
    const artifactRoot = path.join(checkout, 'unwritable-artifacts');
    const result = await writeRunRecord({
      run: run(), checkoutPath: checkout, excludePath: exclude, artifactRoot, fsImpl: failingFs,
    });
    expect(result.path).toContain(path.join('.openchamber', 'issue-records'));
    expect(await fs.readFile(result.path, 'utf8')).toContain('# Fix login (#17)');
  });

  it('keeps the note when the diff cannot be written', async () => {
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), 'record-checkout-'));
    dirs.push(checkout);
    const exclude = path.join(checkout, '.git', 'info', 'exclude');
    await fs.mkdir(path.dirname(exclude), { recursive: true });
    const failingFs = {
      ...fs,
      writeFile: async (file, data, options) => {
        if (String(file).includes('issue-17.diff')) throw new Error('disk is read-only');
        return fs.writeFile(file, data, options);
      },
    };
    const result = await writeRunRecord({
      run: run(), checkoutPath: checkout, excludePath: exclude,
      diff: 'diff --git a/src/a.ts b/src/a.ts\n', fsImpl: failingFs,
    });
    expect(result.written).toBe(true);
    expect(result.diffPath).toBeNull();
    expect(result.diffError).toContain('disk is read-only');
    expect(await fs.readFile(result.path, 'utf8')).toContain('# Fix login (#17)');
  });
});

describe('renderRunDiff', () => {
  it('labels the range and truncates a diff that exceeds the cap', () => {
    const text = renderRunDiff({ iid: 17, baseRef: 'origin/main', diff: 'x'.repeat(20), maxChars: 8 });
    expect(text).toContain('# GitLab issue #17 review diff');
    expect(text).toContain('# Range: origin/main...HEAD');
    expect(text).toContain('xxxxxxxx');
    expect(text).toContain('[truncated after 8 characters');
  });
});
