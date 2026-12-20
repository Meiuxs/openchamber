import fs from 'node:fs/promises';
import path from 'node:path';
import type { RunEntry, RunEvent, ReviewHistoryEntry } from './ledger.js';
import { isString } from '../shared/guards.js';
import { renderImpactAnalysis } from './impact-analysis.js';
import {
  escapeMarkdownCell, escapeMarkdownText, isFilled, multilineList,
  normalizeNewlines, pushLabeled, tableCell,
} from './markdown.js';

export { escapeMarkdownCell, escapeMarkdownText, fencedText } from './markdown.js';

type RecordFileSystem = Pick<typeof fs, 'mkdir' | 'readFile' | 'writeFile' | 'rename'>;
type AccessFileSystem = Pick<typeof fs, 'access'>;
type RemoveFileSystem = Pick<typeof fs, 'rm'>;

export interface WriteRunRecordInput {
  run: RunEntry;
  artifactRoot?: string | null | undefined;
  diff?: string | null | undefined;
  fsImpl?: RecordFileSystem | undefined;
}

export const MAX_RECORD_DIFF_CHARS = 1_500_000;
export const ISSUE_ARTIFACTS_SUBDIRECTORY = 'gitlab-issues';
const TIMELINE_MAX = 20;

const sanitizeSegment = (segment: string): string => {
  const cleaned = segment.replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned === '.' || cleaned === '..' ? '__' : cleaned;
};

export function recordPathFor(input: {
  artifactRoot?: string | null | undefined;
  projectPath: string;
  iid: number;
}): string | null {
  const root = isString(input.artifactRoot) ? input.artifactRoot.trim() : '';
  if (root.length === 0) return null;
  const segments = String(input.projectPath ?? '')
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
    .map(sanitizeSegment);
  return path.join(path.resolve(root), ISSUE_ARTIFACTS_SUBDIRECTORY, ...segments, `issue-${input.iid}.md`);
}

export async function recordExists(recordPath: string | null, fsImpl: AccessFileSystem = fs): Promise<string | null> {
  if (!recordPath) return null;
  try {
    await fsImpl.access(recordPath);
    return recordPath;
  } catch {
    return null;
  }
}

export function attachmentsDirectoryFor(input: {
  artifactRoot?: string | null | undefined;
  projectPath: string;
  iid: number;
}): string | null {
  const recordPath = recordPathFor(input);
  return recordPath ? `${recordPath.slice(0, -'.md'.length)}.attachments` : null;
}

export interface DeliveryAttachmentEntry {
  name: string;
  size: number;
  addedAt: string;
}

const isSafeAttachmentName = (name: string): boolean => (
  name.length > 0
  && name !== '.'
  && name !== '..'
  && !name.includes('/')
  && !name.includes('\\')
  && !name.includes('\0')
);

export async function listRunAttachments(input: {
  artifactRoot?: string | null | undefined;
  projectPath: string;
  iid: number;
}, fsImpl: Pick<typeof fs, 'readdir' | 'lstat'> = fs): Promise<DeliveryAttachmentEntry[]> {
  const directory = attachmentsDirectoryFor(input);
  if (!directory) return [];
  let names: string[];
  try {
    names = await fsImpl.readdir(directory);
  } catch {
    return [];
  }
  const entries: DeliveryAttachmentEntry[] = [];
  for (const name of names) {
    if (!isSafeAttachmentName(name)) continue;
    try {
      const stat = await fsImpl.lstat(path.join(directory, name));
      if (!stat.isFile()) continue;
      entries.push({
        name,
        size: Number(stat.size) || 0,
        addedAt: stat.mtime instanceof Date ? stat.mtime.toISOString() : String(stat.mtime),
      });
    } catch {
      continue;
    }
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}

export async function removeRunArtifacts(input: {
  artifactRoot?: string | null | undefined;
  projectPath: string;
  iid: number;
}, fsImpl: RemoveFileSystem = fs): Promise<void> {
  const recordPath = recordPathFor(input);
  if (!recordPath) return;
  await fsImpl.rm(recordPath, { force: true });
  await fsImpl.rm(path.join(path.dirname(recordPath), `issue-${input.iid}.diff`), { force: true });
  const attachments = attachmentsDirectoryFor(input);
  if (attachments) await fsImpl.rm(attachments, { recursive: true, force: true });
}

export function issueUrlOf(run: Pick<RunEntry, 'origin' | 'projectPath' | 'iid'>): string | null {
  if (!isString(run.origin) || !isString(run.projectPath) || !Number.isInteger(run.iid)) return null;
  return `${run.origin}/${run.projectPath}/issues/${run.iid}`;
}

export function mrUrlOf(run: Pick<RunEntry, 'origin' | 'projectPath' | 'mrIid'>): string | null {
  if (!isString(run.origin) || !isString(run.projectPath) || !Number.isInteger(run.mrIid)) return null;
  return `${run.origin}/${run.projectPath}/merge_requests/${run.mrIid}`;
}

const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

const headerRow = (label: string, value: string | null | undefined): string | null => (
  isFilled(value) ? `| ${label} | ${tableCell(value)} |` : null
);

const lastEventTime = (events: RunEntry['events']): string | null => {
  if (!Array.isArray(events)) return null;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const at = events[index]?.at;
    if (isFilled(at)) return at;
  }
  return null;
};

