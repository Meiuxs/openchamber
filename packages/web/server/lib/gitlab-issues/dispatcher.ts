import fs from 'node:fs/promises';
import path from 'node:path';
import { parseGitLabRemoteUrl } from '../gitlab/repo.js';
import { normalizeGitLabInstance } from '../gitlab/instance.js';
import { sshRemoteUrlsReaching } from '../git/ssh-host-alias.js';
import { isRecord, isString } from '../shared/guards.js';
import { parseModelRef } from '../shared/model-ref.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import type { SettingsProject } from '../settings/settings-normalization-runtime.js';
import type { AuthCredential, createSourceControlAuthStore } from '../source-control/auth-storage.js';
import type { registerSourceControlRoutes } from '../source-control/routes.js';
import type { BindingRead } from '../source-control/binding-service-contracts.js';
import type { createGitCredentialResolver, createHttpsCredentialReference } from '../git/credential-resolver.js';
import type { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import type { BootstrapStore } from '../git/service-contracts.js';
import {
  BLOCKED_REASONS, FEEDBACK_MAX_ROUNDS, FEEDBACK_MIN_ACCESS_LEVEL, PHASES, canTransition, isActivePhase,
} from './machine.js';
import {
  findAccountForUser, hashIssueBody, isBotNoteBody, labelNamesOf,
  matchReusableBranch, resolveAccount, resolveProjectConfig,
} from './gitlab.js';
import {
  buildAcceptanceChecklist, buildManualVerification, classifyReviewTier, matchSensitivePaths, nextReviewTier,
  parseAcceptanceCriteria, reviewShapeOf, reviewTierBudget,
} from './review-policy.js';
import type { ReviewTier } from './review-policy.js';
import { buildEffectiveRules, extractIssueRulesSection } from './review-rules.js';
import type { GitlabIssueApi } from './gitlab.js';
import { withBotNoteMarker } from './bot-notes.js';
import { createGitlabIssueLedger, ledgerKey } from './ledger.js';
import type {
  GitlabIssueLedger, RunEntry, RunEvent, RunSession, ChangeSummary,
  VerifyResult, ReviewHistoryEntry, FeedbackHistoryEntry, ReviewAxes, ReviewAxisEntry,
} from './ledger.js';
import {
  AgentOutputError, buildFeedbackPrompt, buildImplementPrompt, buildPlanPrompt, buildQualityReviewPrompt,
  buildRecheckPrompt, buildRequirementsReviewPrompt, buildReviewPrompt, buildSimpleReviewPrompt,
  buildTriagePrompt,
  formatAxisReviewComment, formatBlockedComment, formatEvidenceComment,
  formatFeedbackPushComment, formatFindingLine, formatMrComment, formatOscillationComment,
  formatPlanComment, formatRecheckComment, formatRecordWriteComment, formatReviewComment, formatTriageComment,
  parseAgentOutput, sessionStageLabel,
} from './prompts.js';
import type {
  EvidenceResult, Finding, FeedbackLine, RequirementsReviewResult, QualityReviewResult,
} from './prompts.js';
import { listRunAttachments, recordPathFor, writeRunRecord } from './record.js';
import { resolveArtifactsRoot } from './artifacts.js';
import { captureChangeSummary, createRecordSweeper, createRecordWriter, pruneRunArtifacts } from './record-writer.js';
import { createFeedbackFlow } from './feedback-flow.js';
import { buildMrDescription, updateMrDescription } from './mr-description.js';
import type { IssueCredential } from './workspace.js';
import { claimIssue } from './claim.js';
import {
  readSessionResult, sessionFailed, sessionFinished, withTimeout,
} from './session-read.js';
import type { ClientLike } from './session-read.js';

const DEFAULT_STARTUP_DELAY_MS = 30_000;
const DEFAULT_TICK_INTERVAL_MS = 10_000;
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 2;
const REVIEW_MAX_REVISIONS = 3;
const REVIEW_STAGES: readonly string[] = [
  'review', 'recheck', 'review-requirements', 'review-quality', 'review-both',
];
const AXIS_STAGES: Record<'requirements' | 'quality' | 'both', string> = {
  requirements: 'review-requirements',
  quality: 'review-quality',
  both: 'review-both',
};
type ReviewAxisKey = 'requirements' | 'quality';
type AxisSlot = ReviewAxisKey | 'both';
const isReviewStage = (stage: string) => REVIEW_STAGES.includes(stage);
const VERIFY_COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const SLOT_PHASES: readonly string[] = Object.freeze([
  PHASES.CLAIMED, PHASES.TRIAGING, PHASES.PLANNING, PHASES.WAITING_APPROVAL,
  PHASES.PREPARING, PHASES.IMPLEMENTING, PHASES.REVIEWING, PHASES.RECHECKING,
  PHASES.VERIFYING, PHASES.ADDRESSING,
]);
const GLOBAL_SLOT_PHASES: readonly string[] = Object.freeze(
  SLOT_PHASES.filter((phase) => phase !== PHASES.WAITING_APPROVAL),
);
const LABEL_GRACE_MS = 2 * 60 * 1000;
const OPENCODE_READY_TIMEOUT_MS = 60_000;

const SESSION_FAILED_DETAIL = '会话没有任何输出就结束了（常见原因：模型不可用、额度不足，或会话被中断）。';

const hasLabel = (issue: JsonObject | null | undefined, name: string) => labelNamesOf(issue).includes(name);

interface ErrorFields {
  message?: unknown;
  name?: unknown;
  code?: unknown;
  status?: unknown;
  response?: unknown;
  cause?: unknown;
  data?: unknown;
}

const isErrorFields = (error: unknown): error is ErrorFields => isRecord(error);
const errorFields = <Value>(error: Value): ErrorFields | null => (isErrorFields(error) ? error : null);
const responseStatus = <Value>(error: Value) => {
  const fields = errorFields(error);
  if (!fields) return undefined;
  const response = errorFields(fields.response);
  if (response?.status !== undefined) return response.status;
  const cause = errorFields(fields.cause);
  return errorFields(cause?.response)?.status;
};
const unauthorized = <Value>(error: Value) => responseStatus(error) === 401 || errorFields(error)?.status === 401;
const errorName = <Value>(error: Value): string | undefined => {
  const name = errorFields(error)?.name;
  return isString(name) ? name : undefined;
};
const errorCode = <Value>(error: Value) => errorFields(error)?.code;
const errorMessage = <Value>(error: Value) => {
  const message = errorFields(error)?.message;
  return isString(message) ? message : String(error);
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const isLoopbackHost = (hostname: string) => LOOPBACK_HOSTS.has(hostname) || hostname.startsWith('127.');

const endpointForRemote = (rawUrl: string | null | undefined) => {
  const value = String(rawUrl ?? '').trim();
  if (!value) return null;
  const scp = value.includes('://') ? null : value.match(/^(?:[^@\s]+@)?([^:/\s]+):(?!\/)(.+)$/);
  if (scp?.[1]) return { protocol: 'ssh' as const, host: scp[1].toLowerCase(), port: 22, path: '' };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === 'ssh:' || url.protocol === 'git+ssh:') {
    if (!url.hostname) return null;
    return {
      protocol: 'ssh' as const,
      host: url.hostname.toLowerCase(),
      port: Number(url.port) || 22,
      path: url.pathname,
    };
  }
  if (url.username || url.password) return null;
  const plainHttpAllowed = url.protocol === 'http:' && isLoopbackHost(url.hostname);
  if (url.protocol !== 'https:' && !plainHttpAllowed) return null;
  const secure = url.protocol === 'https:';
  return {
    protocol: secure ? 'https' as const : 'http' as const,
    host: url.hostname,
    port: Number(url.port) || (secure ? 443 : 80),
    path: url.pathname,
  };
};

type Endpoint = NonNullable<ReturnType<typeof endpointForRemote>>;
type ProjectConfig = ReturnType<typeof resolveProjectConfig>;
type AuthStore = ReturnType<typeof createSourceControlAuthStore>;
type BindingService = ReturnType<typeof registerSourceControlRoutes>;
type CredentialResolver = ReturnType<typeof createGitCredentialResolver>;
type OpencodeClient = ReturnType<typeof createOpenCodeClient>;

interface SessionCreatedLike {
  sessionID?: string | undefined;
  directory?: string | undefined;
  createdAt?: string | number | undefined;
  promptDispatched?: boolean | undefined;
  title?: string | undefined;
}

export interface DispatcherDependencies {
  listProjects: () => Promise<SettingsProject[]>;
  authStore: AuthStore;
  bindingService: BindingService;
  apiFactory: (input: { origin: string; account: AuthCredential }) => GitlabIssueApi;
  workspace: CreateGitlabIssueWorkspaceLike;
  clientFactory: (input: { directory: string }) => OpencodeClient;
  credentialResolver: CredentialResolver;
  createHttpsCredentialReference: typeof createHttpsCredentialReference;
  resolveSshCommand?: ((credentialId: string) => Promise<string | null>) | undefined;
  worktreeBootstrapStore?: BootstrapStore | null | undefined;
  resolveWorktreeSetup?: ((project: SettingsProject) => Promise<{ startCommand: string }>) | null | undefined;
  worktreeSetupState?: ((input: { directory: string; bootstrapStore: BootstrapStore | null }) => Promise<'ready' | 'pending' | 'failed'>) | null | undefined;
  waitForOpenCodeReady?: ((...args: never[]) => Promise<void>) | null | undefined;
  onSessionCreated?(event: SessionCreatedLike): void;
  logger?: Pick<Console, 'warn'> | undefined;
  now?: (() => number) | undefined;
  tickIntervalMs?: number | undefined;
  startupDelayMs?: number | undefined;
  issueScanEveryTicks?: number | undefined;
  maxPerProjectPerTick?: number | undefined;
  maxPerTick?: number | undefined;
  maxActivePerProject?: number | undefined;
  maxActiveGlobal?: number | undefined;
  leaseMs?: number | undefined;
  contextTtlMs?: number | undefined;
  ledger?: GitlabIssueLedger | undefined;
  ledgerPath?: string | undefined;
  writeRecord?: ((input: {
    run: RunEntry; artifactRoot?: string | null | undefined; diff?: string | null | undefined;
  }) => Promise<{
    path: string; written: boolean; diffPath?: string | null | undefined; diffError?: string | null | undefined;
  }>) | undefined;
  artifactsDirectory?: (() => Promise<string | null>) | undefined;
}

interface CredentialRequestLike {
  mode: string;
  credentialId: string;
  endpoint: Endpoint | undefined;
  operationId: string;
  deadline: string | number;
}

interface WorkspaceCommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface CreateGitlabIssueWorkspaceLike {
  fetchBranch(input: {
    cwd: string; remote: string; branch: string;
    credential?: IssueCredential | undefined; sshCommand?: string | null | undefined;
  }): Promise<WorkspaceCommandResult>;
  localBranchExists(input: { cwd: string; branch: string }): Promise<boolean>;
  createWorktreeFor(input: {
    repoPath: string; branch: string; worktreeName: string; startRef?: string | undefined;
    mode?: string | undefined; bootstrapStore?: BootstrapStore | null | undefined; startCommand?: string | null | undefined;
  }): Promise<{ path: string }>;
  configureIdentity(input: { cwd: string; name: string; email: string }): Promise<void>;
  commitCountSince(input: { cwd: string; baseRef: string }): Promise<number>;
  hasDiffSince(input: { cwd: string; baseRef: string }): Promise<boolean>;
  pushBranch(input: {
    cwd: string; remote: string; branch: string;
    credential?: IssueCredential | undefined; sshCommand?: string | null | undefined;
  }): Promise<{ branch: string; sha: string }>;
  removeWorktreeSafely(input: { repoPath: string; worktreePath: string | null | undefined }): Promise<{ removed: boolean; dirty: boolean }>;
  run(args: string[], options?: { cwd?: string | undefined }): Promise<WorkspaceCommandResult>;
  runVerifyCommand(input: { cwd: string; command: string; timeoutMs: number }): Promise<WorkspaceCommandResult>;
  describeChanges(input: { cwd: string; baseRef: string }): Promise<ChangeSummary | null>;
  diffSince(input: { cwd: string; baseRef: string }): Promise<string>;
}

export interface DispatchContext {
  project: SettingsProject;
  config: ProjectConfig;
  instance: string;
  primaryRemote: string;
  remoteUrl: string;
  endpoint: Endpoint | null;
  sshCommand: string | null;
  projectPath: string;
  projectId: string | number;
  defaultBranch: string | null;
  botAccount: AuthCredential;
  botUsername: string;
  botEmail: string;
  api: GitlabIssueApi;
}

const isJsonRecord = (value: unknown): value is JsonObject => isRecord(value);
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const asId = (value: JsonValue | undefined): string | number => (isString(value) || isInteger(value) ? value : 0);
const asIid = (value: JsonValue | undefined): number => (isInteger(value) ? value : 0);
const asText = (value: JsonValue | null | undefined) => (isString(value) ? value : '');

const MAX_TRIAGE_COMMENTS = 20;
const readIssueComments = (notes: JsonObject[]): FeedbackLine[] => (Array.isArray(notes) ? notes : [])
  .filter((note) => isJsonRecord(note) && isInteger(note.id) && note.system !== true
    && !isBotNoteBody(asText(note.body)))
  .slice(-MAX_TRIAGE_COMMENTS)
  .map((note) => {
    const author = isJsonRecord(note.author) ? note.author : null;
    return {
      author: isString(author?.username) ? author.username : 'unknown',
      text: asText(note.body),
    };
  })
  .filter((item) => item.text.trim().length > 0);

const issueInputFor = (issue: JsonObject | null | undefined, comments: FeedbackLine[] | null) => ({
  title: isString(issue?.title) ? issue.title : null,
  description: isString(issue?.description) ? issue.description : null,
  comments,
});

export function createGitlabIssueDispatcher(dependencies: DispatcherDependencies) {
  const {
    listProjects,
    authStore,
    bindingService,
    apiFactory,
    workspace,
    clientFactory,
    credentialResolver,
    createHttpsCredentialReference,
    resolveSshCommand = null,
    worktreeBootstrapStore = null,
    resolveWorktreeSetup = null,
    worktreeSetupState = null,
    waitForOpenCodeReady = null,
    onSessionCreated,
    logger = console,
    now = Date.now,
    tickIntervalMs = DEFAULT_TICK_INTERVAL_MS,
    startupDelayMs = DEFAULT_STARTUP_DELAY_MS,
    issueScanEveryTicks = 3,
    maxPerProjectPerTick = 1,
    maxPerTick = 3,
    maxActivePerProject = 1,
    maxActiveGlobal = 3,
    leaseMs = DEFAULT_LEASE_MS,
    contextTtlMs = 60_000,
    ledger = createGitlabIssueLedger({ filePath: dependencies.ledgerPath, now, onPrune: (entry) => pruneRunArtifacts(artifactRootFor, entry) }),
    writeRecord = writeRunRecord,
    artifactsDirectory,
  } = dependencies;

  let timer: ReturnType<typeof setInterval> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let ticking = false;
  let stopped = false;
  let tickCount = 0;
  let recovered = false;
  let lastTickAt: string | null = null;
  let lastTickDurationMs: number | null = null;
  let lastTickError: string | null = null;
  const contextCache = new Map<string, { at: number; signature: string; context: DispatchContext }>();
  const writtenRecords = new Map<string, string>();

  const isoNow = () => new Date(now()).toISOString();
  const keyOf = (run: RunEntry) => ledgerKey(run.origin, run.projectId, run.iid);
  const slotRuns = (runs: RunEntry[]) => runs.filter((run) => SLOT_PHASES.includes(run.phase));
  const globalSlotRuns = (runs: RunEntry[]) => runs.filter((run) => GLOBAL_SLOT_PHASES.includes(run.phase));
  const warn = <Value>(message: string, error?: Value) => logger.warn?.(message, errorFields(error)?.message || error);

  const touch = (run: RunEntry) => ledger.update(keyOf(run), {
    leaseUntil: new Date(now() + leaseMs).toISOString(),
  });

  const MAX_RUN_EVENTS = 20;
  const withEvents = (run: RunEntry, events: RunEvent[]): RunEvent[] => [
    ...(Array.isArray(run.events) ? run.events : []),
    ...events,
  ].slice(-MAX_RUN_EVENTS);
  const withEvent = (run: RunEntry, event: RunEvent) => withEvents(run, [event]);

  const MAX_RUN_SESSIONS = 20;
  const withSession = (run: RunEntry, session: RunSession): RunSession[] => [
    ...(Array.isArray(run.sessions) ? run.sessions : []),
    session,
  ].slice(-MAX_RUN_SESSIONS);

  const withAxisSession = (run: RunEntry, axis: AxisSlot, sessionId: string): ReviewAxes => {
    const current = run.reviewAxes ?? {};
    const at = isoNow();
    const slot = (key: ReviewAxisKey): ReviewAxisEntry => {
      const entry = current[key] ?? { startedAt: at };
      return {
        ...entry,
        sessionId,
        startedAt: entry.startedAt || at,
        attempts: (entry.attempts ?? 0) + 1,
      };
    };
    if (axis === 'both') {
      return { requirements: slot('requirements'), quality: slot('quality') };
    }
    return { ...current, [axis]: slot(axis) };
  };

  const REVIEW_HISTORY_MAX = 10;
  const FEEDBACK_HISTORY_MAX = 5;
  const FEEDBACK_ITEM_COUNT_MAX = 50;
  const FEEDBACK_ITEM_MAX = 2000;
  const VERIFY_OUTPUT_TAIL = 4000;

  const appendReviewHistory = (run: RunEntry, entry: Omit<ReviewHistoryEntry, 'seq'>): ReviewHistoryEntry[] => {
    const history: ReviewHistoryEntry[] = Array.isArray(run.reviewHistory) ? run.reviewHistory : [];
    const lastSeq = history.reduce((max, item) => Math.max(max, item.seq), 0);
    return [...history, { ...entry, seq: lastSeq + 1 }].slice(-REVIEW_HISTORY_MAX);
  };

  const appendFeedbackHistory = (run: RunEntry, entry: FeedbackHistoryEntry): FeedbackHistoryEntry[] => {
    const history: FeedbackHistoryEntry[] = Array.isArray(run.feedbackHistory) ? run.feedbackHistory : [];
    const items = entry.items.slice(0, FEEDBACK_ITEM_COUNT_MAX).map((item) => ({
      author: item.author,
      text: item.text.slice(0, FEEDBACK_ITEM_MAX),
    }));
    return [...history, { ...entry, items }].slice(-FEEDBACK_HISTORY_MAX);
  };

  const ledgerDirectory = dependencies.ledgerPath ? path.dirname(dependencies.ledgerPath) : null;
  const artifactRootFor = async () => resolveArtifactsRoot({ configured: artifactsDirectory ? await artifactsDirectory().catch(() => null) : null, dataDirectory: ledgerDirectory });
  const writeRecordBase = createRecordWriter({ workspace, writeRecord, warn });
  const writeRecordFor = async (
    run: RunEntry,
    context: Parameters<typeof writeRecordBase>[1],
    artifactRoot: string | null | undefined,
  ) => {
    const attachments = await listRunAttachments({
      artifactRoot, projectPath: run.projectPath ?? '', iid: run.iid,
    });
    return writeRecordBase(
      attachments.length ? { ...run, deliveryAttachments: attachments } : run,
      context,
      artifactRoot,
    );
  };
  const attachmentsStamp = async (run: RunEntry, artifactRoot: string | null) => {
    const attachments = await listRunAttachments({
      artifactRoot, projectPath: run.projectPath ?? '', iid: run.iid,
    });
    return attachments.map((entry) => `${entry.name}:${entry.size}:${entry.addedAt}`).join('|');
  };

  const transition = async (run: RunEntry, to: string, patch: Partial<RunEntry> = {}) => {
    if (!canTransition(run.phase, to)) throw new Error(`Illegal transition ${run.phase} -> ${to}`);
    return ledger.update(keyOf(run), {
      phase: to,
      since: isoNow(),
      lastError: null,
      leaseUntil: new Date(now() + leaseMs).toISOString(),
      events: withEvent(run, { at: isoNow(), kind: 'phase', from: run.phase, to }),
      ...patch,
    });
  };

  const block = async (run: RunEntry, reason: string, detail = '', patch: Partial<RunEntry> = {}) => ledger.update(keyOf(run), {
    phase: PHASES.BLOCKED,
    blockedReason: reason,
    events: withEvent(run, {
      kind: 'blocked',
      from: run.phase === PHASES.BLOCKED ? (run.blockedFrom ?? null) : run.phase,
      reason,
      detail: isString(detail) && detail.trim() ? detail.trim().slice(0, 240) : null,
    }),
    blockedFrom: run.phase === PHASES.BLOCKED ? (run.blockedFrom ?? null) : run.phase,
    lastError: detail || null,
    since: isoNow(),
    leaseUntil: null,
    ...patch,
  });

  const cleanupWorktree = async (run: RunEntry, context: DispatchContext, note: string | null = null) => {
    if (!run.worktreePath) return null;
    let cleanup;
    try {
      cleanup = await workspace.removeWorktreeSafely({
        repoPath: context.project.path,
        worktreePath: run.worktreePath,
      });
    } catch (error) {
      warn(`[gitlab-issues] worktree cleanup failed for #${run.iid}:`, error);
      return run.worktreePath;
    }
    if (cleanup.dirty) {
      if (note) {
        await context.api.postNote(run.projectId, run.iid, note)
          .catch((error) => warn(`[gitlab-issues] cleanup note failed for #${run.iid}:`, error));
      }
      return run.worktreePath;
    }
    if (!cleanup.removed) {
      warn(`[gitlab-issues] worktree still on disk for #${run.iid}: ${run.worktreePath}`);
      return run.worktreePath;
    }
    return null;
  };

  const blockWithComment = async (
    run: RunEntry,
    context: DispatchContext,
    reason: string,
    detail: string,
    patch: Partial<RunEntry> = {},
    afterNote?: ((noteId: number) => Promise<void>) | undefined,
  ) => {
    const changes = await captureChangeSummary(workspace, run, context);
    const retained = await cleanupWorktree(
      run,
      context,
      `工作区有未提交改动，已保留：\`${run.worktreePath}\``,
    );
    const next = await block(run, reason, detail, { ...changes, ...patch, worktreePath: retained });
    await context.api.addLabels(run.projectId, run.iid, ['ai-blocked'])
      .catch((error) => warn(`[gitlab-issues] ai-blocked label failed for #${run.iid}:`, error));
    await context.api
      .removeLabels(run.projectId, run.iid, ['ai-working', 'ai-plan-review', 'ai-review'])
      .catch((error) => warn(`[gitlab-issues] working label clear failed for #${run.iid}:`, error));
    const noteId = await context.api.postNote(run.projectId, run.iid, formatBlockedComment(reason, detail))
      .catch((error) => {
        warn(`[gitlab-issues] blocked note failed for #${run.iid}:`, error);
        return null;
      });
    if (noteId && afterNote) {
      await afterNote(noteId).catch((error) => warn(`[gitlab-issues] blocked note follow-up failed for #${run.iid}:`, error));
    }
    return next;
  };

  const feedbackFlow = createFeedbackFlow({
    ledger,
    keyOf,
    appendFeedbackHistory,
    transition,
    blockWithComment,
    errorName,
    warn,
    isoNow,
  });

  const failRun = async (
    run: RunEntry,
    context: DispatchContext,
    reason: string,
    detail: string,
    patch: Partial<RunEntry> = {},
  ) => {
    const repeated = Boolean(run.lastError) && run.lastError === detail;
    const nextReason = repeated ? BLOCKED_REASONS.REPEATED_ERROR : reason;
    return blockWithComment(run, context, nextReason, detail, { attempts: run.attempts ?? 0, ...patch });
  };

  const retryOrFail = async (
    run: RunEntry,
    context: DispatchContext,
    reason: string,
    detail: string,
    patch: Partial<RunEntry> = {},
  ) => {
    if ((run.attempts ?? 0) < MAX_ATTEMPTS) {
      warn(`[gitlab-issues] retrying #${run.iid} (attempt ${run.attempts ?? 0}/${MAX_ATTEMPTS}): ${detail}`);
      return ledger.update(keyOf(run), {
        sessionId: null,
        since: isoNow(),
        leaseUntil: new Date(now() + leaseMs).toISOString(),
        ...patch,
      });
    }
    return failRun(run, context, reason, detail, patch);
  };

  const markBotUnauthorized = async (context: DispatchContext) => {
    contextCache.delete(context.project.id);
    try {
      await authStore.markAccountInvalid(context.instance, context.botAccount.credentialId);
      logger.warn?.(`[gitlab-issues] bot account refused for project ${context.project.id}; marked invalid and dispatch paused`);
    } catch (error) {
      warn(`[gitlab-issues] bot account refused for project ${context.project.id}; could not mark it invalid:`, error);
    }
  };

  const resolveContext = async (project: SettingsProject, config: ProjectConfig): Promise<DispatchContext | null> => {
    const bindingRead: BindingRead | null = await bindingService.get(project.path);
    const binding = bindingRead?.binding;
    if (!binding) return null;
    const provider = (binding.providers ?? []).find((entry) => entry?.provider === 'gitlab'
      && entry.readiness === 'ready');
    if (!provider?.instance) return null;
    const primaryRemote = provider.primaryRemote;
    const remote = (bindingRead.repository?.remotes ?? []).find((entry) => entry?.name === primaryRemote);
    const remoteUrl = asText(remote?.fetch?.displayUrl ?? provider.endpoint?.displayUrl ?? '');
    const sshHosts = await sshRemoteUrlsReaching(
      (bindingRead.repository?.remotes ?? []).flatMap((entry) => [entry?.push?.displayUrl, entry?.fetch?.displayUrl]),
      new URL(normalizeGitLabInstance(provider.instance)).hostname.toLowerCase(),
    );
    const parsed = parseGitLabRemoteUrl(remoteUrl, provider.instance, { sshHosts });
    if (!parsed) return null;
    const endpoint = endpointForRemote(remoteUrl);
    const grant = (binding.remotes ?? []).find((entry) => entry?.name === primaryRemote
      && entry.readiness === 'ready' && entry.mode === 'managed' && isString(entry.credentialId));
    const sshCommand = endpoint?.protocol === 'ssh' && grant?.credentialId && resolveSshCommand
      ? await resolveSshCommand(grant.credentialId).catch(() => null)
      : null;
    const botAccount = await resolveAccount(authStore, provider.instance, config.botAccountId);
    if (!botAccount) {
      logger.warn?.(`[gitlab-issues] bot account unusable for project ${project.id}`);
      return null;
    }
    const api = withBotNoteMarker(apiFactory({ origin: provider.instance, account: botAccount }));
    let botUser: JsonObject | null;
    let projectInfo: JsonObject;
    try {
      botUser = await api.currentUser();
      projectInfo = await api.getProject(parsed.projectPath);
    } catch (error) {
      if (unauthorized(error)) {
        // SAFETY: this partial context is only read by markBotUnauthorized for account invalidation.
        await markBotUnauthorized({ project, instance: provider.instance, botAccount } as DispatchContext);
      }
      throw error;
    }
    return {
      project,
      config,
      instance: provider.instance,
      primaryRemote,
      remoteUrl,
      endpoint,
      sshCommand,
      projectPath: parsed.projectPath,
      projectId: asId(projectInfo.id),
      defaultBranch: isString(projectInfo.default_branch) ? projectInfo.default_branch : null,
      botAccount,
      botUsername: asText(botUser?.username),
      botEmail: isString(botUser?.email) ? botUser.email.trim() : '',
      api,
    };
  };

  const resolveActor = async (run: RunEntry) => {
    const account = await resolveAccount(authStore, run.origin, run.actorAccountId);
    if (!account) return null;
    return { account, api: apiFactory({ origin: run.origin, account }) };
  };

  const credentialFor = async (context: DispatchContext, account: AuthCredential): Promise<IssueCredential> => {
    const deadline: string | number = new Date(now() + 60_000).toISOString();
    const request: CredentialRequestLike = {
      mode: 'managed',
      credentialId: createHttpsCredentialReference({
        provider: 'gitlab',
        instance: context.instance,
        credentialId: account.credentialId,
        credentialRevision: account.credentialRevision,
        providerUserId: account.providerUserId,
      }),
      endpoint: context.endpoint ?? undefined,
      operationId: `gitlab-issue-${context.projectId}`,
      deadline,
    };
    // SAFETY: the fork passes an ISO deadline; managed HTTPS resolution does not read it.
    const resolved = await credentialResolver.resolve(request as Parameters<CredentialResolver['resolve']>[0]);
    // SAFETY: the managed reference above always resolves to an HTTPS credential.
    return resolved as IssueCredential;
  };

  type Transport = { credential: IssueCredential } | { sshCommand: string | null };

  const transportFor = async (context: DispatchContext, account: AuthCredential): Promise<Transport> => (
    context.endpoint?.protocol === 'ssh'
      ? { sshCommand: context.sshCommand }
      : { credential: await credentialFor(context, account) }
  );

  const sessionClient = (run: RunEntry): ClientLike => {
    // SAFETY: OpenCode client replies are JSON-shaped; only ids and text records are read here.
    return clientFactory({ directory: run.worktreePath ?? '' }) as ClientLike;
  };

  const worktreeSetupCommand = async (project: SettingsProject) => {
    if (!resolveWorktreeSetup) return '';
    try {
      const setup = await resolveWorktreeSetup(project);
      return String(setup?.startCommand ?? '').trim();
    } catch (error) {
      warn(`[gitlab-issues] worktree setup could not be resolved for ${project.path}:`, error);
      return '';
    }
  };

  const headShaOf = async (run: RunEntry): Promise<string | null> => {
    if (!run.worktreePath) return null;
    const result = await workspace.run(['rev-parse', 'HEAD'], { cwd: run.worktreePath }).catch(() => null);
    return result?.code === 0 ? String(result.stdout ?? '').trim() || null : null;
  };

  const ensureWorktree = async (run: RunEntry, context: DispatchContext): Promise<RunEntry> => {
    if (run.worktreePath) return run;
    if (!context.endpoint) {
      return blockWithComment(
        run, context, BLOCKED_REASONS.MISSING_CREDENTIAL,
        '主远端不是可用的 HTTPS 或 SSH 地址，无法拉取或推送。',
      );
    }
    const identityDeferred = run.kind === 'feature' && !run.approvedBy;
    const actor = await resolveAccount(authStore, run.origin, run.actorAccountId);
    if (!actor && !identityDeferred) {
      return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '触发者账号不可用。');
    }
    let actorUser: JsonObject | null = null;
    if (actor) {
      const actorApi = apiFactory({ origin: run.origin, account: actor });
      try {
        actorUser = await actorApi.currentUser();
      } catch (error) {
        if (unauthorized(error)) {
          return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '触发者账号已失效。');
        }
        throw error;
      }
    }
    const email = isString(actorUser?.email) ? actorUser.email.trim() : '';
    if (!email && !identityDeferred) {
      return blockWithComment(
        run, context, BLOCKED_REASONS.MISSING_CREDENTIAL,
        '触发者账号没有可见邮箱，无法写入提交身份。',
      );
    }

    let recorded: RunEntry | null = null;
    try {
      const existing = matchReusableBranch(
        await context.api.listBranches(run.projectId, `issue-${run.iid}`),
        context.config.prefix,
        run.iid,
      );
      const base = existing ?? run.targetBranch;
      if (base !== run.targetBranch) {
        await workspace.fetchBranch({
          cwd: context.project.path, remote: context.primaryRemote, branch: base ?? '', ...await transportFor(context, context.botAccount),
        });
      }
      await workspace.fetchBranch({
        cwd: context.project.path, remote: context.primaryRemote, branch: run.targetBranch ?? '', ...await transportFor(context, context.botAccount),
      });

      const branchExists = await workspace.localBranchExists({
        cwd: context.project.path, branch: run.branch ?? '',
      });
      const worktree = await workspace.createWorktreeFor({
        repoPath: context.project.path,
        branch: run.branch ?? '',
        worktreeName: `gitlab-issue-${run.iid}`,
        startRef: `${context.primaryRemote}/${base}`,
        mode: branchExists ? 'existing' : 'new',
        bootstrapStore: worktreeBootstrapStore,
        startCommand: await worktreeSetupCommand(context.project),
      });
      recorded = await ledger.update(keyOf(run), {
        worktreePath: worktree.path,
        since: isoNow(),
        leaseUntil: new Date(now() + leaseMs).toISOString(),
      });
      const identityName = asText(actorUser?.name ?? actorUser?.username) || context.botUsername;
      const identityEmail = email || context.botEmail;
      if (identityEmail) {
        await workspace.configureIdentity({
          cwd: worktree.path,
          name: identityName,
          email: identityEmail,
        });
      }
      return recorded;
    } catch (error) {
      if (errorName(error) !== 'WorkspaceError') throw error;
      const current = recorded ?? run;
      if (errorCode(error) === 'signing-required') {
        return blockWithComment(
          current, context, BLOCKED_REASONS.MISSING_CREDENTIAL,
          '目标仓库要求签名提交，但服务端没有触发者的签名密钥。',
        );
      }
      return failRun(current, context, BLOCKED_REASONS.VERIFICATION_FAILED, errorMessage(error));
    }
  };

  const startSession = async (
    run: RunEntry,
    context: DispatchContext,
    stage: string,
    options: { axis?: AxisSlot | undefined } = {},
  ): Promise<RunEntry> => {
    const axisEntry = options.axis && options.axis !== 'both' ? run.reviewAxes?.[options.axis] ?? null : null;
    const attempts = axisEntry ? axisEntry.attempts ?? 0 : run.attempts ?? 0;
    if (attempts >= MAX_ATTEMPTS) {
      return failRun(run, context, BLOCKED_REASONS.REPEATED_ERROR, 'Attempt limit reached');
    }
    let setupState: 'ready' | 'pending' | 'failed' = 'ready';
    if (worktreeSetupState) {
      try {
        setupState = (await worktreeSetupState({
          directory: run.worktreePath ?? '',
          bootstrapStore: worktreeBootstrapStore,
        })) ?? 'ready';
      } catch (error) {
        warn(`[gitlab-issues] worktree setup state unreadable for #${run.iid}:`, error);
      }
    }
    if (setupState === 'pending') return run;
    if (setupState === 'failed') {
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, '工作树 setup 失败，依赖没有装好。');
    }
    const client = sessionClient(run);
    const issue = await context.api.getIssue(run.projectId, run.iid);
    const issueComments = stage === 'feedback'
      ? null
      : await context.api.listNotes(run.projectId, run.iid ?? 0)
        .then(readIssueComments)
        .catch((error) => {
          warn(`[gitlab-issues] comment read failed for #${run.iid}:`, error);
          return null;
        });
    const fallbackAccountId = run.kind === 'feature' && (stage === 'triage' || stage === 'plan')
      ? context.botAccount.credentialId
      : null;
    const actor = await resolveAccount(authStore, run.origin, run.actorAccountId ?? fallbackAccountId);
    if (!actor) {
      return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '触发者账号不可用。');
    }
    const title = `#${run.iid}: ${String(issue?.title ?? '').replace(/\s+/g, ' ').trim()} · ${sessionStageLabel(stage, run.feedbackRounds)}`;
    const payload: JsonObject = {
      title,
      location: { directory: run.worktreePath },
      metadata: {
        hidden: true,
        openchamber: {
          kind: 'gitlab-automation',
          origin: run.origin,
          projectEntryId: run.projectEntryId ?? null,
          iid: run.iid,
        },
      },
    };
    const usesReviewModel = isReviewStage(stage) && Boolean(context.config.reviewModel);
    const modelValue = isString(usesReviewModel ? context.config.reviewModel : context.project.defaultModel)
      ? String(usesReviewModel ? context.config.reviewModel : context.project.defaultModel).trim()
      : '';
    const modelRef = parseModelRef(modelValue);
    if (modelRef) {
      payload.model = { providerID: modelRef.providerID, id: modelRef.id };
      const variant = usesReviewModel
        ? (context.config.reviewVariant || context.project.defaultVariant)
        : context.project.defaultVariant;
      if (variant) {
        const model = isJsonRecord(payload.model) ? payload.model : {};
        model.variant = variant;
      }
    }
    const stageAgent = isReviewStage(stage) && context.config.reviewAgent
      ? context.config.reviewAgent
      : context.project.defaultAgent ?? '';
    if (stageAgent) payload.agent = stageAgent;
    const session = await client.session.create(payload);
    const sessionData = isJsonRecord(session) ? session : null;
    const sessionID = asText(isJsonRecord(sessionData?.data) ? sessionData.data.id : sessionData?.id);
    if (!sessionID) throw new Error('failed to create session');
    const nextPhase = stage === 'triage' ? PHASES.TRIAGING
      : stage === 'plan' ? PHASES.PLANNING
        : isReviewStage(stage) && stage !== 'recheck' ? PHASES.REVIEWING
          : stage === 'recheck' ? PHASES.RECHECKING
            : stage === 'feedback' ? PHASES.ADDRESSING : PHASES.IMPLEMENTING;
    const axesPatch = options.axis
      ? { reviewAxes: withAxisSession(run, options.axis, sessionID) }
      : {
        sessionId: sessionID,
        attempts: (run.attempts ?? 0) + 1,
      };
    await ledger.update(keyOf(run), {
      ...axesPatch,
      sessions: withSession(run, { sessionId: sessionID, stage: nextPhase, at: isoNow() }),
      phase: nextPhase,
      since: isoNow(),
      leaseUntil: new Date(now() + leaseMs).toISOString(),
      events: withEvents(run, [
        { at: isoNow(), kind: 'phase', from: run.phase, to: nextPhase },
        { at: isoNow(), kind: 'session', phase: nextPhase },
      ]),
    });
    const text = stage === 'triage'
      ? buildTriagePrompt({
        issue: {
          title: isString(issue?.title) ? issue.title : null,
          description: isString(issue?.description) ? issue.description : null,
          comments: issueComments,
        },
        iid: run.iid,
        projectPath: run.worktreePath ?? '',
        actorLogin: asText(actor.user.login),
        kind: run.kind,
      })
      : stage === 'plan'
        ? buildPlanPrompt({
          issue: issueInputFor(issue, issueComments),
          iid: run.iid, projectPath: run.worktreePath ?? '', actorLogin: asText(actor.user.login),
        })
        : stage === 'review'
        ? buildReviewPrompt({
          issue: issueInputFor(issue, issueComments),
          iid: run.iid,
          projectPath: run.worktreePath ?? '',
          actorLogin: asText(actor.user.login),
          baseRef: `${context.primaryRemote}/${run.targetBranch}`,
          evidence: run.evidence,
          feedbackItems: run.feedbackItems,
        })
        : stage === 'recheck'
        ? buildRecheckPrompt({
          issue: issueInputFor(issue, issueComments),
          iid: run.iid,
          projectPath: run.worktreePath ?? '',
          actorLogin: asText(actor.user.login),
          baseRef: `${context.primaryRemote}/${run.targetBranch}`,
          evidence: null,
          feedbackItems: null,
        })
        : stage === 'review-requirements' || stage === 'review-quality' || stage === 'review-both'
        ? (() => {
          const input = {
            issue: issueInputFor(issue, issueComments),
            iid: run.iid,
            projectPath: run.worktreePath ?? '',
            actorLogin: asText(actor.user.login),
            baseRef: `${context.primaryRemote}/${run.targetBranch}`,
            evidence: run.evidence,
            feedbackItems: run.feedbackItems,
            rules: run.effectiveRules ?? null,
            acceptanceChecklist: run.acceptanceChecklist ?? null,
          };
          return stage === 'review-requirements'
            ? buildRequirementsReviewPrompt(input)
            : stage === 'review-quality'
              ? buildQualityReviewPrompt(input)
              : buildSimpleReviewPrompt(input);
        })()
        : stage === 'feedback'
          ? buildFeedbackPrompt({
            issue,
            iid: run.iid,
            projectPath: run.worktreePath ?? '',
            actorLogin: asText(actor.user.login),
            branch: run.branch ?? '',
            targetBranch: run.targetBranch ?? '',
            baseRef: `${context.primaryRemote}/${run.targetBranch}`,
            feedbackItems: run.feedbackItems ?? [],
            round: run.feedbackRounds ?? 1,
            maxRounds: FEEDBACK_MAX_ROUNDS,
          })
          : buildImplementPrompt({
          issue: issueInputFor(issue, issueComments),
          iid: run.iid,
          projectPath: run.worktreePath ?? '',
          actorLogin: asText(actor.user.login),
          branch: run.branch ?? '',
          targetBranch: run.targetBranch ?? '',
          reviewFindings: run.reviewFindings,
        });
    try {
      await client.session.prompt({ sessionID, text });
    } catch (error) {
      await client.session.interrupt({ sessionID }).catch(() => {});
      await ledger.update(keyOf(run), { sessionId: null }).catch(() => {});
      throw error;
    }
    onSessionCreated?.({
      sessionID,
      directory: run.worktreePath ?? '',
      createdAt: isoNow(),
      promptDispatched: true,
      title,
    });
    // SAFETY: the run was just persisted under this key, so the ledger lookup yields a RunEntry.
    return ledger.get(keyOf(run)) as Promise<RunEntry>;
  };

  const claim = (context: DispatchContext, issue: JsonObject): Promise<boolean> => claimIssue({
    authStore, ledger, leaseMs, now, isoNow, warn,
    isUnauthorized: (error: unknown) => unauthorized(error),
    errorMessage: (error: unknown) => {
      const message = errorFields(error)?.message;
      return isString(message) ? String(message) : 'Label events are unavailable';
    },
  }, context, issue);

  const scanProject = async (context: DispatchContext) => {
    const issues = await context.api.listOpenIssues(context.projectId);
    let claimed = 0;
    for (const issue of issues) {
      if (claimed >= maxPerProjectPerTick) break;
      if (await claim(context, issue)) claimed += 1;
    }
    return claimed;
  };

  const handleClaimed = async (run: RunEntry, context: DispatchContext) => {
    const prepared = await ensureWorktree(run, context);
    if (prepared.phase === PHASES.BLOCKED) return prepared;
    return transition(prepared, PHASES.PREPARING);
  };

  const handlePreparing = async (run: RunEntry, context: DispatchContext) => startSession(run, context, 'triage');

  const closeAsNotAnIssue = async (run: RunEntry, context: DispatchContext, triage: { verdict: string }, noteId: number) => {
    if (context.config.autoCloseNotAnIssue === false) {
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.NOT_AN_ISSUE,
        '判定为非问题（依据见上一条评论）。按项目配置已暂停，等待人工确认后关闭；如认同请直接关闭 issue，如不认同请回复说明。',
        { triageVerdict: triage.verdict, triageNoteId: noteId },
      );
    }
    try {
      await context.api.closeIssue(run.projectId, run.iid ?? 0);
    } catch (error) {
      warn(`[gitlab-issues] issue close failed for #${run.iid}:`, error);
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.NOT_AN_ISSUE,
        '判定为非问题，但 bot 无权关闭 issue，请人工关闭。',
        { triageVerdict: triage.verdict, triageNoteId: noteId },
      );
    }
    await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-working', 'ai-plan-review', 'ai-review'])
      .catch((error) => warn(`[gitlab-issues] working label clear failed for #${run.iid}:`, error));
    await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-done'])
      .catch((error) => warn(`[gitlab-issues] ai-done label failed for #${run.iid}:`, error));
    const retained = await cleanupWorktree(run, context, `issue 已关闭，工作区有未提交改动，已保留：\`${run.worktreePath}\``);
    return transition(run, PHASES.DONE, {
      outcome: 'not-an-issue',
      triageVerdict: triage.verdict,
      triageNoteId: noteId,
      sessionId: null,
      worktreePath: retained,
      leaseUntil: null,
    });
  };

  const handleTriaging = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    if (!run.sessionId) {
      const prepared = run.worktreePath ? run : await ensureWorktree(run, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      return startSession(prepared, context, 'triage');
    }
    const result = await readSessionResult(sessionClient(run), run.sessionId);
    if (sessionFailed(run, result)) {
      return retryOrFail(run, context, BLOCKED_REASONS.SESSION_FAILED, SESSION_FAILED_DETAIL);
    }
    if (!sessionFinished(run, result)) return;
    let triage;
    try {
      triage = parseAgentOutput(result.status === 'idle' ? result.text : '', 'triage');
    } catch (error) {
      if (!(error instanceof AgentOutputError)) throw error;
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, error.message);
    }
    if (triage.verdict === 'insufficient-info') {
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.INSUFFICIENT_INFO,
        `报告缺少可核验的信息：${triage.missing}`,
        {},
        async (noteId) => {
          await ledger.update(keyOf(run), { triageNoteId: noteId });
        },
      );
    }
    const noteId = await context.api.postNote(run.projectId, run.iid ?? 0, formatTriageComment(triage));
    if (triage.verdict === 'not-an-issue') {
      return closeAsNotAnIssue(run, context, triage, noteId);
    }
    // The issue's own acceptance section is a second source: a reporter who
    // wrote one should not depend on the agent restating it.
    const issue = await context.api.getIssue(run.projectId, run.iid ?? 0).catch(() => null);
    const fromBody = parseAcceptanceCriteria(String(issue?.description ?? ''));
    return transition(run, run.kind === 'feature' ? PHASES.PLANNING : PHASES.IMPLEMENTING, {
      triageVerdict: triage.verdict,
      triageNoteId: noteId,
      triage,
      reviewTierHint: triage.reviewTierHint ?? null,
      reviewRiskSignals: triage.reviewRiskSignals ?? [],
      acceptanceChecklist: buildAcceptanceChecklist([...(triage.acceptance ?? []), ...fromBody]),
      sessionId: null,
      attempts: 0,
    });
  };

  const handlePlanning = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    if (!run.sessionId) {
      const prepared = run.worktreePath ? run : await ensureWorktree(run, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      return startSession(prepared, context, 'plan');
    }
    const result = await readSessionResult(sessionClient(run), run.sessionId);
    if (sessionFailed(run, result)) {
      return retryOrFail(run, context, BLOCKED_REASONS.SESSION_FAILED, SESSION_FAILED_DETAIL);
    }
    if (!sessionFinished(run, result)) return;
    let plan;
    try {
      plan = parseAgentOutput(result.status === 'idle' ? result.text : '', 'plan');
    } catch (error) {
      if (!(error instanceof AgentOutputError)) throw error;
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, error.message);
    }
    const noteId = await context.api.postNote(run.projectId, run.iid ?? 0, formatPlanComment(plan));
    const next = await transition(run, PHASES.WAITING_APPROVAL, {
      planNoteId: noteId, plan, sessionId: null, attempts: 0,
    });
    await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-plan-review'])
      .catch((error) => warn(`[gitlab-issues] ai-plan-review label failed for #${run.iid}:`, error));
    await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-working'])
      .catch((error) => warn(`[gitlab-issues] ai-working label failed for #${run.iid}:`, error));
    return next;
  };

  const handleWaitingApproval = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    const command = await context.api.latestCommand(run.projectId, run.iid ?? 0, {
      sinceIso: run.since,
      commands: ['/ai-approve', '/ai-reject'],
      minAccessLevel: 30,
    });
    if (!command) return;
    if (command.command === '/ai-reject') {
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.REJECTED,
        '方案已被拒绝。移除 `ai-blocked` 并重新添加 `ai-ready` 可开始新一轮。',
      );
    }
    const approver = await findAccountForUser(authStore, run.origin, command.userId);
    if (!approver) {
      return blockWithComment(
        run, context, BLOCKED_REASONS.MISSING_CREDENTIAL,
        '审批者在 OpenChamber 中没有绑定的同实例账号，请由其绑定账号或回复 `/ai-take` 指定。',
      );
    }
    let approverUser: JsonObject | null;
    try {
      approverUser = await apiFactory({ origin: run.origin, account: approver }).currentUser();
    } catch (error) {
      if (unauthorized(error)) {
        return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '审批者账号已失效。');
      }
      throw error;
    }
    const email = isString(approverUser?.email) ? approverUser.email.trim() : '';
    if (!email) {
      return blockWithComment(
        run, context, BLOCKED_REASONS.MISSING_CREDENTIAL,
        '审批者账号没有可见邮箱，无法写入提交身份。',
      );
    }
    if (run.worktreePath) {
      await workspace.configureIdentity({
        cwd: run.worktreePath,
        name: asText(approverUser?.name ?? approverUser?.username),
        email,
      });
    }
    const next = await transition(run, PHASES.IMPLEMENTING, {
      approvalNoteId: command.noteId,
      actorUserId: command.userId,
      actorAccountId: approver.credentialId,
      sessionId: null,
      attempts: 0,
      approvedBy: {
        login: asText(approver.user.login),
        userId: command.userId,
        accountId: approver.credentialId,
        at: isoNow(),
      },
    });
    await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-plan-review'])
      .catch((error) => warn(`[gitlab-issues] ai-plan-review label failed for #${run.iid}:`, error));
    await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-working'])
      .catch((error) => warn(`[gitlab-issues] ai-working label failed for #${run.iid}:`, error));
    await context.api.postNote(run.projectId, run.iid ?? 0, `已收到审批，开始实现。`)
      .catch((error) => warn(`[gitlab-issues] approval note failed for #${run.iid}:`, error));
    return next;
  };

  const resumeOnNewInfo = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | null> => {
    let notes: JsonObject[];
    let members: Map<number, number>;
    try {
      notes = await context.api.listNotes(run.projectId, run.iid ?? 0);
      members = new Map((await context.api.listMembers(run.projectId))
        .map((member): [number, number] => [Number(member?.id), Number(member?.access_level)]));
    } catch {
      return null;
    }
    const watermark = run.triageNoteId ?? 0;
    const answered = notes.some((note) => {
      const author = isJsonRecord(note?.author) ? note.author : null;
      const authorId = Number(author?.id ?? 0);
      return isInteger(note?.id) && note.id > watermark
        && note.system !== true && !isBotNoteBody(asText(note.body))
        && (authorId === (run.actorUserId ?? 0) || (members.get(authorId) ?? 0) >= FEEDBACK_MIN_ACCESS_LEVEL);
    });
    if (!answered) return null;
    const next = await transition(run, PHASES.CLAIMED, {
      blockedReason: null,
      triageVerdict: null,
      triageNoteId: null,
      triage: null,
      sessionId: null,
      attempts: 0,
    });
    await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-blocked'])
      .catch((error) => warn(`[gitlab-issues] ai-blocked label failed for #${run.iid}:`, error));
    await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-working'])
      .catch((error) => warn(`[gitlab-issues] ai-working label failed for #${run.iid}:`, error));
    await context.api.postNote(run.projectId, run.iid ?? 0, '收到补充信息，重新开始判定。')
      .catch((error) => warn(`[gitlab-issues] resume note failed for #${run.iid}:`, error));
    return next;
  };

  const handleBlocked = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    if (run.blockedReason === BLOCKED_REASONS.RECORD_WRITE_FAILED) {
      try {
        await writeRecordFor(run, context, await artifactRootFor());
      } catch {
        return;
      }
      const next = await transition(run, PHASES.VERIFYING, { blockedReason: null });
      await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-blocked'])
        .catch((error) => warn(`[gitlab-issues] ai-blocked label failed for #${run.iid}:`, error));
      await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-working'])
        .catch((error) => warn(`[gitlab-issues] ai-working label failed for #${run.iid}:`, error));
      await context.api.postNote(run.projectId, run.iid ?? 0, '交付说明已写入，继续验证与推送。')
        .catch((error) => warn(`[gitlab-issues] record retry note failed for #${run.iid}:`, error));
      return next;
    }
    if (run.blockedReason === BLOCKED_REASONS.MISSING_CREDENTIAL) {
      const command = await context.api.latestCommand(run.projectId, run.iid ?? 0, {
        sinceIso: run.since,
        commands: ['/ai-take'],
        minAccessLevel: 30,
      });
      if (command) {
        const taker = await findAccountForUser(authStore, run.origin, command.userId);
        if (taker) {
          let takerUser: JsonObject | null = null;
          try {
            takerUser = await apiFactory({ origin: run.origin, account: taker }).currentUser();
          } catch (error) {
            warn(`[gitlab-issues] takeover identity read failed for #${run.iid}:`, error);
          }
          const takerEmail = isString(takerUser?.email) ? takerUser.email.trim() : '';
          if (run.worktreePath && takerEmail) {
            await workspace.configureIdentity({
              cwd: run.worktreePath,
              name: asText(takerUser?.name ?? takerUser?.username),
              email: takerEmail,
            }).catch((error) => warn(`[gitlab-issues] takeover identity write failed for #${run.iid}:`, error));
          }
          const next = await transition(run, PHASES.CLAIMED, {
            actorUserId: command.userId,
            actorAccountId: taker.credentialId,
            blockedReason: null,
          });
          await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-blocked'])
            .catch((error) => warn(`[gitlab-issues] ai-blocked label failed for #${run.iid}:`, error));
          await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-working'])
            .catch((error) => warn(`[gitlab-issues] ai-working label failed for #${run.iid}:`, error));
          await context.api.postNote(run.projectId, run.iid ?? 0, `已由 @${taker.user.login} 接管。`)
            .catch((error) => warn(`[gitlab-issues] takeover note failed for #${run.iid}:`, error));
          return next;
        }
      }
    }
    if (run.blockedReason === BLOCKED_REASONS.INSUFFICIENT_INFO) {
      const resumed = await resumeOnNewInfo(run, context);
      if (resumed) return resumed;
    }
    const issue = await context.api.getIssue(run.projectId, run.iid ?? 0);
    if (issue.state === 'opened' && hasLabel(issue, 'ai-ready') && !hasLabel(issue, 'ai-blocked')) {
      await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-working', 'ai-plan-review', 'ai-review'])
        .catch((error) => warn(`[gitlab-issues] reset label clear failed for #${run.iid}:`, error));
      await ledger.remove(keyOf(run));
    }
  };

  const handleImplementing = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | void> => {
    if (!run.sessionId) {
      const prepared = run.worktreePath ? run : await ensureWorktree(run, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      return startSession(prepared, context, 'implement');
    }
    const result = await readSessionResult(sessionClient(run), run.sessionId);
    if (sessionFailed(run, result)) {
      return retryOrFail(run, context, BLOCKED_REASONS.SESSION_FAILED, SESSION_FAILED_DETAIL);
    }
    if (!sessionFinished(run, result)) return;
    let evidence: EvidenceResult;
    try {
      evidence = parseAgentOutput(result.status === 'idle' ? result.text : '', 'implement');
    } catch (error) {
      if (!(error instanceof AgentOutputError)) throw error;
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, error.message);
    }
    const noteId = await context.api.postNote(run.projectId, run.iid ?? 0, formatEvidenceComment(evidence));
    const changes = await captureChangeSummary(workspace, run, context);
    return transition(run, PHASES.REVIEWING, {
      evidenceNoteId: noteId, evidence, sessionId: null, attempts: 0, reviewFindings: null, ...changes,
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

  // The acceptance contract was drawn from the issue body the run started
  // with. If someone rewrote that body while the run was working, reviewing
  // the old contract would approve the wrong thing, so the run stops and
  // asks for a fresh start instead.
  const blockIfIssueChanged = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | null> => {
    if (!run.issueBodyHash) return null;
    let description: JsonValue | undefined;
    try {
      const issue = await context.api.getIssue(run.projectId, run.iid ?? 0);
      description = issue.description;
    } catch (error) {
      warn(`[gitlab-issues] issue re-read failed for #${run.iid}:`, error);
      return null;
    }
    if (hashIssueBody(isString(description) ? description : '') === run.issueBodyHash) return null;
    return blockWithComment(
      run,
      context,
      BLOCKED_REASONS.ISSUE_CHANGED,
      'issue 描述在本次运行开始后被修改，验收标准可能已变化。请确认新描述后重新添加 `ai-ready` 重跑。',
    );
  };

  const actorLoginOf = async (run: RunEntry): Promise<string> => {
    const account = await resolveAccount(authStore, run.origin, run.actorAccountId).catch(() => null);
    return asText(account?.user?.login);
  };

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

  // The rules snapshot is taken once per run. A later settings change must
  // not rewrite what the review already judged against.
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

  const useLegacyReview = (run: RunEntry, context: DispatchContext) => (
    context.config.reviewLegacy === true
    || (run.reviewAxes === null || run.reviewAxes === undefined)
      && (run.reviewTier === null || run.reviewTier === undefined)
      && (run.reviewTierHint === null || run.reviewTierHint === undefined)
  );

  const startReviewAxes = async (run: RunEntry, context: DispatchContext): Promise<RunEntry> => {
    const tier = run.reviewTier ?? reviewTierOf(run, context);
    const shape = reviewShapeOf(tier);
    if (run.reviewTier !== tier) run = await ledger.update(keyOf(run), { reviewTier: tier });
    if (!run.reviewAxes) {
      const at = isoNow();
      const axes: ReviewAxes = {
        requirements: { startedAt: at, attempts: 0 },
        quality: { startedAt: at, attempts: 0 },
      };
      run = await ledger.update(keyOf(run), { reviewAxes: axes });
    }
    if (shape.mode === 'single') {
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
            since: isoNow(),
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
      const shape = reviewShapeOf(reloaded.reviewTier ?? 'standard');
      // Sequential mode runs the quality axis once the requirements axis is in.
      if (!pending && shape.mode === 'dual' && current.requirements?.verdict && !current.quality?.sessionId) {
        return startSession(reloaded, context, 'review-quality', { axis: 'quality' });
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
        requirements: { ...requirementsEntry, reviewedSha },
        quality: { ...qualityEntry, reviewedSha },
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
      return transition(run, PHASES.VERIFYING, {
        reviewNoteId: noteId,
        reviewVerdict: 'approve',
        reviewImpact: quality.impact ?? null,
        reviewedSha,
        reviewAxes: approvedAxes,
        acceptanceChecklist,
        manualVerification,
        sessionId: null,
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
    if (useLegacyReview(run, context)) return handleLegacyReviewing(run, context);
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
        // Manual checks are derived once the checklist and the
        // implementation's hand-check list are both known.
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
      return transition(run, PHASES.VERIFYING, {
        recheckVerdict: 'approve',
        recheckNoteId: noteId,
        rechecked: true,
        reviewedSha: await headShaOf(run),
        sessionId: null,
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

  const handleAddressing = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | false> => {
    if (!run.sessionId) {
      if (!run.worktreePath) {
        return blockWithComment(
          run, context, BLOCKED_REASONS.WORKTREE_MISSING,
          '反馈修复需要的工作区已不存在，无法从已推送的分支重建评审状态。',
        );
      }
      try {
        await fs.stat(run.worktreePath);
      } catch {
        return blockWithComment(
          run, context, BLOCKED_REASONS.WORKTREE_MISSING,
          `反馈修复需要的工作区目录已丢失：\`${run.worktreePath}\`。`,
        );
      }
      return startSession(run, context, 'feedback');
    }
    const result = await readSessionResult(sessionClient(run), run.sessionId);
    if (sessionFailed(run, result)) {
      return retryOrFail(run, context, BLOCKED_REASONS.SESSION_FAILED, SESSION_FAILED_DETAIL);
    }
    if (!sessionFinished(run, result)) return false;
    let evidence: EvidenceResult;
    try {
      evidence = parseAgentOutput(result.status === 'idle' ? result.text : '', 'implement');
    } catch (error) {
      if (!(error instanceof AgentOutputError)) throw error;
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, error.message);
    }
    const noteId = await context.api.postNote(run.projectId, run.iid ?? 0, formatEvidenceComment(evidence));
    const changes = await captureChangeSummary(workspace, run, context);
    return transition(run, PHASES.REVIEWING, {
      evidenceNoteId: noteId, evidence, sessionId: null, attempts: 0, reviewFindings: null, ...changes,
    });
  };

  const handleVerifying = async (run: RunEntry, context: DispatchContext): Promise<RunEntry> => {
    if (run.reviewVerdict !== 'approve') {
      return blockWithComment(run, context, BLOCKED_REASONS.REVIEW_REJECTED,
        '推送前缺少通过的审核结论（可能是审核门加入前的旧运行记录）。');
    }
    // Every axis approved a specific commit. If HEAD moved after an axis
    // finished, that verdict no longer covers what would be pushed.
    const axes = run.reviewAxes;
    if (axes && (axes.requirements?.verdict || axes.quality?.verdict)) {
      const head = await headShaOf(run);
      const stale = (['requirements', 'quality'] as const)
        .map((key) => axes[key])
        .filter((entry): entry is ReviewAxisEntry => Boolean(entry?.verdict))
        .filter((entry) => !head || entry.reviewedSha !== head);
      if (stale.length > 0) {
        return blockWithComment(
          run,
          context,
          BLOCKED_REASONS.VERIFICATION_FAILED,
          '审核通过的提交与当前 HEAD 不一致，推送会绕过审核。请重新触发审核。',
        );
      }
    }
    if (!run.branch?.startsWith(context.config.prefix)) {
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, 'Branch does not start with the configured prefix');
    }
    if (!context.endpoint) {
      return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '主远端不是 HTTPS 地址。');
    }
    const actor = await resolveActor(run);
    if (!actor) {
      return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '触发者账号不可用。');
    }
    let changes: boolean;
    try {
      changes = await workspace.hasDiffSince({
        cwd: run.worktreePath ?? '',
        baseRef: `${context.primaryRemote}/${run.targetBranch}`,
      });
    } catch (error) {
      if (errorName(error) === 'WorkspaceError') {
        return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, errorMessage(error));
      }
      throw error;
    }
    if (!changes) {
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, 'The branch has no diff against the target');
    }
    const reviewedHead = await headShaOf(run);
    if (run.reviewedSha && reviewedHead && reviewedHead !== run.reviewedSha) {
      return failRun(
        run, context, BLOCKED_REASONS.VERIFICATION_FAILED,
        '审核通过后工作区 HEAD 发生变化（审核会话或外部进程改动了提交），需要重新审核。',
      );
    }
    if (!run.evidenceNoteId) {
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, 'Evidence note is missing');
    }
    let recordRun: RunEntry = run;
    if (context.config.verifyCommand) {
      const verifyCommand = context.config.verifyCommand;
      let verified: WorkspaceCommandResult;
      try {
        verified = await workspace.runVerifyCommand({
          cwd: run.worktreePath ?? '',
          command: verifyCommand,
          timeoutMs: VERIFY_COMMAND_TIMEOUT_MS,
        });
      } catch (error) {
        if (errorName(error) === 'WorkspaceError') {
          return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, `服务端验证命令执行失败：${errorMessage(error)}`);
        }
        throw error;
      }
      const outputTail = `${verified.stdout}\n${verified.stderr}`.trim().slice(-VERIFY_OUTPUT_TAIL);
      const verifyResult: VerifyResult = {
        command: verifyCommand,
        code: verified.code ?? null,
        outputTail,
        at: isoNow(),
      };
      if (verified.code !== 0) {
        return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED,
          `服务端验证命令 \`${verifyCommand}\` 未通过（退出码 ${verified.code ?? 'null'}）：\n\`\`\`\n${outputTail.slice(-2000) || '(无输出)'}\n\`\`\``,
          { verifyResult });
      }
      recordRun = await ledger.update(keyOf(run), { verifyResult });
    }

    if (run.reviewedSha) {
      const afterVerify = await headShaOf(recordRun);
      if (afterVerify && afterVerify !== run.reviewedSha) {
        return failRun(
          run, context, BLOCKED_REASONS.VERIFICATION_FAILED,
          '服务端验证命令改变了 HEAD，验证过的提交不再是审核过的提交。',
        );
      }
    }

    const changePatch = await captureChangeSummary(workspace, recordRun, context);
    if (changePatch.changeSummary) {
      recordRun = await ledger.update(keyOf(run), changePatch);
    }
    const artifactRoot = await artifactRootFor();
    try {
      await writeRecordFor(recordRun, context, artifactRoot);
      writtenRecords.set(keyOf(recordRun), `${artifactRoot ?? ''}|${recordRun.updatedAt ?? ''}`);
    } catch (error) {
      warn(`[gitlab-issues] delivery record gate failed for #${run.iid}:`, error);
      const recordPath = recordPathFor({
        artifactRoot,
        projectPath: recordRun.projectPath ?? '',
        iid: recordRun.iid,
      });
      const target = recordPath ?? artifactRoot ?? '产物目录未配置';
      await context.api.postNote(run.projectId, run.iid ?? 0, formatRecordWriteComment(target))
        .catch((noteError) => warn(`[gitlab-issues] record failure note failed for #${run.iid}:`, noteError));
      const blocked = await block(run, BLOCKED_REASONS.RECORD_WRITE_FAILED, `交付说明写入失败：${target}`, changePatch);
      await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-blocked'])
        .catch((labelError) => warn(`[gitlab-issues] ai-blocked label failed for #${run.iid}:`, labelError));
      await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-working', 'ai-plan-review', 'ai-review'])
        .catch((labelError) => warn(`[gitlab-issues] working label clear failed for #${run.iid}:`, labelError));
      return blocked;
    }

    const pushTransport = await transportFor(context, actor.account);
    let pushed: { branch: string; sha: string };
    try {
      pushed = await workspace.pushBranch({
        cwd: run.worktreePath ?? '',
        remote: context.primaryRemote,
        branch: run.branch ?? '',
        ...pushTransport,
      });
    } catch (error) {
      if (errorName(error) === 'WorkspaceError') {
        return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED, errorMessage(error));
      }
      throw error;
    }
    if (run.reviewedSha && pushed.sha !== run.reviewedSha) {
      return failRun(
        run, context, BLOCKED_REASONS.VERIFICATION_FAILED,
        `推送的 commit ${pushed.sha} 与审核通过的 commit ${run.reviewedSha} 不一致。`,
      );
    }

    let issue: JsonObject;
    let mr: JsonObject;
    try {
      issue = await context.api.getIssue(run.projectId, run.iid ?? 0);
      const branchMrs = typeof actor.api.listBranchMergeRequests === 'function'
        ? await actor.api.listBranchMergeRequests(run.projectId, run.branch ?? '')
        : (await actor.api.listOpenMergeRequests(run.projectId, run.branch ?? ''))
          .map((entry) => ({ ...entry, state: 'opened' }));
      const existing = branchMrs.find((entry) => entry?.state === 'opened') ?? null;
      const ended = branchMrs.find((entry) => entry?.state === 'closed' || entry?.state === 'merged') ?? null;
      if (!existing && ended) {
        const state = String(ended.state);
        return blockWithComment(
          run, context, BLOCKED_REASONS.MR_CLOSED,
          `分支 \`${run.branch}\` 的合并请求已${state === 'merged' ? '合并' : '关闭'}，不会自动新建。`
          + '如仍需继续，请移除 `ai-blocked` 并重新添加 `ai-ready` 开始新一轮。',
        );
      }
      mr = existing ?? {};
      if (!existing) {
        mr = await actor.api.createMergeRequest(
          run.projectId, run.branch ?? '', run.targetBranch ?? '',
          `${asText(issue.title)} (#${run.iid})`, buildMrDescription(recordRun),
        );
      } else {
        await updateMrDescription(recordRun, mr, async (iid, description) => {
          await actor.api.updateMergeRequest(run.projectId, iid, { description });
        }, warn);
      }
    } catch (error) {
      const status = responseStatus(error);
      if (unauthorized(error) || status === 403) {
        return blockWithComment(
          run, context, BLOCKED_REASONS.MISSING_CREDENTIAL,
          '触发者账号无权创建合并请求，请确认其 Developer 及以上权限和 token scope。',
        );
      }
      return failRun(run, context, BLOCKED_REASONS.VERIFICATION_FAILED,
        `无法创建合并请求：${errorMessage(error)}`);
    }
    await context.api.postNote(run.projectId, run.iid ?? 0, formatMrComment(mr))
      .catch((error) => warn(`[gitlab-issues] MR note failed for #${run.iid}:`, error));
    if ((run.feedbackRounds ?? 0) > 0 && pushed.sha) {
      await context.api.postMergeRequestNote(
        run.projectId,
        asIid(mr.iid),
        formatFeedbackPushComment({ round: run.feedbackRounds ?? 0, sha: pushed.sha }),
      ).catch((error) => warn(`[gitlab-issues] push note failed for #${run.iid}:`, error));
    }
    const next = await transition(run, PHASES.MR_OPEN, { mrIid: asIid(mr.iid) });
    await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-working'])
      .catch((error) => warn(`[gitlab-issues] ai-working clear failed for #${run.iid}:`, error));
    await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-review'])
      .catch((error) => warn(`[gitlab-issues] ai-review label failed for #${run.iid}:`, error));
    return next;
  };

  const finishMerged = async (run: RunEntry, context: DispatchContext) => {
    const issue = await context.api.getIssue(run.projectId, run.iid ?? 0).catch(() => null);
    if (issue && issue.state === 'opened') {
      try {
        await context.api.closeIssue(run.projectId, run.iid ?? 0);
      } catch (error) {
        warn(`[gitlab-issues] issue close after merge failed for #${run.iid}:`, error);
        await context.api.postNote(
          run.projectId, run.iid ?? 0,
          '合并请求已合并，但 bot 无法关闭该 issue，请人工关闭。',
        ).catch((noteError) => warn(`[gitlab-issues] close reminder failed for #${run.iid}:`, noteError));
      }
    }
    await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-working', 'ai-plan-review', 'ai-review'])
      .catch((error) => warn(`[gitlab-issues] working label clear failed for #${run.iid}:`, error));
    await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-done'])
      .catch((error) => warn(`[gitlab-issues] ai-done label failed for #${run.iid}:`, error));
    const retained = await cleanupWorktree(run, context, `MR 已合并，但工作区有未提交改动，已保留：\`${run.worktreePath}\``);
    return ledger.update(keyOf(run), {
      phase: PHASES.DONE,
      worktreePath: retained,
      leaseUntil: null,
      since: isoNow(),
    });
  };

  const handleMrOpen = async (run: RunEntry, context: DispatchContext): Promise<RunEntry | false> => {
    const actor = await resolveActor(run);
    if (!actor) {
      return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '触发者账号不可用。');
    }
    let mr: JsonObject;
    try {
      mr = await actor.api.getMergeRequest(run.projectId, run.mrIid ?? 0);
    } catch (error) {
      if (unauthorized(error)) {
        return blockWithComment(run, context, BLOCKED_REASONS.MISSING_CREDENTIAL, '触发者账号已失效。');
      }
      const status = responseStatus(error);
      if (status === 404) {
        return blockWithComment(run, context, BLOCKED_REASONS.MR_CLOSED, '合并请求不存在或已被删除。');
      }
      throw error;
    }
    if (mr.state === 'merged') return finishMerged(run, context);
    if (mr.state === 'closed') {
      return blockWithComment(
        run,
        context,
        BLOCKED_REASONS.MR_CLOSED,
        '合并请求被关闭但未合并。移除 `ai-blocked` 并重新添加 `ai-ready` 可开始新一轮。',
      );
    }
    const issue = await context.api.getIssue(run.projectId, run.iid ?? 0);
    if (issue.state !== 'opened') {
      await context.api.removeLabels(run.projectId, run.iid ?? 0, ['ai-working', 'ai-plan-review', 'ai-review'])
        .catch((error) => warn(`[gitlab-issues] working label clear failed for #${run.iid}:`, error));
      await context.api.addLabels(run.projectId, run.iid ?? 0, ['ai-done'])
        .catch((error) => warn(`[gitlab-issues] ai-done label failed for #${run.iid}:`, error));
      const retained = await cleanupWorktree(run, context, `issue 已关闭，工作区有未提交改动，已保留：\`${run.worktreePath}\``);
      return ledger.update(keyOf(run), {
        phase: PHASES.DONE,
        worktreePath: retained,
        leaseUntil: null,
        since: isoNow(),
      });
    }
    return feedbackFlow.handleFeedbackScan(run, context);
  };

  const cancelledByHuman = (run: RunEntry, issue: JsonObject) => {
    if (issue.state !== 'opened') return true;
    if (isActivePhase(run.phase) && hasLabel(issue, 'ai-blocked')) return true;
    const watchers: string[] = [
      PHASES.TRIAGING, PHASES.PLANNING, PHASES.PREPARING, PHASES.IMPLEMENTING,
      PHASES.REVIEWING, PHASES.RECHECKING, PHASES.VERIFYING, PHASES.MR_OPEN, PHASES.ADDRESSING,
    ];
    if (!watchers.includes(run.phase)) return false;
    const expected = run.phase === PHASES.MR_OPEN ? 'ai-review' : 'ai-working';
    const recent = now() - (Date.parse(run.since ?? '') || 0) < LABEL_GRACE_MS;
    return !recent && !hasLabel(issue, expected);
  };

  const axisSessionIds = (run: RunEntry): string[] => {
    const ids = [
      run.reviewAxes?.requirements?.sessionId,
      run.reviewAxes?.quality?.sessionId,
    ].filter((id): id is string => isString(id) && Boolean(id));
    return Array.from(new Set(ids));
  };

  const interruptSessions = async (run: RunEntry) => {
    const ids = [...(run.sessionId ? [run.sessionId] : []), ...axisSessionIds(run)];
    for (const sessionID of Array.from(new Set(ids))) {
      await sessionClient(run).session.interrupt({ sessionID }).catch(() => {});
    }
  };

  const handleCancellation = async (run: RunEntry, context: DispatchContext) => {
    const issue = await context.api.getIssue(run.projectId, run.iid ?? 0);
    if (!cancelledByHuman(run, issue)) return false;
    await interruptSessions(run);
    await blockWithComment(
      run,
      context,
      BLOCKED_REASONS.CANCELLED,
      '人工修改了标签或关闭了 issue，本次运行已取消。',
      { sessionId: null, reviewAxes: null },
    );
    return true;
  };

  const TIMED_PHASES: string[] = [
    PHASES.PREPARING, PHASES.TRIAGING, PHASES.PLANNING, PHASES.IMPLEMENTING,
    PHASES.REVIEWING, PHASES.RECHECKING, PHASES.ADDRESSING,
  ];

  const handleTimeout = async (run: RunEntry, context: DispatchContext) => {
    if (!TIMED_PHASES.includes(run.phase)) return false;
    const elapsed = now() - Date.parse(run.since ?? '');
    if (!Number.isFinite(elapsed) || elapsed <= context.config.timeoutMinutes * 60_000) return false;
    const hadSession = Boolean(run.sessionId) || axisSessionIds(run).length > 0;
    await interruptSessions(run);
    await blockWithComment(
      run,
      context,
      BLOCKED_REASONS.TIMEOUT,
      `当前阶段超过 ${context.config.timeoutMinutes} 分钟，已中止${hadSession ? '会话' : '该阶段的等待'}。`,
      { sessionId: null, reviewAxes: null },
    );
    return true;
  };

  const processRun = async (run: RunEntry, context: DispatchContext) => {
    if (run.phase === PHASES.DONE) return;
    if (run.phase === PHASES.BLOCKED) return handleBlocked(run, context);
    if (run.phase === PHASES.MR_OPEN && await handleMrOpen(run, context) !== false) return;
    if (await handleCancellation(run, context)) return;
    if (await handleTimeout(run, context)) return;
    await touch(run);
    if (run.phase === PHASES.CLAIMED) return handleClaimed(run, context);
    if (run.phase === PHASES.PREPARING) return handlePreparing(run, context);
    if (run.phase === PHASES.TRIAGING) return handleTriaging(run, context);
    if (run.phase === PHASES.PLANNING) return handlePlanning(run, context);
    if (run.phase === PHASES.WAITING_APPROVAL) return handleWaitingApproval(run, context);
    if (run.phase === PHASES.IMPLEMENTING) return handleImplementing(run, context);
    if (run.phase === PHASES.REVIEWING) return handleReviewing(run, context);
    if (run.phase === PHASES.RECHECKING) return handleRechecking(run, context);
    if (run.phase === PHASES.VERIFYING) return handleVerifying(run, context);
    if (run.phase === PHASES.ADDRESSING) return handleAddressing(run, context);
  };

  const recoverRuns = async (runs: RunEntry[], contextFor: (run: RunEntry) => DispatchContext | undefined) => {
    const sessionPhases: string[] = [PHASES.PLANNING, PHASES.PREPARING, PHASES.IMPLEMENTING];
    for (const run of runs) {
      if (!isActivePhase(run.phase) || run.phase === PHASES.MR_OPEN) continue;
      if (run.phase === PHASES.REVIEWING && run.reviewAxes) {
        const context = contextFor(run);
        if (!context) continue;
        const nextAxes: ReviewAxes = { ...run.reviewAxes };
        let aliveAny = false;
        let lostAny = false;
        for (const key of ['requirements', 'quality'] as const) {
          const entry = nextAxes[key];
          if (!entry?.sessionId) continue;
          const alive = await sessionClient(run).session.get({ sessionID: entry.sessionId })
            .then(() => true)
            .catch((error) => {
              if (errorFields(error)?.status === 404) return false;
              return null;
            });
          if (alive === null) {
            aliveAny = true;
            continue;
          }
          if (alive) {
            aliveAny = true;
            continue;
          }
          lostAny = true;
          nextAxes[key] = { ...entry, sessionId: null };
        }
        if (lostAny) {
          await ledger.update(keyOf(run), {
            reviewAxes: nextAxes,
            since: aliveAny ? run.since : isoNow(),
            leaseUntil: aliveAny ? run.leaseUntil : null,
          });
        }
        if (aliveAny) await touch(run);
        continue;
      }
      if (!run.sessionId) continue;
      const context = contextFor(run);
      if (!context) continue;
      const alive = await sessionClient(run).session.get({ sessionID: run.sessionId })
        .then(() => true)
        .catch((error) => {
          if (errorFields(error)?.status === 404) return false;
          return null;
        });
      if (alive === null) continue;
      if (alive) {
        await touch(run);
        continue;
      }
      if (run.phase === PHASES.TRIAGING || run.phase === PHASES.REVIEWING
        || run.phase === PHASES.RECHECKING || run.phase === PHASES.ADDRESSING) {
        await ledger.update(keyOf(run), { sessionId: null, since: isoNow(), leaseUntil: null });
        continue;
      }
      if (!sessionPhases.includes(run.phase)) continue;
      let hasCommits = false;
      if (run.worktreePath) {
        hasCommits = await workspace.commitCountSince({
          cwd: run.worktreePath,
          baseRef: `${context.primaryRemote}/${run.targetBranch}`,
        }).catch(() => 0) > 0;
      } else {
        const remote = await context.api.showBranch(run.projectId, run.branch ?? '')
          .then(() => true)
          .catch((error) => {
            const status = responseStatus(error);
            return status === 404 ? false : null;
          });
        if (remote === null) continue;
        hasCommits = remote;
      }
      await ledger.update(keyOf(run), {
        phase: hasCommits ? PHASES.IMPLEMENTING : PHASES.CLAIMED,
        sessionId: null,
        leaseUntil: null,
        since: isoNow(),
      });
    }
  };

  const tick = async () => {
    if (stopped || ticking) return;
    ticking = true;
    tickCount += 1;
    const startedAt = now();
    lastTickError = null;
    try {
      const projects: { project: SettingsProject; config: ProjectConfig }[] = [];
      for (const project of await listProjects()) {
        const config = resolveProjectConfig(project);
        if (config.enabled) projects.push({ project, config });
      }
      if (!projects.length) return;
      if (waitForOpenCodeReady) {
        await withTimeout(waitForOpenCodeReady(), OPENCODE_READY_TIMEOUT_MS, 'OpenCode readiness');
      }

      const projectContexts: DispatchContext[] = [];
      const contexts = new Map<string, DispatchContext>();
      const byEntryId = new Map<string, DispatchContext>();
      for (const { project, config } of projects) {
        const signature = JSON.stringify({ path: project.path, config });
        const cached = contextCache.get(project.id);
        let context = cached && cached.signature === signature && now() - cached.at < contextTtlMs
          ? cached.context
          : null;
        if (!context) {
          try {
            context = await resolveContext(project, config);
            if (context) contextCache.set(project.id, { at: now(), signature, context });
            else contextCache.delete(project.id);
          } catch (error) {
            contextCache.delete(project.id);
            if (!unauthorized(error)) {
              logger.warn?.(`[gitlab-issues] context failed (${project.id}):`, errorFields(error)?.message || error);
            }
          }
        }
        if (context) {
          projectContexts.push(context);
          contexts.set(`${context.instance}|${context.projectId}`, context);
          byEntryId.set(String(context.project.id), context);
        }
      }
      const contextFor = (run: RunEntry) => (run.projectEntryId === undefined
        ? undefined
        : byEntryId.get(String(run.projectEntryId)))
        ?? contexts.get(`${run.origin}|${run.projectId}`);

      const checkoutPaths = new Map<string, string>();
      for (const { project } of projects) checkoutPaths.set(String(project.id), project.path);
      const writeRecords = createRecordSweeper({
        list: () => ledger.list(),
        artifactRoot: artifactRootFor,
        select: (run) => run.projectEntryId !== null && run.projectEntryId !== undefined
          && checkoutPaths.has(String(run.projectEntryId)),
        contextFor,
        writeRecordFor,
        written: writtenRecords,
        stampExtra: attachmentsStamp,
        stopped: () => stopped,
        warn,
      });

      let runs = await ledger.list();
      if (!recovered) {
        recovered = true;
        await recoverRuns(runs, contextFor);
        runs = await ledger.list();
      }

      for (const run of runs) {
        if (stopped) return;
        const context = contextFor(run);
        if (!context) continue;
        await processRun(run, context)
          .catch((error) => {
            if (unauthorized(error)) return markBotUnauthorized(context);
            return warn(`[gitlab-issues] run ${run.iid} failed:`, error);
          });
      }
      await writeRecords();

      if (tickCount % issueScanEveryTicks !== 0) return;
      let dispatched = 0;
      const current = await ledger.list();
      let active = slotRuns(current);
      let globalActive = globalSlotRuns(current);
      for (const context of projectContexts) {
        if (stopped || dispatched >= maxPerTick || globalActive.length >= maxActiveGlobal) break;
        if (active.filter((run) => run.projectId === context.projectId).length >= maxActivePerProject) continue;
        try {
          const claimedCount = await scanProject(context);
          if (claimedCount) {
            dispatched += claimedCount;
            const latest = await ledger.list();
            active = slotRuns(latest);
            globalActive = globalSlotRuns(latest);
          }
        } catch (error) {
          if (unauthorized(error)) {
            await markBotUnauthorized(context);
          } else {
            warn(`[gitlab-issues] project scan failed (${context.project.id}):`, error);
          }
        }
      }
      await writeRecords();
    } catch (error) {
      lastTickError = errorMessage(error);
      warn('[gitlab-issues] tick failed:', error);
    } finally {
      lastTickAt = isoNow();
      lastTickDurationMs = now() - startedAt;
      ticking = false;
    }
  };

  const stop = () => {
    if (startupTimer) { clearTimeout(startupTimer); startupTimer = null; }
    if (timer) { clearInterval(timer); timer = null; }
  };

  const sessionStatusOf = async (run: RunEntry) => {
    if (!run.worktreePath) return null;
    const ids = [...(run.sessionId ? [run.sessionId] : []), ...axisSessionIds(run)];
    if (ids.length === 0) return null;
    const statuses = await Promise.all(ids.map((sessionID) => readSessionResult(sessionClient(run), sessionID)
      .then((result) => (result?.status === 'busy' || result?.status === 'idle' ? result.status : null))
      .catch(() => null)));
    if (statuses.includes('busy')) return 'busy';
    if (statuses.includes('idle')) return 'idle';
    return null;
  };

  return {
    tick,
    ledger,
    artifactsDirectory: artifactRootFor,
    sessionStatus: sessionStatusOf,
    status: () => ({ lastTickAt, lastTickDurationMs, lastTickError, ticking }),
    start() {
      if (stopped || timer || startupTimer) return;
      startupTimer = setTimeout(() => {
        startupTimer = null;
        if (stopped) return;
        timer = setInterval(() => { void tick(); }, tickIntervalMs);
        timer.unref?.();
        void tick();
      }, startupDelayMs);
      startupTimer.unref?.();
    },
    stop,
    async close() {
      stopped = true;
      stop();
      await ledger.close();
    },
  };
}
