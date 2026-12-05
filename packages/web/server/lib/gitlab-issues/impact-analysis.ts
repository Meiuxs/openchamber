import type { RunEntry } from './ledger.js';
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

export const renderImpactAnalysis = (run: RunEntry): string | null => {
  const parts: string[] = [];
  const changePoints = renderModificationPoints(run);
  if (changePoints.length > 0) parts.push(['### 修改点', '', ...changePoints].join('\n'));
  const scope = renderImpactScope(run);
  if (scope.length > 0) parts.push(['### 影响范围', '', ...scope].join('\n'));
  const business = renderBusinessImpact(run);
  if (business.length > 0) parts.push(['### 业务影响', '', ...business].join('\n'));
  return parts.length > 0 ? parts.join('\n\n') : null;
};
