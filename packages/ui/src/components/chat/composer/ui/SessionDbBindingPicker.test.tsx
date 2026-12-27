import React, { act } from 'react';
import { Window } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createRoot } from 'react-dom/client';

import { ThemeSystemProvider } from '@/contexts/ThemeSystemContext';
import { I18nProvider } from '@/lib/i18n';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { SessionDbBindingPicker } from './SessionDbBindingPicker';

const originalFetch = globalThis.fetch;

const binding = {
  id: 'bnd_orders',
  alias: 'orders',
  engine: 'mysql',
  host: '127.0.0.1',
  port: '3306',
  database: 'orders',
  username: 'u',
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  sharedSlug: null,
  disabled: false,
  status: 'ready',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as const;

const renderPicker = async () => {
  const win = new Window({ url: 'http://localhost' });
  const values = {
    window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
    Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, SVGElement: win.SVGElement,
    Event: win.Event, MouseEvent: win.MouseEvent, MutationObserver: win.MutationObserver,
    ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const savedGlobals = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <ThemeSystemProvider>
        <I18nProvider>
          <SessionDbBindingPicker
            directory="/project"
            sessionId="session-1"
            footerIconButtonClass="h-6 w-6"
            iconSizeClass="h-4 w-4"
          />
        </I18nProvider>
      </ThemeSystemProvider>,
    ));
    await act(async () => { await Promise.resolve(); });
    const button = container.querySelector<HTMLButtonElement>('button');
    if (!button) throw new Error('The picker trigger did not mount');
    return { button, markup: container.innerHTML };
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of savedGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await win.happyDOM.close();
  }
};

beforeEach(() => {
  useDbBindingStore.setState({
    stateByDirectory: {
      '/project': {
        bindings: [binding],
        primaryId: null,
        sharedBySlug: {},
        sharedProblems: [],
      },
    },
    primaryByDirectory: {},
    selectionBySession: {},
    announcedBySession: {},
  });
  globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, bindingId: null }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('SessionDbBindingPicker', () => {
  test('shows the database icon and binding alias in a width-fitting trigger', async () => {
    const { button, markup } = await renderPicker();

    expect(button.className).toContain('w-auto');
    expect(button.textContent).toContain('orders');
    expect(markup).toContain('#oc-database-2');
  });
});
