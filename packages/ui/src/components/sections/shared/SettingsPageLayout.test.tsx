import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';

const browser = new Window({ url: 'http://localhost' });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  Event: browser.Event,
  CustomEvent: browser.CustomEvent,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  Node: browser.Node,
  ResizeObserver: browser.ResizeObserver,
  MutationObserver: browser.MutationObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true });
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => Response.json({
  home: '/home',
  chatsRoot: '/home/chats',
  directory: '/home',
  project: { directory: '/home' },
  data: [],
  files: [],
  hits: [],
  archives: [],
  actions: [],
  trusted: false,
  fingerprint: 'test',
  items: [],
})) as typeof fetch;

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { SettingsPageLayout } = await import('./SettingsPageLayout');

describe('settings page scroll reset', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      host.remove();
      globalThis.fetch = originalFetch;
      for (const [name, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  test('scrolls to the top only when the reset key changes', async () => {
    const render = async (scrollResetKey: string) => {
      await act(async () => root.render(
        <I18nProvider>
          <SettingsPageLayout scrollResetKey={scrollResetKey}>content</SettingsPageLayout>
        </I18nProvider>,
      ));
    };

    await render('project');
    const scroller = host.querySelector<HTMLElement>('.overlay-scrollbar-container');
    if (!scroller) throw new Error('scroll container missing');

    scroller.scrollTop = 120;
    await render('project');
    expect(scroller.scrollTop).toBe(120);

    await render('shared');
    expect(scroller.scrollTop).toBe(0);
  });
});
