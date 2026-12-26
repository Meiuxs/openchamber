import { z } from 'zod';

import { errorTextOf, type FetchLike } from './api';

export type SshProbeLayer = 'ssh' | 'db' | 'unknown';

export interface SshProbeCheck {
  name: string;
  ok: boolean;
  code?: string;
  detail?: string;
}

export interface SshProbeResult {
  ok: boolean;
  detail?: string;
  error?: string;
  kind?: string;
  layer?: SshProbeLayer;
  checks?: SshProbeCheck[];
}

const checkSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  code: z.string().optional(),
  detail: z.string().optional(),
});

const sshProbePayloadSchema = z.object({
  ok: z.boolean(),
  detail: z.string().optional(),
  error: z.string().optional(),
  kind: z.string().optional(),
  layer: z.enum(['ssh', 'db', 'unknown']).optional(),
  checks: z.array(checkSchema).optional(),
});

export const parseSshProbePayload = (status: number, payload: unknown): SshProbeResult => {
  const parsed = sshProbePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    return {
      ok: false,
      error: payload && typeof payload === 'object' && 'error' in payload && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `HTTP ${status}`,
    };
  }
  const data = parsed.data;
  const body = status >= 200 && status < 300 && data.ok;
  if (body) {
    const result: SshProbeResult = { ok: true };
    if (data.detail !== undefined) result.detail = data.detail;
    if (data.layer) result.layer = data.layer;
    if (data.checks) result.checks = data.checks;
    return result;
  }
  const result: SshProbeResult = {
    ok: false,
    error: data.error ?? (payload ? errorTextOf({ status } as Response, payload) : `HTTP ${status}`),
  };
  if (data.kind) result.kind = data.kind;
  if (data.layer) result.layer = data.layer;
  if (data.checks) result.checks = data.checks;
  return result;
};

const probeRequest = async (
  fetchImpl: FetchLike,
  url: string,
  headers?: Headers,
): Promise<SshProbeResult> => {
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      ...(headers ? { headers } : {}),
    });
    const payload = await response.json().catch(() => null);
    return parseSshProbePayload(response.status, payload);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

/** Probe a saved project binding over SSH; the server uses its stored SSH config. */
export const probeBindingSsh = async (
  fetchImpl: FetchLike,
  input: { directory: string; bindingId: string },
): Promise<SshProbeResult> => {
  const headers = new Headers();
  headers.set('x-opencode-directory', input.directory);
  return await probeRequest(
    fetchImpl,
    `/api/db/v2/bindings/${encodeURIComponent(input.bindingId)}/ssh-probe`,
    headers,
  );
};

/** Probe a saved shared definition over SSH. */
export const probeSharedSsh = async (
  fetchImpl: FetchLike,
  slug: string,
): Promise<SshProbeResult> =>
  await probeRequest(fetchImpl, `/api/db/v2/shared/${encodeURIComponent(slug)}/ssh-probe`);
