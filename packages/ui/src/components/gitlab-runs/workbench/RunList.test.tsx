import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import { RunList } from './RunList';
import { makeRun } from './runFixture';

const NOW = Date.parse('2026-11-15T10:00:00.000Z');
const at = (minutes: number) => new Date(Date.parse('2026-11-15T09:00:00.000Z') + minutes * 60_000).toISOString();

const render = (
  runs: Parameters<typeof RunList>[0]['runs'],
  overrides: Partial<Omit<Parameters<typeof RunList>[0], 'runs'>> = {},
) => renderToStaticMarkup(
  <I18nProvider>
    <RunList
      runs={runs}
      now={NOW}
      showProject={false}
      projectLabelOf={() => 'openchamber'}
      selectedKey={null}
      onSelect={() => undefined}
      {...overrides}
    />
  </I18nProvider>,
);

const order = (html: string, ...needles: string[]) => needles.map((needle) => html.indexOf(needle));

describe('the workbench list', () => {
  test('groups by what the person must do, and counts each group', () => {
    const html = render([
      makeRun({ key: 'w', phase: 'waiting-approval' }),
      makeRun({ key: 'b', phase: 'blocked', blockedReason: 'timeout' }),
      makeRun({ key: 'a', phase: 'implementing' }),
    ]);

    const [waiting, blocked, active] = order(html, 'Waiting on you', 'Blocked', 'In progress');
    expect(waiting).toBeGreaterThan(-1);
    expect(blocked).toBeGreaterThan(waiting);
    expect(active).toBeGreaterThan(blocked);
    expect(html.split('data-run-count="1"').length - 1).toBe(3);
  });

  test('leaves an empty group out', () => {
    const html = render([makeRun({ key: 'w', phase: 'waiting-approval' })]);

    expect(html).toContain('Waiting on you');
    expect(html).not.toContain('data-run-count="0"');
    expect(html).not.toContain('In progress');
  });

  test('waits longest first, and the longest-blocked run first', () => {
    const html = render([
      makeRun({ key: 'w-late', title: 'waiting late', phase: 'waiting-approval', since: at(30) }),
      makeRun({ key: 'w-early', title: 'waiting early', phase: 'waiting-approval', since: at(0) }),
      makeRun({ key: 'b-older', title: 'blocked older', phase: 'blocked', blockedReason: 'timeout', updatedAt: at(5) }),
      makeRun({ key: 'b-newer', title: 'blocked newer', phase: 'blocked', blockedReason: 'timeout', updatedAt: at(25) }),
      makeRun({ key: 'a-late', title: 'active late', phase: 'implementing', since: at(30) }),
      makeRun({ key: 'a-early', title: 'active early', phase: 'implementing', since: at(0) }),
    ]);

    expect(html.indexOf('waiting early')).toBeLessThan(html.indexOf('waiting late'));
    expect(html.indexOf('blocked newer')).toBeLessThan(html.indexOf('blocked older'));
    expect(html.indexOf('active early')).toBeLessThan(html.indexOf('active late'));
  });

  test('shows a self-retrying run at the end of the blocked group without counting it', () => {
    const html = render([
      makeRun({ key: 'b', title: 'real block', phase: 'blocked', blockedReason: 'timeout' }),
      makeRun({ key: 'r', title: 'retrying block', phase: 'blocked', blockedReason: 'record-write-failed' }),
    ]);

    expect(html.indexOf('real block')).toBeLessThan(html.indexOf('retrying block'));
    expect(html).toContain('Retrying automatically');
    expect(html).toContain('data-run-count="1"');
  });

  test('keeps the blocked heading when only a self-retrying run is there, counting none', () => {
    const html = render([makeRun({ phase: 'blocked', blockedReason: 'record-write-failed' })]);

    expect(html).toContain('Blocked');
    expect(html).toContain('data-run-count="0"');
  });

  test('names the project only when the list spans projects', () => {
    const run = makeRun({ projectEntryId: 'p1' });

    expect(render([run], { showProject: true })).toContain('title="openchamber · gitlab.example.com"');
    expect(render([run], { showProject: false })).not.toContain('title="openchamber · gitlab.example.com"');
  });
});
