import type { TerminalAPI, TerminalShell } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';

export type AvailableTerminalShells = ReadonlySet<TerminalShell> | null;

const availability = new Map<string, Promise<AvailableTerminalShells>>();

const requestShells = (terminal: TerminalAPI): Promise<AvailableTerminalShells> => {
  if (!terminal.listShells) return Promise.resolve(null);
  try {
    return terminal.listShells().then(
      (shells) => new Set(shells.map((shell) => shell.id)),
      () => null,
    );
  } catch {
    return Promise.resolve(null);
  }
};

export const loadTerminalShells = (terminal: TerminalAPI, runtimeKey = getRuntimeKey()): Promise<AvailableTerminalShells> => {
  const cached = availability.get(runtimeKey);
  if (cached) return cached;
  const pending = requestShells(terminal);
  availability.set(runtimeKey, pending);
  return pending;
};

export const shellIsAvailable = (available: AvailableTerminalShells, shell: TerminalShell): boolean => (
  shell === 'auto' || available === null || available.has(shell)
);
