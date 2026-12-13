/**
 * What a run means to the person on duty, independent of how it is drawn.
 *
 * The ledger speaks in twelve phases; the workbench speaks in four states, one
 * conclusion and one next step. Keeping that translation in one pure module is
 * what lets the list, the detail pane and the board agree — and what makes the
 * mapping testable without rendering anything.
 */
import type { I18nKey } from '@/lib/i18n';

import { guideKey, sessionTrailOf, type Run, type RunAction } from '../runModel';

export type RunState = 'waiting' | 'blocked' | 'active' | 'done';
export type WorkbenchTab = 'workbench' | 'history';
export type WorkbenchLayout = 'split' | 'stacked';
/** A button either writes to GitLab or opens a page there. */
export type RunIntent = RunAction | 'open-issue' | 'view-comments';
export type RunConclusion = 'not-an-issue' | 'issue-closed' | 'mr-opened' | 'no-mr';
export type RunActionPlan = { primary: RunIntent | null; secondary: RunIntent | null; more: readonly RunIntent[] };
export type NextStep = { key: I18nKey };

const RUN_ACTIONS: readonly RunIntent[] = ['cancel', 'reset', 'approve', 'reject', 'take'];

/** Whether an intent writes to GitLab, and therefore needs a bound account. */
export const isRunAction = (intent: RunIntent): intent is RunAction => (RUN_ACTIONS as readonly string[]).includes(intent);

export const intentLabelKey = (intent: RunIntent): I18nKey => {
  switch (intent) {
    case 'approve': return 'gitlabRuns.action.approve' as I18nKey;
    case 'reject': return 'gitlabRuns.action.reject' as I18nKey;
    case 'take': return 'gitlabRuns.action.takeOver' as I18nKey;
    case 'reset': return 'gitlabRuns.action.reset' as I18nKey;
    case 'cancel': return 'gitlabRuns.action.cancelRun' as I18nKey;
    case 'open-issue': return 'gitlabRuns.action.issue' as I18nKey;
    case 'view-comments': return 'gitlabRuns.workbench.action.viewComments' as I18nKey;
  }
};

export const actionConsequenceKey = (action: RunAction): I18nKey => {
  switch (action) {
    case 'approve': return 'gitlabRuns.confirm.consequence.approve';
    case 'reject': return 'gitlabRuns.confirm.consequence.reject';
    case 'take': return 'gitlabRuns.confirm.consequence.take';
    case 'reset': return 'gitlabRuns.confirm.consequence.reset';
    case 'cancel': return 'gitlabRuns.confirm.consequence.cancel';
  }
};

/** The list keeps its three-line rows readable at this width. */
export const LIST_MIN_WIDTH = 440;
/** Below this the 40% list would be narrower than `LIST_MIN_WIDTH`. */
export const SPLIT_MIN_WIDTH = 1100;

/**
 * The one blocked reason the dispatcher retries by itself every tick. It is
 * shown in the blocked group so the person knows it exists, but it is neither
 * counted nor actionable.
 */
export const isAutoRetrying = (run: Run): boolean => (
  run.phase === 'blocked' && run.blockedReason === 'record-write-failed'
);

/**
 * The four states, with one derivation: a `not-an-issue` run whose issue a
 * person closed is finished, because the dispatcher never moves it to done.
 * The ledger is not changed; reopening the issue makes it blocked again on the
 * next poll.
 */
export const stateOf = (run: Run): RunState => {
  if (run.phase === 'done') return 'done';
  if (run.phase === 'waiting-approval') return 'waiting';
  if (run.phase === 'blocked') {
    const closed = run.issueState?.state === 'closed';
    return run.blockedReason === 'not-an-issue' && closed ? 'done' : 'blocked';
  }
  return 'active';
};

export const isRunInTab = (run: Run, tab: WorkbenchTab): boolean => (
  tab === 'history' ? stateOf(run) === 'done' : stateOf(run) !== 'done'
);

