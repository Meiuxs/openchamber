import { describe, expect, mock, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from '../runModel';
import { formatDuration } from './runCopy';
import { makeRun } from './runFixture';

const branch = 'openchamber/issue-1-docs-document-the-local-gitlab-port-in-runs';

const target = makeRun({
  phase: 'done',
  iid: 1,
  title: 'document the local GitLab port',
  branch,
  targetBranch: 'main',
  mrIid: 1,
  issueUrl: 'https://gitlab.example.com/openchamber/-/issues/1',
  mrUrl: 'https://gitlab.example.com/openchamber/-/merge_requests/1',
  recordPath: '/repo/.openchamber/issue-records/openchamber/issue-1.md',
  projectDirectory: '/repo',
});

const NOW = Date.parse('2026-11-15T10:00:00.000Z');

mock.module('../useRunFiles', () => ({ useRunFiles: () => ({ files: [], loading: false }) }));

const { RunDetailPane } = await import('./RunDetailPane');

type PaneProps = Parameters<typeof RunDetailPane>[0];

const render = (run: Run, overrides: Partial<PaneProps> = {}) => renderToStaticMarkup(
  <I18nProvider>
    <RunDetailPane
      run={run}
      projectLabel="openchamber"
      runs={[run]}
      projects={[]}
      tab="workbench"
      onSelectTab={() => undefined}
      accountCount={1}
      automationEnabled={null}
      now={NOW}
      stacked={false}
      initialScrollTop={0}
      onScroll={() => undefined}
      onBack={() => undefined}
      onIntent={() => undefined}
      onBindAccount={() => undefined}
      onOpenSession={() => undefined}
      onOpenSettings={() => undefined}
      removedSessionIds={new Set()}
      onSessionRemoved={() => undefined}
      {...overrides}
    />
  </I18nProvider>,
);

describe('the run detail pane', () => {
  test('keeps the full branch readable while the visible name is shortened', () => {
    const html = render(target);

    // The row clips a long branch visually; the whole name stays in the element
    // and one hover away.
    expect(html).toContain(`title="${branch}"`);
    expect(html).toContain(`>${branch}</code>`);
  });

  test('opens with what the run is, where it stands and whose project it is', () => {
    const html = render(target);

    expect(html).toContain('document the local GitLab port');
    expect(html).toContain('#1');
    expect(html).toContain('openchamber');
    expect(html).toContain('Done');
  });

  test('names the issue once, in the identity row, not in the title', () => {
    const html = render(target);
    const header = html.slice(0, html.indexOf('>Now</h3>'));

    expect(header.match(/Issue #1/g)).toHaveLength(1);
    // The title line holds the name alone; the number belongs to the row below.
    expect(html).toContain('document the local GitLab port</h2>');
  });

  test('says a blocked run once, and names the stop it is stuck at', () => {
    const html = render(makeRun({
      phase: 'blocked',
      blockedReason: 'timeout',
      blockedFrom: 'implementing',
      updatedAt: '2026-11-13T10:00:00.000Z',
    }));
    const duration = formatDuration('2026-11-13T10:00:00.000Z', NOW);

    // The pill carries the state; the line beside it only carries the clock.
    expect(html).not.toContain(`Blocked ${duration}`);
    // The stop it is stuck at is named once, where the run's stops are listed.
    expect(html).toContain('Implementing');
  });

  test('maps a known blocked cause and keeps the raw error behind a disclosure', () => {
    const html = render(makeRun({
      phase: 'blocked',
      blockedReason: 'verification-failed',
      blockedFrom: 'verifying',
      lastError: 'Branch is already checked out in C:/Users/someone/worktree/run',
    }));

    expect(html).toContain('The branch is still checked out in another worktree');
    expect(html).toContain('Technical detail');
    const hintAt = html.indexOf('The branch is still checked out in another worktree');
    const rawAt = html.indexOf('C:/Users/someone/worktree/run');
    expect(rawAt).toBeGreaterThan(hintAt);
  });

  test('reads a closed not-an-issue run as finished', () => {
    const html = render(makeRun({
      phase: 'blocked',
      blockedReason: 'not-an-issue',
      issueState: { state: 'closed', labels: [] },
    }));

    expect(html).toContain('Done');
    expect(html).toContain('Not an issue');
  });

  test('draws the same derived finish in the flow log', () => {
    const html = render(makeRun({
      phase: 'blocked',
      blockedReason: 'not-an-issue',
      blockedFrom: 'verifying',
      issueState: { state: 'closed', labels: [] },
    }));

    expect(html).toContain('Done');
    expect(html).not.toContain('data-state="blocked"');
    expect(html).toContain('data-state="done"');
  });

  test('offers the decision a waiting run needs, and says what it means', () => {
    const html = render(makeRun({ phase: 'waiting-approval' }));

    expect(html).toContain('>Approve</button>');
    expect(html).toContain('>Reject</button>');
    expect(html).toContain('Approve the plan to start implementing; rejecting stops this run.');
  });

  test('asks for an account instead of a write nobody can make', () => {
    const html = render(makeRun({ phase: 'waiting-approval' }), { accountCount: 0 });

    expect(html).toContain('Bind an account');
    expect(html).not.toContain('>Approve</button>');
    expect(html).not.toContain('>Reject</button>');
  });

  test('leaves a self-retrying run without buttons and says it is retrying', () => {
    const html = render(makeRun({ phase: 'blocked', blockedReason: 'record-write-failed' }));

    expect(html).toContain('Retrying automatically');
    for (const button of ['Approve', 'Reject', 'Reset', 'Take over', 'Cancel run', 'Bind an account']) {
      expect(html).not.toContain(`>${button}<`);
    }
  });

  test('says a finished run moved to history, and offers the way there', () => {
    const html = render(target);

    expect(html).toContain('Moved to history');
  });

  test('opens the delivery report of a finished run, even when it is empty', () => {
    const html = render(target);

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('This run left no delivery report.');
  });
});
