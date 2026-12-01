import { describe, expect, test } from 'bun:test';

import type { TerminalAPI, TerminalShell, TerminalShellOption } from '@/lib/api/types';

import { loadTerminalShells, shellIsAvailable } from './terminalShellAvailability';

const terminal = (listShells?: () => Promise<TerminalShellOption[]>): TerminalAPI => ({
  listShells,
  createSession: async () => { throw new Error('unused'); },
  connect: () => ({ close: () => {} }),
  sendInput: async () => {},
  resize: async () => {},
  close: async () => {},
});

describe('shellIsAvailable', () => {
  test('a listed shell is available, and an unknown listing keeps every shell available', () => {
    const listed = new Set<TerminalShell>(['cmd', 'powershell']);

    expect(shellIsAvailable(listed, 'cmd')).toBe(true);
    expect(shellIsAvailable(listed, 'powershell')).toBe(true);
    expect(shellIsAvailable(listed, 'bash')).toBe(false);
    expect(shellIsAvailable(listed, 'auto')).toBe(true);
    expect(shellIsAvailable(null, 'bash')).toBe(true);
  });
});

describe('loadTerminalShells', () => {
  test('asks the runtime once per key and shares the answer', async () => {
    let calls = 0;
    const runtime = terminal(async () => {
      calls += 1;
      return [{ id: 'cmd', name: 'Command Prompt', supportsLogin: false }];
    });

    const first = await loadTerminalShells(runtime, 'runtime-one');
    const second = await loadTerminalShells(runtime, 'runtime-one');

    expect(calls).toBe(1);
    expect(first).toBe(second);
    expect(first?.has('cmd')).toBe(true);
  });

  test('a failing listing and a runtime without the route stay unknown', async () => {
    const failing = terminal(async () => { throw new Error('offline'); });

    expect(await loadTerminalShells(failing, 'runtime-two')).toBeNull();
    expect(await loadTerminalShells(terminal(), 'runtime-three')).toBeNull();
  });
});
