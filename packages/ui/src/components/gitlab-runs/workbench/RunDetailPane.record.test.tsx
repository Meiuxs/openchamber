import { expect, mock, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from '../runModel';
import { makeRun } from './runFixture';

const target = makeRun({
  phase: 'done',
  recordPath: '/repo/.openchamber/issue-records/openchamber/issue-1.md',
  projectDirectory: '/repo',
});

const NOW = Date.parse('2026-11-15T10:00:00.000Z');

mock.module('../useRunFiles', () => ({ useRunFiles: () => ({ files: [], loading: false }) }));

const { RunDetailPane } = await import('./RunDetailPane');

const render = (run: Run) => renderToStaticMarkup(
  <I18nProvider>
    <RunDetailPane
      run={run}
      projectLabel="openchamber"
      runs={[run]}
      projects={[]}
      tab="history"
      onSelectTab={() => undefined}
      accountCount={1}
      now={NOW}
      stacked={false}
      onBack={() => undefined}
      onIntent={() => undefined}
      onBindAccount={() => undefined}
      onOpenSession={() => undefined}
      onOpenSettings={() => undefined}
      removedSessionIds={new Set()}
      onSessionRemoved={() => undefined}
    />
  </I18nProvider>,
);

test('offers the delivery note with the delivery report it belongs to', () => {
  const html = render(target);

  const noteAt = html.indexOf('Delivery note');
  expect(noteAt).toBeGreaterThan(-1);
  // The pane's head carries identity and links; the note is an output, so it
  // sits beside the report, below the Now block.
  expect(noteAt).toBeGreaterThan(html.indexOf('>Now</h3>'));
  // And it stays outside the summary, which is the report's own toggle.
  const summaryAt = html.indexOf('<summary');
  expect(summaryAt).toBeGreaterThan(-1);
  expect(html.slice(summaryAt, html.indexOf('</summary>', summaryAt))).not.toContain('Delivery note');
});

test('leaves the delivery note out when the run has none', () => {
  const html = render({ ...target, recordPath: null, projectDirectory: null });

  expect(html).not.toContain('Delivery note');
});
