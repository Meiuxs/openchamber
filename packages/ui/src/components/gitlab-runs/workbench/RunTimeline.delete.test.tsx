import React, { act } from 'react';
import { expect, mock, spyOn, test } from 'bun:test';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { toast } from '@/components/ui';
import { useSessionUIStore } from '@/sync/session-ui-store';

import type { Run } from '../runModel';
import { makeRun } from './runFixture';

const target: Run = makeRun({
  phase: 'done',
  branch: 'ai/issue-5',
  worktreePath: '/worktrees/issue-5',
  sessions: [{ sessionId: 'ses-stage', stage: 'implementing', at: '2026-11-15T09:41:00.000Z' }],
});

mock.module('@/lib/worktrees/worktreeManager', () => ({ removeProjectWorktree: async () => undefined }));
mock.module('@/components/ui/confirm-dialog', () => ({
  useConfirmDialog: () => ({ confirm: async () => true, dialog: null }),
}));
// The title read is exercised by its own test; here it would only add a request
// this case does not assert on.
mock.module('./useSessionTitles', () => ({
  useSessionTitles: () => new Map<string, string | null>(),
  rememberSessionTitle: () => undefined,
}));

const { RunTimeline } = await import('./RunTimeline');

const installDom = () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    Event: dom.Event,
    MouseEvent: dom.MouseEvent,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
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

test('deleting a session removes it from this machine and keeps the run row', async () => {
  const restoreDom = installDom();
  const deleted: string[][] = [];
  const directories: Array<[string, string | null]> = [];
  const deleteSessions = spyOn(useSessionUIStore.getState(), 'deleteSessions')
    .mockImplementation(async (ids) => {
      deleted.push(ids);
      return { deletedIds: ids, failedIds: [] };
    });
  const setSessionDirectory = spyOn(useSessionUIStore.getState(), 'setSessionDirectory')
    .mockImplementation((id, directory) => { directories.push([id, directory]); });
  const successToast = spyOn(toast, 'success').mockImplementation(() => 'success');
  const errorToast = spyOn(toast, 'error').mockImplementation(() => 'error');

  const removed: string[] = [];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (removedSessionIds: ReadonlySet<string>) => (
    <I18nProvider>
      <RunTimeline
        run={target}
        runs={[target]}
        projects={[{ id: 'project-1', path: '/repo' }]}
        removedSessionIds={removedSessionIds}
        onSessionRemoved={(id) => removed.push(id)}
        onOpenSession={() => undefined}
      />
    </I18nProvider>
  );
  try {
    await act(async () => { root.render(render(new Set())); });

    const remove = [...container.querySelectorAll('button')]
      .find((button) => (button.getAttribute('aria-label') ?? '').startsWith('Delete'));
    expect(remove).toBeTruthy();

    await act(async () => { remove?.click(); });

    // The folder comes from the ledger, not from whichever folder is open.
    expect(directories).toEqual([['ses-stage', '/worktrees/issue-5']]);
    expect(deleted).toEqual([['ses-stage']]);
    expect(successToast).toHaveBeenCalled();
    expect(errorToast).not.toHaveBeenCalled();
    expect(removed).toEqual(['ses-stage']);

    // The ledger keeps the run, so the row stays and says the session is gone.
    await act(async () => { root.render(render(new Set(['ses-stage']))); });
    expect(container.textContent).toContain('Deleted');
    const stillThere = [...container.querySelectorAll('button')]
      .find((button) => (button.getAttribute('aria-label') ?? '').startsWith('Delete'));
    expect(stillThere).toBeUndefined();
  } finally {
    await act(async () => { root.unmount(); });
    deleteSessions.mockRestore();
    setSessionDirectory.mockRestore();
    successToast.mockRestore();
    errorToast.mockRestore();
    await restoreDom();
  }
});
