import {
  AgentOutputError, formatAxisReviewComment, formatFindingLine, formatOscillationComment, formatRecheckComment,
  formatReviewComment,
  parseAgentOutput,
} from './prompts.js';
import {
  buildEffectiveRules, extractIssueRulesSection,
} from './review-rules.js';
import {
  buildManualVerification, classifyReviewTier, matchSensitivePaths, nextReviewTier, reviewPlanOf, reviewTierBudget,
} from './review-policy.js';
import type { ReviewTier } from './review-policy.js';
import type { ClientLike } from './session-read.js';
import { readSessionResult as read, sessionFailed as failed, sessionFinished as finished } from './session-read.js';
import { BLOCKED_REASONS, PHASES } from './machine.js';
import type {
  GitlabIssueLedger, ReviewAxes, ReviewHistoryEntry, RunEntry, RunEvent,
} from './ledger.js';
import type { Finding, QualityReviewResult, RequirementsReviewResult } from './prompts.js';
import { isString } from '../shared/guards.js';
import type { DispatchContext } from './dispatcher.js';

type AxisSlot = 'requirements' | 'quality' | 'both';

export interface ReviewStageDeps {
  ledger: GitlabIssueLedger;
  keyOf: (run: RunEntry) => string;
  isoNow: () => string;
  now: () => number;
  leaseMs: number;
  maxAttempts: number;
  maxRevisions: number;
  retryOrFail: (run: RunEntry, context: DispatchContext, reason: string, detail: string) => Promise<RunEntry | void>;
  sessionFailedDetail: string;
  warn: <Value>(message: string, error?: Value) => void;
  startSession: (run: RunEntry, context: DispatchContext, stage: string, options?: { axis?: AxisSlot | undefined }) => Promise<RunEntry>;
  sessionClient: (run: RunEntry) => ClientLike;
  headShaOf: (run: RunEntry) => Promise<string | null>;
  failRun: (run: RunEntry, context: DispatchContext, reason: string, detail: string, patch?: Partial<RunEntry>) => Promise<RunEntry>;
  transition: (run: RunEntry, to: string, patch?: Partial<RunEntry>) => Promise<RunEntry>;
  blockWithComment: (run: RunEntry, context: DispatchContext, reason: string, detail: string, patch?: Partial<RunEntry>) => Promise<RunEntry>;
  ensureWorktree: (run: RunEntry, context: DispatchContext) => Promise<RunEntry>;
  blockIfIssueChanged: (run: RunEntry, context: DispatchContext) => Promise<RunEntry | null>;
  actorLoginOf: (run: RunEntry) => Promise<string>;
  appendReviewHistory: (run: RunEntry, entry: Omit<ReviewHistoryEntry, 'seq'>) => ReviewHistoryEntry[];
  workspace: { run: (args: string[], options: { cwd?: string | undefined }) => Promise<{ code: number | null; stdout?: unknown }> };
  withEvent: (run: RunEntry, event: RunEvent) => RunEvent[];
}