/** Comments are on the merge request when the run opened one, else on the issue. */
export const commentUrlOf = (run: Run): string | null => run.mrUrl ?? run.issueUrl ?? null;

/**
 * The blocked reason decides where the fix happens, and therefore what the
 * primary button is: something this app can do, or a trip to GitLab.
 */
const BLOCKED_ACTIONS = {
  'missing-credential': { primary: 'take', secondary: 'reset' },
  rejected: { primary: 'open-issue', secondary: 'reset' },
  'review-rejected': { primary: 'reset', secondary: 'view-comments' },
  'branch-missing': { primary: 'reset', secondary: 'open-issue' },
  'invalid-template': { primary: 'open-issue', secondary: 'reset' },
  timeout: { primary: 'reset', secondary: null },
  cancelled: { primary: 'reset', secondary: 'open-issue' },
  'verification-failed': { primary: 'reset', secondary: 'view-comments' },
  'repeated-error': { primary: 'reset', secondary: 'view-comments' },
  'mr-closed': { primary: 'reset', secondary: 'open-issue' },
  'label-events-unavailable': { primary: 'view-comments', secondary: 'reset' },
  'session-failed': { primary: 'reset', secondary: null },
  'notes-limit': { primary: 'reset', secondary: 'open-issue' },
  'worktree-missing': { primary: 'reset', secondary: null },
  'feedback-limit': { primary: 'reset', secondary: 'view-comments' },
  'insufficient-info': { primary: 'open-issue', secondary: 'reset' },
  'not-an-issue': { primary: 'open-issue', secondary: null },
  'record-write-failed': { primary: null, secondary: null },
} satisfies Record<string, { primary: RunIntent | null; secondary: RunIntent | null }>;

/** A link the run does not have is not offered; the rest may move up. */
const availableIntent = (run: Run, intent: RunIntent | null): RunIntent | null => {
  if (intent === 'open-issue') return run.issueUrl ? intent : null;
  if (intent === 'view-comments') return commentUrlOf(run) ? intent : null;
  return intent;
};

export const actionsOf = (run: Run): RunActionPlan => {
  const state = stateOf(run);
  if (state === 'waiting') return { primary: 'approve', secondary: 'reject', more: [] };
  if (state === 'done') return { primary: null, secondary: null, more: [] };
  // Cancelling is the only thing a person can do to a running run, so it is a
  // visible secondary action rather than a menu item nobody looks for.
  if (state === 'active') return { primary: null, secondary: 'cancel', more: [] };
  if (isAutoRetrying(run)) return { primary: null, secondary: null, more: [] };

  // A reason this build does not know is still shown; only the cause sentence
  // stays generic, so the operator is never sent after a made-up problem.
  const plan = (run.blockedReason && Object.hasOwn(BLOCKED_ACTIONS, run.blockedReason)
    ? BLOCKED_ACTIONS[run.blockedReason as keyof typeof BLOCKED_ACTIONS]
    : { primary: 'view-comments' as RunIntent, secondary: null });
  const candidates = [plan.primary, plan.secondary]
    .map((intent) => availableIntent(run, intent))
    .filter((intent): intent is RunIntent => intent !== null);
  return { primary: candidates[0] ?? null, secondary: candidates[1] ?? null, more: [] };
};

/**
 * The ledger has no merged flag, so a conclusion never claims one. `not-an-issue`
 * wins over the merge request, because a run that judged the report invalid may
 * still have opened one earlier.
 */
export const conclusionOf = (run: Run): RunConclusion => {
  if (run.outcome === 'not-an-issue' || run.triageVerdict === 'not-an-issue' || run.blockedReason === 'not-an-issue') {
    return 'not-an-issue';
  }
  if (run.mrUrl && run.issueState?.state === 'closed') return 'issue-closed';
  if (run.mrUrl) return 'mr-opened';
  return 'no-mr';
};

