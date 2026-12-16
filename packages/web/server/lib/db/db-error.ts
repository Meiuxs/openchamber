import { z } from 'zod';

const codeSchema = z.object({ code: z.string() });
const statusSchema = z.object({ status: z.number() });

export const errorCodeOf = (cause: unknown): string | undefined => {
  const parsed = codeSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : undefined;
};

export const errorStatusOf = (cause: unknown): number | undefined => {
  const parsed = statusSchema.safeParse(cause);
  return parsed.success ? parsed.data.status : undefined;
};
