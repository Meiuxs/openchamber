import { z } from 'zod';

import type { CodeGraphRuntimePayload } from './types';

export type CodeGraphStatusEvent = { type: 'codegraph-status'; directory: string };

export type CodeGraphRuntimeEvent = { type: 'codegraph-runtime'; payload: CodeGraphRuntimePayload };

const codeGraphStatusSchema = z.object({ directory: z.string().min(1) });

const codeGraphRuntimeSchema = z.object({
  runtime: z.object({ found: z.boolean() }).passthrough(),
  install: z.object({ state: z.string() }).passthrough(),
  npm: z.object({ found: z.boolean() }).passthrough(),
  managed: z.object({ activeVersion: z.string().nullable() }).passthrough(),
  policy: z.object({ installAllowed: z.boolean() }).passthrough(),
}).passthrough();

type EventEnvelope = { type: string; properties: unknown };

export const dispatchCodeGraphStatusEvent = (
  envelope: EventEnvelope,
  emit: (event: CodeGraphStatusEvent) => void,
): boolean => {
  if (envelope.type !== 'openchamber:codegraph-status') return false;
  const parsed = codeGraphStatusSchema.safeParse(envelope.properties);
  if (parsed.success) emit({ type: 'codegraph-status', directory: parsed.data.directory });
  return true;
};

export const dispatchCodeGraphRuntimeEvent = (
  envelope: EventEnvelope,
  emit: (event: CodeGraphRuntimeEvent) => void,
): boolean => {
  if (envelope.type !== 'openchamber:codegraph-runtime') return false;
  const parsed = codeGraphRuntimeSchema.safeParse(envelope.properties);
  if (!parsed.success) return true;
  // SAFETY: the schema checks the five envelope fields and passes the rest through; the server sends the full payload.
  emit({ type: 'codegraph-runtime', payload: parsed.data as CodeGraphRuntimePayload });
  return true;
};