const timeOf = (iso: string | null): number | null => {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};

/** Oldest first; a missing time is not evidence of age, so it goes last. */
const compareAscending = (a: number | null, b: number | null): number => {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
};

const compareDescending = (a: number | null, b: number | null): number => {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
};

export const completionAt = (run: Run): string | null => run.since ?? run.updatedAt;

export const compareRunsInGroup = (state: RunState, a: Run, b: Run): number => {
  const byKey = a.key.localeCompare(b.key);
  if (state === 'waiting' || state === 'active') {
    return compareAscending(timeOf(a.since), timeOf(b.since)) || byKey;
  }
  if (state === 'blocked') {
    return compareDescending(timeOf(a.updatedAt), timeOf(b.updatedAt)) || byKey;
  }
  return compareDescending(timeOf(completionAt(a)), timeOf(completionAt(b))) || byKey;
};

export const sortRunsOfGroup = (state: RunState, runs: readonly Run[]): Run[] => (
  runs.filter((run) => stateOf(run) === state).sort((a, b) => compareRunsInGroup(state, a, b))
);

export const layoutOf = (width: number): WorkbenchLayout => (width >= SPLIT_MIN_WIDTH ? 'split' : 'stacked');

const durationUnit = (value: number, unit: 'minute' | 'hour' | 'day'): string => (
  new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value)
);

/** How long an ISO time has been in its current step; empty when unknown. */
export const formatDuration = (iso: string | null, now: number): string => {
  const at = timeOf(iso);
  if (at === null) return '';
  const minutes = Math.max(1, Math.round((now - at) / 60_000));
  if (minutes < 60) return durationUnit(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return durationUnit(hours, 'hour');
  return durationUnit(Math.round(hours / 24), 'day');
};

export const ageKeyOf = (state: RunState): I18nKey => {
  switch (state) {
    case 'waiting': return 'gitlabRuns.workbench.age.waiting' as I18nKey;
    case 'blocked': return 'gitlabRuns.workbench.age.blocked' as I18nKey;
    case 'active': return 'gitlabRuns.workbench.age.active' as I18nKey;
    case 'done': return 'gitlabRuns.workbench.age.done' as I18nKey;
  }
};

/**
 * One sentence for the row and the board. Waiting and active are the app's own
 * words; a stop reuses the ledger's guidance so the same fact is not written
 * twice.
 */
export const nextStepOf = (run: Run): NextStep | null => {
  const state = stateOf(run);
  if (state === 'done') return null;
  if (state === 'waiting') return { key: 'gitlabRuns.workbench.todo.waiting' as I18nKey };
  if (state === 'active') return { key: 'gitlabRuns.workbench.todo.active' as I18nKey };
  if (isAutoRetrying(run)) return { key: 'gitlabRuns.workbench.autoRetrying' as I18nKey };
  return { key: guideKey(run.blockedReason) };
};

type BlockedDetail = { hintKey: I18nKey | null; raw: string | null };

export const blockedDetailOf = (run: Run): BlockedDetail | null => {
  const raw = run.lastError?.trim() || null;
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.includes('already checked out')) {
    return { hintKey: 'gitlabRuns.workbench.error.branchInUse', raw };
  }
  if (lower.includes('no diff against')) {
    return { hintKey: 'gitlabRuns.workbench.error.noDiff', raw };
  }
  return { hintKey: null, raw };
};

/** The one error the server names that a person can fix by choosing again. */
export const actionErrorKeyOf = (failure: unknown): I18nKey | null => {
  if (failure instanceof DOMException && (failure.name === 'TimeoutError' || failure.name === 'AbortError')) {
    return 'gitlabRuns.workbench.error.timeout';
  }
  if (failure instanceof TypeError) {
    const message = failure.message.toLowerCase();
    if (message.includes('fetch') || message.includes('network') || message.includes('load failed')) {
      return 'gitlabRuns.workbench.error.timeout';
    }
    return null;
  }
  const code = failure instanceof Error ? failure.message : '';
  if (code === 'insufficient-access') return 'gitlabRuns.workbench.error.insufficientAccess';
  if (code === 'account-unbound') return 'gitlabRuns.workbench.error.accountUnbound';
  if (code === 'phase-mismatch') return 'gitlabRuns.workbench.error.phaseMismatch';
  return null;
};

