import { describe, expect, test } from 'bun:test';

import { COPY } from './copy';

const INSTALL_COMMAND = 'npm install -g @colbymchenry/codegraph';

describe('code graph panel copy', () => {
  for (const [locale, copy] of Object.entries(COPY)) {
    test(`${locale} points at the install command instead of a settings page`, () => {
      expect(copy.noCliHint).toContain(INSTALL_COMMAND);
      expect(copy.noCliHint.toLowerCase()).not.toContain('openchamber');
    });
  }
});
