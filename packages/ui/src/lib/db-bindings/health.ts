export type DbHealthKind = 'config' | 'connection' | 'startup' | 'timeout';

/** Where the result came from: an explicit probe, a real query, or a dialog test. */
export type DbHealthSource = 'probe' | 'execute' | 'test';

export interface DbHealthEntry {
  ok: boolean;
  kind?: DbHealthKind;
  error?: string;
  /** Handshake detail of a successful probe, e.g. "dbhub 2.2.0". */
  detail?: string;
  at: number;
  source: DbHealthSource;
}

/** A probe is a real dbhub process plus a database connection; keep it rare. */
export const DB_HEALTH_TTL_MS = 60_000;

export const healthKeyOf = (directory: string | null, bindingId: string): string =>
  `${directory ?? ''}::${bindingId}`;

export const sharedHealthKeyOf = (slug: string): string => healthKeyOf(null, `shared:${slug}`);

export const isHealthFresh = (
  entry: DbHealthEntry | undefined,
  now: number = Date.now(),
  ttl: number = DB_HEALTH_TTL_MS,
): boolean => {
  if (!entry) return false;
  const age = now - entry.at;
  return age >= 0 && age < ttl;
};

const isDbHealthKind = (value: unknown): value is DbHealthKind =>
  value === 'config' || value === 'connection' || value === 'startup' || value === 'timeout';

export const parseHealthResponse = (
  status: number,
  payload: unknown,
  source: DbHealthSource,
  at: number = Date.now(),
): DbHealthEntry => {
  const body = payload !== null && typeof payload === 'object'
    ? payload as Record<string, unknown>
    : null;
  if (status >= 200 && status < 300 && body?.ok === true) {
    const detail = typeof body.detail === 'string' && body.detail.trim() !== '' ? body.detail : undefined;
    return {
      ok: true,
      at,
      source,
      ...(detail ? { detail } : {}),
    };
  }
  const error = typeof body?.error === 'string' && body.error.trim() !== ''
    ? body.error
    : `HTTP ${status}`;
  const kind = isDbHealthKind(body?.kind) ? body.kind : undefined;
  return {
    ok: false,
    error,
    at,
    source,
    ...(kind ? { kind } : {}),
  };
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const failedEntry = (error: unknown, source: DbHealthSource, at: number): DbHealthEntry => ({
  ok: false,
  error: error instanceof Error ? error.message : String(error),
  at,
  source,
});

/** Probe one project binding through its v2 route. */
export const probeBindingHealth = async (
  fetchImpl: FetchLike,
  input: { directory: string; bindingId: string },
  at: number = Date.now(),
): Promise<DbHealthEntry> => {
  try {
    const response = await fetchImpl(`/api/db/v2/bindings/${encodeURIComponent(input.bindingId)}/probe`, {
      method: 'POST',
      headers: { 'x-opencode-directory': input.directory },
    });
    const payload = await response.json().catch(() => null);
    return parseHealthResponse(response.status, payload, 'probe', at);
  } catch (error) {
    return failedEntry(error, 'probe', at);
  }
};

export const sharedSlugOf = (definition: string | { slug?: string; alias?: string }): string =>
  typeof definition === 'string' ? definition : (definition.slug ?? definition.alias ?? '');

export const probeSharedHealth = async (
  fetchImpl: FetchLike,
  definition: string | { slug?: string; alias?: string },
  at: number = Date.now(),
): Promise<DbHealthEntry> => {
  try {
    const slug = sharedSlugOf(definition);
    const response = await fetchImpl(`/api/db/v2/shared/${encodeURIComponent(slug)}/probe`, {
      method: 'POST',
    });
    const payload = await response.json().catch(() => null);
    return parseHealthResponse(response.status, payload, 'probe', at);
  } catch (error) {
    return failedEntry(error, 'probe', at);
  }
};

/** Run `run` over `items` with at most `limit` probes in flight. */
export const probeInBatches = async <T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<unknown>,
): Promise<void> => {
  const size = Math.max(1, Math.floor(limit));
  let index = 0;
  const worker = async (): Promise<void> => {
    while (index < items.length) {
      const item = items[index];
      index += 1;
      if (item === undefined) continue;
      await run(item).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
};
