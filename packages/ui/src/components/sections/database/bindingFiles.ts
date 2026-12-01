import { runtimeFetch } from '@/lib/runtime-fetch';
import {
  DBHUB_NAME_PREFIX,
  bindingNameOf,
  bindingSlugOf,
  buildDbhubToml,
  summarizeDbhubError,
  type DbBindingSpec,
} from '@/lib/db-bindings/dsn';

export type TestState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'ok'; detail: string }
  | { kind: 'error'; detail: string };

export const runTestConnection = async (
  spec: DbBindingSpec,
  directory: string | null,
): Promise<Extract<TestState, { kind: 'ok' | 'error' }>> => {
  try {
    const response = await runtimeFetch('/api/db/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(directory ? { 'x-opencode-directory': directory } : {}),
      },
      body: JSON.stringify({ toml: buildDbhubToml(spec), dbhubVersion: spec.dbhubVersion }),
    });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; detail?: string; error?: string }
      | null;
    if (response.ok && payload?.ok) {
      return { kind: 'ok', detail: payload.detail ?? '' };
    }
    return { kind: 'error', detail: summarizeDbhubError(payload?.error ?? `HTTP ${response.status}`) };
  } catch (error) {
    return { kind: 'error', detail: summarizeDbhubError(error instanceof Error ? error.message : String(error)) };
  }
};

export const writeBindingToml = async (
  spec: DbBindingSpec,
  directory: string | null,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
  const alias = bindingNameOf(spec.alias).slice(DBHUB_NAME_PREFIX.length);
  const response = await runtimeFetch('/api/db/binding', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(directory ? { 'x-opencode-directory': directory } : {}),
    },
    body: JSON.stringify({ alias, toml: buildDbhubToml(spec) }),
  });
  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; path?: string; error?: string }
    | null;
  if (response.ok && payload?.ok && payload.path) return { ok: true, path: payload.path };
  return { ok: false, error: payload?.error ?? `HTTP ${response.status}` };
};

export const removeBindingToml = async (aliasOrName: string, directory: string | null): Promise<void> => {
  const slug = bindingSlugOf(aliasOrName);
  await runtimeFetch(`/api/db/binding?alias=${encodeURIComponent(slug)}`, {
    method: 'DELETE',
    headers: directory ? { 'x-opencode-directory': directory } : {},
  }).catch(() => undefined);
};