const actorText = (run: RunEntry): string => {
  const parts: string[] = [];
  if (isFiniteNumber(run.actorUserId)) parts.push(`user ${run.actorUserId}`);
  if (isFilled(run.actorAccountId)) parts.push(run.actorAccountId);
  return parts.join(' / ');
};

const approverText = (run: RunEntry): string => {
  const approvedBy = run.approvedBy;
  if (!approvedBy) return '';
  const parts: string[] = [];
  if (isFilled(approvedBy.login)) parts.push(approvedBy.login);
  if (isFiniteNumber(approvedBy.userId)) parts.push(`user ${approvedBy.userId}`);
  if (isFilled(approvedBy.accountId)) parts.push(approvedBy.accountId);
  return parts.join(' / ');
};

const renderHeader = (run: RunEntry): string | null => {
  const rows = [
    headerRow('项目', run.projectPath),
    headerRow('类型', run.kind),
    headerRow('来源', run.source),
    headerRow('优先级', run.priority),
    headerRow('影响模块', Array.isArray(run.impactModules) && run.impactModules.length > 0 ? run.impactModules.join('、') : null),
    headerRow('阶段', run.phase),
    headerRow('目标分支', run.targetBranch),
    headerRow('源分支', run.branch),
    headerRow('触发人', actorText(run)),
    headerRow('审批人', approverText(run)),
    headerRow('Issue', issueUrlOf(run)),
    headerRow('合并请求', mrUrlOf(run)),
    headerRow('阶段开始', run.since),
    headerRow('最近事件', lastEventTime(run.events)),
  ].filter((row): row is string => row !== null);
  if (rows.length === 0) return null;
  return ['| 项目 | 值 |', '| --- | --- |', ...rows].join('\n');
};

const renderSummary = (run: RunEntry): string | null => {
  const lines: string[] = [];
  pushLabeled(lines, '不做的范围', run.outOfScope);
  if (run.triage) {
    const { verdict, summary } = run.triage;
    if (isFilled(verdict) || isFilled(summary)) {
      const suffix = isFilled(summary) ? ` — ${escapeMarkdownText(summary)}` : '';
      lines.push(`- 判定：${escapeMarkdownText(verdict ?? '')}${suffix}`);
    }
    pushLabeled(lines, '判定依据', run.triage.evidence);
    pushLabeled(lines, '缺失信息', run.triage.missing);
  }
  if (run.plan) {
    const files = Array.isArray(run.plan.files) ? run.plan.files.filter(isFilled) : [];
    if (files.length > 0) lines.push(`- 方案文件：${files.map((file) => escapeMarkdownText(file)).join('、')}`);
    pushLabeled(lines, '数据流', run.plan.dataFlow);
    pushLabeled(lines, '验证方式', run.plan.verification);
    pushLabeled(lines, '风险', run.plan.risks);
    pushLabeled(lines, '范围外', run.plan.outOfScope);
  }
  if (run.evidence) {
    pushLabeled(lines, '根因', run.evidence.rootCause);
    pushLabeled(lines, '改动', run.evidence.changes);
    pushLabeled(lines, '风险', run.evidence.risks);
  }
  return lines.length > 0 ? lines.join('\n') : null;
};

