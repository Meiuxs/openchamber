import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { toast } from '@/components/ui';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';

import type { DispatchStatus, Run } from '../runModel';
import { makeRun } from './runFixture';

type RunsResult = {
  runs: Run[] | null;
  bot: 'valid' | 'invalid' | 'missing' | null;
  dispatch: DispatchStatus | null;
  automation: { enabled: boolean; reason: 'off' | 'missing-bot' | 'invalid-prefix' | 'invalid-timeout' | null } | null;
  error: boolean;
  loading: boolean;
  notBound: boolean;
  refresh: () => void;
};

let runsState: RunsResult;
let accounts: Array<{ reference: { accountId: string }; username: string }>;

mock.module('@/components/gitlab-runs/useGitlabRuns', () => ({
  useGitlabRuns: () => runsState,
}));
mock.module('@/components/gitlab-runs/useRunAccounts', () => ({
  useRunAccounts: () => () => accounts,
}));
mock.module('@/components/gitlab-runs/useRunFiles', () => ({
  useRunFiles: () => ({ files: [], loading: false }),
}));
mock.module('./RunTimeline', () => ({ RunTimeline: () => null }));

const { AutomationWorkbench } = await import('./AutomationWorkbench');

const emptyRuns = (overrides: Partial<RunsResult> = {}): RunsResult => ({
  runs: [],
  bot: null,
  dispatch: null,
  automation: null,
  error: false,
  loading: false,
  notBound: false,
  refresh: () => undefined,
  ...overrides,
});

let uiSnapshot: ReturnType<typeof useUIStore.getState>;
let projectsSnapshot: ReturnType<typeof useProjectsStore.getState>;

beforeEach(() => {
  uiSnapshot = useUIStore.getState();
  projectsSnapshot = useProjectsStore.getState();
  useProjectsStore.setState({ projects: [{ id: 'p1', path: '/repo' }] });
  runsState = emptyRuns();
  accounts = [{ reference: { accountId: 'a' }, username: 'a' }];
});

afterEach(() => {
  useUIStore.setState(uiSnapshot);
  useProjectsStore.setState(projectsSnapshot);
});

const installDom = (width: number) => {
  const dom = new Window({ url: 'http://localhost' });
  // happy-dom lays nothing out; the workbench picks split or stacked from this.
  dom.HTMLElement.prototype.getBoundingClientRect = (() => ({
    width, height: 800, top: 0, left: 0, right: width, bottom: 800, x: 0, y: 0,
    toJSON: () => ({}),
  })) as unknown as typeof dom.HTMLElement.prototype.getBoundingClientRect;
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

/**
 * The store is read through React's server snapshot during static rendering,
 * which would hide every scope set in the test, so the shell is rendered in a
 * DOM even when nothing is clicked.
 */
const mount = async (width = 1400) => {
  const restoreDom = installDom(width);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<I18nProvider><AutomationWorkbench /></I18nProvider>);
  });
  return {
    container,
    text: () => container.textContent ?? '',
    unmount: async () => {
      await act(async () => { root.unmount(); });
      await restoreDom();
    },
  };
};

