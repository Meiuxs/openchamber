import type { RunEntry } from './ledger.js';
import { renderImpactAnalysis } from './impact-analysis.js';
import { isString } from '../shared/guards.js';
import type { JsonObject } from '../shared/json-values.js';

const normalizeDescription = (value: string): string => value.replace(/\r\n?/g, '\n').trim();

const acceptanceStatusOf = (status: string): string => (
  status === 'met' ? '已满足' : status === 'unverified' ? '待人工确认' : status === 'not-met' ? '未满足' : status
);

export const buildMrDescription = (run: RunEntry) => {
  const impact = renderImpactAnalysis(run);
  const report = run.diffReportName
    ? (run.diffReportUrl
      ? `[${run.diffReportName}](${run.diffReportUrl})`
      : `${run.diffReportName}（本机交付附件）`)
    : '';
  const acceptance = (Array.isArray(run.acceptanceChecklist) ? run.acceptanceChecklist : [])
    .map((entry) => `- [${acceptanceStatusOf(entry.status)}] ${entry.criterion}${entry.evidence ? ` — ${entry.evidence}` : ''}`);
  const manual = (Array.isArray(run.manualVerification) ? run.manualVerification : [])
    .map((entry) => `- [ ] ${entry.item}${entry.steps ? `：${entry.steps}` : ''}${entry.owner ? `（@${entry.owner}）` : ''}`);
  const extras = [
    run.evidence?.environment ? `**环境与数据前置**：${run.evidence.environment}` : '',
    run.evidence?.operations ? `**运维与发布**：${run.evidence.operations}` : '',
    run.evidence?.migration ? `**迁移与回滚**：${run.evidence.migration}` : '',
    run.evidence?.limitations ? `**风险与已知限制**：${run.evidence.limitations}` : '',
  ].filter(Boolean);
  const scope = [
    run.priority ? `**优先级**：${run.priority}` : '',
    Array.isArray(run.impactModules) && run.impactModules.length > 0 ? `**影响模块**：${run.impactModules.join('、')}` : '',
    run.outOfScope ? `**不做的范围**：${run.outOfScope}` : '',
  ].filter(Boolean);
  return [
    '## 关联 issue',
    '',
    `Closes #${run.iid}`,
    ...(scope.length ? ['', ...scope] : []),
    '',
    '## 根因',
    '',
    run.evidence?.rootCause ?? '',
    '',
    '## 改动',
    '',
    run.evidence?.changes ?? '',
    '',
    ...(impact ? ['## PR 变更影响分析', '', impact, ''] : []),
    ...(acceptance.length ? ['## 验收对照', '', ...acceptance, ''] : []),
    ...(manual.length ? ['## 待人工确认', '', ...manual, ''] : []),
    ...(extras.length ? ['## 交付说明', '', ...extras.map((line) => line), ''] : []),
    ...(report ? ['## 改动汇报页', '', report, '', '页面由改动自动生成，是阅读入口，不是验收依据。', ''] : []),
    '## 验证命令与结果',
    '',
    ...(run.evidence?.verification ?? []).map((entry) => `- \`${entry.command}\`：${entry.result}`),
    '',
    '## 风险与回滚',
    '',
    run.evidence?.risks ?? '',
    '',
    '## 生成阶段',
    '',
    `${run.kind} 自动化`,
  ].join('\n');
};

export const updateMrDescription = async (
  run: RunEntry,
  mr: JsonObject,
  update: (iid: number, description: string) => Promise<void>,
  warn: <Cause>(message: string, error?: Cause) => void,
): Promise<void> => {
  if (!Number.isInteger(mr.iid)) return;
  const description = buildMrDescription(run);
  const current = isString(mr.description) ? mr.description : '';
  if (normalizeDescription(current) === normalizeDescription(description)) return;
  await update(Number(mr.iid), description)
    .catch((error) => warn(`[gitlab-issues] MR description update failed for #${run.iid}:`, error));
};
