import { z } from 'zod';

import type { Copy } from './copy';

const symbolSchema = z.object({ name: z.string(), kind: z.string(), filePath: z.string(), startLine: z.number().optional() });
export const statusSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    availability: z.enum(['ready', 'not-indexed', 'no-cli', 'node-unsupported']).optional(),
    version: z.string().optional(),
    initialized: z.boolean(),
    reason: z.string().optional(),
    nodeCount: z.number().optional(),
    fileCount: z.number().optional(),
    edgeCount: z.number().optional(),
  }),
});
export const querySchema = z.object({
  ok: z.literal(true),
  data: z.array(z.object({
    name: z.string(), kind: z.string(), filePath: z.string(), startLine: z.number(),
    endLine: z.number().nullable(), signature: z.string().nullable(), isExported: z.boolean(), language: z.string().nullable(),
  })),
});
export const graphSchema = z.object({
  ok: z.literal(true),
  data: z.object({ symbol: z.string(), callers: z.array(symbolSchema), callees: z.array(symbolSchema) }),
});
export const impactSchema = z.object({
  ok: z.literal(true),
  data: z.object({ symbol: z.string(), depth: z.number(), nodeCount: z.number(), edgeCount: z.number(), affected: z.array(symbolSchema) }),
});
export const nodeSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    node: symbolSchema.nullable(),
    source: z.string().nullable(),
    callers: z.array(symbolSchema),
    callees: z.array(symbolSchema),
  }),
});
export const filesSchema = z.object({
  ok: z.literal(true),
  data: z.array(z.object({ path: z.string(), language: z.string().optional(), nodeCount: z.number().optional() })),
});
export const cyclesSchema = z.object({
  ok: z.literal(true),
  data: z.object({ cycles: z.array(z.array(z.string())) }),
});
export const failureSchema = z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) });

export type SymbolNode = z.infer<typeof symbolSchema>;
export type Hit = z.infer<typeof querySchema>['data'][number];
export type Graph = z.infer<typeof graphSchema>['data'];
export type Impact = z.infer<typeof impactSchema>['data'];
export type Selected = { name: string; kind: string; filePath: string; startLine?: number; signature?: string | null };
export type View = 'calls' | 'impact';
export type PanelView = 'symbols' | 'files' | 'cycles';
export type Availability = 'ready' | 'not-indexed' | 'no-cli' | 'node-unsupported';
export type TestsChoice = 'include' | 'exclude' | 'only';

export type FailureDetail = { code: string; message: string };

export const errorFailure = (text: string | null): FailureDetail | null => {
  if (!text) return null;
  try {
    const parsed = failureSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.error : null;
  } catch {
    return null;
  }
};

export const errorMessage = (text: string | null): string | null => errorFailure(text)?.message ?? null;

export const failureText = (text: string | null, copy: Copy): string | null => {
  const failure = errorFailure(text);
  if (!failure) return null;
  if (failure.code === 'node-unsupported') return copy.nodeUnsupportedHint;
  if (failure.code === 'no-cli') return copy.noCliHint;
  if (failure.code === 'not-indexed') return copy.noIndexHint;
  return failure.message || copy.failed;
};

export const createLatestOnly = () => {
  let latest = 0;
  return {
    start: () => {
      latest += 1;
      return latest;
    },
    isCurrent: (run: number) => run === latest,
  };
};
