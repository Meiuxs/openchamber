import { describe, expect, it } from 'vitest';
import {
  buildAcceptanceChecklist,
  buildManualVerification,
  classifyReviewTier,
  DEFAULT_TIER_THRESHOLDS,
  matchSensitivePaths,
  mergeAcceptanceChecklist,
  nextReviewTier,
  normalizeTierHint,
  parseAcceptanceCriteria,
  parseRuleLines,
  reviewPlanOf,
  reviewTierBudget,
  truncateRuleText,
} from './review-policy.js';

describe('review policy', () => {
  it('normalizes an unsupported complex hint to standard', () => {
    expect(normalizeTierHint({ hint: 'complex', riskSignals: [] })).toBe('standard');
    expect(normalizeTierHint({ hint: 'complex', riskSignals: ['security'] })).toBe('complex');
    expect(normalizeTierHint({ hint: 'simple', simpleReason: '' })).toBe('standard');
    expect(normalizeTierHint({ hint: 'simple', simpleReason: 'one module' })).toBe('simple');
  });

  it('raises a simple hint when the diff is large', () => {
    expect(classifyReviewTier({
      hint: 'simple', files: 12, lines: 400, sensitivePaths: [],
    })).toBe('complex');
  });

  it('forces complex when a sensitive path is touched', () => {
    expect(classifyReviewTier({
      hint: 'simple', files: 1, lines: 2, sensitivePaths: ['packages/auth/session.ts'],
    })).toBe('complex');
  });

  it('keeps the hint when it is higher than the facts', () => {
    expect(classifyReviewTier({
      hint: 'complex', files: 1, lines: 2, sensitivePaths: [],
    })).toBe('complex');
  });

  it('classifies a small diff without a hint as standard', () => {
    expect(classifyReviewTier({
      hint: 'standard', files: 1, lines: 2, sensitivePaths: [], thresholds: DEFAULT_TIER_THRESHOLDS,
    })).toBe('standard');
  });

  it('matches a nested auth file', () => {
    expect(matchSensitivePaths(['packages/web/server/lib/auth/session.ts'], ['**/auth/**']))
      .toEqual(['packages/web/server/lib/auth/session.ts']);
  });

  it('matches a root package manifest', () => {
    expect(matchSensitivePaths(['package.json', 'packages/ui/package.json'], ['**/package.json']))
      .toEqual(['package.json', 'packages/ui/package.json']);
  });

  it('does not match an unrelated path', () => {
    expect(matchSensitivePaths(['packages/ui/src/button.tsx'], ['**/auth/**'])).toEqual([]);
  });

  it('parses the feature acceptance section and stops at the next heading', () => {
    expect(parseAcceptanceCriteria('## 验收标准\n\n- 登录成功\n- 失败有提示\n\n## 不做的范围\n- x'))
      .toEqual(['登录成功', '失败有提示']);
  });

  it('parses the bug expected-result section', () => {
    expect(parseAcceptanceCriteria('## 期望结果\n\n登录后回到首页')).toEqual(['登录后回到首页']);
  });

  it('prefers 验收标准 over 期望结果 and falls back only when it is empty or a placeholder', () => {
    expect(parseAcceptanceCriteria([
      '## 期望结果', '登录后回到首页', '', '## 验收标准', '- AC-1 登录成功', '- AC-2 失败提示',
    ].join('\n'))).toEqual(['AC-1 登录成功', 'AC-2 失败提示']);
    expect(parseAcceptanceCriteria([
      '## 验收标准', '待补充', '', '## 期望结果', '登录后回到首页',
    ].join('\n'))).toEqual(['登录后回到首页']);
    expect(parseAcceptanceCriteria([
      '## 验收标准', '<!-- 可选 -->', '', '## 期望结果', '登录后回到首页',
    ].join('\n'))).toEqual(['登录后回到首页']);
  });

  it('falls back to triage criteria when the template has none', () => {
    expect(buildAcceptanceChecklist([], ['报告成立']).map((entry) => entry.criterion)).toEqual(['报告成立']);
  });

  it('keeps existing status when rebuilding the checklist', () => {
    const existing = [{ id: 'a1', criterion: '登录成功', status: 'met', evidence: 'test', owner: 'sam' }];
    expect(mergeAcceptanceChecklist(existing, buildAcceptanceChecklist(['登录成功']))[0])
      .toMatchObject({ status: 'met', evidence: 'test', owner: 'sam' });
  });

  it('merges unverified acceptance items with the implementer hand-checks', () => {
    const checklist = [
      { id: 'a1', criterion: '登录成功', status: 'met', evidence: 'test', owner: 'sam' },
      { id: 'a2', criterion: '登出后会话失效', status: 'unverified', evidence: '', owner: 'sam' },
    ];
    const existing = [{ item: '登出后会话失效', steps: '点登出', status: 'confirmed', owner: 'lee' }];
    const manual = buildManualVerification({
      checklist,
      manualChecks: '- 重启后配置生效\n登出后会话失效',
      owner: 'sam',
      existing,
    });
    expect(manual).toEqual([
      { item: '登出后会话失效', steps: '点登出', status: 'confirmed', owner: 'lee' },
      { item: '重启后配置生效', steps: '', status: 'pending', owner: 'sam' },
    ]);
  });

  it('assigns stable rule ids', () => {
    expect(parseRuleLines('- no console\n2. require tests', 'project'))
      .toEqual([{ id: 'project:1', text: 'no console' }, { id: 'project:2', text: 'require tests' }]);
  });

  it('marks a truncated rule', () => {
    expect(truncateRuleText('abcdef', 3)).toEqual({ text: 'abc', truncated: true });
    expect(truncateRuleText('abc', 3)).toEqual({ text: 'abc', truncated: false });
  });

  it('maps tiers to review shapes and budgets', () => {
    expect(reviewPlanOf('simple')).toEqual({ mode: 'single', recheck: false, maxRevisions: 1 });
    expect(reviewPlanOf('standard')).toEqual({ mode: 'dual', recheck: false, maxRevisions: 2 });
    expect(reviewPlanOf('complex')).toEqual({ mode: 'dual', recheck: true, maxRevisions: 3 });
    expect(reviewTierBudget('complex')).toBe(3);
  });

  it('escalates at most to complex', () => {
    expect(nextReviewTier('simple')).toBe('standard');
    expect(nextReviewTier('standard')).toBe('complex');
    expect(nextReviewTier('complex')).toBeNull();
  });
});
