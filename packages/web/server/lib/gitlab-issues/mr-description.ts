import type { RunEntry } from './ledger.js';
import { renderImpactAnalysis } from './impact-analysis.js';
import { isString } from '../shared/guards.js';
import type { JsonObject } from '../shared/json-values.js';

const normalizeDescription = (value: string): string => value.replace(/\r\n?/g, '\n').trim();

export const buildMrDescription = (run: RunEntry) => {
  const impact = renderImpactAnalysis(run);
  return [
    '## 关联 issue',
    '',
    `Closes #${run.iid}`,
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
