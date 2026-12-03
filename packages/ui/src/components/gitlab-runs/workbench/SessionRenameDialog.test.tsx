import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { toast } from '@/components/ui';
import { I18nProvider } from '@/lib/i18n';

type RenameCall = { sessionId: string; title: string; directory: string | null };
let calls: RenameCall[] = [];
let failure: Error | null = null;

mock.module('@/sync/session-actions', () => ({
  renameUnlistedSession: async (sessionId: string, title: string, directory: string | null) => {
    calls.push({ sessionId, title, directory });
    if (failure) throw failure;
  },
}));

// The real dialog portals into a browser-managed layer; the field and the save
// are what this test reads, so the shell is reduced to plain elements.
mock.module('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const { SessionRenameDialog } = await import('./SessionRenameDialog');

const installDom = () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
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

let restoreDom: () => Promise<void> = async () => undefined;

beforeEach(() => {
  calls = [];
  failure = null;
  restoreDom = installDom();
});

afterEach(async () => {
  await restoreDom();
  mock.restore();
});

const target = {
  sessionId: 'session-1',
  directory: '/test/project/.worktrees/issue-5',
  iid: 5,
  currentTitle: 'Automation: issue #5',
  titleKnown: true,
};

const mount = async (node: React.ReactNode) => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<I18nProvider>{node}</I18nProvider>);
  });
  return { container, root };
};

const click = async (button: Element) => {
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

describe('the session rename dialog', () => {
  test('starts from the title the server holds and names the issue', async () => {
    const { container } = await mount(<SessionRenameDialog target={target} onClose={() => undefined} />);

    expect(container.querySelector('input')?.value).toBe('Automation: issue #5');
    expect(container.textContent).toContain('Rename the session of issue #5');
  });

  test('saves the title against the session\'s own worktree, trimmed', async () => {
    const closed: string[] = [];
    const { container } = await mount(
      <SessionRenameDialog
        target={{ ...target, currentTitle: '  Fix the login loop  ' }}
        onClose={() => closed.push('closed')}
      />,
    );
    await click(container.querySelector('button[type="submit"]') as Element);

    expect(calls).toEqual([{
      sessionId: 'session-1',
      title: 'Fix the login loop',
      directory: '/test/project/.worktrees/issue-5',
    }]);
    expect(closed).toEqual(['closed']);
  });

  test('keeps the words and says so when the rename is refused', async () => {
    failure = new Error('refused');
    spyOn(toast, 'error').mockImplementation(() => 'error');
    const closed: string[] = [];
    const { container } = await mount(
      <SessionRenameDialog
        target={{ ...target, currentTitle: 'New name' }}
        onClose={() => closed.push('closed')}
      />,
    );
    await click(container.querySelector('button[type="submit"]') as Element);

    expect(closed).toEqual([]);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('The session could not be renamed');
    expect(container.querySelector('input')?.value).toBe('New name');
  });

  test('cannot save an empty name and says the old one could not be read', async () => {
    const { container } = await mount(
      <SessionRenameDialog target={{ ...target, currentTitle: null, titleKnown: false }} onClose={() => undefined} />,
    );

    expect((container.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).toContain('The session name could not be read');
  });
});
