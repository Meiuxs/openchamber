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

test('offers the delivery note beside the issue and merge request links', () => {
  const html = render(target);

  expect(html).toContain('Delivery note');
});

test('leaves the delivery note out when the run has none', () => {
  const html = render({ ...target, recordPath: null, projectDirectory: null });

  expect(html).not.toContain('Delivery note');
});
