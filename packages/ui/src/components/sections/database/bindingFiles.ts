import { runtimeFetch } from '@/lib/runtime-fetch';
import { probeBindingHealth, probeSharedHealth } from '@/lib/db-bindings/health';
import { summarizeDbhubError } from '@/lib/db-bindings/dsn';

export type TestState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'ok'; detail: string }
  | { kind: 'error'; detail: string };

const toTestState = (entry: { ok: boolean; detail?: string; error?: string }): TestState =>
  entry.ok
    ? { kind: 'ok', detail: entry.detail ?? '' }
    : { kind: 'error', detail: summarizeDbhubError(entry.error ?? '') };

/** Probe an existing project binding through its v2 route. */
export const runBindingTest = async (input: {
  directory: string | null;
  bindingId: string;
}): Promise<Extract<TestState, { kind: 'ok' | 'error' }>> => {
  if (!input.directory) return { kind: 'error', detail: 'A project directory is required' };
  const entry = await probeBindingHealth(runtimeFetch, {
    directory: input.directory,
    bindingId: input.bindingId,
  });
  return toTestState(entry) as Extract<TestState, { kind: 'ok' | 'error' }>;
};

/** Probe an existing shared definition through its v2 route. */
export const runSharedTest = async (
  slug: string,
): Promise<Extract<TestState, { kind: 'ok' | 'error' }>> => {
  const entry = await probeSharedHealth(runtimeFetch, slug);
  return toTestState(entry) as Extract<TestState, { kind: 'ok' | 'error' }>;
};
