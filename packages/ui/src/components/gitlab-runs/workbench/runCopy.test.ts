import { describe, expect, test } from 'bun:test';

import {
  actionErrorKeyOf,
  actionsOf,
  ageKeyOf,
  commentUrlOf,
  compareRunsInGroup,
  completionAt,
  conclusionOf,
  crossTabOf,
  filterRuns,
  formatDuration,
  isAutoRetrying,
  isRunInTab,
  labelChangeOf,
  layoutOf,
  nextStepOf,
  sortRunsOfGroup,
  stateOf,
  type RunIntent,
} from './runCopy';
import { makeRun } from './runFixture';

const closed = { state: 'closed' as const, labels: [] };
const opened = { state: 'opened' as const, labels: [] };

describe('the four states', () => {
  test('reads each phase as the state the operator acts on', () => {
    expect(stateOf(makeRun({ phase: 'waiting-approval' }))).toBe('waiting');
    expect(stateOf(makeRun({ phase: 'blocked', blockedReason: 'timeout' }))).toBe('blocked');
    expect(stateOf(makeRun({ phase: 'done' }))).toBe('done');
    for (const phase of ['claimed', 'triaging', 'planning', 'preparing', 'implementing', 'reviewing', 'rechecking', 'verifying', 'mr-open', 'addressing']) {
      expect(stateOf(makeRun({ phase }))).toBe('active');
    }
  });

  // The dispatcher never moves a hand-closed "not an issue" run to done, so the
  // UI derives the end from the issue state instead of the ledger phase.
  test('treats a closed not-an-issue run as finished', () => {
    const run = makeRun({ phase: 'blocked', blockedReason: 'not-an-issue', issueState: closed });

    expect(stateOf(run)).toBe('done');
    expect(isRunInTab(run, 'history')).toBe(true);
    expect(isRunInTab(run, 'workbench')).toBe(false);
  });

  test('keeps the same run blocked while its issue is still open or unreadable', () => {
    for (const issueState of [opened, null]) {
      expect(stateOf(makeRun({ phase: 'blocked', blockedReason: 'not-an-issue', issueState }))).toBe('blocked');
    }
  });

  test('puts unfinished runs in the workbench tab and finished ones in history', () => {
    expect(isRunInTab(makeRun({ phase: 'implementing' }), 'workbench')).toBe(true);
    expect(isRunInTab(makeRun({ phase: 'implementing' }), 'history')).toBe(false);
    expect(isRunInTab(makeRun({ phase: 'done' }), 'history')).toBe(true);
    expect(isRunInTab(makeRun({ phase: 'done' }), 'workbench')).toBe(false);
  });
});

describe('automatic retry', () => {
  test('only the delivery note retry is automatic', () => {
    expect(isAutoRetrying(makeRun({ phase: 'blocked', blockedReason: 'record-write-failed' }))).toBe(true);
    expect(isAutoRetrying(makeRun({ phase: 'blocked', blockedReason: 'timeout' }))).toBe(false);
    expect(isAutoRetrying(makeRun({ phase: 'implementing' }))).toBe(false);
  });
});

