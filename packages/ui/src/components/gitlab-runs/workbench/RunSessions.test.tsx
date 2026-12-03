import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from '../runModel';
import { makeRun } from './runFixture';

let titles: ReadonlyMap<string, string | null> = new Map();
let removed: string[] = [];

mock.module('./useSessionTitles', () => ({
  useSessionTitles: () => titles,
  rememberSessionTitle: () => undefined,
}));

mock.module('./useRemoveAutomationSession', () => ({
  useRemoveAutomationSession: () => ({
    removingSessionIds: new Set<string>(),
    remove: async (_run: Run, sessionId: string) => { removed.push(sessionId); },
    dialog: null,
  }),
}));

// The dialog has its own test; here it only needs to publish what it was
// asked to rename and let the test close it.
mock.module('./SessionRenameDialog', () => ({
  SessionRenameDialog: ({ target, onClose }: {
    target: { sessionId: string; currentTitle: string | null; titleKnown: boolean; directory: string | null } | null;
    onClose: () => void;
  }) => (target ? (
    <div
      data-rename-target={target.sessionId}
      data-rename-title={target.currentTitle ?? ''}
      data-rename-known={String(target.titleKnown)}
      data-rename-directory={target.directory ?? ''}
    >
      <button type="button" data-close onClick={onClose}>close</button>
    </div>
  ) : null),
}));

const { RunSessions } = await import('./RunSessions');

const run = makeRun({
  phase: 'mr-open',
  iid: 7,
  worktreePath: '/worktrees/issue-7',
  sessions: [
    { sessionId: 'review-1', stage: 'reviewing', at: '2026-11-15T09:10:00.000Z' },
    { sessionId: 'review-2', stage: 'reviewing', at: '2026-11-15T09:30:00.000Z' },
    { sessionId: 'impl', stage: 'implementing', at: '2026-11-15T09:00:00.000Z' },
  ],
});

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
  removed = [];
  restoreDom = installDom();
});

afterEach(async () => {
  await restoreDom();
  mock.restore();
});

const mount = async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <I18nProvider>
        <RunSessions
          run={run}
          runs={[run]}
          projects={[{ id: 'project-1', path: '/repo' }]}
          removedSessionIds={new Set()}
          onSessionRemoved={() => undefined}
          onOpenSession={() => undefined}
        />
      </I18nProvider>,
    );
  });
  return { container, root };
};

describe('the run session list', () => {
  test('groups the sessions by the stop they served, in rail order', async () => {
    const { container } = await mount();
    const groups = [...container.querySelectorAll('[data-session-group]')];

    expect(groups.map((group) => group.getAttribute('data-session-group'))).toEqual(['implementing', 'reviewing']);
    expect(groups[0].textContent).toContain('Implementing');
    expect(groups[1].textContent).toContain('Reviewing');
    expect(groups[1].textContent).toContain('Round 1');
    expect(groups[1].textContent).toContain('Round 2');
  });

  test('shows the title once it is known and falls back to the stop name', async () => {
    const { container } = await mount();
    expect(container.querySelector('[data-session-id="impl"]')?.textContent).toContain('Implementing');

    titles = new Map([['impl', 'Fix the login loop']]);
    const { container: next } = await mount();
    expect(next.querySelector('[data-session-id="impl"]')?.textContent).toContain('Fix the login loop');
  });

  test('renames one session, handing the dialog its title and worktree', async () => {
    titles = new Map([['review-2', 'Second look']]);
    const { container } = await mount();
    const button = container.querySelector('[data-session-id="review-2"] button[aria-label^="Rename"]');
    expect(button).toBeTruthy();

    await act(async () => { (button as HTMLButtonElement | null)?.click(); });

    const dialog = container.querySelector('[data-rename-target]');
    expect(dialog?.getAttribute('data-rename-target')).toBe('review-2');
    expect(dialog?.getAttribute('data-rename-title')).toBe('Second look');
    expect(dialog?.getAttribute('data-rename-known')).toBe('true');
    expect(dialog?.getAttribute('data-rename-directory')).toBe('/worktrees/issue-7');
  });
});
