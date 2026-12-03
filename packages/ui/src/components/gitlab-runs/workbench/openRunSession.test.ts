/**
 * Where "open session" lands depends on the surface: beside the run on a
 * desktop, in the main view where there is no side panel. These tests pin that
 * split and the fallbacks, so the run page is never lost by accident.
 *
 * The trimmed bun:test types shipped here have neither `mockClear` nor
 * `toHaveBeenCalledWith`, so the mocked modules write into plain recorders the
 * tests read.
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { makeRun } from './runFixture';

let sidePanelCalls: unknown[][] = [];
let admitCalls: unknown[][] = [];
let setSessionCalls: unknown[][] = [];
let closeCalls: unknown[][] = [];
/** What admission answers, or the error it raises. */
let admitAnswer: string | null = null;
let admitError: Error | null = null;
let vscode = false;

mock.module('@/components/session/sessionSidePanel', () => ({
  openSessionInSidePanel: (...args: unknown[]) => { sidePanelCalls.push(args); },
}));
mock.module('@/sync/session-admission', () => ({
  admitSession: async (...args: unknown[]) => {
    admitCalls.push(args);
    if (admitError) throw admitError;
    return admitAnswer;
  },
}));
mock.module('@/sync/session-ui-store', () => ({
  useSessionUIStore: { getState: () => ({ setCurrentSession: async (...args: unknown[]) => { setSessionCalls.push(args); } }) },
}));
mock.module('@/stores/useUIStore', () => ({
  useUIStore: { getState: () => ({ closeAutomationWorkbench: (...args: unknown[]) => { closeCalls.push(args); } }) },
}));
mock.module('@/lib/desktop', () => ({ isVSCodeRuntime: () => vscode }));

const { openRunSession } = await import('./openRunSession');

/** Lets the admission promise's continuations run. */
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  sidePanelCalls = [];
  admitCalls = [];
  setSessionCalls = [];
  closeCalls = [];
  admitAnswer = null;
  admitError = null;
  vscode = false;
});

describe('openRunSession', () => {
  test('opens the session read-only beside the run on a desktop', async () => {
    const run = makeRun({ worktreePath: '/repo/.worktrees/5', title: 'Fix the login' });
    admitAnswer = '/repo/.worktrees/5';

    openRunSession(run, 'session-1', 'Implementing login', { isMobile: false });
    await settle();

    expect(admitCalls).toEqual([['session-1', '/repo/.worktrees/5', true]]);
    expect(sidePanelCalls).toEqual([
      ['session-1', '/repo/.worktrees/5', 'Implementing login', { readOnly: true }],
    ]);
    // Reading a session must not cost the run page.
    expect(closeCalls).toEqual([]);
    expect(setSessionCalls).toEqual([]);
  });

  test('falls back to the run title, then the issue number, for the tab label', async () => {
    admitAnswer = '/repo/.worktrees/5';

    openRunSession(makeRun({ worktreePath: '/repo/.worktrees/5', title: 'Fix the login' }), 's1', null, { isMobile: false });
    await settle();
    expect(sidePanelCalls).toEqual([['s1', '/repo/.worktrees/5', 'Fix the login', { readOnly: true }]]);

    sidePanelCalls = [];
    openRunSession(makeRun({ worktreePath: '/repo/.worktrees/5', title: null, iid: 7 }), 's2', null, { isMobile: false });
    await settle();
    expect(sidePanelCalls).toEqual([['s2', '/repo/.worktrees/5', '#7', { readOnly: true }]]);
  });

  test('uses the project directory when the run has no worktree', async () => {
    admitAnswer = '/repo';
    openRunSession(makeRun({ worktreePath: null, projectDirectory: '/repo' }), 's1', 'Round 2', { isMobile: false });
    await settle();

    expect(admitCalls).toEqual([['s1', '/repo', true]]);
    expect(sidePanelCalls).toEqual([['s1', '/repo', 'Round 2', { readOnly: true }]]);
  });

  test('takes the main view on a phone', async () => {
    const run = makeRun({ worktreePath: '/repo/.worktrees/5' });
    openRunSession(run, 'session-1', 'Implementing', { isMobile: true });
    await settle();

    expect(admitCalls).toEqual([]);
    expect(sidePanelCalls).toEqual([]);
    expect(closeCalls).toEqual([[{ clearMemory: false }]]);
    expect(setSessionCalls).toEqual([['session-1', '/repo/.worktrees/5']]);
  });

  test('takes the main view in VS Code, which has no side panel', async () => {
    vscode = true;
    openRunSession(makeRun({ worktreePath: '/repo/.worktrees/5' }), 'session-1', null, { isMobile: false });
    await settle();

    expect(admitCalls).toEqual([]);
    expect(closeCalls).toEqual([[{ clearMemory: false }]]);
    expect(setSessionCalls).toEqual([['session-1', '/repo/.worktrees/5']]);
  });

  test('navigates without admitting when the run names no directory', async () => {
    const run = makeRun({ worktreePath: null, projectDirectory: null });
    openRunSession(run, 'session-1', null, { isMobile: false });
    await settle();

    expect(admitCalls).toEqual([]);
    expect(sidePanelCalls).toEqual([]);
    expect(closeCalls).toEqual([[{ clearMemory: false }]]);
    expect(setSessionCalls).toEqual([['session-1', undefined]]);
  });

  test('navigates when admission answers nothing', async () => {
    admitAnswer = null;
    openRunSession(makeRun({ worktreePath: '/repo/.worktrees/5' }), 'session-1', null, { isMobile: false });
    await settle();

    expect(sidePanelCalls).toEqual([]);
    expect(closeCalls).toEqual([[{ clearMemory: false }]]);
    expect(setSessionCalls).toEqual([['session-1', '/repo/.worktrees/5']]);
  });

  test('navigates when admission fails', async () => {
    admitError = new Error('admission failed');
    openRunSession(makeRun({ worktreePath: '/repo/.worktrees/5' }), 'session-1', null, { isMobile: false });
    await settle();

    expect(sidePanelCalls).toEqual([]);
    expect(closeCalls).toEqual([[{ clearMemory: false }]]);
    expect(setSessionCalls).toEqual([['session-1', '/repo/.worktrees/5']]);
  });
});