describe('actions', () => {
  const plan = (overrides: Parameters<typeof makeRun>[0]) => actionsOf(makeRun(overrides));

  test('waiting asks for a decision and nothing else', () => {
    expect(plan({ phase: 'waiting-approval' })).toEqual({ primary: 'approve', secondary: 'reject', more: [] });
  });

  test('an active run offers stopping it beside the run', () => {
    expect(plan({ phase: 'implementing' })).toEqual({ primary: null, secondary: 'cancel', more: [] });
  });

  test('a finished run offers no write action', () => {
    expect(plan({ phase: 'done' })).toEqual({ primary: null, secondary: null, more: [] });
  });

  test('maps every blocked reason to the place it is fixed', () => {
    const cases: Record<string, [RunIntent | null, RunIntent | null]> = {
      'missing-credential': ['take', 'reset'],
      rejected: ['open-issue', 'reset'],
      'review-rejected': ['reset', 'view-comments'],
      'branch-missing': ['reset', 'open-issue'],
      'invalid-template': ['open-issue', 'reset'],
      timeout: ['reset', null],
      cancelled: ['reset', 'open-issue'],
      'verification-failed': ['reset', 'view-comments'],
      'repeated-error': ['reset', 'view-comments'],
      'mr-closed': ['reset', 'open-issue'],
      'label-events-unavailable': ['view-comments', 'reset'],
      'session-failed': ['reset', null],
      'notes-limit': ['reset', 'open-issue'],
      'worktree-missing': ['reset', null],
      'feedback-limit': ['reset', 'view-comments'],
      'insufficient-info': ['open-issue', 'reset'],
      'not-an-issue': ['open-issue', null],
      'record-write-failed': [null, null],
    };
    for (const [reason, [primary, secondary]] of Object.entries(cases)) {
      expect(plan({
        phase: 'blocked', blockedReason: reason, issueUrl: 'https://gitlab/issues/5', mrUrl: 'https://gitlab/mr/5',
      })).toEqual({ primary, secondary, more: [] });
    }
  });

  // A reason this UI does not know is not the same as "the same error twice".
  test('an unknown reason offers the comments instead of inventing a cause', () => {
    expect(plan({ phase: 'blocked', blockedReason: 'brand-new-reason', issueUrl: 'https://gitlab/issues/5' }))
      .toEqual({ primary: 'view-comments', secondary: null, more: [] });
  });

  test('retrying automatically offers no action at all', () => {
    expect(plan({ phase: 'blocked', blockedReason: 'record-write-failed', issueUrl: 'https://gitlab/issues/5' }))
      .toEqual({ primary: null, secondary: null, more: [] });
  });

  test('drops a link the run does not have', () => {
    expect(plan({ phase: 'blocked', blockedReason: 'rejected' })).toEqual({ primary: 'reset', secondary: null, more: [] });
    expect(plan({ phase: 'blocked', blockedReason: 'rejected', issueUrl: 'https://gitlab/issues/5' }))
      .toEqual({ primary: 'open-issue', secondary: 'reset', more: [] });
    expect(plan({ phase: 'blocked', blockedReason: 'review-rejected' }))
      .toEqual({ primary: 'reset', secondary: null, more: [] });
  });
});

describe('conclusions', () => {
  test('only states what the ledger can prove', () => {
    expect(conclusionOf(makeRun({ phase: 'done', outcome: 'not-an-issue' }))).toBe('not-an-issue');
    expect(conclusionOf(makeRun({ phase: 'done', triageVerdict: 'not-an-issue' }))).toBe('not-an-issue');
    expect(conclusionOf(makeRun({ phase: 'done', blockedReason: 'not-an-issue' }))).toBe('not-an-issue');
    expect(conclusionOf(makeRun({ phase: 'done', mrUrl: 'https://gitlab/mr/5', issueState: closed }))).toBe('issue-closed');
    expect(conclusionOf(makeRun({ phase: 'done', mrUrl: 'https://gitlab/mr/5', issueState: null }))).toBe('mr-opened');
    expect(conclusionOf(makeRun({ phase: 'done' }))).toBe('no-mr');
  });
});

describe('ordering', () => {
  const at = (minutes: number) => new Date(Date.parse('2026-11-15T09:00:00.000Z') + minutes * 60_000).toISOString();

  test('waits longest first and never lets a missing time lead', () => {
    const early = makeRun({ key: 'early', phase: 'waiting-approval', since: at(0) });
    const late = makeRun({ key: 'late', phase: 'waiting-approval', since: at(30) });
    const unknown = makeRun({ key: 'unknown', phase: 'waiting-approval', since: null, updatedAt: null });

    expect(sortRunsOfGroup('waiting', [late, unknown, early]).map((run) => run.key))
      .toEqual(['early', 'late', 'unknown']);
  });

  test('blocked orders by the latest activity first', () => {
    const older = makeRun({ key: 'older', phase: 'blocked', updatedAt: at(5) });
    const newer = makeRun({ key: 'newer', phase: 'blocked', updatedAt: at(25) });
    const unknown = makeRun({ key: 'unknown', phase: 'blocked', updatedAt: null });

    expect(sortRunsOfGroup('blocked', [unknown, older, newer]).map((run) => run.key))
      .toEqual(['newer', 'older', 'unknown']);
  });

  test('history orders by completion time, falling back to the last update', () => {
    const first = makeRun({ key: 'first', phase: 'done', since: at(0) });
    const second = makeRun({ key: 'second', phase: 'done', since: null, updatedAt: at(20) });
    const unknown = makeRun({ key: 'unknown', phase: 'done', since: null, updatedAt: null });

    expect(sortRunsOfGroup('done', [unknown, first, second]).map((run) => run.key))
      .toEqual(['second', 'first', 'unknown']);
  });

  test('breaks ties by key so a poll never reshuffles the list', () => {
    const a = makeRun({ key: 'a', phase: 'implementing', since: at(1) });
    const b = makeRun({ key: 'b', phase: 'implementing', since: at(1) });

    expect(compareRunsInGroup('active', a, b)).toBeLessThan(0);
    expect(compareRunsInGroup('active', b, a)).toBeGreaterThan(0);
  });

  test('reads completion from since, then updatedAt', () => {
    expect(completionAt(makeRun({ since: at(1), updatedAt: at(2) }))).toBe(at(1));
    expect(completionAt(makeRun({ since: null, updatedAt: at(2) }))).toBe(at(2));
    expect(completionAt(makeRun({ since: null, updatedAt: null }))).toBeNull();
  });
});

