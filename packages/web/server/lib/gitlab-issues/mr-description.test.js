import { describe, expect, it } from 'vitest';
import { buildMrDescription } from './mr-description.js';

const run = (overrides = {}) => ({
  iid: 17,
  kind: 'bug',
  evidence: {
    rootCause: 'The retry loop drops the token',
    changes: 'Keep the token across retries',
    verification: [{ command: 'bun test auth', result: 'pass' }],
    risks: 'Token refresh ordering',
  },
  changeSummary: {
    baseRef: 'origin/main',
    files: [{ path: 'src/login.js', status: 'modified', added: 3, removed: 1 }],
    commits: [{ sha: 'abc1234', subject: 'fix: keep the token' }],
    capturedAt: '2026-11-24T09:04:00.000Z',
  },
  reviewImpact: {
    modules: 'auth, session',
    business: 'Login keeps working for every account',
    compatibility: 'Existing tokens stay valid',
    rollback: 'Revert the branch',
    testScope: 'Login and logout',
  },
  ...overrides,
});

describe('buildMrDescription', () => {
  it('carries the per-PR analysis the enterprise review asks for', () => {
    const text = buildMrDescription(run());
    expect(text).toContain('## PR 变更影响分析');
    expect(text).toContain('### 修改点');
    expect(text).toContain('| src/login.js | 修改 | 3 | 1 |');
    expect(text).toContain('abc1234 fix: keep the token');
    expect(text).toContain('### 影响范围');
    expect(text).toContain('auth, session');
    expect(text).toContain('### 业务影响');
    expect(text).toContain('Login keeps working for every account');
  });

  it('falls back to the evidence when no review impact was recorded', () => {
    const text = buildMrDescription(run({ reviewImpact: null }));
    expect(text).toContain('### 修改点');
    expect(text).toContain('Keep the token across retries');
    expect(text).toContain('### 业务影响');
    expect(text).toContain('Token refresh ordering');
    expect(text).not.toContain('### 影响范围');
  });

  it('omits the analysis when the run has nothing to say', () => {
    const text = buildMrDescription(run({ evidence: null, changeSummary: null, reviewImpact: null }));
    expect(text).not.toContain('## PR 变更影响分析');
    expect(text).toContain('## 生成阶段');
  });
});