const renderVerification = (run: RunEntry): string | null => {
  const lines: string[] = [];
  const verification = Array.isArray(run.evidence?.verification) ? run.evidence.verification : [];
  for (const entry of verification) {
    lines.push(`- 会话自验：${escapeMarkdownText(entry.command)} -> ${escapeMarkdownText(entry.result)}`);
  }
  const verifyResult = run.verifyResult;
  if (verifyResult) {
    const code = verifyResult.code === null || verifyResult.code === undefined ? 'unknown' : String(verifyResult.code);
    const tail = isFilled(verifyResult.outputTail) ? `，输出摘要：${escapeMarkdownText(verifyResult.outputTail)}` : '';
    lines.push(`- 服务端验证：${escapeMarkdownText(verifyResult.command)}，退出码 ${code}${tail}`);
  }
  return lines.length > 0 ? lines.join('\n') : null;
};

const acceptanceStatusOf = (status: string): string => (
  status === 'met' ? '已满足' : status === 'unverified' ? '待人工确认' : status === 'not-met' ? '未满足' : status
);

const renderAcceptance = (run: RunEntry): string | null => {
  const checklist = Array.isArray(run.acceptanceChecklist) ? run.acceptanceChecklist : [];
  if (checklist.length === 0) return null;
  return [
    '| 编号 | 验收标准 | 状态 | 证据 |',
    '| --- | --- | --- | --- |',
    ...checklist.map((entry) => `| ${tableCell(entry.id)} | ${tableCell(entry.criterion)} | ${tableCell(acceptanceStatusOf(entry.status))} | ${tableCell(entry.evidence)} |`),
  ].join('\n');
};

const renderManualVerification = (run: RunEntry): string | null => {
  const items = Array.isArray(run.manualVerification) ? run.manualVerification : [];
  if (items.length === 0) return null;
  return [
    '| 待确认项 | 步骤 | 状态 | 责任人 |',
    '| --- | --- | --- | --- |',
    ...items.map((entry) => `| ${tableCell(entry.item)} | ${tableCell(entry.steps)} | ${tableCell(entry.status === 'confirmed' ? '已确认' : '待确认')} | ${tableCell(entry.owner)} |`),
  ].join('\n');
};

const renderEvidenceExtras = (run: RunEntry): string | null => {
  const lines: string[] = [];
  pushLabeled(lines, '环境与数据前置', run.evidence?.environment);
  pushLabeled(lines, '运维与发布', run.evidence?.operations);
  pushLabeled(lines, '迁移与回滚', run.evidence?.migration);
  pushLabeled(lines, '风险与已知限制', run.evidence?.limitations);
  return lines.length > 0 ? lines.join('\n') : null;
};

const renderAttachments = (run: RunEntry): string | null => {
  const items = Array.isArray(run.deliveryAttachments) ? run.deliveryAttachments : [];
  const report = run.diffReportName
    ? (run.diffReportUrl
      ? `- 改动汇报页：[${run.diffReportName}](${run.diffReportUrl})`
      : `- 改动汇报页：\`${run.diffReportName}\`（本机交付附件）`)
    : null;
  const reportError = !report && run.diffReportError ? `- 改动汇报页未生成：${run.diffReportError}` : null;
  if (items.length === 0 && !report && !reportError) return null;
  return [
    `附件目录：\`issue-${run.iid}.attachments/\``,
    '',
    ...(report ? [report] : []),
    ...(reportError ? [reportError] : []),
    ...items.map((entry) => {
      const href = `issue-${run.iid}.attachments/${entry.name}`.split('/').map(encodeURIComponent).join('/');
      return `- [${escapeMarkdownText(entry.name)}](<${href}>)（${entry.size} 字节，${escapeMarkdownText(entry.addedAt)}）`;
    }),
  ].join('\n');
};

const renderFindings = (history: ReviewHistoryEntry[]): string[] => {
  const lines: string[] = [];
  for (const entry of history) {
    for (const finding of Array.isArray(entry.findings) ? entry.findings : []) {
      const location = `${escapeMarkdownText(finding.file)}${isFiniteNumber(finding.line) ? `:${finding.line}` : ''}`;
      multilineList(lines, `- ${location} [${escapeMarkdownText(finding.severity)}]`, finding.note);
    }
  }
  return lines;
};