describe('layout', () => {
  test('falls back to two levels below the split threshold', () => {
    expect(layoutOf(1099)).toBe('stacked');
    expect(layoutOf(1100)).toBe('split');
  });
});

describe('durations', () => {
  const now = Date.parse('2026-11-15T09:52:00.000Z');

  test('names minutes and refuses to guess a missing time', () => {
    expect(formatDuration('2026-11-15T09:40:00.000Z', now)).toContain('12');
    expect(formatDuration(null, now)).toBe('');
    expect(formatDuration('not-a-time', now)).toBe('');
  });

  test('never shows a negative duration for a clock that is ahead', () => {
    expect(formatDuration('2026-11-15T10:00:00.000Z', now)).toContain('1');
  });

  test('picks an age label per state', () => {
    expect(ageKeyOf('waiting')).toBe('gitlabRuns.workbench.age.waiting');
    expect(ageKeyOf('blocked')).toBe('gitlabRuns.workbench.age.blocked');
    expect(ageKeyOf('active')).toBe('gitlabRuns.workbench.age.active');
    expect(ageKeyOf('done')).toBe('gitlabRuns.workbench.age.done');
  });
});

describe('the next step', () => {
  test('says what to do in each state', () => {
    expect(nextStepOf(makeRun({ phase: 'waiting-approval' }))?.key).toBe('gitlabRuns.workbench.todo.waiting');
    expect(nextStepOf(makeRun({ phase: 'implementing' }))?.key).toBe('gitlabRuns.workbench.todo.active');
    expect(nextStepOf(makeRun({ phase: 'done' }))).toBeNull();
  });

  test('reuses the blocked guidance and names an unknown reason honestly', () => {
    expect(nextStepOf(makeRun({ phase: 'blocked', blockedReason: 'timeout' }))?.key).toBe('gitlabRuns.guide.timeout');
    expect(nextStepOf(makeRun({ phase: 'blocked', blockedReason: 'record-write-failed' }))?.key)
      .toBe('gitlabRuns.workbench.autoRetrying');
    expect(nextStepOf(makeRun({ phase: 'blocked', blockedReason: 'never-seen' }))?.key).toBe('gitlabRuns.guide.unknown');
  });
});

describe('action errors', () => {
  test('maps the server codes the operator can act on', () => {
    expect(actionErrorKeyOf(new Error('insufficient-access'))).toBe('gitlabRuns.workbench.error.insufficientAccess');
    expect(actionErrorKeyOf(new Error('account-unbound'))).toBe('gitlabRuns.workbench.error.accountUnbound');
    expect(actionErrorKeyOf(new Error('phase-mismatch'))).toBe('gitlabRuns.workbench.error.phaseMismatch');
  });

  test('maps timeouts and network failures to one readable message', () => {
    expect(actionErrorKeyOf(new DOMException('slow', 'TimeoutError'))).toBe('gitlabRuns.workbench.error.timeout');
    expect(actionErrorKeyOf(new TypeError('fetch failed'))).toBe('gitlabRuns.workbench.error.timeout');
    expect(actionErrorKeyOf(new TypeError('Cannot read properties of undefined'))).toBeNull();
  });

  test('leaves anything else to the server message', () => {
    expect(actionErrorKeyOf(new Error('gitlab-runs 500'))).toBeNull();
    expect(actionErrorKeyOf('nope')).toBeNull();
  });
});

