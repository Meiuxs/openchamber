/**
 * What one GitLab automation run is and how its ledger answer is shaped.
 *
 * Shared by the runs page and by the board's per-item status, so both read the
 * server's ledger the same way: a run is identified by `key` and by the issue
 * `iid` it belongs to; a change request it opened carries `mrIid`.
 */
import { z } from 'zod';

import type { I18nKey } from '@/lib/i18n';

export const POLL_INTERVAL_MS = 10_000;

/**
 * How the sidebar names a project: its label, else its folder name. Run rows
 * and the page header show the same name so one project reads the same in both
 * places; the full directory path stays out of the UI.
 */
export const projectLabelOf = (project: { label?: string | null; path: string } | null | undefined): string => {
  if (!project) return '';
  const label = project.label?.trim();
  if (label) return label;
  const segments = project.path.split(/[\\/]/).filter((segment) => segment.trim().length > 0);
  return segments[segments.length - 1] ?? '';
};

// The order is the ledger's phase order; `blocked` stands outside it.
const PHASES = [
  'claimed', 'triaging', 'planning', 'waiting-approval', 'preparing',
  'implementing', 'reviewing', 'rechecking', 'reporting', 'verifying', 'mr-open', 'addressing', 'done',
] as const;

const KNOWN_PHASES: ReadonlySet<string> = new Set(PHASES);

export type Phase = typeof PHASES[number] | 'blocked';

export const isKnownPhase = (phase: string): phase is Phase => (
  phase === 'blocked' || KNOWN_PHASES.has(phase)
);

export const phaseLabelKey = (phase: Phase): I18nKey => {
  // SAFETY: every phase has a `gitlabRuns.phase.*` entry in the i18n dictionaries.
  return `gitlabRuns.phase.${phase}` as I18nKey;
};

/**
 * `addressing` is the comment-driven fix loop off `mr-open`, not a stop of its
 * own: the rail keeps its fixed stops, so a run in the loop is drawn at the
 * stop it looped from, and so are its sessions.
 */
export const railStopOf = (stage: string | null | undefined): string | null => (
  stage === 'addressing' ? 'mr-open' : (stage ?? null)
);

