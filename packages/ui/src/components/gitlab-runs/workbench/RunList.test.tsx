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
      accountCountOf={() => 1}
      onSelect={() => undefined}
      onIntent={() => undefined}
      onOpenSession={() => undefined}
      onBindAccount={() => undefined}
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

  test('shows a self-retrying run at the end of the blocked group without a button', () => {
    const html = render([
      makeRun({ key: 'b', title: 'real block', phase: 'blocked', blockedReason: 'timeout' }),
      makeRun({ key: 'r', title: 'retrying block', phase: 'blocked', blockedReason: 'record-write-failed' }),
    ]);

    expect(html.indexOf('real block')).toBeLessThan(html.indexOf('retrying block'));
    expect(html).toContain('Retrying automatically');
    expect(html).toContain('data-run-count="1"');
    const retryingRow = html.slice(html.indexOf('retrying block'));
    for (const button of ['Approve', 'Reject', 'Reset', 'Take over', 'Cancel run', 'Bind an account']) {
      expect(retryingRow).not.toContain(`>${button}<`);
    }
  });

  test('keeps the blocked heading when only a self-retrying run is there, counting none', () => {
    const html = render([makeRun({ phase: 'blocked', blockedReason: 'record-write-failed' })]);

    expect(html).toContain('Blocked');
    expect(html).toContain('data-run-count="0"');
  });

  test('names the project only when the list spans projects', () => {
    const run = makeRun({ projectEntryId: 'p1' });

    expect(render([run], { showProject: true })).toContain('title="gitlab.example.com"');
    expect(render([run], { showProject: false })).not.toContain('title="gitlab.example.com"');
  });

  test('says the next step for a run that needs a decision, not for one in progress', () => {
    const waiting = render([makeRun({ phase: 'waiting-approval' })]);
    const active = render([makeRun({ phase: 'implementing', sessionId: 'ses-1', sessionStatus: 'busy' })]);

    expect(waiting).toContain('Next:');
    expect(waiting).toContain('Approve');
    expect(active).not.toContain('Next:');
    expect(active).toContain('Open session');
  });

  test('leaves the session link out when the run has no current session', () => {
    expect(render([makeRun({ phase: 'implementing', sessionId: null })])).not.toContain('Open session');
  });

  test('names the step a blocked run is stuck in, when the ledger knows it', () => {
    const stuck = render([makeRun({ phase: 'blocked', blockedReason: 'timeout', blockedFrom: 'implementing' })]);
    const unknown = render([makeRun({ phase: 'blocked', blockedReason: 'timeout', blockedFrom: null })]);

    expect(stuck).toContain('Stuck at Implementing');
    expect(unknown).not.toContain('Stuck at');
  });

  test('offers a link only when the run has it', () => {
    const linked = render([makeRun({
      phase: 'blocked', blockedReason: 'timeout', issueUrl: 'https://gitlab/issues/5', mrUrl: 'https://gitlab/mr/5',
    })]);
    const bare = render([makeRun({ phase: 'blocked', blockedReason: 'timeout', issueUrl: null, mrUrl: null })]);

    expect(linked).toContain('Issue #5');
    expect(linked).toContain('MR !');
    expect(bare).not.toContain('Issue #5');
    expect(bare).not.toContain('MR !');
  });

  test('asks for an account instead of a write nobody can make', () => {
    const waiting = render([makeRun({ phase: 'waiting-approval' })], { accountCountOf: () => 0 });
    const blocked = render([makeRun({ phase: 'blocked', blockedReason: 'timeout' })], { accountCountOf: () => 0 });
    const active = render([makeRun({ phase: 'implementing' })], { accountCountOf: () => 0 });

    for (const html of [waiting, blocked, active]) {
      expect(html).toContain('Bind an account');
      for (const button of ['Approve', 'Reject', 'Reset', 'Take over', 'Cancel run']) {
        expect(html).not.toContain(`>${button}<`);
      }
    }
  });

  test('keeps the external action when no account is bound', () => {
    const html = render(
      [makeRun({ phase: 'blocked', blockedReason: 'rejected', issueUrl: 'https://gitlab/issues/5' })],
      { accountCountOf: () => 0 },
    );

    expect(html).toContain('>Issue #5</button>');
    expect(html).not.toContain('>Reset</button>');
  });

  test('keeps stopping a run in progress behind More, as the only write', () => {
    const html = render([makeRun({ phase: 'implementing' })]);

    expect(html).toContain('>More</summary>');
    expect(html).toContain('>Cancel run</button>');
    expect(html).not.toContain('>Approve</button>');
    expect(html).not.toContain('>Reset</button>');
  });
});
