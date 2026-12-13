import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { GitLogEntry } from '@/lib/api/types';
import type { ContextPanelTabDescriptor } from '@/stores/ui/types';
import type { WorktreeMetadata } from '@/types/worktree';
import {
  ForkBranchComparisonValue,
  ForkChangesBlock,
  ForkCommitRow,
  ForkProjectFreshness,
  ForkWorktreeRow,
} from './ProjectSummaryFork';
import { markProjectSourceUpdated } from '@/lib/work-status/fork/projectRefresh';
import { openOnlyPullRequest } from './pullRequest';

type Dom = {
  win: Window;
  container: HTMLElement;
  root: Root;
  restore: () => void;
};

let dom: Dom | null = null;

const mountDom = async (): Promise<Dom> => {
  const win = new Window({ url: 'http://work-status.test' });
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

const mount = async (children: React.ReactNode): Promise<HTMLElement> => {
  dom = await mountDom();
  await act(async () => dom?.root.render(
    <I18nProvider>
      <TooltipProvider>{children}</TooltipProvider>
    </I18nProvider>,
  ));
  return dom.container;
};

afterEach(async () => {
  if (!dom) return;
  await act(async () => dom?.root.unmount());
  dom.restore();
  dom = null;
});

describe('open pull request filter', () => {
  test('keeps only an open change request', () => {
    const summary = (prState: string) => ({
      provider: 'github',
      number: 12,
      visualState: 'open',
      prState,
      draft: false,
      title: 'Title',
      url: 'https://example.test/pr/12',
      base: 'main',
      head: 'feature',
      checks: null,
      canMerge: null,
      mergeableState: null,
      repo: { owner: 'acme', repo: 'app' },
    });
    expect(openOnlyPullRequest(summary('OPEN'))?.number).toBe(12);
    expect(openOnlyPullRequest(summary('merged'))).toBeNull();
    expect(openOnlyPullRequest(summary('closed'))).toBeNull();
    expect(openOnlyPullRequest(null)).toBeNull();
  });
});

describe('branch comparison readout', () => {
  test('shows ahead and behind together', async () => {
    const container = await mount(
      <ForkBranchComparisonValue comparison={{ base: 'origin/main', ahead: 2, behind: 1 }} />,
    );
    expect(container.textContent).toContain('↑2');
    expect(container.textContent).toContain('↓1');
  });

  test('hides zero counts and an unknown comparison', async () => {
    const shown = await mount(
      <ForkBranchComparisonValue comparison={{ base: 'origin/main', ahead: 0, behind: 3 }} />,
    );
    expect(shown.textContent).toContain('↓3');
    expect(shown.textContent).not.toContain('↑');
    await act(async () => dom?.root.unmount());
    dom?.restore();
    dom = null;

    const hidden = await mount(<ForkBranchComparisonValue comparison={null} />);
    expect(hidden.textContent).toBe('');
  });
});

describe('project freshness note', () => {
  test('stays away until a source reports', async () => {
    const container = await mount(<ForkProjectFreshness gitDirectory="/repo/freshness-a" />);
    expect(container.textContent).toBe('');
  });

  test('names the last time the sources agreed', async () => {
    await act(async () => markProjectSourceUpdated('/repo/freshness-b', 'commits'));
    const container = await mount(<ForkProjectFreshness gitDirectory="/repo/freshness-b" />);
    expect(container.textContent).toContain('Updated');
  });
});

describe('worktree row', () => {
  const worktree = (status: WorktreeMetadata['worktreeStatus']): WorktreeMetadata => ({
    path: '/repo/worktrees/feature',
    projectDirectory: '/repo',
    branch: 'feature/x',
    label: 'feature-x',
    worktreeStatus: status,
  });

  const withWorktree = async (metadata: WorktreeMetadata) => {
    const previous = useSessionUIStore.getState().worktreeMetadata;
    await act(async () => useSessionUIStore.setState({ worktreeMetadata: new Map([['session-1', metadata]]) }));
    return previous;
  };

  test('names the worktree holding the session directory and opens Git', async () => {
    const previous = await withWorktree(worktree('ready'));
    try {
      const container = await mount(
        <ForkWorktreeRow sessionId="session-1" directory="/repo/worktrees/feature/src" />,
      );
      expect(container.textContent).toContain('feature-x');
      expect(container.querySelector('button')).not.toBeNull();
    } finally {
      await act(async () => useSessionUIStore.setState({ worktreeMetadata: previous }));
    }
  });

  test('keeps a missing worktree visible without the Git shortcut', async () => {
    const previous = await withWorktree(worktree('missing'));
    try {
      const container = await mount(
        <ForkWorktreeRow sessionId="session-1" directory="/repo/worktrees/feature" />,
      );
      expect(container.textContent).toContain('feature-x');
      expect(container.textContent).toContain('/repo/worktrees/feature');
      expect(container.querySelector('button[aria-label="Open Git panel"]')).toBeNull();
      expect(container.querySelector('button[aria-label="Copy path"]')).not.toBeNull();
    } finally {
      await act(async () => useSessionUIStore.setState({ worktreeMetadata: previous }));
    }
  });

  test('renders nothing when the directory is outside every worktree', async () => {
    const previous = await withWorktree(worktree('ready'));
    try {
      const container = await mount(
        <ForkWorktreeRow sessionId="session-1" directory="/repo/other" />,
      );
      expect(container.textContent).toBe('');
    } finally {
      await act(async () => useSessionUIStore.setState({ worktreeMetadata: previous }));
    }
  });
});

describe('folded changed files', () => {
  const changed = { files: 2, additions: 5, deletions: 3, hasStats: true };
  const files = [
    { path: 'b.ts', index: 'M', working_dir: ' ' },
    { path: 'new file.txt', index: '?', working_dir: '?' },
  ];
  const diffStats = {
    staged: {},
    working: { 'b.ts': { insertions: 5, deletions: 3 } },
  };

  test('keeps the list folded and reports counts plus the untracked note', async () => {
    const container = await mount(
      <ForkChangesBlock directory="/repo/changes-a" changed={changed} files={files} diffStats={diffStats} />,
    );
    expect(container.textContent).toContain('2 files changed');
    expect(container.textContent).toContain('+5');
    expect(container.textContent).toContain('−3');
    expect(container.textContent).not.toContain('untracked');
    expect(container.textContent).not.toContain('b.ts');
    expect(container.textContent).not.toContain('new file.txt');
    expect(container.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
  });

  test('expands to list files and opens the working diff for one', async () => {
    const previousExpanded = useUIStore.getState().workStatusExpandedSections;
    const previousOpen = useUIStore.getState().openContextPanelTab;
    const opened: Array<{ directory: string; descriptor: ContextPanelTabDescriptor }> = [];
    await act(async () => useUIStore.setState({
      workStatusExpandedSections: { 'repository-changes': false },
      openContextPanelTab: (directory: string, descriptor: ContextPanelTabDescriptor) => {
        opened.push({ directory, descriptor });
      },
    }));
    try {
      const container = await mount(
        <ForkChangesBlock directory="/repo/changes-b" changed={changed} files={files} diffStats={diffStats} />,
      );
      const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded]');
      if (!toggle) throw new Error('Changed-files header did not render');
      await act(async () => toggle.click());

      expect(container.textContent).toContain('b.ts');
      expect(container.textContent).toContain('new file.txt');
      const openB = container.querySelector<HTMLButtonElement>('button[aria-label="Open the diff for b.ts"]');
      if (!openB) throw new Error('Tracked file row did not render a diff button');
      expect(container.querySelector('button[aria-label="Open the diff for new file.txt"]')).not.toBeNull();

      await act(async () => openB.click());
      expect(opened).toEqual([{
        directory: '/repo/changes-b',
        descriptor: { mode: 'diff', diffScope: 'working', targetPath: 'b.ts' },
      }]);
    } finally {
      await act(async () => useUIStore.setState({
        workStatusExpandedSections: previousExpanded,
        openContextPanelTab: previousOpen,
      }));
    }
  });

  test('opens the working diff for every change from the footer', async () => {
    const previousOpen = useUIStore.getState().openContextPanelTab;
    const opened: Array<{ directory: string; descriptor: ContextPanelTabDescriptor }> = [];
    await act(async () => useUIStore.setState({
      openContextPanelTab: (directory: string, descriptor: ContextPanelTabDescriptor) => {
        opened.push({ directory, descriptor });
      },
    }));
    try {
      const container = await mount(
        <ForkChangesBlock directory="/repo/changes-d" changed={changed} files={files} diffStats={diffStats} />,
      );
      const openAll = container.querySelector<HTMLButtonElement>('button[aria-label="Open all changes"]');
      if (!openAll) throw new Error('Open-all footer did not render');
      await act(async () => openAll.click());
      expect(opened).toEqual([{
        directory: '/repo/changes-d',
        descriptor: { mode: 'diff', diffScope: 'working' },
      }]);
    } finally {
      await act(async () => useUIStore.setState({ openContextPanelTab: previousOpen }));
    }
  });

  test('renders nothing for a clean tree', async () => {
    const container = await mount(
      <ForkChangesBlock directory="/repo/changes-c" changed={null} files={[]} diffStats={undefined} />,
    );
    expect(container.textContent).toBe('');
  });
});

describe('recent commit row', () => {
  const entry: GitLogEntry = {
    hash: 'abc1234def',
    date: '2026-12-01T10:00:00Z',
    message: 'Fix the login flow',
    refs: '',
    body: '',
    author_name: 'Ada',
    author_email: 'ada@example.test',
    filesChanged: 1,
    insertions: 2,
    deletions: 1,
    parents: [],
  };

  test('names the commit, its author and opens it on click', async () => {
    const opened: string[] = [];
    const container = await mount(
      <ForkCommitRow entry={entry} timeFormat="24h" onOpen={() => opened.push(entry.hash)} />,
    );
    expect(container.textContent).toContain('Fix the login flow');
    expect(container.textContent).toContain('abc1234');
    expect(container.textContent).toContain('Ada');

    const open = container.querySelector<HTMLButtonElement>('button[aria-label="Open commit abc1234"]');
    if (!open) throw new Error('Commit row did not render a button');
    await act(async () => open.click());
    expect(opened).toEqual([entry.hash]);
  });

  test('keeps the row actions where commits cannot open', async () => {
    const container = await mount(<ForkCommitRow entry={entry} timeFormat="24h" />);
    expect(container.querySelector('button[aria-label="Open commit abc1234"]')).toBeNull();
    expect(container.querySelector('button[aria-label="More actions"]')).not.toBeNull();
  });
});
