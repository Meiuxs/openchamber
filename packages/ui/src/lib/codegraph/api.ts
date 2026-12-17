import { z } from 'zod';

import { runtimeFetch } from '../runtime-fetch';
import type { CodeGraphDecision, CodeGraphRuntimePayload, CodeGraphStatus } from './types';

const BASE_PATH = '/api/codegraph';
const errorBodySchema = z.object({ error: z.object({ message: z.string() }) });

const readJson = async <T>(response: Response): Promise<T> => {
  if (!response.ok) {
    let message: string | null = null;
    try {
      const parsed = errorBodySchema.safeParse(await response.json());
      if (parsed.success) message = parsed.data.error.message.trim() || null;
    } catch {
      message = null;
    }
    const status = String(response.status);
    const fallback = `CodeGraph request failed: ${status}`;
    throw new Error(!message ? fallback : message.includes(status) ? message : `${message} (HTTP ${status})`);
  }
  // SAFETY: each caller names the exact CodeGraphStatus shape these routes return.
  return await response.json() as T;
};

export const fetchCodeGraphStatus = async (directory: string): Promise<CodeGraphStatus> => {
  const query = new URLSearchParams({ directory }).toString();
  return readJson<CodeGraphStatus>(await runtimeFetch(`${BASE_PATH}/status?${query}`, { method: 'GET' }));
};

export const requestCodeGraphIndex = async (directory: string, targets: string[]): Promise<CodeGraphStatus> => {
  const response = await runtimeFetch(`${BASE_PATH}/index`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory, targets }),
  });
  return readJson<CodeGraphStatus>(response);
};

export const saveCodeGraphDecision = async (directory: string, decision: CodeGraphDecision): Promise<CodeGraphStatus> => {
  const response = await runtimeFetch(`${BASE_PATH}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory, decision }),
  });
  return readJson<CodeGraphStatus>(response);
};

type JsonBody = Record<string, string | boolean>;

type CodeGraphInstallStart = {
  jobId: string;
  state: 'installing';
  version: string;
  registry: { url: string | null; source: string };
};

type CodeGraphCancelResult = { state: 'cancelled' | 'installing' | 'idle' };

type CodeGraphUninstallResult = Pick<CodeGraphRuntimePayload, 'runtime' | 'managed'>;

const postJson = async <T>(path: string, body: JsonBody): Promise<T> => {
  const response = await runtimeFetch(`${BASE_PATH}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return readJson<T>(response);
};

export const fetchCodeGraphRuntime = async (): Promise<CodeGraphRuntimePayload> => {
  return readJson<CodeGraphRuntimePayload>(await runtimeFetch(`${BASE_PATH}/runtime`, { method: 'GET' }));
};

export const requestCodeGraphReindex = (directory: string, root: string): Promise<CodeGraphStatus> => {
  return postJson<CodeGraphStatus>('/reindex', { directory, root });
};

export const requestCodeGraphCleanup = (directory: string, root: string): Promise<CodeGraphStatus> => {
  return postJson<CodeGraphStatus>('/cleanup', { directory, root, confirm: true });
};

export const requestCodeGraphInstall = (version?: string): Promise<CodeGraphInstallStart> => {
  return postJson<CodeGraphInstallStart>('/install', version ? { version } : {});
};

export const cancelCodeGraphInstall = (): Promise<CodeGraphCancelResult> => {
  return postJson<CodeGraphCancelResult>('/install/cancel', {});
};

export const requestCodeGraphUninstall = (version?: string): Promise<CodeGraphUninstallResult> => {
  return postJson<CodeGraphUninstallResult>('/uninstall', version ? { version } : {});
};
