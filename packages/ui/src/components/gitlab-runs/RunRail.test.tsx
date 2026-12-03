import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import type { Run } from './runModel';
import { RunRail } from './RunRail';
import { makeRun } from './workbench/runFixture';

const render = (run: Run) => renderToStaticMarkup(
  <I18nProvider>
    <RunRail run={run} />
  </I18nProvider>,
);

const STOPS = [
  ['claimed', 'Claimed'],
  ['preparing', 'Preparing'],
  ['triaging', 'Triaging'],
  ['implementing', 'Implementing'],
  ['reviewing', 'Reviewing'],
  ['rechecking', 'Second review'],
  ['verifying', 'Verifying'],
  ['mr-open', 'Merge request open'],
] as const;

describe('the run rail', () => {
  test('names every stop the run passes', () => {
    const html = render(makeRun({ phase: 'implementing' }));

    for (const [stop, label] of STOPS) {
      expect(html).toContain(`data-rail-stop="${stop}"`);
      expect(html).toContain(`>${label}</span>`);
    }
  });

  test('marks the stop the run is in', () => {
    const html = render(makeRun({ phase: 'reviewing' }));

    expect(/<li[^>]*data-rail-stop="reviewing"[^>]*data-state="current"/.test(html)).toBe(true);
    expect(/<li[^>]*data-rail-stop="reviewing"[^>]*aria-current="step"/.test(html)).toBe(true);
    expect(/<li[^>]*data-rail-stop="claimed"[^>]*data-state="done"/.test(html)).toBe(true);
  });

  test('draws a blocked run at the stop it was blocked from', () => {
    const html = render(makeRun({ phase: 'blocked', blockedFrom: 'reviewing' }));

    expect(/<li[^>]*data-rail-stop="reviewing"[^>]*data-state="blocked"/.test(html)).toBe(true);
    expect(/<li[^>]*data-rail-stop="reviewing"[^>]*aria-current="step"/.test(html)).toBe(true);
    expect(/<li[^>]*data-rail-stop="verifying"[^>]*data-state="pending"/.test(html)).toBe(true);
  });

  test('shows a finished run with every stop complete', () => {
    const html = render(makeRun({ phase: 'done' }));

    expect(html).not.toContain('data-state="pending"');
    expect(html).toContain('data-rail-stop="mr-open"');
  });
});