describe('the workbench shell', () => {
  test('warns when the project bot credential no longer works', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({ bot: 'invalid' });
    const view = await mount();
    try {
      expect(view.text()).toContain('The bot credential is no longer valid.');
    } finally {
      await view.unmount();
    }
  });

  test('says a project is not connected instead of showing an empty ledger', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({ notBound: true });
    const view = await mount();
    try {
      expect(view.text()).toContain('This project is not connected to GitLab.');
    } finally {
      await view.unmount();
    }
  });

  test('points a global reader at the project connection, not a bot', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: '__all__' });
    runsState = emptyRuns({ bot: 'invalid' });
    const view = await mount();
    try {
      expect(view.text()).toContain('Do not see a project? Check its GitLab connection.');
      expect(view.text()).toContain('Open settings');
      expect(view.text()).not.toContain('The bot credential is no longer valid.');
    } finally {
      await view.unmount();
    }
  });

  test('keeps a failed read above the list, with a way to retry', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({ runs: [makeRun()], error: true });
    const view = await mount();
    try {
      expect(view.text()).toContain('Runs could not be loaded');
      expect(view.text()).toContain('Retry');
    } finally {
      await view.unmount();
    }
  });

  test('shows a failed first read as an error, not as a ledger with no runs', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({ runs: null, error: true });
    const view = await mount();
    try {
      expect(view.text()).toContain('Runs could not be loaded');
      expect(view.text()).not.toContain('No runs yet');
      expect(view.text()).not.toContain('Add the ai-ready');
    } finally {
      await view.unmount();
    }
  });

  test('does not tell a project with automation off to add ai-ready', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({ automation: { enabled: false, reason: 'off' } });
    const view = await mount();
    try {
      expect(view.text()).toContain('Automation is off for this project');
      expect(view.text()).not.toContain('Add the ai-ready');
    } finally {
      await view.unmount();
    }
  });

  test('surfaces a failed dispatcher tick instead of a quiet queue', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({
      dispatch: {
        lastTickAt: '2026-11-12T10:00:00.000Z',
        lastTickDurationMs: 12,
        lastTickError: 'gitlab request failed',
        ticking: false,
      },
    });
    const view = await mount();
    try {
      expect(view.text()).toContain('The dispatcher’s last tick failed.');
      expect(view.text()).toContain('gitlab request failed');
      expect(view.text()).toContain('Queue checked');
    } finally {
      await view.unmount();
    }
  });

  test('says there is nothing waiting when only history remains', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({ runs: [makeRun({ phase: 'done' })] });
    const view = await mount();
    try {
      expect(view.text()).toContain('No runs are waiting right now');
    } finally {
      await view.unmount();
    }
  });

  test('guides a person who has never had a run', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns();
    const view = await mount();
    try {
      expect(view.text()).toContain('No runs yet');
      expect(view.text()).toContain('Add the ai-ready label to a GitLab issue to queue a run.');
      expect(view.text()).toContain('Bind an account');
    } finally {
      await view.unmount();
    }
  });

  test('treats a scope naming a deleted project as unconnected, not as all projects', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'gone' });
    runsState = emptyRuns({ runs: [makeRun()] });
    const view = await mount();
    try {
      expect(view.text()).toContain('This project no longer exists.');
    } finally {
      await view.unmount();
    }
  });

  test('keeps the list mounted under a run on a narrow screen, so going back lands where it was', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    runsState = emptyRuns({ runs: [makeRun({ key: 'run-1', phase: 'implementing', title: 'run one' })] });
    const view = await mount(800);
    try {
      const row = [...view.container.querySelectorAll('[role="button"]')]
        .find((element) => element.textContent?.includes('run one'));
      expect(row).toBeTruthy();
      await act(async () => { (row as HTMLElement).click(); });

      expect(view.container.querySelector('button[aria-label="Back to runs"]')).toBeTruthy();
      // The list is hidden, not unmounted: its scroll position survives the trip.
      expect(view.container.contains(row as HTMLElement)).toBe(true);

      const backButton = view.container.querySelector<HTMLButtonElement>('button[aria-label="Back to runs"]');
      await act(async () => { backButton?.click(); });
      expect(view.container.querySelector('button[aria-label="Back to runs"]')).toBeNull();
      expect(view.container.contains(row as HTMLElement)).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  test('keeps one list for both surfaces: running runs and history, no sessions tab', async () => {
    useUIStore.setState({ gitlabRunsPageProjectId: 'p1' });
    const view = await mount();
    try {
      const labels = [...view.container.querySelectorAll('button')].map((button) => button.textContent);
      expect(labels).toContain('Open');
      expect(labels).toContain('History');
      // Sessions are read under the run that opened them, not in a list of
      // their own; the archive tab and the sidebar entry beside it are gone.
      expect(labels).not.toContain('Sessions');
      expect(labels).not.toContain('Automation sessions');
    } finally {
      await view.unmount();
    }
  });

  test('restores the tab and the run the person was reading', async () => {
    const run = makeRun({ key: 'run-1', phase: 'done', title: 'run one' });
    runsState = emptyRuns({ runs: [run] });
    useUIStore.getState().openAutomationWorkbench({ scope: 'p1', selectedKey: 'run-1' });
    useUIStore.getState().setAutomationWorkbenchMemory({ tab: 'history' });
    const view = await mount();
    try {
      expect(view.text()).toContain('run one');
      const historyTab = [...view.container.querySelectorAll('button')]
        .find((button) => button.textContent === 'History');
      expect(historyTab?.getAttribute('aria-pressed')).toBe('true');
    } finally {
      await view.unmount();
    }
  });

  test('forgets a selected run once the ledger no longer has it', async () => {
    runsState = emptyRuns({ runs: [makeRun({ key: 'run-2', phase: 'implementing', title: 'another run' })] });
    useUIStore.getState().openAutomationWorkbench({ scope: 'p1', selectedKey: 'run-1' });
    const info = spyOn(toast, 'info').mockImplementation(() => 'info');
    const view = await mount();
    try {
      expect(useUIStore.getState().automationWorkbenchMemory.selectedKey).toBeNull();
      expect(info).toHaveBeenCalled();
      expect(info.mock.calls[0]?.[0]).toBe('This run has left the list');
    } finally {
      await view.unmount();
      info.mockRestore();
    }
  });
});