const renderImpactHistory = (history: ReviewHistoryEntry[]): string[] => {
  const lines: string[] = [];
  for (const entry of history) {
    const impact = entry.impact;
    if (!impact) continue;
    const parts: string[] = [];
    if (isFilled(impact.modules)) parts.push(`影响模块 ${escapeMarkdownText(impact.modules)}`);
    if (isFilled(impact.compatibility)) parts.push(`兼容性 ${escapeMarkdownText(impact.compatibility)}`);
    if (isFilled(impact.testScope)) parts.push(`测试范围 ${escapeMarkdownText(impact.testScope)}`);
    if (isFilled(impact.business)) parts.push(`业务影响 ${escapeMarkdownText(impact.business)}`);
    if (isFilled(impact.rollback)) parts.push(`回滚方式 ${escapeMarkdownText(impact.rollback)}`);
    const features = Array.isArray(impact.affectedFeatures) ? impact.affectedFeatures : [];
    const featureNames = features
      .map((item) => (isString(item?.feature) ? item.feature.trim() : ''))
      .filter(Boolean);
    if (featureNames.length > 0) parts.push(`受影响功能 ${escapeMarkdownText(featureNames.join('、'))}`);
    if (isFilled(impact.regressionScope)) parts.push(`回归范围 ${escapeMarkdownText(impact.regressionScope)}`);
    const scenarios = Array.isArray(impact.testScenarios) ? impact.testScenarios : [];
    const scenarioNames = scenarios
      .map((item) => (isString(item?.scenario) ? item.scenario.trim() : ''))
      .filter(Boolean);
    if (scenarioNames.length > 0) parts.push(`测试场景 ${escapeMarkdownText(scenarioNames.join('、'))}`);
    if (parts.length > 0) {
      lines.push(`- 第 ${entry.round} 轮（${escapeMarkdownText(entry.kind)}）：${parts.join('；')}`);
    }
  }
  return lines;
};

const renderReview = (run: RunEntry): string | null => {
  const history = Array.isArray(run.reviewHistory) ? run.reviewHistory : [];
  if (history.length === 0 && !isFilled(run.reviewVerdict) && !isFilled(run.recheckVerdict)) return null;
  const lines: string[] = [];
  pushLabeled(lines, '最终结论', run.reviewVerdict);
  if (isFiniteNumber(run.reviewRounds)) lines.push(`- 审核轮数：${run.reviewRounds}`);
  pushLabeled(lines, '复核结论', run.recheckVerdict);
  if (history.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('| 序号 | 类型 | 轮次 | 结论 | 摘要 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const entry of history) {
      lines.push(`| ${entry.seq} | ${tableCell(entry.kind)} | ${entry.round} | ${tableCell(entry.verdict)} | ${tableCell(entry.summary)} |`);
    }
    const findings = renderFindings(history);
    if (findings.length > 0) {
      lines.push('');
      lines.push('### 发现');
      lines.push(...findings);
    }
    const impacts = renderImpactHistory(history);
    if (impacts.length > 0) {
      lines.push('');
      lines.push('### 每轮影响');
      lines.push(...impacts);
    }
  }
  return lines.join('\n');
};

const renderFeedback = (run: RunEntry): string | null => {
  const history = Array.isArray(run.feedbackHistory) ? run.feedbackHistory : [];
  if (history.length === 0) return null;
  const lines: string[] = [];
  for (const entry of history) {
    lines.push(`- 第 ${entry.round} 轮（${escapeMarkdownText(entry.at)}）`);
    for (const item of Array.isArray(entry.items) ? entry.items : []) {
      multilineList(lines, `  - ${escapeMarkdownText(item.author)}：`, item.text);
    }
  }
  return lines.join('\n');
};

const renderEvent = (event: RunEvent): string => {
  const parts: string[] = [];
  if (isFilled(event.at)) parts.push(event.at);
  if (isFilled(event.kind)) parts.push(event.kind);
  if (isFilled(event.from) && isFilled(event.to)) parts.push(`${event.from} -> ${event.to}`);
  else if (isFilled(event.to)) parts.push(`-> ${event.to}`);
  else if (isFilled(event.from)) parts.push(`${event.from} ->`);
  if (isFilled(event.phase)) parts.push(event.phase);
  if (isFilled(event.reason)) parts.push(event.reason);
  if (isFilled(event.detail)) parts.push(event.detail);
  return parts.map((part) => escapeMarkdownText(part)).join(' ');
};

const renderTimeline = (run: RunEntry): string | null => {
  const events = Array.isArray(run.events) ? run.events.filter((event): event is RunEvent => event !== null && event !== undefined) : [];
  if (events.length === 0) return null;
  const kept = events.slice(-TIMELINE_MAX);
  const lines = kept.map((event) => `- ${renderEvent(event)}`);
  if (events.length > TIMELINE_MAX) lines.push(`- 仅保留最近 ${TIMELINE_MAX} 条`);
  return lines.join('\n');
};

