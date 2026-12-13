import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';

import { RunList } from './RunList';
import { makeRun } from './runFixture';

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
    KeyboardEvent: dom.KeyboardEvent,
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

beforeEach(async () => {
  restore = installDom();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const runs = [
    makeRun({ key: 'a', iid: 1, title: 'first', phase: 'implementing' }),
    makeRun({ key: 'b', iid: 2, title: 'second', phase: 'implementing' }),
  ];
  await act(async () => {
    root.render(
      <I18nProvider>
        <RunList
          runs={runs}
          now={Date.now()}
          showProject={false}
          projectLabelOf={() => 'project'}
          selectedKey={null}
          onSelect={() => undefined}
        />
      </I18nProvider>,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await restore();
});

describe('run list keys', () => {
  test('moves focus down and up between run rows', async () => {
    const rows = [...host.querySelectorAll<HTMLElement>('[data-run-row]')];
    expect(rows).toHaveLength(2);

    rows[0]?.focus();
    await act(async () => {
      rows[0]?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(rows[1]);

    await act(async () => {
      rows[1]?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(document.activeElement).toBe(rows[0]);
  });
});