export const createReviewStage = (deps: ReviewStageDeps) => {
  const {
    ledger, keyOf, isoNow, now, leaseMs, maxAttempts, maxRevisions, retryOrFail, sessionFailedDetail, warn,
    startSession, sessionClient, headShaOf, failRun, transition, blockWithComment,
    ensureWorktree, blockIfIssueChanged, actorLoginOf,
    appendReviewHistory, workspace, withEvent,
  } = deps;
  const readSessionResult = read;
  const sessionFailed = failed;
  const sessionFinished = finished;
  const MAX_ATTEMPTS = maxAttempts;
  const REVIEW_MAX_REVISIONS = maxRevisions;
  const SESSION_FAILED_DETAIL = sessionFailedDetail;

  const reviewFactsOf = (run: RunEntry, context: DispatchContext) => {
    const files = Array.isArray(run.changeSummary?.files) ? run.changeSummary.files : [];
    const lines = files.reduce((sum, file) => sum + (file.added ?? 0) + (file.removed ?? 0), 0);
    return {
      files: files.length,
      lines,
      sensitivePaths: files
        .map((file) => file.path)
        .filter((filePath) => isString(filePath))
        .filter((filePath) => matchSensitivePaths([filePath], context.config.sensitivePaths).length > 0),
      capturedAt: isoNow(),
    };
  };

  const buildRulesSnapshot = async (run: RunEntry, context: DispatchContext) => {
    const baseRef = `${context.primaryRemote}/${run.targetBranch ?? ''}`;
    const repoDocs: { id: string; text: string }[] = [];
    const shown = await workspace.run(['show', `${baseRef}:AGENTS.md`], { cwd: run.worktreePath ?? '' })
      .catch(() => null);
    if (shown?.code === 0 && String(shown.stdout ?? '').trim()) {
      repoDocs.push({ id: 'repo:AGENTS.md', text: String(shown.stdout) });
    } else {
      warn(`[gitlab-issues] repository rules could not be read from ${baseRef} for #${run.iid}`);
    }
    let issueRules = '';
    try {
      const issue = await context.api.getIssue(run.projectId, run.iid ?? 0);
      issueRules = extractIssueRulesSection(isString(issue.description) ? issue.description : '');
    } catch (error) {
      warn(`[gitlab-issues] issue rules could not be read for #${run.iid}:`, error);
    }
    return buildEffectiveRules({
      repoDocs,
      projectRules: context.config.reviewRules,
      issueRules,
      baseRef,
      capturedAt: isoNow(),
    });
  };

  const reviewTierOf = (run: RunEntry, context: DispatchContext): ReviewTier => {
    const facts = run.reviewFacts ?? reviewFactsOf(run, context);
    const hint = run.reviewTierHint ?? 'standard';
    return classifyReviewTier({
      hint,
      files: facts.files,
      lines: facts.lines,
      sensitivePaths: facts.sensitivePaths,
      thresholds: context.config.thresholds,
    });
  };

  const shouldUseLegacyReview = (run: RunEntry, context: DispatchContext) => (
    context.config.reviewLegacy === true
    || (run.reviewAxes === null || run.reviewAxes === undefined)
      && (run.reviewTier === null || run.reviewTier === undefined)
      && (run.reviewTierHint === null || run.reviewTierHint === undefined)
  );

  const reportsAfterApproval = (run: RunEntry, context: DispatchContext) => (
    context.config.diffReport
    && (run.reviewTier === 'standard' || run.reviewTier === 'complex')
  );

  const startReviewAxes = async (run: RunEntry, context: DispatchContext): Promise<RunEntry> => {
    const tier = run.reviewTier ?? reviewTierOf(run, context);
    const plan = reviewPlanOf(tier);
    if (run.reviewTier !== tier) run = await ledger.update(keyOf(run), { reviewTier: tier });
    if (!run.reviewAxes) {
      const at = isoNow();
      const axes: ReviewAxes = {
        requirements: { startedAt: at, attempts: 0 },
        quality: { startedAt: at, attempts: 0 },
      };
      run = await ledger.update(keyOf(run), { reviewAxes: axes });
    }
    if (plan.mode === 'single') {
      return startSession(run, context, 'review-both', { axis: 'both' });
    }
    if (context.config.reviewParallel === false) {
      const requirements = run.reviewAxes?.requirements;
      if (!requirements?.verdict) {
        return startSession(run, context, 'review-requirements', { axis: 'requirements' });
      }
      return startSession(run, context, 'review-quality', { axis: 'quality' });
    }
    const first = await startSession(run, context, 'review-requirements', { axis: 'requirements' });
    if (first.phase === PHASES.BLOCKED) return first;
    const latest = (await ledger.get(keyOf(run))) ?? first;
    return startSession(latest, context, 'review-quality', { axis: 'quality' });
  };

  const runReviewAxes = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    const axes = run.reviewAxes ?? {};
    const singleSession = Boolean(axes.requirements?.sessionId)
      && axes.requirements?.sessionId === axes.quality?.sessionId;
    let latest = run;
    for (const key of ['requirements', 'quality'] as const) {
      const entry = latest.reviewAxes?.[key];
      if (!entry?.sessionId) continue;
      const result = await readSessionResult(sessionClient(latest), entry.sessionId);
      if (sessionFailed(latest, result)) {
        if ((entry.attempts ?? 0) < MAX_ATTEMPTS) {
          warn(`[gitlab-issues] retrying the ${key} review for #${latest.iid} (attempt ${entry.attempts ?? 0}/${MAX_ATTEMPTS})`);
          latest = await ledger.update(keyOf(latest), {
            reviewAxes: { ...latest.reviewAxes, [key]: { ...entry, sessionId: null } },
            leaseUntil: new Date(now() + leaseMs).toISOString(),
          });
          continue;
        }
        return failRun(latest, context, BLOCKED_REASONS.SESSION_FAILED, `${SESSION_FAILED_DETAIL} (${key} 轴)`);
      }
      if (!sessionFinished(latest, result)) continue;
      const text = result.status === 'idle' ? result.text : '';
      try {
        if (singleSession) {
          const both = parseAgentOutput(text, 'review-both');
          const sha = await headShaOf(latest);
          latest = await ledger.update(keyOf(latest), {
            reviewAxes: {
              requirements: {
                ...(latest.reviewAxes?.requirements ?? { startedAt: isoNow() }),
                sessionId: null,
                verdict: both.requirements.verdict,
                summary: both.requirements.summary,
                findings: both.requirements.findings,
                acceptance: both.requirements.acceptance,
                reviewedSha: sha,
              },
              quality: {
                ...(latest.reviewAxes?.quality ?? { startedAt: isoNow() }),
                sessionId: null,
                verdict: both.quality.verdict,
                summary: both.quality.summary,
                findings: both.quality.findings,
                impact: both.quality.impact ?? null,
                ruleConflicts: both.quality.ruleConflicts,
                reviewedSha: sha,
              },
            },
          });
          break;
        }
        const sha = await headShaOf(latest);
        if (key === 'requirements') {
          const requirements = parseAgentOutput(text, 'review-requirements');
          latest = await ledger.update(keyOf(latest), {
            reviewAxes: {
              ...latest.reviewAxes,
              requirements: {
                ...entry,
                sessionId: null,
                verdict: requirements.verdict,
                summary: requirements.summary,
                findings: requirements.findings,
                acceptance: requirements.acceptance,
                reviewedSha: sha,
              },
            },
          });
        } else {
          const quality = parseAgentOutput(text, 'review-quality');
          latest = await ledger.update(keyOf(latest), {
            reviewAxes: {
              ...latest.reviewAxes,
              quality: {
                ...entry,
                sessionId: null,
                verdict: quality.verdict,
                summary: quality.summary,
                findings: quality.findings,
                impact: quality.impact ?? null,
                ruleConflicts: quality.ruleConflicts,
                reviewedSha: sha,
              },
            },
          });
        }
      } catch (error) {
        if (!(error instanceof AgentOutputError)) throw error;
        return failRun(latest, context, BLOCKED_REASONS.VERIFICATION_FAILED, error.message);
      }
    }

    const reloaded = (await ledger.get(keyOf(run))) ?? latest;
    const current = reloaded.reviewAxes ?? {};
    const pending = (['requirements', 'quality'] as const).some((key) => current[key]?.sessionId);
    const allVerdicts = Boolean(current.requirements?.verdict) && Boolean(current.quality?.verdict);
    if (pending || !allVerdicts) {
      const plan = reviewPlanOf(reloaded.reviewTier ?? 'standard');
      if (!pending) {
        if (plan.mode === 'single') {
          return startSession(reloaded, context, 'review-both', { axis: 'both' });
        }
        if (!current.requirements?.verdict) {
          return startSession(reloaded, context, 'review-requirements', { axis: 'requirements' });
        }
        if (!current.quality?.verdict) {
          return startSession(reloaded, context, 'review-quality', { axis: 'quality' });
        }
      }
      return reloaded;
    }
    return settleReviewAxes(reloaded, context);
  };

  const settleReviewAxes = async (run: RunEntry, context: DispatchContext): Promise<RunEntry> => {
    const axes = run.reviewAxes ?? {};
    const requirementsEntry = axes.requirements ?? { startedAt: isoNow() };
    const qualityEntry = axes.quality ?? { startedAt: isoNow() };
    const tiers = run.reviewTier ?? 'standard';
    const requirements: RequirementsReviewResult = {
      verdict: requirementsEntry.verdict === 'request-changes' ? 'request-changes' : 'approve',
      summary: requirementsEntry.summary ?? '',
      findings: requirementsEntry.findings ?? [],
      acceptance: requirementsEntry.acceptance ?? [],
    };
    const quality: QualityReviewResult = {
      verdict: qualityEntry.verdict === 'request-changes' ? 'request-changes' : 'approve',
      summary: qualityEntry.summary ?? '',
      findings: qualityEntry.findings ?? [],
      ruleConflicts: qualityEntry.ruleConflicts ?? [],
      impact: qualityEntry.impact ?? undefined,
    };
    const expected = (run.acceptanceChecklist ?? []).map((entry) => entry.criterion);
    const reported = new Set(requirements.acceptance.map((entry) => entry.criterion));
    const uncovered = expected.filter((criterion) => !reported.has(criterion));
    if (uncovered.length > 0) {
      return failRun(
        run,
        context,
        BLOCKED_REASONS.VERIFICATION_FAILED,
        `需求轴没有核对完整的验收清单，缺少：${uncovered.join('；')}`,
      );
    }
    const acceptanceChecklist = (run.acceptanceChecklist ?? []).map((entry) => {
      const report = requirements.acceptance.find((item) => item.criterion === entry.criterion);
      return report
        ? { ...entry, status: report.status, evidence: report.evidence ?? entry.evidence }
        : entry;
    });
    const manualVerification = buildManualVerification({
      checklist: acceptanceChecklist,
      manualChecks: run.evidence?.manualChecks,
      owner: await actorLoginOf(run),
      existing: run.manualVerification,
    });
    const rejected = requirements.verdict === 'request-changes' || quality.verdict === 'request-changes';
    const rounds = (run.reviewRounds ?? 0) + (rejected ? 1 : 0);
    const findings: Finding[] = [
      ...(Array.isArray(run.reviewFindings) ? run.reviewFindings : []),
      ...(rejected
        ? [
          ...requirements.findings.map((finding) => ({ ...finding, axis: 'requirements' as const })),
          ...quality.findings.map((finding) => ({ ...finding, axis: 'quality' as const })),
        ]
        : []),
    ];
    const history = appendReviewHistory(
      { ...run, reviewHistory: appendReviewHistory(run, {
        kind: 'review-requirements',
        axis: 'requirements',
        tier: tiers,
        round: rounds,
        verdict: requirements.verdict,
        summary: requirements.summary,
        findings: requirements.findings,
        at: isoNow(),
      }) },
      {
        kind: 'review-quality',
        axis: 'quality',
        tier: tiers,
        round: rounds,
        verdict: quality.verdict,
        summary: quality.summary,
        findings: quality.findings,
        impact: quality.impact ?? null,
        ruleConflicts: quality.ruleConflicts,
        at: isoNow(),
      },
    );
    const noteId = await context.api.postNote(
      run.projectId,
      run.iid ?? 0,
      formatAxisReviewComment({ tier: tiers, round: rounds, maxRevisions: reviewTierBudget(tiers), requirements, quality }),
    );
    if (quality.ruleConflicts.length) {
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.RULE_CONFLICT,
        ['规则之间直接矛盾，已停在审核阶段等待人工裁决：', ...quality.ruleConflicts.map((conflict) => `- ${conflict.ruleIds.join(' ↔ ')}：${conflict.note}`)].join('\n'),
        {
          reviewNoteId: noteId,
          reviewVerdict: 'request-changes',
          reviewRounds: rounds,
          reviewFindings: findings,
          reviewAxes: axes,
          acceptanceChecklist,
          manualVerification,
          sessionId: null,
          reviewHistory: history,
        },
      );
    }
    if (!rejected) {
      if (tiers === 'complex' && manualVerification.length > 0) {
        await context.api.postNote(
          run.projectId,
          run.iid ?? 0,
          `### 待人工确认\n\n需要人工确认 ${manualVerification.length} 项，清单见合并请求描述与交付说明。`,
        ).catch((error) => warn(`[gitlab-issues] manual check note failed for #${run.iid}:`, error));
      }
      const reviewedSha = await headShaOf(run);
      const approvedAxes: ReviewAxes = {
        requirements: { ...requirementsEntry, reviewedSha: requirementsEntry.reviewedSha ?? reviewedSha },
        quality: { ...qualityEntry, reviewedSha: qualityEntry.reviewedSha ?? reviewedSha },
      };
      if (tiers === 'complex' && !run.rechecked) {
        return transition(run, PHASES.RECHECKING, {
          reviewNoteId: noteId,
          reviewVerdict: 'approve',
          reviewImpact: quality.impact ?? null,
          reviewAxes: approvedAxes,
          acceptanceChecklist,
          manualVerification,
          sessionId: null,
          attempts: 0,
          feedbackItems: null,
          reviewHistory: history,
        });
      }
      const approvedPhase = reportsAfterApproval(run, context) ? PHASES.REPORTING : PHASES.VERIFYING;
      return transition(run, approvedPhase, {
        reviewNoteId: noteId,
        reviewVerdict: 'approve',
        reviewImpact: quality.impact ?? null,
        reviewedSha,
        reviewAxes: approvedAxes,
        acceptanceChecklist,
        manualVerification,
        sessionId: null,
        attempts: approvedPhase === PHASES.REPORTING ? 0 : run.attempts,
        feedbackItems: null,
        reviewHistory: history,
      });
    }

    await postOscillationNote(run, context, rounds, findings.filter((finding) => finding.severity === 'blocker'));
    const budget = reviewTierBudget(tiers);
    if (rounds > budget) {
      const next = nextReviewTier(tiers);
      const escalations = run.reviewEscalations ?? 0;
      if (next && escalations < 2) {
        await context.api.postNote(
          run.projectId,
          run.iid ?? 0,
          `### 升级审查\n\n本档位修改 ${budget} 轮仍未通过，已升级到 ${next} 档继续审查（不重开实现会话）。`,
        ).catch((error) => warn(`[gitlab-issues] escalation note failed for #${run.iid}:`, error));
        return ledger.update(keyOf(run), {
          reviewTier: next,
          reviewEscalations: escalations + 1,
          reviewRounds: 0,
          reviewVerdict: 'request-changes',
          reviewNoteId: noteId,
          reviewFindings: findings,
          reviewAxes: null,
          sessionId: null,
          reviewHistory: history,
          since: isoNow(),
          leaseUntil: new Date(now() + leaseMs).toISOString(),
          events: withEvent(run, { at: isoNow(), kind: 'phase', from: run.phase, to: run.phase }),
        });
      }
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.REVIEW_REJECTED,
        [`审核连续 ${budget} 轮要求修改，仍未通过。累计审核发现：`, ...findings.map(formatFindingLine)].join('\n'),
        {
          reviewNoteId: noteId,
          reviewVerdict: 'request-changes',
          reviewRounds: rounds,
          reviewFindings: findings,
          reviewImpact: null,
          reviewAxes: axes,
          sessionId: null,
          reviewHistory: history,
        },
      );
    }
    return transition(run, PHASES.IMPLEMENTING, {
      reviewNoteId: noteId,
      reviewVerdict: 'request-changes',
      reviewRounds: rounds,
      reviewFindings: findings,
      reviewImpact: null,
      reviewAxes: null,
      acceptanceChecklist,
      manualVerification,
      sessionId: null,
      attempts: 0,
      reviewHistory: history,
    });
  };

  const handleReviewing = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    if (shouldUseLegacyReview(run, context)) return handleLegacyReviewing(run, context);
    let current = run;
    if (!current.reviewTier) {
      const prepared = current.worktreePath ? current : await ensureWorktree(current, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      const facts = reviewFactsOf(prepared, context);
      const tier = reviewTierOf({ ...prepared, reviewFacts: facts }, context);
      current = await ledger.update(keyOf(prepared), {
        reviewTier: tier,
        reviewTierHint: prepared.reviewTierHint ?? null,
        reviewFacts: facts,
        effectiveRules: prepared.effectiveRules ?? await buildRulesSnapshot(prepared, context),
        manualVerification: buildManualVerification({
          checklist: prepared.acceptanceChecklist,
          manualChecks: prepared.evidence?.manualChecks,
          owner: await actorLoginOf(prepared),
          existing: prepared.manualVerification,
        }),
      });
    }
    if (!current.reviewAxes) {
      const changed = await blockIfIssueChanged(current, context);
      if (changed) return changed;
      const prepared = current.worktreePath ? current : await ensureWorktree(current, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      return startReviewAxes(prepared, context);
    }
    return runReviewAxes(current, context);
  };
  const handleLegacyReviewing = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    if (!run.sessionId) {
      const changed = await blockIfIssueChanged(run, context);
      if (changed) return changed;
      const prepared = run.worktreePath ? run : await ensureWorktree(run, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      return startSession(prepared, context, 'review');
    }
    const result = await readSessionResult(sessionClient(run), run.sessionId);
    if (sessionFailed(run, result)) {
      return retryOrFail(run, context, BLOCKED_REASONS.SESSION_FAILED, SESSION_FAILED_DETAIL);
    }
    if (!sessionFinished(run, result)) return;
    let review;
    try {
      review = parseAgentOutput(result.status === 'idle' ? result.text : '', 'review');
    } catch (error) {
      if (!(error instanceof AgentOutputError)) throw error;
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, error.message);
    }
    const rounds = (run.reviewRounds ?? 0) + (review.verdict === 'request-changes' ? 1 : 0);
    const findings: Finding[] = [
      ...(Array.isArray(run.reviewFindings) ? run.reviewFindings : []),
      ...(review.verdict === 'request-changes' ? review.findings : []),
    ];
    const reviewHistory = appendReviewHistory(run, {
      kind: 'review',
      round: rounds,
      verdict: review.verdict,
      summary: review.summary,
      findings: review.findings,
      impact: review.impact ?? null,
      at: isoNow(),
    });
    const recheckNext = context.config.secondReview && !run.rechecked;
    const noteId = await context.api.postNote(
      run.projectId,
      run.iid ?? 0,
      formatReviewComment(review, rounds, REVIEW_MAX_REVISIONS, recheckNext),
    );
    if (review.verdict === 'approve') {
      if (recheckNext) {
        return transition(run, PHASES.RECHECKING, {
          reviewNoteId: noteId,
          reviewVerdict: 'approve',
          reviewImpact: review.impact ?? null,
          sessionId: null,
          attempts: 0,
          feedbackItems: null,
          reviewHistory,
        });
      }
      return transition(run, PHASES.VERIFYING, {
        reviewNoteId: noteId,
        reviewVerdict: 'approve',
        reviewImpact: review.impact ?? null,
        reviewedSha: await headShaOf(run),
        sessionId: null,
        feedbackItems: null,
        reviewHistory,
      });
    }
    await postOscillationNote(run, context, rounds, review.findings);
    if (rounds > REVIEW_MAX_REVISIONS) {
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.REVIEW_REJECTED,
        [`审核连续 ${REVIEW_MAX_REVISIONS} 轮要求修改，仍未通过。累计审核发现：`, ...findings.map(formatFindingLine)].join('\n'),
        {
          reviewNoteId: noteId,
          reviewVerdict: 'request-changes',
          reviewRounds: rounds,
          reviewFindings: findings,
          reviewImpact: null,
          sessionId: null,
          reviewHistory,
        },
      );
    }
    return transition(run, PHASES.IMPLEMENTING, {
      reviewNoteId: noteId,
      reviewVerdict: 'request-changes',
      reviewRounds: rounds,
      reviewFindings: findings,
      reviewImpact: null,
      sessionId: null,
      attempts: 0,
      reviewHistory,
    });
  };

  const recurringFindings = (run: RunEntry, current: Finding[]) => {
    const previous = Array.isArray(run.reviewFindings) ? run.reviewFindings : [];
    return current.filter((finding) => previous.some((entry) => entry.file === finding.file));
  };

  const postOscillationNote = async (
    run: RunEntry,
    context: DispatchContext,
    rounds: number,
    current: Finding[],
  ) => {
    if (rounds < 2) return;
    const recurring = recurringFindings(run, current);
    if (!recurring.length) return;
    await context.api.postNote(
      run.projectId,
      run.iid ?? 0,
      formatOscillationComment(recurring, rounds, REVIEW_MAX_REVISIONS),
    ).catch((error) => warn(`[gitlab-issues] oscillation note failed for #${run.iid}:`, error));
  };


  const handleRechecking = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    if (!run.sessionId) {
      const prepared = run.worktreePath ? run : await ensureWorktree(run, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      return startSession(prepared, context, 'recheck');
    }
    const result = await readSessionResult(sessionClient(run), run.sessionId);
    if (sessionFailed(run, result)) {
      return retryOrFail(run, context, BLOCKED_REASONS.SESSION_FAILED, SESSION_FAILED_DETAIL);
    }
    if (!sessionFinished(run, result)) return;
    let recheck;
    try {
      recheck = parseAgentOutput(result.status === 'idle' ? result.text : '', 'recheck');
    } catch (error) {
      if (!(error instanceof AgentOutputError)) throw error;
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, error.message);
    }
    const noteId = await context.api.postNote(run.projectId, run.iid ?? 0, formatRecheckComment(recheck));
    if (recheck.verdict === 'approve') {
      const nextPhase = reportsAfterApproval(run, context) ? PHASES.REPORTING : PHASES.VERIFYING;
      return transition(run, nextPhase, {
        recheckVerdict: 'approve',
        recheckNoteId: noteId,
        rechecked: true,
        reviewedSha: await headShaOf(run),
        sessionId: null,
        attempts: nextPhase === PHASES.REPORTING ? 0 : run.attempts,
        reviewHistory: appendReviewHistory(run, {
          kind: 'recheck',
          round: run.reviewRounds ?? 0,
          verdict: 'approve',
          summary: recheck.summary,
          findings: recheck.findings,
          at: isoNow(),
        }),
      });
    }
    const rounds = (run.reviewRounds ?? 0) + 1;
    const findings: Finding[] = [
      ...(Array.isArray(run.reviewFindings) ? run.reviewFindings : []),
      ...recheck.findings,
    ];
    const reviewHistory = appendReviewHistory(run, {
      kind: 'recheck',
      round: rounds,
      verdict: 'request-changes',
      summary: recheck.summary,
      findings: recheck.findings,
      at: isoNow(),
    });
    await postOscillationNote(run, context, rounds, recheck.findings);
    if (rounds > REVIEW_MAX_REVISIONS) {
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.REVIEW_REJECTED,
        ['独立复核要求修改，且修改轮数已达上限。累计审核发现：', ...findings.map(formatFindingLine)].join('\n'),
        {
          recheckVerdict: 'request-changes',
          recheckNoteId: noteId,
          rechecked: true,
          reviewNoteId: noteId,
          reviewVerdict: 'request-changes',
          reviewRounds: rounds,
          reviewFindings: findings,
          reviewImpact: null,
          reviewAxes: null,
          sessionId: null,
          reviewHistory,
        },
      );
    }
    return transition(run, PHASES.IMPLEMENTING, {
      recheckVerdict: 'request-changes',
      recheckNoteId: noteId,
      rechecked: true,
      reviewNoteId: noteId,
      reviewVerdict: 'request-changes',
      reviewRounds: rounds,
      reviewFindings: findings,
      reviewImpact: null,
      reviewAxes: null,
      sessionId: null,
      attempts: 0,
      reviewHistory,
    });
  };

  return { handleReviewing, handleRechecking, postOscillationNote };
};
