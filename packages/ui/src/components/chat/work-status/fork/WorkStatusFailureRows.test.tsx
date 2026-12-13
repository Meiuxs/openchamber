import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { TooltipProvider } from '@/components/ui/tooltip';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { registerRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { I18nProvider } from '@/lib/i18n';
import { ForkBranchRow, ForkRecentCommits } from './ProjectSummaryFork';

const { createWebAPIs } = await import('../../../../../../web/src/api/index');

let logCalls = 0;

const baseApis = createWebAPIs();
const failingApis = {
  ...baseApis,
  git: {
    ...baseApis.git,
    getGitLog: async () => {
      logCalls += 1;
      throw new Error('offline');
    },
  },
};

type Dom = {
  win: Window;
  container: HTMLElement;
  root: Root;
  restore: () => void;
};

let dom: Dom | null = null;
let originalFetch: typeof fetch | null = null;

const mountDom = async (): Promise<Dom> => {
  const win = new Window({ url: 'http://work-status-failure.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const globals = [
    ['window', win],
    ['document', win.document],
    ['navigator', win.navigator],
    ['HTMLElement', win.HTMLElement],
    ['Element', win.Element],
    ['Event', win.Event],
    ['Node', win.Node],
    ['IS_REACT_ACT_ENVIRONMENT', true],
  ] as const;
  for (const [key, value] of globals) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  return {
    win,
    container,
    root,
    restore: () => {
      void win.happyDOM.close();
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
};

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
};

const mount = async (children: React.ReactNode): Promise<HTMLElement> => {
  dom = await mountDom();
  await act(async () => dom?.root.render(
    <I18nProvider>
      <RuntimeAPIContext.Provider value={failingApis}>
        <TooltipProvider>{children}</TooltipProvider>
      </RuntimeAPIContext.Provider>
    </I18nProvider>,
  ));
  await flush();
  return dom.container;
};

const click = async (button: HTMLButtonElement | null): Promise<void> => {
  if (!button) throw new Error('Expected button did not render');
  await act(async () => button.click());
  await flush();
};

beforeEach(() => {
  logCalls = 0;
  registerRuntimeAPIs(failingApis);
});

afterEach(async () => {
  registerRuntimeAPIs(null);
  if (originalFetch) {
    globalThis.fetch = originalFetch;
    originalFetch = null;
  }
  if (!dom) return;
  await act(async () => dom?.root.unmount());
  dom.restore();
  dom = null;
});

describe('failed reads stay visible', () => {
  test('names a failed commit read and retries it', async () => {
    const container = await mount(
      <ForkRecentCommits directory="/repo/fail-a" gitDirectory="/repo/fail-a" branch="feature/x" />,
    );
    expect(container.textContent).toContain('Recent commits');
    expect(container.textContent).toContain('Failed to load commits');
    const callsBeforeRetry = logCalls;
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Retry"]'));
    expect(logCalls).toBeGreaterThan(callsBeforeRetry);
    expect(container.textContent).toContain('Failed to load commits');
  });

  test('names a failed comparison read and presents a retry', async () => {
    originalFetch = globalThis.fetch;
    const failingFetch = async (): Promise<Response> => {
      throw new Error('offline');
    };
    globalThis.fetch = failingFetch;
    const container = await mount(
      <ForkBranchRow directory="/repo/fail-b" gitDirectory="/repo/fail-b" branch="feature/x" />,
    );
    expect(container.textContent).toContain("Couldn't load the branch comparison");
    expect(container.querySelector('button[aria-label="Retry"]')).not.toBeNull();
  });
});
