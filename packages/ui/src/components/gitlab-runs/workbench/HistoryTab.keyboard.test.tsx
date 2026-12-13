import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';

import { HistoryTab } from './HistoryTab';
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
    KeyboardEvent: dom.KeyboardEvent,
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

let restore: () => Promise<void>;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let selected: string[] = [];

beforeEach(async () => {
  restore = installDom();
  selected = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const run = makeRun({
    key: 'r',
    iid: 7,
    phase: 'done',
    title: 'opened a merge request',
    mrUrl: 'https://gitlab/mr/7',
  });
  await act(async () => {
    root.render(
      <I18nProvider>
        <HistoryTab
          runs={[run]}
          showProject={false}
          selectedKey={null}
          projects={[]}
          onSelect={(key) => selected.push(key)}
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

const pressEnter = (target: Element) => act(async () => {
  target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});

describe('history row keys', () => {
  test('selects the run from the row button', async () => {
    const row = host.querySelector<HTMLButtonElement>('button[aria-label="opened a merge request"]');
    expect(row).toBeTruthy();

    await act(async () => { (row as HTMLButtonElement).click(); });

    expect(selected).toEqual(['r']);
  });

  test('leaves a key pressed on a link inside the row to the link', async () => {
    const link = host.querySelector('a');
    expect(link).toBeTruthy();

    await pressEnter(link as HTMLElement);

    // The link is its own control: selecting the row as well would be a second
    // action the person never asked for.
    expect(selected).toEqual([]);
  });
});