const renderBlocked = (run: RunEntry): string | null => {
  const lines: string[] = [];
  pushLabeled(lines, '阻塞原因', run.blockedReason);
  pushLabeled(lines, '阻塞前阶段', run.blockedFrom);
  pushLabeled(lines, '服务端错误', run.lastError);
  pushLabeled(lines, '保留的工作区', run.worktreePath);
  return lines.length > 0 ? lines.join('\n') : null;
};

export function renderRunRecord(run: RunEntry): string {
  const title = isFilled(run.title) ? run.title : `Issue ${run.iid}`;
  const parts = [`# ${escapeMarkdownCell(title)} (#${run.iid})`];
  const header = renderHeader(run);
  if (header) parts.push(header);
  const sections: { heading: string; body: string | null }[] = [
    { heading: '交付摘要', body: renderSummary(run) },
    { heading: 'PR 变更影响分析', body: renderImpactAnalysis(run) },
    { heading: '验证', body: renderVerification(run) },
    { heading: '验收对照', body: renderAcceptance(run) },
    { heading: '人工验证', body: renderManualVerification(run) },
    { heading: '环境与数据前置', body: renderEvidenceExtras(run) },
    { heading: '交付附件', body: renderAttachments(run) },
    { heading: '审核', body: renderReview(run) },
    { heading: '反馈修复', body: renderFeedback(run) },
    { heading: '运行时间线', body: renderTimeline(run) },
    { heading: '未完成与阻塞', body: renderBlocked(run) },
  ];
  for (const section of sections) {
    if (section.body && section.body.trim().length > 0) parts.push(`## ${section.heading}\n\n${section.body}`);
  }
  parts.push('本文件由 GitLab issue 自动化生成，不随提交。');
  parts.push(`评审差异文件（若存在）：\`issue-${run.iid}.diff\`（与本文件同目录）。`);
  return `${parts.join('\n\n')}\n`;
}

export interface RunDiffInput {
  iid: number;
  baseRef: string;
  diff: string;
  maxChars?: number | undefined;
}

export function renderRunDiff({ iid, baseRef, diff, maxChars = MAX_RECORD_DIFF_CHARS }: RunDiffInput): string {
  const body = normalizeNewlines(diff);
  const range = normalizeNewlines(baseRef).replace(/\n/g, ' ');
  const header = [
    `# GitLab issue #${iid} review diff`,
    `# Range: ${range}...HEAD`,
    `# Captured: ${new Date().toISOString()}`,
    '# Generated by OpenChamber from the worktree; best-effort, not committed.',
    '',
  ].join('\n');
  if (body.length <= maxChars) return `${header}${body}${body.endsWith('\n') ? '' : '\n'}`;
  return `${header}${body.slice(0, maxChars)}\n`
    + `# [truncated after ${maxChars} characters; run \`git diff ${range}...HEAD\` in the worktree for the full diff]\n`;
}

const writeTextIfChanged = async (
  fsImpl: RecordFileSystem,
  target: string,
  content: string,
): Promise<boolean> => {
  const current = await fsImpl.readFile(target, 'utf8').catch(() => null);
  if (current === content) return false;
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fsImpl.writeFile(temporary, content, 'utf8');
  await fsImpl.rename(temporary, target);
  return true;
};

export async function writeRunRecord(input: WriteRunRecordInput): Promise<{
  path: string;
  written: boolean;
  diffPath: string | null;
  diffError: string | null;
}> {
  const fsImpl = input.fsImpl ?? fs;
  const recordPath = recordPathFor({
    artifactRoot: input.artifactRoot,
    projectPath: input.run.projectPath ?? '',
    iid: input.run.iid,
  });
  if (!recordPath) throw new Error('Artifacts root is not configured; set artifactsDirectory or OPENCHAMBER_DATA_DIR');
  const content = renderRunRecord(input.run);
  const diffContent = isString(input.diff) && input.diff.trim().length > 0
    ? normalizeNewlines(input.diff)
    : null;
  await fsImpl.mkdir(path.dirname(recordPath), { recursive: true });
  const written = await writeTextIfChanged(fsImpl, recordPath, content);
  let diffPath: string | null = null;
  let diffError: string | null = null;
  if (diffContent !== null) {
    try {
      diffPath = path.join(path.dirname(recordPath), `issue-${input.run.iid}.diff`);
      await writeTextIfChanged(fsImpl, diffPath, diffContent);
    } catch (error) {
      diffPath = null;
      diffError = error instanceof Error ? error.message : String(error);
    }
  }
  return { path: recordPath, written, diffPath, diffError };
}
