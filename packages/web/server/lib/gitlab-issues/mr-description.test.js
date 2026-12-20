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
    affectedFeatures: [
      {
        feature: '登录流程',
        impact: '直接 / 高',
        change: '登录后刷新页面仍保持会话',
        verify: '重试时不会丢失令牌',
      },
      {
        feature: '登出入口',
        impact: '间接 / 中',
        change: '登出后清理会话',
        verify: '点击登出后回到登录页',
      },
    ],
    regressionScope: '令牌刷新与多标签页会话',
    testScenarios: [
      {
        scenario: '登录后刷新页面',
        steps: '打开登录页提交有效账号，然后刷新页面',
        expected: '页面仍以已登录状态显示',
        data: '测试账号 tester@example.com',
      },
      {
        scenario: '登出后访问受保护页面',
        steps: '点击登出，再直接打开受保护页面',
        expected: '跳转到登录页',
      },
    ],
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

  it('shows the priority, impact modules, and out-of-scope contract from the run', () => {
    const text = buildMrDescription(run({
      priority: 'P2',
      impactModules: ['packages/ui'],
      outOfScope: '- no API change',
    }));
    expect(text).toContain('**优先级**：P2');
    expect(text).toContain('**影响模块**：packages/ui');
    expect(text).toContain('**不做的范围**：- no API change');
    const bare = buildMrDescription(run());
    expect(bare).not.toContain('**优先级**：');
    expect(bare).not.toContain('**不做的范围**：');
  });

  it('falls back to the evidence when no review impact was recorded', () => {
    const text = buildMrDescription(run({ reviewImpact: null }));
    expect(text).toContain('### 修改点');
    expect(text).toContain('Keep the token across retries');
    expect(text).toContain('### 业务影响');
    expect(text).toContain('Token refresh ordering');
    expect(text).not.toContain('### 影响范围');
  });

  it('renders the tester-facing sections from the impact report', () => {
    const text = buildMrDescription(run());
    expect(text).toContain('### 受影响功能');
    expect(text).toContain('| 功能/场景 | 影响 | 用户可见变化 | 验证要点 |');
    expect(text).toContain('| 登录流程 | 直接 / 高 | 登录后刷新页面仍保持会话 | 重试时不会丢失令牌 |');
    expect(text).toContain('### 回归范围');
    expect(text).toContain('回归范围：令牌刷新与多标签页会话');
    expect(text).toContain('### 测试场景');
    expect(text).toContain('1. 场景：登录后刷新页面');
    expect(text).toContain('   - 步骤：打开登录页提交有效账号，然后刷新页面');
    expect(text).toContain('   - 预期：页面仍以已登录状态显示');
    expect(text).toContain('   - 测试数据：测试账号 tester@example.com');
    expect(text).toContain('2. 场景：登出后访问受保护页面');
    expect(text).not.toContain('测试数据：none');
  });

  it('skips the tester-facing sections when an old impact record lacks them', () => {
    const text = buildMrDescription(run({
      reviewImpact: {
        modules: 'auth, session',
        business: 'Login keeps working for every account',
        compatibility: 'Existing tokens stay valid',
        rollback: 'Revert the branch',
        testScope: 'Login and logout',
      },
    }));
    expect(text).toContain('### 影响范围');
    expect(text).toContain('### 业务影响');
    expect(text).not.toContain('### 受影响功能');
    expect(text).not.toContain('### 回归范围');
    expect(text).not.toContain('### 测试场景');
  });

  it('lists the acceptance checklist and the manual reviewer checklist', () => {
    const text = buildMrDescription(run({
      acceptanceChecklist: [
        { id: 'a1', criterion: '登录成功', status: 'met', evidence: 'login.test.js:12', owner: 'sam' },
        { id: 'a2', criterion: '登出后会话失效', status: 'unverified', evidence: '', owner: 'sam' },
      ],
      manualVerification: [
        { item: '登出后会话失效', steps: '点登出后刷新页面', status: 'pending', owner: 'sam' },
      ],
      evidence: {
        rootCause: 'x', changes: 'y', verification: [], risks: 'z',
        environment: '需要测试账号', limitations: '仅覆盖桌面端',
      },
    }));
    expect(text).toContain('## 验收对照');
    expect(text).toContain('[已满足] 登录成功');
    expect(text).toContain('[待人工确认] 登出后会话失效');
    expect(text).toContain('## 待人工确认');
    expect(text).toContain('- [ ] 登出后会话失效');
    expect(text).toContain('## 交付说明');
    expect(text).toContain('需要测试账号');
    expect(text).toContain('仅覆盖桌面端');
  });

  it('omits the analysis when the run has nothing to say', () => {
    const text = buildMrDescription(run({ evidence: null, changeSummary: null, reviewImpact: null }));
    expect(text).not.toContain('## PR 变更影响分析');
    expect(text).toContain('## 生成阶段');
  });

  it('links the diff report page as a reading entry, not an acceptance criterion', () => {
    const text = buildMrDescription(run({
      diffReportName: 'diff-report.html',
      diffReportUrl: 'https://gitlab.example.com/uploads/abc/diff-report.html',
    }));
    expect(text).toContain('## 改动汇报页');
    expect(text).toContain('[diff-report.html](https://gitlab.example.com/uploads/abc/diff-report.html)');
    expect(text).toContain('不是验收依据');
  });

  it('names the local copy when the page was not uploaded and stays silent without one', () => {
    const local = buildMrDescription(run({ diffReportName: 'diff-report.html', diffReportUrl: null }));
    expect(local).toContain('diff-report.html（本机交付附件）');
    const absent = buildMrDescription(run());
    expect(absent).not.toContain('## 改动汇报页');
  });
});
