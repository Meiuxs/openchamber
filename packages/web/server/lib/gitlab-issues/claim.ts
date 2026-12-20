import { isString } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { BLOCKED_REASONS, PHASES } from './machine.js';
import {
  TemplateError, buildIssueBranch, findAccountForUser, hashIssueBody, labelNamesOf, matchReusableBranch,
  parseIssueTemplate,
} from './gitlab.js';
import { ledgerKey } from './ledger.js';
import type { GitlabIssueLedger, RunEntry } from './ledger.js';
import type { DispatchContext } from './dispatcher.js';

const BUSY_LABELS = ['ai-working', 'ai-plan-review', 'ai-review', 'ai-blocked', 'ai-done'];
const STALE_WORK_LABELS = ['ai-working', 'ai-plan-review', 'ai-review', 'ai-done'];

export interface ClaimDependencies {
  authStore: Parameters<typeof findAccountForUser>[0];
  ledger: GitlabIssueLedger;
  leaseMs: number;
  now: () => number;
  isoNow: () => string;
  warn: <Cause>(message: string, error?: Cause) => void;
  isUnauthorized: <Cause>(error: Cause) => boolean;
  errorMessage: <Cause>(error: Cause) => string;
}

const asIid = (value: JsonValue | undefined): number => (Number.isInteger(value) ? Number(value) : 0);
const asText = (value: JsonValue | null | undefined) => (isString(value) ? value : '');

