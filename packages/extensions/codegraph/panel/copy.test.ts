import { describe, expect, test } from 'bun:test';

import { COPY } from './copy';

const INSTALL_COMMAND = 'npm install -g @colbymchenry/codegraph';

describe('code graph panel copy', () => {
  for (const [locale, copy] of Object.entries(COPY)) {
    test(`${locale} points at the managed install and keeps the manual command`, () => {
      expect(copy.noCliHint).toContain(INSTALL_COMMAND);
      expect(copy.noCliHint.toLowerCase()).toContain('openchamber');
      if (locale !== 'en') expect(copy.noCliHint).not.toBe(COPY.en.noCliHint);
    });

    test(`${locale} explains an unsupported Node runtime`, () => {
      expect(copy.nodeUnsupported.length).toBeGreaterThan(0);
      expect(copy.nodeUnsupportedHint).toContain('20–24');
    });
  }
});
