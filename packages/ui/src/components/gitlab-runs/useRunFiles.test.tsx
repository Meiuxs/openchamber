import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { makeRun } from './workbench/runFixture';
import { opencodeClient } from '@/lib/opencode/client';

let sessionReads = 0;
let restoreSpy: (() => void) | null = null;

const { useRunFiles } = await import('./useRunFiles');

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

let restore: () => Promise<void>;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let latest: ReturnType<typeof useRunFiles>;

const Probe = ({ run }: { run: ReturnType<typeof makeRun> }) => {
  latest = useRunFiles(run);
  return null;
};

beforeEach(async () => {
  restore = installDom();
  sessionReads = 0;
  const spy = spyOn(opencodeClient, 'getSessionMessages');
  spy.mockImplementation(async () => {
    sessionReads += 1;
    return { items: [], cursor: {} };
  });
  restoreSpy = () => spy.mockRestore();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  latest = { files: [], loading: false };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  restoreSpy?.();
  restoreSpy = null;
  await restore();
});

describe('run files', () => {
  test('reads the ledger summary without touching session messages', async () => {
    const run = makeRun({
      changeSummary: {
        baseRef: 'origin/main',
        files: [{ path: 'src/app.ts', status: 'modified', added: 4, removed: 1 }],
        commits: [],
        capturedAt: '2026-11-15T09:00:00.000Z',
      },
      sessions: [{ sessionId: 's1', stage: 'implementing', at: null }],
      worktreePath: '/wt',
    });

    await act(async () => { root.render(<Probe run={run} />); });

    expect(latest.files).toEqual([{
      path: 'src/app.ts', status: 'modified', added: 4, removed: 1, sessionId: null,
    }]);
    expect(sessionReads).toBe(0);
  });

  test('does not re-read a session history when a poll replaces the run object', async () => {
    const run = makeRun({
      sessions: [{ sessionId: 's1', stage: 'implementing', at: null }],
      worktreePath: '/wt',
    });

    await act(async () => { root.render(<Probe run={run} />); });
    expect(sessionReads).toBe(1);

    await act(async () => { root.render(<Probe run={{ ...run }} />); });

    expect(sessionReads).toBe(1);
  });
});
