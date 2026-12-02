import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from '../runModel';
import { RunReport } from './RunReport';
import { makeRun } from './runFixture';

const render = (
  run: Run,
  files: Parameters<typeof RunReport>[0]['files'] = [],
  filesLoading = false,
) => renderToStaticMarkup(
  <I18nProvider>
    <RunReport run={run} files={files} filesLoading={filesLoading} onOpenSession={() => undefined} />
  </I18nProvider>,
);

const full = makeRun({
  phase: 'done',
  triageVerdict: 'valid',
  triage: {
    verdict: 'valid',
    summary: 'The port is not documented',
    evidence: 'No mention of 4096 in the docs',
    missing: null,
  },
  plan: {
    files: ['docs/local.md'],
    dataFlow: 'Read the port from the environment',
    verification: 'bun test',
    risks: 'None worth naming',
    outOfScope: 'Packaging',
  },
  evidence: {
    rootCause: 'The port was hard-coded',
    changes: 'Read it from the environment',
    verification: [{ command: 'bun test', result: 'passed' }],
    risks: 'None',
  },
  reviewVerdict: 'approve',
  reviewFindings: [{ file: 'docs/local.md', line: 3, severity: 'minor', note: 'Tighten the wording' }],
  reviewImpact: {
    modules: 'docs',
    business: 'Local development',
    compatibility: 'None',
    rollback: 'Revert the commit',
    testScope: 'Docs only',
  },
});

const TITLES = [
  'Requirements and design',
  'Implementation',
  'Code review report',
  'Impact analysis',
  'Test verification',
];

describe('the delivery report', () => {
  test('shows the five sections a run produced', () => {
    const html = render(full);

    for (const title of TITLES) expect(html).toContain(title);
  });

  test('shows only the sections that have something in them', () => {
    const html = render(makeRun({
      phase: 'done',
      triage: {
        verdict: 'valid',
        summary: 'The port is not documented',
        evidence: null,
        missing: null,
      },
    }));

    expect(html).toContain('Requirements and design');
    for (const title of TITLES.slice(1)) expect(html).not.toContain(title);
    // A section without data is left out, never filled with a placeholder.
    expect(html).not.toContain('None');
  });

  test('says where the judgement lives when only its verdict was kept', () => {
    const html = render(makeRun({ phase: 'done', triageVerdict: 'valid' }));

    expect(html).toContain('Valid');
    expect(html).toContain('The evidence is in the issue comments.');
  });

  test('says so once when the run left nothing', () => {
    const html = render(makeRun({ phase: 'done' }));

    expect(html).toContain('This run left no delivery report.');
    for (const title of TITLES) expect(html).not.toContain(title);
  });

  test('counts the lines a changed file added and removed', () => {
    const html = render(
      makeRun({ phase: 'done' }),
      [{ path: 'src/app.ts', status: 'modified', added: 12, removed: 3, sessionId: 'ses-1' }],
    );

    expect(html).toContain('src/app.ts');
    expect(html).toContain('+12');
    expect(html).toContain('−3');
  });
});
