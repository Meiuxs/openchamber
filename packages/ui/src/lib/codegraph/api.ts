import { runtimeFetch } from '../runtime-fetch';
import type { CodeGraphDecision, CodeGraphStatus } from './types';

const BASE_PATH = '/api/codegraph';

const readJson = async <T>(response: Response): Promise<T> => {
  if (!response.ok) throw new Error(`CodeGraph request failed: ${response.status}`);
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