describe('label changes', () => {
  test('describes the labels each moving action writes', () => {
    expect(labelChangeOf('reset')).toEqual({ add: ['ai-ready'], remove: ['ai-blocked'] });
    expect(labelChangeOf('cancel')).toEqual({ add: ['ai-blocked'], remove: ['ai-working'] });
    expect(labelChangeOf('approve')).toBeNull();
    expect(labelChangeOf('reject')).toBeNull();
    expect(labelChangeOf('take')).toBeNull();
  });
});

describe('links and filtering', () => {
  test('comments live on the merge request when there is one', () => {
    expect(commentUrlOf(makeRun({ mrUrl: 'https://mr', issueUrl: 'https://issue' }))).toBe('https://mr');
    expect(commentUrlOf(makeRun({ issueUrl: 'https://issue' }))).toBe('https://issue');
    expect(commentUrlOf(makeRun({}))).toBeNull();
  });

  test('searches title, number and project name, and filters by project', () => {
    const label = (run: { projectEntryId?: string | null }) => (run.projectEntryId === 'p1' ? 'openchamber' : 'other');
    const runs = [
      makeRun({ key: 'a', title: 'Fix login', iid: 5, projectEntryId: 'p1' }),
      makeRun({ key: 'b', title: 'Add docs', iid: 12, projectEntryId: 'p2' }),
    ];

    expect(filterRuns(runs, { query: '#12', projectFilter: '__all__', projectLabelOf: label }).map((run) => run.key)).toEqual(['b']);
    expect(filterRuns(runs, { query: 'openchamber', projectFilter: '__all__', projectLabelOf: label }).map((run) => run.key)).toEqual(['a']);
    expect(filterRuns(runs, { query: '', projectFilter: 'p2', projectLabelOf: label }).map((run) => run.key)).toEqual(['b']);
    expect(filterRuns(runs, { query: '', projectFilter: '__all__', projectLabelOf: label })).toHaveLength(2);
  });

  test('searches the merge request and the branch, not only the title', () => {
    const subject = makeRun({ key: 'a', title: 'Fix login', iid: 5, mrIid: 31, branch: 'ai/issue-5' });
    const other = makeRun({ key: 'b', title: 'Add docs', iid: 12 });

    expect(filterRuns([subject, other], {
      query: '!31', projectFilter: '__all__', projectLabelOf: () => 'openchamber',
    }).map((run) => run.key)).toEqual(['a']);
    expect(filterRuns([subject, other], {
      query: 'ai/issue-5', projectFilter: '__all__', projectLabelOf: () => 'openchamber',
    }).map((run) => run.key)).toEqual(['a']);
  });

  test('a search that matches only the other tab names that tab', () => {
    const open = makeRun({ key: 'a', phase: 'implementing' });
    const done = makeRun({ key: 'b', phase: 'done' });

    // Open tab, only finished runs matched: the results are in History.
    expect(crossTabOf('workbench', 'fix', [done], [])).toBe('history');
    // History tab, only open runs matched: the results are in the open tab.
    expect(crossTabOf('history', 'fix', [], [open])).toBe('workbench');
    // Matches on the shown tab stay there.
    expect(crossTabOf('workbench', 'fix', [open, done], [open])).toBeNull();
    // A filter with no search is not a search, and no results is no hint.
    expect(crossTabOf('workbench', '  ', [done], [])).toBeNull();
    expect(crossTabOf('workbench', 'fix', [], [])).toBeNull();
  });

  test('a search naming a session finds the run that opened it', () => {
    const subject = makeRun({
      key: 'a',
      title: 'Fix login',
      sessions: [{ sessionId: 's1', stage: 'implementing', at: null }],
    });
    const other = makeRun({ key: 'b', title: 'Add docs' });
    const sessionTitles = new Map([['s1', 'The silent login loop']]);

    expect(filterRuns([subject, other], {
      query: 'silent login',
      projectFilter: '__all__',
      projectLabelOf: () => 'openchamber',
      sessionTitles,
    }).map((run) => run.key)).toEqual(['a']);

    // Without the titles nothing is guessed: only the run's own fields match.
    expect(filterRuns([subject, other], {
      query: 'silent login',
      projectFilter: '__all__',
      projectLabelOf: () => 'openchamber',
    })).toEqual([]);
  });
});