export const claimIssue = async (
  deps: ClaimDependencies,
  context: DispatchContext,
  issue: JsonObject,
): Promise<boolean> => {
  const { authStore, ledger, leaseMs, now, isoNow, warn } = deps;
  const fresh = await context.api.getIssue(context.projectId, asIid(issue?.iid));
  let labels = labelNamesOf(fresh);
  const key = ledgerKey(context.instance, context.projectId, asIid(fresh.iid));
  if (await ledger.get(key)) return false;
  const stale = labels.filter((label) => STALE_WORK_LABELS.includes(label));
  if (stale.length) {
    await context.api.removeLabels(context.projectId, asIid(fresh.iid), stale)
      .catch((error) => warn(`[gitlab-issues] stale label clear failed for #${fresh.iid}:`, error));
    labels = labels.filter((label) => !STALE_WORK_LABELS.includes(label));
  }
  if (fresh.state !== 'opened' || !labels.includes('ai-ready')
    || labels.some((label) => BUSY_LABELS.includes(label))) return false;

  const baseEntry: RunEntry = {
    origin: context.instance,
    projectEntryId: context.project.id,
    projectId: context.projectId,
    projectPath: context.projectPath,
    title: isString(fresh.title) ? fresh.title : null,
    iid: asIid(fresh.iid),
    kind: null,
    phase: PHASES.BLOCKED,
    targetBranch: '',
    branch: '',
    actorUserId: null,
    actorAccountId: null,
    sessionId: null,
    sessions: [],
    worktreePath: null,
    mrIid: null,
    attempts: 0,
    leaseUntil: null,
    since: isoNow(),
    updatedAt: isoNow(),
    lastError: null,
    blockedReason: null,
    blockedFrom: null,
    triageVerdict: null,
    triageNoteId: null,
    triage: null,
    outcome: null,
    approvalNoteId: null,
    planNoteId: null,
    plan: null,
    evidenceNoteId: null,
    evidence: null,
    reviewRounds: 0,
    reviewNoteId: null,
    reviewVerdict: null,
    reviewFindings: null,
    reviewImpact: null,
    recheckVerdict: null,
    recheckNoteId: null,
    rechecked: false,
    feedbackRounds: 0,
    lastFeedbackActor: null,
    feedbackItems: null,
    noteWatermarks: null,
    reviewTier: null,
    reviewTierHint: null,
    reviewRiskSignals: [],
    reviewFacts: null,
    reviewAxes: null,
    reviewEscalations: 0,
    acceptanceChecklist: [],
    manualVerification: [],
    deliveryAttachments: [],
    effectiveRules: null,
    issueBodyHash: hashIssueBody(asText(fresh.description)),
  };

  let template: ReturnType<typeof parseIssueTemplate>;
  try {
    template = parseIssueTemplate(fresh);
  } catch (error) {
    if (!(error instanceof TemplateError)) throw error;
    await context.api.addLabels(context.projectId, asIid(fresh.iid), ['ai-blocked']).catch(() => {});
    const templateNote = error.reason === 'branch-missing'
      ? '自动化已暂停，原因：`branch-missing`。模板里的 `目标分支:` 不是合法的 git ref，请修正后重新添加 `ai-ready`。'
      : `自动化已暂停，原因：\`${error.reason}\`。请按模板补充 \`类型:\` 和 \`目标分支:\` 行后重新添加 \`ai-ready\`。`;
    await context.api.postNote(context.projectId, asIid(fresh.iid), templateNote).catch(() => {});
    await ledger.put({
      ...baseEntry,
      blockedReason: error.reason,
      lastError: error.message,
    });
    return false;
  }

  const templateFields: Pick<RunEntry, 'source' | 'priority' | 'impactModules' | 'outOfScope'> = {
    source: template.source,
    priority: template.priority,
    impactModules: template.impactModules,
    outOfScope: template.outOfScope || null,
  };
  if (template.missingSections.length > 0) {
    await context.api.addLabels(context.projectId, asIid(fresh.iid), ['ai-blocked']).catch(() => {});
    const missing = template.missingSections.map((section) => `\`${section}\``).join('、');
    await context.api.postNote(
      context.projectId,
      asIid(fresh.iid),
      `自动化已暂停，原因：\`invalid-template\`。模板缺少必填小节：${missing}。请按 issue 模板补齐后重新添加 \`ai-ready\`。`,
    ).catch(() => {});
    await ledger.put({
      ...baseEntry,
      ...templateFields,
      kind: template.kind,
      blockedReason: BLOCKED_REASONS.INVALID_TEMPLATE,
      lastError: `Missing required sections: ${template.missingSections.join(', ')}`,
    });
    return false;
  }

  const targetBranch = template.targetBranch || asText(context.defaultBranch);
  try {
    await context.api.showBranch(context.projectId, targetBranch);
  } catch {
    await context.api.addLabels(context.projectId, asIid(fresh.iid), ['ai-blocked']).catch(() => {});
    await context.api.postNote(
      context.projectId,
      asIid(fresh.iid),
      `自动化已暂停，原因：\`branch-missing\`。目标分支 \`${targetBranch}\` 不存在。`,
    ).catch(() => {});
    await ledger.put({
      ...baseEntry,
      ...templateFields,
      kind: template.kind,
      targetBranch,
      blockedReason: BLOCKED_REASONS.BRANCH_MISSING,
      lastError: `Target branch does not exist: ${targetBranch}`,
    });
    return false;
  }

  let triggerer: { userId: number } | null;
  try {
    triggerer = await context.api.latestTriggerer(context.projectId, asIid(fresh.iid));
  } catch (error) {
    if (deps.isUnauthorized(error)) throw error;
    await context.api.addLabels(context.projectId, asIid(fresh.iid), ['ai-blocked']).catch(() => {});
    await context.api.postNote(
      context.projectId,
      asIid(fresh.iid),
      '自动化已暂停，原因：`label-events-unavailable`。该实例读不到 `ai-ready` 的标签事件，无法确认触发者。',
    ).catch(() => {});
    await ledger.put({
      ...baseEntry,
      ...templateFields,
      kind: template.kind,
      targetBranch,
      phase: PHASES.BLOCKED,
      blockedFrom: PHASES.CLAIMED,
      blockedReason: BLOCKED_REASONS.LABEL_EVENTS_UNAVAILABLE,
      since: isoNow(),
      lastError: deps.errorMessage(error),
    });
    return false;
  }
  const actor = triggerer
    ? await findAccountForUser(authStore, context.instance, triggerer.userId)
    : null;
  const accessLevel = triggerer ? await context.api.accessLevelOf(context.projectId, triggerer.userId) : 0;
  const featureIdentityBoundAtApproval = template.kind === 'feature';
  if (!triggerer || (!featureIdentityBoundAtApproval && (!actor || accessLevel < 30))) {
    await context.api.addLabels(context.projectId, asIid(fresh.iid), ['ai-blocked']).catch(() => {});
    const credentialNote = featureIdentityBoundAtApproval
      ? '自动化已暂停，原因：`missing-credential`。读不到 `ai-ready` 的触发者，无法确定提交身份。'
      : '自动化已暂停，原因：`missing-credential`。触发者在 OpenChamber 中没有可用的同实例账号，或权限低于 Developer。';
    await context.api.postNote(context.projectId, asIid(fresh.iid), credentialNote).catch(() => {});
    await ledger.put({
      ...baseEntry,
      ...templateFields,
      kind: template.kind,
      targetBranch,
      actorUserId: triggerer?.userId ?? null,
      blockedReason: BLOCKED_REASONS.MISSING_CREDENTIAL,
      lastError: featureIdentityBoundAtApproval
        ? 'Triggerer is unknown'
        : 'Triggerer account is missing or lacks Developer access',
    });
    return false;
  }

  const reused = matchReusableBranch(
    await context.api.listBranches(context.projectId, `issue-${fresh.iid}`),
    context.config.prefix,
    asIid(fresh.iid),
  );
  const entry: RunEntry = {
    ...baseEntry,
    ...templateFields,
    kind: template.kind,
    phase: PHASES.CLAIMED,
    targetBranch,
    branch: reused ?? buildIssueBranch(context.config.prefix, asIid(fresh.iid), fresh.title),
    actorUserId: triggerer.userId,
    actorAccountId: actor?.credentialId ?? null,
    leaseUntil: new Date(now() + leaseMs).toISOString(),
    events: [{ at: isoNow(), kind: 'phase', from: null, to: PHASES.CLAIMED }],
  };
  await ledger.put(entry);
  try {
    await context.api.addLabels(context.projectId, asIid(fresh.iid), ['ai-working']);
    await context.api.postNote(
      context.projectId,
      asIid(fresh.iid),
      `已认领。分支：\`${entry.branch}\`，目标分支：\`${targetBranch}\`。`,
    );
  } catch (error) {
    await context.api.removeLabels(context.projectId, asIid(fresh.iid), ['ai-working'])
      .catch((labelError) => warn(`[gitlab-issues] claim rollback label failed for #${fresh.iid}:`, labelError));
    await ledger.remove(key);
    throw error;
  }
  return true;
};