/** The labels a moving action writes, shown in the confirmation before it runs. */
export const labelChangeOf = (action: RunAction): { add: string[]; remove: string[] } | null => {
  if (action === 'reset') return { add: ['ai-ready'], remove: ['ai-blocked'] };
  if (action === 'cancel') return { add: ['ai-blocked'], remove: ['ai-working'] };
  return null;
};

/**
 * The title of a session on `run` that answers `needle`, or null. A session has
 * no surface of its own, so this is what makes a search by session title land
 * on the run that opened it, and what the row shows to say why it matched.
 */
export const matchedSessionTitle = (
  run: Run,
  needle: string,
  titles: ReadonlyMap<string, string | null> | undefined,
): string | null => {
  const value = needle.trim().toLowerCase();
  if (!value || !titles) return null;
  for (const { sessionId } of sessionTrailOf(run)) {
    const title = titles.get(sessionId);
    if (title && title.toLowerCase().includes(value)) return title;
  }
  return null;
};

export const filterRuns = (
  runs: readonly Run[],
  options: {
    query: string;
    projectFilter: string;
    projectLabelOf: (run: Run) => string;
    /**
     * Titles read for the runs' sessions. A session is reachable only through
     * its run, so a search that names one has to match the run it belongs to.
     */
    sessionTitles?: ReadonlyMap<string, string | null>;
  },
): Run[] => {
  const needle = options.query.trim().toLowerCase();
  return runs.filter((run) => {
    if (options.projectFilter !== '__all__' && run.projectEntryId !== options.projectFilter) return false;
    if (!needle) return true;
    const own = [
      run.title ?? '',
      `#${run.iid}`,
      run.mrIid !== null ? `!${run.mrIid}` : '',
      run.branch ?? '',
      options.projectLabelOf(run),
    ].join(' ').toLowerCase();
    return own.includes(needle) || matchedSessionTitle(run, needle, options.sessionTitles) !== null;
  });
};

export type HistoryFilter = 'all' | 'not-an-issue' | 'has-mr' | 'no-mr';

/**
 * The tab a search's results actually live in, when none are on the one shown.
 * A search that matches only finished runs under the open tab is not "nothing
 * found": the answer is one tab away, and the list has to say so.
 */
export const crossTabOf = (
  tab: WorkbenchTab,
  query: string,
  visible: readonly Run[],
  openRuns: readonly Run[],
): WorkbenchTab | null => {
  if (!query.trim()) return null;
  if (tab === 'workbench') return openRuns.length === 0 && visible.length > 0 ? 'history' : null;
  if (tab === 'history') return visible.length === 0 && openRuns.length > 0 ? 'workbench' : null;
  return null;
};

const matchesHistoryFilter = (run: Run, filter: HistoryFilter): boolean => {
  if (filter === 'all') return true;
  // A run judged not-an-issue keeps that conclusion even if it opened a merge
  // request earlier, so the merge filters must not count it twice.
  if (filter === 'not-an-issue') return conclusionOf(run) === 'not-an-issue';
  if (conclusionOf(run) === 'not-an-issue') return false;
  return filter === 'has-mr' ? Boolean(run.mrUrl) : !run.mrUrl;
};

/** Finished runs, newest first, narrowed by the conclusion filter. */
export const filterHistory = (runs: readonly Run[], filter: HistoryFilter): Run[] => (
  sortRunsOfGroup('done', runs).filter((run) => matchesHistoryFilter(run, filter))
);