/** `HH:MM` of a recorded time; empty when the record predates the clock. */
export const clockOf = (iso: string | null): string => {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

/**
 * Every session the run opened, oldest first, with each stage drawn at its
 * rail stop (`addressing` hangs off `mr-open`). A ledger written before the
 * run kept its sessions has none, but the session still open belongs to the
 * stop the run is in, so that one is not lost. Shared by the full step view
 * and the compact trail on a folded card.
 */
export const sessionTrailOf = (run: Run): RunSession[] => {
  if (run.sessions.length > 0) {
    return run.sessions.map((session) => ({ ...session, stage: railStopOf(session.stage) }));
  }
  if (run.sessionId) {
    const stage = railStopOf(run.phase === 'blocked' ? run.blockedFrom : run.phase);
    // SAFETY: `stage` came from `run.phase`/`blockedFrom`, which the ledger
    // only fills with a phase name; the rail lists every phase.
    if (stage && stage !== 'done' && railOf(run).includes(stage as Phase)) {
      return [{ sessionId: run.sessionId, stage, at: run.since }];
    }
  }
  return [];
};

const GUIDE_KEYS = {
  'waiting-approval': true,
  'missing-credential': true,
  rejected: true,
  'review-rejected': true,
  'branch-missing': true,
  'invalid-template': true,
  timeout: true,
  cancelled: true,
  'verification-failed': true,
  'repeated-error': true,
  'mr-closed': true,
  'label-events-unavailable': true,
  'session-failed': true,
  'notes-limit': true,
  'worktree-missing': true,
  'feedback-limit': true,
  'insufficient-info': true,
  'not-an-issue': true,
  'record-write-failed': true,
} satisfies Record<string, true>;

export const guideKey = (reason: string | null): I18nKey => {
  if (!reason || !(reason in GUIDE_KEYS)) {
    // A reason this build does not know keeps its own honest sentence instead
    // of borrowing another reason's cause.
    // SAFETY: the fallback key exists in the dictionaries for any other reason.
    return 'gitlabRuns.guide.unknown' as I18nKey;
  }
  // SAFETY: `reason` is narrowed to a key of GUIDE_KEYS, and each key has a
  // `gitlabRuns.guide.*` entry in the i18n dictionaries.
  return `gitlabRuns.guide.${reason}` as I18nKey;
};

/**
 * One entry of a run's own history. `phase` entries move the step line; the
 * rest explain a stop or a slow stage and hang off the phase they happened in.
 *
 * `at` is optional because it is only what the line shows: a ledger written
 * before every event carried one must still list, and an entry without a
 * timestamp is not a reason to fail the whole answer.
 */
export const runEventSchema = z.object({
  at: z.string().nullish().transform((value) => value ?? null),
  kind: z.enum(['phase', 'blocked', 'session']),
  from: z.string().nullish(),
  to: z.string().nullish(),
  phase: z.string().nullish(),
  reason: z.string().nullish(),
  detail: z.string().nullish(),
});

/** The issue's own state, read from GitLab; null when it could not be read. */
const issueStateSchema = z.object({
  state: z.enum(['opened', 'closed']).nullable(),
  labels: z.array(z.string()),
});

/**
 * What the run concluded at each stage. Every shape is optional on the wire
 * because a ledger written before the field existed has no entry for it, and a
 * run still in an early phase has produced only the earlier answers.
 */
const triageSchema = z.object({
  verdict: z.enum(['valid', 'not-an-issue', 'insufficient-info']),
  summary: z.string(),
  evidence: z.string().nullish().transform((value) => value ?? null),
  missing: z.string().nullish().transform((value) => value ?? null),
});

const planSchema = z.object({
  files: z.array(z.string()),
  dataFlow: z.string(),
  verification: z.string(),
  risks: z.string(),
  outOfScope: z.string(),
});

const verificationEntrySchema = z.object({
  command: z.string(),
  result: z.string(),
});

const evidenceSchema = z.object({
  rootCause: z.string(),
  changes: z.string(),
  verification: z.array(verificationEntrySchema),
  risks: z.string(),
});

const findingSchema = z.object({
  file: z.string(),
  line: z.number().nullish().transform((value) => value ?? null),
  severity: z.enum(['blocker', 'minor']),
  note: z.string(),
});

/** The merge-time impact report, written by an approving review. */
const reviewImpactSchema = z.object({
  modules: z.string(),
  business: z.string(),
  compatibility: z.string(),
  rollback: z.string(),
  testScope: z.string(),
});

/**
 * One session a run opened, with the stop it served: `stage` is the phase it
 * worked in (`implementing` for the fix, `reviewing` for a review round) and
 * `at` is when it started. The id is what a click opens.
 */
const runSessionSchema = z.object({
  sessionId: z.string(),
  stage: z.string().nullable(),
  at: z.string().nullable(),
});

export type RunSession = z.infer<typeof runSessionSchema>;

const changeSummarySchema = z.object({
  baseRef: z.string(),
  files: z.array(z.object({
    path: z.string(),
    status: z.enum(['added', 'modified', 'deleted', 'renamed']),
    added: z.number().nullish().transform((value) => value ?? null),
    removed: z.number().nullish().transform((value) => value ?? null),
  })),
  commits: z.array(z.object({ sha: z.string(), subject: z.string() })),
  capturedAt: z.string(),
});

const REVIEW_TIER_VALUES = ['simple', 'standard', 'complex'] as const;

const reviewFactsSchema = z.object({
  files: z.number(),
  lines: z.number(),
  sensitivePaths: z.array(z.string()),
  capturedAt: z.string(),
});

const reviewAxisSchema = z.object({
  verdict: z.enum(['approve', 'request-changes']).nullish().transform((value) => value ?? null),
  summary: z.string().nullish().transform((value) => value ?? null),
  reviewedSha: z.string().nullish().transform((value) => value ?? null),
});

const reviewAxesSchema = z.object({
  requirements: reviewAxisSchema.nullish().transform((value) => value ?? null),
  quality: reviewAxisSchema.nullish().transform((value) => value ?? null),
});

const acceptanceEntrySchema = z.object({
  id: z.string(),
  criterion: z.string(),
  status: z.enum(['met', 'not-met', 'unverified']),
  evidence: z.string().nullish().transform((value) => value ?? ''),
  owner: z.string().nullish().transform((value) => value ?? ''),
});

const manualVerificationSchema = z.object({
  item: z.string(),
  steps: z.string().nullish().transform((value) => value ?? ''),
  status: z.enum(['pending', 'confirmed']),
  owner: z.string().nullish().transform((value) => value ?? ''),
});

const attachmentSchema = z.object({
  name: z.string(),
  size: z.number().nullish().transform((value) => value ?? 0),
  addedAt: z.string().nullish().transform((value) => value ?? ''),
});

const effectiveRulesSchema = z.object({
  capturedAt: z.string().nullish().transform((value) => value ?? null),
  baseRef: z.string().nullish().transform((value) => value ?? null),
  conflict: z.boolean().nullish().transform((value) => value ?? false),
  sources: z.array(z.object({
    id: z.string(),
    source: z.enum(['repo', 'project', 'issue']),
    text: z.string(),
    truncated: z.boolean().nullish().transform((value) => value ?? false),
  })).nullish().transform((value) => value ?? []),
});

const automationStateSchema = z.object({
  enabled: z.boolean(),
  reason: z.enum(['off', 'missing-bot', 'invalid-prefix', 'invalid-timeout']).nullable(),
});

export type AutomationState = z.infer<typeof automationStateSchema>;

const runSchema = z.object({
  key: z.string(),
  origin: z.string(),
  // The settings entry that claimed the run: two entries may name one GitLab
  // project, and a global view needs this to find the directory for an action.
  // Optional so a server older than this field still lists.
  projectEntryId: z.string().nullish(),
  iid: z.number(),
  title: z.string().nullable(),
  kind: z.enum(['bug', 'feature']).nullable(),
  phase: z.string(),
  blockedReason: z.string().nullable(),
  blockedFrom: z.string().nullable(),
  lastError: z.string().nullable(),
  branch: z.string().nullable(),
  targetBranch: z.string().nullable(),
  // The worktree the sessions ran in. Optional so a server older than the
  // field still lists, and needed to open a hidden automation session by ID.
  worktreePath: z.string().nullish().transform((value) => value ?? null),
  mrIid: z.number().nullable(),
  issueUrl: z.string().nullable(),
  mrUrl: z.string().nullable(),
  attempts: z.number(),
  reviewRounds: z.number(),
  // Comment-driven fix rounds on an open MR. Optional-read so a server older
  // than the field still lists.
  feedbackRounds: z.number().nullish().transform((value) => value ?? 0),
  reviewVerdict: z.enum(['approve', 'request-changes']).nullable(),
  // The first-pass verdict. Optional so a server older than the field lists.
  triageVerdict: z.enum(['valid', 'not-an-issue', 'insufficient-info']).nullish()
    .transform((value) => value ?? null),
  // Why a run ended without a merge request. Optional for the same reason.
  outcome: z.enum(['not-an-issue']).nullish().transform((value) => value ?? null),
  since: z.string().nullable(),
  updatedAt: z.string().nullable(),
  sessionId: z.string().nullable(),
  sessionStatus: z.enum(['busy', 'idle']).nullable(),
  // The sessions behind each stop, oldest first. Optional so a server older
  // than this field still lists; `sessionId` covers the running one then.
  sessions: z.array(runSessionSchema).nullish().transform((value) => value ?? []),
  // Optional so a server older than these fields still lists.
  events: z.array(runEventSchema).nullish().transform((value) => value ?? []),
  issueState: issueStateSchema.nullish(),
  // The stage answers, shown as the run's deliverable report. Optional for the
  // same reason as above.
  triage: triageSchema.nullish().transform((value) => value ?? null),
  plan: planSchema.nullish().transform((value) => value ?? null),
  evidence: evidenceSchema.nullish().transform((value) => value ?? null),
  changeSummary: changeSummarySchema.nullish().transform((value) => value ?? null),
  reviewFindings: z.array(findingSchema).nullish().transform((value) => value ?? []),
  reviewImpact: reviewImpactSchema.nullish().transform((value) => value ?? null),
  automationEnabled: z.boolean().nullish().transform((value) => value ?? null),
  recordPath: z.string().nullish().transform((value) => value ?? null).optional(),
  projectDirectory: z.string().nullish().transform((value) => value ?? null).optional(),
  attachmentsDirectory: z.string().nullish().transform((value) => value ?? null),
  attachments: z.array(attachmentSchema).nullish().transform((value) => value ?? []),
  reviewTier: z.enum(REVIEW_TIER_VALUES).nullish().transform((value) => value ?? null),
  reviewTierHint: z.enum(REVIEW_TIER_VALUES).nullish().transform((value) => value ?? null),
  reviewRiskSignals: z.array(z.string()).nullish().transform((value) => value ?? []),
  reviewFacts: reviewFactsSchema.nullish().transform((value) => value ?? null),
  reviewAxes: reviewAxesSchema.nullish().transform((value) => value ?? null),
  reviewEscalations: z.number().nullish().transform((value) => value ?? 0),
  acceptanceChecklist: z.array(acceptanceEntrySchema).nullish().transform((value) => value ?? []),
  manualVerification: z.array(manualVerificationSchema).nullish().transform((value) => value ?? []),
  effectiveRules: effectiveRulesSchema.nullish().transform((value) => value ?? null),
  diffReportName: z.string().nullish().transform((value) => value ?? null),
  diffReportUrl: z.string().nullish().transform((value) => value ?? null),
  diffReportError: z.string().nullish().transform((value) => value ?? null),
});

export const dispatchStatusSchema = z.object({
  lastTickAt: z.string().nullable(),
  lastTickDurationMs: z.number().nullable(),
  lastTickError: z.string().nullable(),
  ticking: z.boolean(),
});

export const runsResponseSchema = z.object({
  runs: z.array(runSchema),
  status: dispatchStatusSchema.nullish().transform((value) => value ?? null),
  bot: z.object({
    status: z.enum(['valid', 'invalid', 'missing']),
    accountId: z.string().nullable(),
  }).optional(),
  automation: automationStateSchema.optional(),
});

export type DispatchStatus = z.infer<typeof dispatchStatusSchema>;

export type Run = z.infer<typeof runSchema>;

/** The stops a run passes through, per issue kind. */
export const railOf = (run: Run): Phase[] => (run.kind === 'feature'
  ? ['claimed', 'preparing', 'triaging', 'planning', 'waiting-approval', 'implementing', 'reviewing', 'rechecking', 'reporting', 'verifying', 'mr-open']
  : ['claimed', 'preparing', 'triaging', 'implementing', 'reviewing', 'rechecking', 'reporting', 'verifying', 'mr-open']);

export const formatAge = (iso: string | null): string | null => {
  if (!iso) return null;
  const elapsed = Date.now() - Date.parse(iso);
  if (!Number.isFinite(elapsed)) return null;
  const minutes = Math.round(elapsed / 60_000);
  if (minutes < 1) return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(0, 'minute');
  if (minutes < 60) return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-hours, 'hour');
  return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-Math.round(hours / 24), 'day');
};

