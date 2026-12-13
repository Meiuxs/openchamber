import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from '../runModel';
import { formatDuration } from './runCopy';
import { makeRun } from './runFixture';
import { RunRow } from './RunRow';

const NOW = Date.parse('2026-11-15T10:00:00.000Z');

type RowProps = Parameters<typeof RunRow>[0];

const renderRow = (run: Run, overrides: Partial<RowProps> = {}) => renderToStaticMarkup(
  <I18nProvider>
    <RunRow
      run={run}
      state="blocked"
      now={NOW}
      selected={false}
      showProject={false}
      projectLabel="openchamber"
      matchedSession={null}
      onSelect={() => undefined}
      {...overrides}
    />
  </I18nProvider>,
);

describe('the run row', () => {
  test('reads as what it is, then where it stands', () => {
    const run = makeRun({
      phase: 'blocked',
      blockedReason: 'timeout',
      blockedFrom: 'implementing',
      branch: 'ai/issue-5',
    });
    const html = renderRow(run);

    expect(html).toContain('#5');
    expect(html).toContain('a run');
    expect(html).toContain('Implementing');
    expect(html).toContain('ai/issue-5');
    expect(html).toContain(formatDuration(run.since, NOW));
  });

  test('names the state once and keeps the duration plain', () => {
    const html = renderRow(makeRun({ phase: 'blocked', blockedReason: 'timeout' }));

    expect(html.split('Blocked').length - 1).toBe(1);
    expect(html).not.toContain('Blocked 20');
  });

  test('leaves every decision to the detail pane', () => {
    const html = renderRow(makeRun({
      phase: 'blocked',
      blockedReason: 'rejected',
      issueUrl: 'https://gitlab/issues/5',
      mrUrl: 'https://gitlab/mr/5',
      sessionId: 'ses-1',
      sessionStatus: 'busy',
    }));

    for (const gone of ['Next:', 'Stuck at', 'Issue #5', 'MR !', 'Open session', '>Reset</button>', '>More</summary>']) {
      expect(html).not.toContain(gone);
    }
  });

  test('marks the selected row for the eye, not only for a screen reader', () => {
    const html = renderRow(makeRun({}), { selected: true });

    expect(html).toContain('aria-current="true"');
    expect(html).toContain('inset-y-1 start-0');
  });

  test('names the project only when the list spans projects', () => {
    const run = makeRun({ projectEntryId: 'p1' });

    expect(renderRow(run, { showProject: true })).toContain('title="openchamber · gitlab.example.com"');
    expect(renderRow(run, { showProject: false })).not.toContain('title="openchamber · gitlab.example.com"');
  });

  test('says why the row is here when only a session title matched', () => {
    const html = renderRow(makeRun({ title: 'Fix login' }), { matchedSession: 'The silent login loop' });

    expect(html).toContain('Session: The silent login loop');
  });

  test('keeps the second line on one line even with a long branch', () => {
    const html = renderRow(makeRun({ branch: 'ai/issue-5-a-very-long-branch-name-that-does-not-fit' }));

    expect(html).toContain('whitespace-nowrap');
    expect(html).toContain('overflow-hidden');
  });
});
