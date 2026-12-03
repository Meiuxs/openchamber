import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from '../runModel';
import { formatDuration } from './runCopy';
import { makeRun } from './runFixture';

let titles: ReadonlyMap<string, string | null> = new Map();

mock.module('./useSessionTitles', () => ({
  useSessionTitles: () => titles,
  rememberSessionTitle: () => undefined,
}));

mock.module('./useRemoveAutomationSession', () => ({
  useRemoveAutomationSession: () => ({
    removingSessionIds: new Set<string>(),
    remove: async () => undefined,
    dialog: null,
  }),
}));

mock.module('./SessionRenameDialog', () => ({
  SessionRenameDialog: () => null,
}));

const { SessionsTab } = await import('./SessionsTab');

const NOW = Date.parse('2026-11-15T10:00:00.000Z');
const at = (minute: number) => new Date(Date.parse('2026-11-15T09:00:00.000Z') + minute * 60_000).toISOString();

const alpha = makeRun({
  key: 'alpha|5',
  projectEntryId: 'p1',
  iid: 5,
  title: 'Login loop',
  updatedAt: at(30),
  worktreePath: '/worktrees/5',
  sessions: [
    { sessionId: 'impl', stage: 'implementing', at: at(5) },
    { sessionId: 'review', stage: 'reviewing', at: at(8) },
  ],
});
const beta = makeRun({
  key: 'beta|9',
  projectEntryId: 'p2',
  iid: 9,
  title: 'Slow export',
  updatedAt: at(20),
  worktreePath: '/worktrees/9',
  sessions: [{ sessionId: 'beta-impl', stage: 'implementing', at: at(3) }],
});
const projects = [{ id: 'p1', path: '/repo/alpha', label: 'Alpha' }, { id: 'p2', path: '/repo/beta', label: 'Beta' }];

const installDom = () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    Event: dom.Event,
    MouseEvent: dom.MouseEvent,
    MutationObserver: dom.MutationObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  return async () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    await dom.happyDOM.close();
  };
};

let restoreDom: () => Promise<void> = async () => undefined;

beforeEach(() => {
  titles = new Map();
  restoreDom = installDom();
});

afterEach(async () => {
  await restoreDom();
  mock.restore();
});

const mount = async (runs: readonly Run[], actions: {
  removed?: ReadonlySet<string>;
  query?: string;
  onOpenSession?: (run: Run, sessionId: string) => void;
  onOpenRun?: (key: string) => void;
} = {}) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <I18nProvider>
        <SessionsTab
          runs={runs}
          projects={projects}
          query={actions.query ?? ''}
          now={NOW}
          removedSessionIds={actions.removed ?? new Set()}
          onSessionRemoved={() => undefined}
          onOpenSession={actions.onOpenSession ?? (() => undefined)}
          onOpenRun={actions.onOpenRun ?? (() => undefined)}
        />
      </I18nProvider>,
    );
  });
  return { container, root };
};

describe('the sessions archive', () => {
  test('reads as project, then a flat row per session', async () => {
    const { container } = await mount([alpha, beta]);
    const sections = [...container.querySelectorAll('[data-archive-project]')];

    expect(sections.map((section) => section.getAttribute('data-archive-project'))).toEqual(['p1', 'p2']);
    expect(sections[0].textContent).toContain('Alpha');
    const rows = [...sections[0].querySelectorAll('[data-archive-session]')];
    expect(rows.map((row) => row.getAttribute('data-archive-session'))).toEqual(['impl', 'review']);
    expect(rows[0].textContent).toContain('#5');
    expect(rows[0].textContent).toContain('Login loop');
    expect(rows[0].textContent).toContain('Implementing');
    expect(rows[0].textContent).toContain(formatDuration(at(5), NOW));
  });

  test('shows a session title once it is known, and the stop before that', async () => {
    const { container } = await mount([alpha]);
    const impl = () => container.querySelector('[data-archive-session="impl"]')?.textContent;

    expect(impl()).toContain('Implementing');

    titles = new Map([['impl', 'Fix the login loop']]);
    const { container: next } = await mount([alpha]);
    expect(next.querySelector('[data-archive-session="impl"]')?.textContent).toContain('Fix the login loop');
  });

  test('opens a session with the run it belongs to from the whole row', async () => {
    const opened: Array<[string, string]> = [];
    const { container } = await mount([alpha], {
      onOpenSession: (run, sessionId) => opened.push([run.key, sessionId]),
    });
    const open = container.querySelector('[data-archive-session="review"] [data-open-session]');
    await act(async () => { (open as HTMLButtonElement | null)?.click(); });

    expect(opened).toEqual([['alpha|5', 'review']]);
  });

  test('goes back to the run that owns a session from its menu', async () => {
    const opened: string[] = [];
    const { container } = await mount([alpha], { onOpenRun: (key) => opened.push(key) });
    const view = [...container.querySelectorAll('[data-archive-session="review"] button')]
      .find((button) => button.textContent === 'View run');
    await act(async () => { (view as HTMLButtonElement | undefined)?.click(); });

    expect(opened).toEqual(['alpha|5']);
  });

  test('keeps rename and delete behind the row menu', async () => {
    const { container } = await mount([alpha]);
    const menu = container.querySelector('[data-archive-session="impl"] details');

    expect(menu?.querySelector('summary')?.getAttribute('aria-label')).toBe('More');
    expect(menu?.textContent).toContain('Rename');
    expect(menu?.textContent).toContain('Delete');
  });

  test('keeps a deleted session as a quiet row with only its run', async () => {
    const { container } = await mount([alpha], { removed: new Set(['impl']) });
    const row = container.querySelector('[data-archive-session="impl"]');

    expect(row?.textContent).toContain('Deleted');
    expect(row?.querySelector('[data-open-session]')).toBeNull();
    expect(row?.querySelector('details')?.textContent).toContain('View run');
    expect(row?.querySelector('details')?.textContent).not.toContain('Delete');
  });

  test('searches the session title, the run and the issue number', async () => {
    titles = new Map([['impl', 'Fix the login loop']]);
    const { container } = await mount([alpha, beta], { query: 'fix the' });

    expect(container.querySelectorAll('[data-archive-session]')).toHaveLength(1);
    expect(container.querySelector('[data-archive-session="impl"]')).toBeTruthy();

    const { container: byIssue } = await mount([alpha, beta], { query: '#9' });
    expect(byIssue.querySelector('[data-archive-session="beta-impl"]')).toBeTruthy();
    expect(byIssue.querySelector('[data-archive-session="impl"]')).toBeNull();

    const { container: none } = await mount([alpha, beta], { query: 'nothing here' });
    expect(none.textContent).toContain('No runs match');
  });

  test('says so when no automation has opened a session yet', async () => {
    const idle = makeRun({ projectEntryId: 'p1', phase: 'claimed', sessions: [], sessionId: null });
    const { container } = await mount([idle]);

    expect(container.textContent).toContain('No automation sessions yet');
  });
});