/** A run that has not reached its end: the only kind the board's status shows. */
export const isActiveRun = (run: Run): boolean => run.phase !== 'done';

/**
 * Whether removing the given sessions leaves the run's worktree unused. Every
 * stage of a run works in one worktree, so it is removable only after the last
 * session that still needs it is gone, and only when no other run points at the
 * same directory.
 */
export const worktreeFreedBy = (
  run: Run,
  runs: readonly Run[],
  removedSessionIds: ReadonlySet<string>,
): boolean => {
  if (!run.worktreePath) return false;
  const stillNeeded = (candidate: Run) => sessionTrailOf(candidate)
    .some((session) => !removedSessionIds.has(session.sessionId));
  if (stillNeeded(run)) return false;
  return !runs.some((other) => (
    other.key !== run.key && other.worktreePath === run.worktreePath && stillNeeded(other)
  ));
};

/** What a person may do to a run; the server answers what each one means. */
export type RunAction = 'cancel' | 'reset' | 'approve' | 'reject' | 'take';

/** Whether the action is cast by a comment command or by moving labels. */
export const runActionKind = (action: RunAction): 'comment' | 'labels' => (
  action === 'cancel' || action === 'reset' ? 'labels' : 'comment'
);

/**
 * The literal first line a comment action posts to the issue, so the confirm
 * dialog can show the words instead of only describing the move. Mirrors the
 * server's command table.
 */
export const runActionCommand = (action: RunAction): string => (
  action === 'approve' ? '/ai-approve'
    : action === 'reject' ? '/ai-reject'
      : action === 'take' ? '/ai-take'
        : ''
);
