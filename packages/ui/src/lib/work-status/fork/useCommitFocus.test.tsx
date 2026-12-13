import React, { act } from 'react';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import type { GitLogEntry } from '@/lib/api/types';
import { useGitStore } from '@/stores/useGitStore';
import { commitFocusKey, requestCommitFocus, useCommitFocusStore } from './commitFocus';
import { useCommitFocus } from './useCommitFocus';

const commitOf = (hash: string): GitLogEntry => ({
  hash,
  date: '2026-12-01T10:00:00Z',
  message: hash,
  refs: '',
  body: '',
  author_name: 'Ada',
  author_email: 'ada@example.test',
  filesChanged: 1,
  insertions: 1,
  deletions: 0,
  parents: [],
});

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);

let restoreDom: (() => void) | null = null;

const installDom = () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator,
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node,
    Event: dom.Event, IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  restoreDom = () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    void dom.happyDOM.close();
  };
};

const mountHarness = async (props: { directory: string; commits: GitLogEntry[]; events: string[] }) => {
  function Harness({ directory, commits }: { directory: string; commits: GitLogEntry[] }) {
    useCommitFocus({
      directory,
      commits,
      drillKey: (hash) => `key-${hash}`,
      chooseCommit: (commit) => props.events.push(`choose:${commit.hash}`),
      commentJump: { done: () => props.events.push('comment-jump-done') },
      setDrilledCommit: (key) => props.events.push(`drilled:${key}`),
      setFocusTarget: (target) => props.events.push(`focus:${target}`),
    });
    return null;
  }
  const { createRoot } = await import('react-dom/client');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = async (next: { directory?: string; commits?: GitLogEntry[] } = {}) => {
    await act(async () => root.render(
      <Harness directory={next.directory ?? props.directory} commits={next.commits ?? props.commits} />,
    ));
  };
  await render();
  return { render, unmount: () => act(async () => root.unmount()) };
};

const appliedEvents = (hash: string) => [
  'comment-jump-done',
  `choose:${hash}`,
  `drilled:key-${hash}`,
  'focus:drill',
];

beforeEach(() => {
  useCommitFocusStore.setState({ requests: new Map() });
});

afterEach(() => {
  restoreDom?.();
  restoreDom = null;
});

test('drills into the commit requested from outside once the history holds it', async () => {
  installDom();
  const events: string[] = [];
  const harness = await mountHarness({
    directory: '/repo-focus',
    commits: [commitOf(first), commitOf(second)],
    events,
  });

  try {
    expect(events).toEqual([]);

    await act(async () => { requestCommitFocus('/repo-focus', second); });
    await harness.render();
    expect(events).toEqual(appliedEvents(second));
    expect(useCommitFocusStore.getState().requests.size).toBe(0);
  } finally {
    await harness.unmount();
  }
});

test('drills again when the same commit is requested a second time', async () => {
  installDom();
  const events: string[] = [];
  const harness = await mountHarness({
    directory: '/repo-focus',
    commits: [commitOf(first), commitOf(second)],
    events,
  });

  try {
    await act(async () => { requestCommitFocus('/repo-focus', first); });
    await harness.render();
    await act(async () => { requestCommitFocus('/repo-focus', first); });
    await harness.render();
    expect(events).toEqual([...appliedEvents(first), ...appliedEvents(first)]);
  } finally {
    await harness.unmount();
  }
});

test('matches the panel directory written with the other separator', async () => {
  installDom();
  const events: string[] = [];
  const harness = await mountHarness({
    directory: 'D:\\Code\\repo-focus',
    commits: [commitOf(first), commitOf(second)],
    events,
  });

  try {
    await act(async () => { requestCommitFocus('D:/Code/repo-focus/', second); });
    await harness.render();
    expect(events).toEqual(appliedEvents(second));
    expect(useCommitFocusStore.getState().requests.size).toBe(0);
  } finally {
    await harness.unmount();
  }
});

test('ignores a request filed for another project', async () => {
  installDom();
  const events: string[] = [];
  const harness = await mountHarness({
    directory: '/repo-focus-other',
    commits: [commitOf(first)],
    events,
  });

  try {
    await act(async () => { requestCommitFocus('/repo-elsewhere', first); });
    await harness.render();
    expect(events).toEqual([]);
    expect(useCommitFocusStore.getState().requests.has(
      commitFocusKey('/repo-elsewhere', useGitStore.getState().runtimeKey),
    )).toBe(true);
  } finally {
    await harness.unmount();
  }
});

test('holds a request its loaded history cannot show yet and applies it once the commit arrives', async () => {
  installDom();
  const events: string[] = [];
  const harness = await mountHarness({
    directory: '/repo-focus-late',
    commits: [commitOf(first)],
    events,
  });

  try {
    await act(async () => { requestCommitFocus('/repo-focus-late', second); });
    await harness.render();
    expect(events).toEqual([]);
    expect(useCommitFocusStore.getState().requests.size).toBe(1);

    await harness.render({ commits: [commitOf(first), commitOf(second)] });
    expect(events).toEqual(appliedEvents(second));
    expect(useCommitFocusStore.getState().requests.size).toBe(0);
  } finally {
    await harness.unmount();
  }
});
