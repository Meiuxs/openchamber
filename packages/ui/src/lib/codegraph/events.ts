import { z } from 'zod';

export type CodeGraphStatusEvent = { type: 'codegraph-status'; directory: string };

const codeGraphStatusSchema = z.object({ directory: z.string().min(1) });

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
