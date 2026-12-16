import { z } from 'zod';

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

const testPayloadSchema = z.object({
  ok: z.boolean().optional(),
  detail: z.string().optional(),
  error: z.string().optional(),
});
const writePayloadSchema = z.object({
  ok: z.boolean().optional(),
  path: z.string().optional(),
  error: z.string().optional(),
});
const removePayloadSchema = z.object({
  ok: z.boolean().optional(),
  removed: z.boolean().optional(),
  error: z.string().optional(),
});

const jsonHeaders = (directory: string | null): Headers => {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (directory) headers.set('x-opencode-directory', directory);
  return headers;
};

const directoryHeaders = (directory: string | null): Headers => {
  const headers = new Headers();
  if (directory) headers.set('x-opencode-directory', directory);
  return headers;
};

export const runTestConnection = async (
  spec: DbBindingSpec,
  directory: string | null,
): Promise<Extract<TestState, { kind: 'ok' | 'error' }>> => {
  try {
    const response = await runtimeFetch('/api/db/test', {
      method: 'POST',
      headers: jsonHeaders(directory),
      body: JSON.stringify({ toml: buildDbhubToml(spec), dbhubVersion: spec.dbhubVersion }),
    });
    const payload = testPayloadSchema.safeParse(await response.json().catch(() => null));
    if (response.ok && payload.success && payload.data.ok) {
      return { kind: 'ok', detail: payload.data.detail ?? '' };
    }
    const error = payload.success && payload.data.error ? payload.data.error : `HTTP ${response.status}`;
    return { kind: 'error', detail: summarizeDbhubError(error) };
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
    headers: jsonHeaders(directory),
    body: JSON.stringify({ alias, toml: buildDbhubToml(spec) }),
  });
  const payload = writePayloadSchema.safeParse(await response.json().catch(() => null));
  if (response.ok && payload.success && payload.data.ok && payload.data.path) {
    return { ok: true, path: payload.data.path };
  }
  const error = payload.success && payload.data.error ? payload.data.error : `HTTP ${response.status}`;
  return { ok: false, error };
};

export const removeBindingToml = async (
  aliasOrName: string,
  directory: string | null,
): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
  const slug = bindingSlugOf(aliasOrName);
  try {
    const response = await runtimeFetch(`/api/db/binding?alias=${encodeURIComponent(slug)}`, {
      method: 'DELETE',
      headers: directoryHeaders(directory),
    });
    const payload = removePayloadSchema.safeParse(await response.json().catch(() => null));
    if (response.ok && payload.success && payload.data.ok === true) {
      return { ok: true, removed: payload.data.removed !== false };
    }
    const error = payload.success && payload.data.error ? payload.data.error : `HTTP ${response.status}`;
    return { ok: false, error };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};
