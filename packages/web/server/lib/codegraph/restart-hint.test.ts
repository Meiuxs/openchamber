import { describe, expect, it } from 'vitest';

import { codeGraphRestartHint } from './restart-hint.js';

describe('codeGraphRestartHint', () => {
  it('asks the user to restart when OpenChamber does not own the process', () => {
    expect(codeGraphRestartHint({ external: true, skipStart: false })).toContain('Restart OpenCode');
    expect(codeGraphRestartHint({ external: false, skipStart: true })).toContain('Restart OpenCode');
  });

  it('stays silent when OpenChamber restarts the process itself', () => {
    expect(codeGraphRestartHint({ external: false, skipStart: false })).toBeNull();
  });
});
