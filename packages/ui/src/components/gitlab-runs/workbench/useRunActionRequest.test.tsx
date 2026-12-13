import { beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { toast } from '@/components/ui';

import type { Run } from '../runModel';
import { makeRun } from './runFixture';

type Call = { directory: string; key: string; action: string; accountId: string };
let calls: Call[] = [];
let failure: unknown = null;

mock.module('../runAction', () => ({
  requestRunAction: async (input: Call) => {
    calls.push(input);
    if (failure) throw failure;
  },
}));

// The real dialog portals and needs a browser; the request itself is what this
// test exercises, so the dialog is reduced to its three controls.
mock.module('./ActionDialog', () => ({
  ActionDialog: ({ pending, accountId, submitting, onAccountChange, onConfirm }: {
    pending: unknown;
    accountId: string | null;
    submitting: boolean;
    onAccountChange: (accountId: string) => void;
    onConfirm: () => void;
  }) => (pending ? (
    <div>
      <span data-account={accountId ?? ''} />
      <button type="button" data-choose="b" onClick={() => onAccountChange('b')}>b</button>
      <button type="button" data-confirm="1" disabled={submitting} onClick={onConfirm}>ok</button>
    </div>
  ) : null),
}));

const { useRunActionRequest } = await import('./useRunActionRequest');

type RequestApi = ReturnType<typeof useRunActionRequest>;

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

const accountA = { reference: { accountId: 'a' }, username: 'a' };
const accountB = { reference: { accountId: 'b' }, username: 'b' };

const mount = async (options: {
  projects?: Array<{ id: string; path: string }>;
  fallbackProject?: { id: string; path: string } | null;
  accounts?: readonly (typeof accountA)[];
  onRefresh?: () => void;
}) => {
  let api: RequestApi | null = null;
  const Harness = () => {
    api = useRunActionRequest({
      projects: options.projects ?? [],
      fallbackProject: options.fallbackProject ?? null,
      accountsFor: () => options.accounts ?? [accountA],
      onRefresh: options.onRefresh ?? (() => undefined),
    });
    return <>{api.dialog}</>;
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(<I18nProvider><Harness /></I18nProvider>); });
  const current = () => {
    if (!api) throw new Error('the hook did not render');
    return api;
  };
  return { container, root, current };
};

const click = async (container: HTMLElement, selector: string) => {
  const button = container.querySelector(selector);
  if (!button) throw new Error(`missing ${selector}`);
  await act(async () => { (button as HTMLButtonElement).click(); });
};

let errorMessages: string[] = [];

beforeEach(() => {
  calls = [];
  failure = null;
  errorMessages = [];
});

const captureErrors = () => spyOn(toast, 'error').mockImplementation((message) => {
  errorMessages.push(String(message));
  return 'error';
});

describe('asking the server to act on a run', () => {
  test('does not submit when the run names a project the list does not have', async () => {
    const restoreDom = installDom();
    const errorSpy = captureErrors();
    let refreshed = 0;
    const { container, root, current } = await mount({ onRefresh: () => { refreshed += 1; } });
    try {
      const run: Run = makeRun({ projectEntryId: null });
      await act(async () => { current().request(run, 'reset'); });
      await click(container, '[data-confirm]');

      expect(calls).toEqual([]);
      expect(errorMessages).toHaveLength(1);
      expect(refreshed).toBe(1);
    } finally {
      await act(async () => { root.unmount(); });
      errorSpy.mockRestore();
      await restoreDom();
    }
  });

  test('sends the action with the project folder and the chosen account', async () => {
    const restoreDom = installDom();
    let refreshed = 0;
    const { container, root, current } = await mount({
      projects: [{ id: 'project-1', path: '/repo' }],
      onRefresh: () => { refreshed += 1; },
    });
    try {
      await act(async () => { current().request(makeRun(), 'reset'); });
      await click(container, '[data-confirm]');

      expect(calls).toEqual([{ directory: '/repo', key: 'run-1', action: 'reset', accountId: 'a' }]);
      expect(refreshed).toBe(1);
      // The dialog closes once the server accepted the action.
      expect(container.querySelector('[data-confirm]')).toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      await restoreDom();
    }
  });

  test('keeps the dialog open when another account may have access', async () => {
    const restoreDom = installDom();
    const errorSpy = captureErrors();
    failure = new Error('insufficient-access');
    let refreshed = 0;
    const { container, root, current } = await mount({
      projects: [{ id: 'project-1', path: '/repo' }],
      onRefresh: () => { refreshed += 1; },
    });
    try {
      await act(async () => { current().request(makeRun(), 'reset'); });
      await click(container, '[data-confirm]');

      expect(refreshed).toBe(0);
      expect(errorMessages[0]).toContain('Developer access');
      expect(container.querySelector('[data-confirm]')).not.toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      errorSpy.mockRestore();
      await restoreDom();
    }
  });

  test('remembers the account chosen for the next run of the same instance', async () => {
    const restoreDom = installDom();
    const { container, root, current } = await mount({
      projects: [{ id: 'project-1', path: '/repo' }],
      accounts: [accountA, accountB],
    });
    try {
      await act(async () => {
        current().request(makeRun({ origin: 'gitlab-remember.example.com' }), 'reset');
      });
      await click(container, '[data-choose]');
      await click(container, '[data-confirm]');
      expect(calls[0]?.accountId).toBe('b');

      await act(async () => {
        current().request(makeRun({ key: 'run-2', origin: 'gitlab-remember.example.com' }), 'reset');
      });
      expect(container.querySelector('[data-account]')?.getAttribute('data-account')).toBe('b');
    } finally {
      await act(async () => { root.unmount(); });
      await restoreDom();
    }
  });
});
