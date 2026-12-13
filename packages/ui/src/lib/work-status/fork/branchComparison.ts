import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';
import { getRuntimeKey } from '@/lib/runtime-switch';

export type BranchComparison = {
  base: string | null;
  ahead: number | null;
  behind: number | null;
};

export type BranchComparisonInput = {
  directory: string;
  branch: string;
  base: string | null;
};

type BranchComparisonReader = (input: BranchComparisonInput) => Promise<BranchComparison>;

const responseSchema = z.object({
  base: z.string().nullable(),
  ahead: z.number().int().nonnegative().nullable(),
  behind: z.number().int().nonnegative().nullable(),
});

const CACHE_TTL_MS = 30_000;

const cache = new Map<string, { at: number; value: BranchComparison }>();
const inFlight = new Map<string, Promise<BranchComparison>>();

const comparisonKey = ({ directory, branch, base }: BranchComparisonInput): string =>
  JSON.stringify([getRuntimeKey(), directory, branch, base]);

const readFromServer: BranchComparisonReader = async ({ directory, branch, base }) => {
  const query = base ? { directory, branch, base } : { directory, branch };
  const response = await runtimeFetch('/api/git/branch-comparison', { directory, query });
  if (!response.ok) {
    throw new Error(`Branch comparison failed with status ${response.status}`);
  }
  return responseSchema.parse(await response.json());
};

export const readBranchComparison = async (
  input: BranchComparisonInput,
  reader: BranchComparisonReader = readFromServer,
  force = false,
): Promise<BranchComparison> => {
  const key = comparisonKey(input);
  const cached = force ? undefined : cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async (): Promise<BranchComparison> => {
    const value = await reader(input);
    cache.set(key, { at: Date.now(), value });
    return value;
  })();

  inFlight.set(key, request);
  try {
    return await request;
  } finally {
    inFlight.delete(key);
  }
};
