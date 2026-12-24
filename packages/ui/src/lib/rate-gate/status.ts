import { z } from 'zod';

const waitingSchema = z.object({
  sessionId: z.string().min(1),
  retryAt: z.number(),
  kind: z.string().optional(),
  requestKey: z.string().optional(),
  position: z.number().optional(),
  priority: z.boolean().optional(),
  owner: z.boolean().optional(),
});

const ownerSchema = z.object({
  sessionId: z.string().min(1),
  kind: z.string().optional(),
  acquiredAt: z.number(),
  leaseUntil: z.number(),
  holdUntil: z.number().optional(),
});

const accountSchema = z.object({
  key: z.string().min(1),
  label: z.string().nullable(),
  providerIds: z.array(z.string()),
  used: z.number(),
  limit: z.number(),
  remaining: z.number(),
  resetAt: z.number(),
  limitedUntil: z.number().nullable(),
  authoritative: z.boolean(),
  waiting: z.array(waitingSchema),
  owner: ownerSchema.nullable().optional(),
});

export const rateGateStatusSchema = z.object({
  enabled: z.boolean(),
  requests: z.number(),
  windowMinutes: z.number(),
  gateways: z.array(z.string()),
  caps: z.object({
    requests: z.number().nullable(),
    windowMinutes: z.number().nullable(),
  }),
  accounts: z.array(accountSchema),
});

export type RateGateWaitingEntry = z.infer<typeof waitingSchema>;
export type RateGateAccount = z.infer<typeof accountSchema>;
export type RateGateStatus = z.infer<typeof rateGateStatusSchema>;
