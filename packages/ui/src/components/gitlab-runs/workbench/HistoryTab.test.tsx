import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from '../runModel';
import { HistoryTab } from './HistoryTab';
import { filterHistory } from './runCopy';
import { makeRun } from './runFixture';

const at = (minutes: number) => new Date(Date.parse('2026-11-15T09:00:00.000Z') + minutes * 60_000).toISOString();

const notIssue = makeRun({
  key: 'n', iid: 1, phase: 'done', title: 'judged not an issue',
  triageVerdict: 'not-an-issue', mrUrl: 'https://gitlab/mr/1', since: at(0),
});
const closedIssue = makeRun({
  key: 'c', iid: 2, phase: 'done', title: 'closed issue', mrUrl: 'https://gitlab/mr/2',
  issueState: { state: 'closed', labels: [] }, since: at(10),
});
const mrOpened = makeRun({
  key: 'm', iid: 3, phase: 'done', title: 'opened a merge request', mrUrl: 'https://gitlab/mr/3',
  issueState: null, since: at(20),
});
const noMr = makeRun({
  key: 'x', iid: 4, phase: 'done', title: 'never opened a merge request', since: at(30),
});
const running = makeRun({ key: 'a', iid: 5, phase: 'implementing', title: 'still running' });
const derivedDone = makeRun({
  key: 'd', iid: 6, phase: 'blocked', blockedReason: 'not-an-issue', title: 'closed by hand',
  issueState: { state: 'closed', labels: [] }, since: at(40),
});

const all = [notIssue, closedIssue, mrOpened, noMr, running, derivedDone];

const render = (
  runs: readonly Run[],
  overrides: Partial<Omit<Parameters<typeof HistoryTab>[0], 'runs'>> = {},
) => renderToStaticMarkup(
  <I18nProvider>
    <HistoryTab
      runs={runs}
      showProject={false}
      selectedKey={null}
      projects={[]}
      onSelect={() => undefined}
      {...overrides}
    />
  </I18nProvider>,
);

/** One row's markup, from its title to the next row. */
const rowOf = (html: string, title: string) => {
  const start = html.indexOf(`>${title}</span>`);
  const next = html.indexOf('role="button"', start + title.length);
  return html.slice(start, next === -1 ? html.length : next);
};

describe('history', () => {
  test('lists finished runs, newest first, and leaves running ones out', () => {
    const html = render(all);

    expect(html).not.toContain('still running');
    const order = ['closed by hand', 'never opened a merge request', 'opened a merge request', 'closed issue', 'judged not an issue']
      .map((title) => html.indexOf(`>${title}</span>`));
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('states the conclusion the ledger can prove, and never a merge', () => {
    const html = render(all);

    expect(rowOf(html, 'judged not an issue')).toContain('Not an issue');
    expect(rowOf(html, 'closed issue')).toContain('Issue closed');
    expect(rowOf(html, 'opened a merge request')).toContain('MR opened');
    expect(rowOf(html, 'never opened a merge request')).toContain('No MR');
    expect(html).not.toContain('Merged');
  });

  test('shows when a run finished', () => {
    const finished = new Date(at(10)).toLocaleString();
    expect(rowOf(render(all), 'closed issue')).toContain(`title="${finished}"`);
  });

  test('narrows the list to one conclusion at a time', () => {
    expect(filterHistory(all, 'not-an-issue').map((run) => run.key)).toEqual(['d', 'n']);
    expect(filterHistory(all, 'has-mr').map((run) => run.key)).toEqual(['m', 'c']);
    expect(filterHistory(all, 'no-mr').map((run) => run.key)).toEqual(['x']);
  });

  test('says the history is empty without offering a next step', () => {
    const html = render([]);

    expect(html).toContain('No finished runs yet');
    expect(html).not.toContain('Bind an account');
    expect(html).not.toContain('ai-ready');
  });

  test('says when a filter hid every finished run, and offers all of them back', () => {
    const html = render([noMr], { filter: 'has-mr', historyVisible: [] });

    expect(html).toContain('No runs match');
    expect(html).toContain('Show all');
  });

  test('offers the delivery note when the run kept one', () => {
    const html = render([makeRun({
      phase: 'done',
      title: 'kept a note',
      recordPath: '/repo/.openchamber/issue-records/openchamber/issue-1.md',
      projectDirectory: '/repo',
    })]);

    expect(html).toContain('Delivery note');
  });
});
