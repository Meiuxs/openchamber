import type { RunEntry } from './ledger.js';
import type { ImpactFeature, TestScenario } from './prompts.js';
import { isPlainObject, isString } from '../shared/guards.js';
import { escapeMarkdownText, isFilled, pushLabeled, tableCell } from './markdown.js';

export const MAX_IMPACT_FILES = 50;
export const MAX_IMPACT_COMMITS = 30;

const CHANGE_STATUS_LABELS = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
};

const renderChangeFiles = (run: RunEntry): string[] => {
  const files = Array.isArray(run.changeSummary?.files) ? run.changeSummary.files : [];
  if (files.length === 0) return [];
  const lines = ['', '| 文件 | 状态 | + | - |', '| --- | --- | --- | --- |'];
  for (const file of files.slice(0, MAX_IMPACT_FILES)) {
    const status = CHANGE_STATUS_LABELS[file.status];
    const added = file.added === null || file.added === undefined ? '-' : file.added;
    const removed = file.removed === null || file.removed === undefined ? '-' : file.removed;
    lines.push(`| ${tableCell(file.path)} | ${tableCell(status)} | ${added} | ${removed} |`);
  }
  if (files.length > MAX_IMPACT_FILES) lines.push(`- 其余 ${files.length - MAX_IMPACT_FILES} 个文件未列出`);
  return lines;
};

const renderCommits = (run: RunEntry): string[] => {
  const commits = Array.isArray(run.changeSummary?.commits) ? run.changeSummary.commits : [];
  if (commits.length === 0) return [];
  const subjects = commits
    .slice(0, MAX_IMPACT_COMMITS)
    .map((commit) => `${escapeMarkdownText(commit.sha)} ${escapeMarkdownText(commit.subject)}`)
    .join('；');
  const lines = [`- 提交：${subjects}`];
  if (commits.length > MAX_IMPACT_COMMITS) lines.push(`- 其余 ${commits.length - MAX_IMPACT_COMMITS} 个提交未列出`);
  return lines;
};

const renderModificationPoints = (run: RunEntry): string[] => {
  const lines: string[] = [];
  pushLabeled(lines, '修改说明', run.evidence?.changes);
  lines.push(...renderChangeFiles(run));
  lines.push(...renderCommits(run));
  return lines;
};

const renderImpactScope = (run: RunEntry): string[] => {
  const lines: string[] = [];
  pushLabeled(lines, '影响模块', run.reviewImpact?.modules);
  pushLabeled(lines, '兼容性', run.reviewImpact?.compatibility);
  pushLabeled(lines, '测试范围', run.reviewImpact?.testScope);
  if (lines.length === 0) {
    const planned = Array.isArray(run.plan?.files) ? run.plan.files.filter(isFilled) : [];
    if (planned.length > 0) {
      lines.push(`- 方案涉及文件：${planned.map((file) => escapeMarkdownText(file)).join('、')}`);
    }
  }
  return lines;
};

const renderBusinessImpact = (run: RunEntry): string[] => {
  const lines: string[] = [];
  pushLabeled(lines, '业务影响', run.reviewImpact?.business);
  pushLabeled(lines, '风险', run.evidence?.risks);
  pushLabeled(lines, '回滚方式', run.reviewImpact?.rollback);
  return lines;
};

const readFeatures = (run: RunEntry): ImpactFeature[] => {
  const entries: unknown = run.reviewImpact?.affectedFeatures;
  if (!Array.isArray(entries)) return [];
  const features: ImpactFeature[] = [];
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    const feature = isString(entry.feature) ? entry.feature.trim() : '';
    const impact = isString(entry.impact) ? entry.impact.trim() : '';
    const change = isString(entry.change) ? entry.change.trim() : '';
    const verify = isString(entry.verify) ? entry.verify.trim() : '';
    if (!feature || !impact || !change || !verify) continue;
    features.push({ feature, impact, change, verify });
  }
  return features;
};

const readScenarios = (run: RunEntry): TestScenario[] => {
  const entries: unknown = run.reviewImpact?.testScenarios;
  if (!Array.isArray(entries)) return [];
  const scenarios: TestScenario[] = [];
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    const scenario = isString(entry.scenario) ? entry.scenario.trim() : '';
    const steps = isString(entry.steps) ? entry.steps.trim() : '';
    const expected = isString(entry.expected) ? entry.expected.trim() : '';
    if (!scenario || !steps || !expected) continue;
    const data = isString(entry.data) ? entry.data.trim() : '';
    scenarios.push(data ? { scenario, steps, expected, data } : { scenario, steps, expected });
  }
  return scenarios;
};

const renderAffectedFeatures = (run: RunEntry): string[] => {
  const features = readFeatures(run);
  if (features.length === 0) return [];
  return [
    '| 功能/场景 | 影响 | 用户可见变化 | 验证要点 |',
    '| --- | --- | --- | --- |',
    ...features.map((entry) => (
      `| ${tableCell(entry.feature)} | ${tableCell(entry.impact)} | ${tableCell(entry.change)} | ${tableCell(entry.verify)} |`
    )),
  ];
};

const renderRegressionScope = (run: RunEntry): string[] => {
  const lines: string[] = [];
  pushLabeled(lines, '回归范围', run.reviewImpact?.regressionScope);
  return lines;
};

const renderLabelledLines = (label: string, value: string): string[] => {
  const lines = value.split(/\r?\n/);
  if (lines.length === 1) return [`   - ${label}：${escapeMarkdownText(value)}`];
  return [`   - ${label}：`, ...lines.map((line) => `     ${escapeMarkdownText(line)}`)];
};

const renderTestScenarios = (run: RunEntry): string[] => {
  const scenarios = readScenarios(run);
  if (scenarios.length === 0) return [];
  const lines: string[] = [];
  scenarios.forEach((entry, index) => {
    lines.push(`${index + 1}. 场景：${escapeMarkdownText(entry.scenario)}`);
    lines.push(...renderLabelledLines('步骤', entry.steps));
    lines.push(...renderLabelledLines('预期', entry.expected));
    if (isFilled(entry.data)) lines.push(...renderLabelledLines('测试数据', entry.data));
  });
  return lines;
};

export const renderImpactAnalysis = (run: RunEntry): string | null => {
  const parts: string[] = [];
  const changePoints = renderModificationPoints(run);
  if (changePoints.length > 0) parts.push(['### 修改点', '', ...changePoints].join('\n'));
  const scope = renderImpactScope(run);
  if (scope.length > 0) parts.push(['### 影响范围', '', ...scope].join('\n'));
  const business = renderBusinessImpact(run);
  if (business.length > 0) parts.push(['### 业务影响', '', ...business].join('\n'));
  const features = renderAffectedFeatures(run);
  if (features.length > 0) parts.push(['### 受影响功能', '', ...features].join('\n'));
  const regression = renderRegressionScope(run);
  if (regression.length > 0) parts.push(['### 回归范围', '', ...regression].join('\n'));
  const scenarios = renderTestScenarios(run);
  if (scenarios.length > 0) parts.push(['### 测试场景', '', ...scenarios].join('\n'));
  return parts.length > 0 ? parts.join('\n\n') : null;
};
