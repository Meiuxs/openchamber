import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createGitlabIssueLedger, ledgerKey } from './ledger.js';

const dirs = [];
const tempFile = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-ledger-'));
  dirs.push(dir);
  return path.join(dir, 'gitlab-issue-runs.json');
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const run = (overrides = {}) => ({
  origin: 'https://gitlab.example.com', projectId: 42, iid: 17, kind: 'bug',
  phase: 'claimed', targetBranch: 'main', branch: 'openchamber/issue-17-fix',
  actorUserId: 7, actorAccountId: 'acc-7', sessionId: null, worktreePath: null,
  mrIid: null, attempts: 1, leaseUntil: null,
  since: '2026-11-12T09:40:00.000Z', updatedAt: '2026-11-12T09:40:00.000Z',
  lastError: null, blockedReason: null, approvalNoteId: null, planNoteId: null,
  evidenceNoteId: null, ...overrides,
});

describe('GitLab issue ledger', () => {
  it('writes atomically and reads back', async () => {
    const filePath = await tempFile();
    const ledger = createGitlabIssueLedger({ filePath });
    const entry = run();
    await ledger.put(entry);
    expect(await ledger.get(ledgerKey(entry.origin, entry.projectId, entry.iid))).toMatchObject(entry);
    const files = await fs.readdir(path.dirname(filePath));
    expect(files).toEqual(['gitlab-issue-runs.json']);
  });

  it('round-trips review tiers and axes without dropping old fields', async () => {
    const filePath = await tempFile();
    const ledger = createGitlabIssueLedger({ filePath });
    const entry = run({
      reviewTier: 'standard',
      reviewTierHint: 'simple',
      reviewRiskSignals: ['security'],
      reviewFacts: { files: 4, lines: 80, sensitivePaths: [], capturedAt: '2026-12-13T00:00:00.000Z' },
      reviewAxes: {
        requirements: {
          startedAt: '2026-12-13T00:00:00.000Z',
          verdict: 'approve',
          summary: 'covered',
          findings: [],
          reviewedSha: 'abc',
        },
      },
      reviewEscalations: 1,
      acceptanceChecklist: [{ id: 'a1', criterion: '登录成功', status: 'met', evidence: 'test', owner: 'sam' }],
      manualVerification: [{ item: 'check UI', steps: 'open page', status: 'pending', owner: 'sam' }],
      deliveryAttachments: [{ name: 'login.png', size: 12, addedAt: '2026-12-13T00:00:00.000Z' }],
      effectiveRules: {
        capturedAt: '2026-12-13T00:00:00.000Z',
        baseRef: 'origin/main',
        sources: [{ id: 'project:1', source: 'project', text: 'no console', truncated: false }],
        conflict: false,
      },
      issueBodyHash: 'hash',
    });
    await ledger.put(entry);
    const stored = await ledger.get(ledgerKey(entry.origin, entry.projectId, entry.iid));
    expect(stored?.reviewTier).toBe('standard');
    expect(stored?.reviewAxes?.requirements?.verdict).toBe('approve');
    expect(stored?.acceptanceChecklist?.[0].criterion).toBe('登录成功');
    expect(stored?.effectiveRules?.sources[0].id).toBe('project:1');
  });

  it('recovers from a corrupted file and preserves it as a backup', async () => {
    const filePath = await tempFile();
    await fs.writeFile(filePath, '{not json', 'utf8');
    const ledger = createGitlabIssueLedger({ filePath });
    expect(await ledger.list()).toEqual([]);
    const files = await fs.readdir(path.dirname(filePath));
    expect(files.some((name) => name.includes('.corrupt-'))).toBe(true);
  });

  it('drops done records older than thirty days on write', async () => {
    const now = Date.parse('2026-11-12T10:00:00.000Z');
    const filePath = await tempFile();
    const ledger = createGitlabIssueLedger({ filePath, now: () => now });
    await ledger.put(run({ iid: 1, phase: 'done', updatedAt: '2026-10-01T00:00:00.000Z' }));
    await ledger.put(run({ iid: 2, phase: 'done', updatedAt: '2026-11-01T00:00:00.000Z' }));
    await ledger.put(run({ iid: 3, phase: 'implementing' }));
    const iids = (await ledger.list()).map((entry) => entry.iid).sort();
    expect(iids).toEqual([2, 3]);
  });

  it('hands pruned entries to the artifacts cleanup hook', async () => {
    const now = Date.parse('2026-11-12T10:00:00.000Z');
    const filePath = await tempFile();
    const pruned = [];
    const ledger = createGitlabIssueLedger({
      filePath,
      now: () => now,
      onPrune: (entry) => { pruned.push(entry.iid); },
    });
    await ledger.put(run({ iid: 1, phase: 'done', updatedAt: '2026-10-01T00:00:00.000Z' }));
    await ledger.put(run({ iid: 2, phase: 'done', updatedAt: '2026-10-02T00:00:00.000Z' }));
    await ledger.put(run({ iid: 3, phase: 'done', updatedAt: '2026-11-01T00:00:00.000Z' }));
    expect(pruned.sort()).toEqual([1, 2]);
  });

  it('serializes overlapping writes without losing entries', async () => {
    const filePath = await tempFile();
    const ledger = createGitlabIssueLedger({ filePath });
    await Promise.all([1, 2, 3].map((iid) => ledger.put(run({ iid }))));
    expect((await ledger.list()).map((entry) => entry.iid).sort()).toEqual([1, 2, 3]);
  });

  it('updates an entry and stamps updatedAt', async () => {
    const filePath = await tempFile();
    const now = Date.parse('2026-11-12T11:00:00.000Z');
    const ledger = createGitlabIssueLedger({ filePath, now: () => now });
    await ledger.put(run());
    const key = ledgerKey('https://gitlab.example.com', 42, 17);
    const updated = await ledger.update(key, { phase: 'implementing' });
    expect(updated).toMatchObject({ phase: 'implementing', updatedAt: '2026-11-12T11:00:00.000Z' });
    expect(await ledger.get(key)).toMatchObject({ phase: 'implementing' });
  });

  it('round-trips the delivery record fields', async () => {
    const filePath = await tempFile();
    const ledger = createGitlabIssueLedger({ filePath });
    const entry = run({
      changeSummary: {
        baseRef: 'origin/main',
        files: [{ path: 'src/a.ts', status: 'modified', added: 3, removed: 1 }],
        commits: [{ sha: 'abc1234', subject: 'fix: guard the retry' }],
        capturedAt: '2026-11-24T09:00:00.000Z',
      },
      verifyResult: { command: 'bun test', code: 0, outputTail: 'ok', at: '2026-11-24T09:01:00.000Z' },
      approvedBy: { login: 'mei', userId: 7, accountId: 'acc-7', at: '2026-11-24T08:00:00.000Z' },
      reviewHistory: [{
        seq: 1, kind: 'review', round: 0, verdict: 'approve', summary: 'Looks right', findings: [],
        impact: {
          modules: 'auth', business: 'Login keeps working', compatibility: 'Tokens stay valid',
          rollback: 'Revert', testScope: 'Login',
          affectedFeatures: [{ feature: '登录流程', impact: '直接 / 高', change: '保持会话', verify: '刷新后仍登录' }],
          regressionScope: '登出与令牌刷新',
          testScenarios: [{ scenario: '登录后刷新', steps: '提交账号后刷新', expected: '仍已登录', data: '测试账号' }],
        },
        at: '2026-11-24T09:02:00.000Z',
      }],
      feedbackHistory: [{ round: 1, items: [{ author: 'rev', text: 'rename this' }], at: '2026-11-24T09:03:00.000Z' }],
    });
    await ledger.put(entry);
    expect(await ledger.get(ledgerKey(entry.origin, entry.projectId, entry.iid))).toMatchObject(entry);
  });
});
