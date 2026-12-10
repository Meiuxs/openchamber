import { z } from 'zod';

import { SHARED_RESERVED_PROVIDER_IDS } from '@/lib/source-control/providers/descriptor';
import type { TrackerAuthMethod, TrackerDescriptor } from './types';

const RESERVED_TRACKER_IDS: ReadonlySet<string> = new Set(SHARED_RESERVED_PROVIDER_IDS);

export const trackerProviderIdSchema = z.string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .refine((id) => !RESERVED_TRACKER_IDS.has(id), { message: 'Reserved tracker id' });

const compiles = (source: string): boolean => {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
};

const patternSchema = z.string().min(1).max(2_048).refine(compiles);

const flag = z.boolean().catch(false);

export const TRACKER_URL_PATTERNS_MAX = 512;

const descriptorSchema = z.object({
  id: trackerProviderIdSchema,
  name: z.string().min(1).max(64),
  authMethods: z.array(z.string()).transform((methods) => methods.filter((method): method is TrackerAuthMethod => (
    method === 'oauth' || method === 'token'
  ))),
  capabilities: z.object({
    multipleAccounts: flag,
    stateUpdate: flag,
    children: flag,
    labels: flag,
    priority: flag,
    feature: flag,
    blockers: flag,
    assignee: flag,
    fields: flag,
    filters: z.object({ people: flag, priority: flag, saved: flag }).catch({ people: false, priority: false, saved: false }),
    projectMapping: flag,
    sessionComments: flag,
    comments: flag,
    hostAccess: flag,
    // Older servers did not say, and a link to a page nobody serves is worse
    // than an in-app one: a silent server reads as "not navigable".
    externalUrl: flag,
    // An older server does not say whether a state's name is a slug or a word:
    // read as "a word", since translating a name someone wrote is the worse
    // mistake (the cost is Local's slugs stay English until the server ships).
    translatedStates: flag,
    containersAreProjects: flag,
    // An older server's descriptor carries neither key; a missing key is off.
    create: flag,
    edit: flag,
    delete: flag,
    itemComments: flag,
  }),
  stateFilters: z.array(z.string().min(1).max(32)).max(32),
  urlPatterns: z.array(z.object({
    host: z.string().min(1).max(256),
    path: patternSchema,
    query: z.object({ name: z.string().min(1).max(64) }).optional().catch(undefined),
    origin: z.string().min(1).max(2_048).optional().catch(undefined),
  }).nullable().catch(null))
    .max(TRACKER_URL_PATTERNS_MAX)
    .transform((patterns) => patterns.filter((pattern): pattern is { host: string; path: string; query?: { name: string }; origin?: string } => pattern !== null)),
  identifierPattern: patternSchema,
}) satisfies z.ZodType<TrackerDescriptor>;

export const trackerDescriptorListSchema = z.array(descriptorSchema.nullable().catch(null)).transform((list) => {
  const seen = new Set<string>();
  const descriptors: TrackerDescriptor[] = [];
  for (const descriptor of list) {
    if (!descriptor || seen.has(descriptor.id)) continue;
    seen.add(descriptor.id);
    descriptors.push(descriptor);
  }
  return descriptors;
});

const unknownDescriptors = new Map<string, TrackerDescriptor>();

export const unknownTrackerDescriptor = (id: string): TrackerDescriptor => {
  const cached = unknownDescriptors.get(id);
  if (cached) return cached;
  const descriptor: TrackerDescriptor = {
    id,
    name: id,
    authMethods: [],
    capabilities: {
      multipleAccounts: false,
      stateUpdate: false,
      children: false,
      labels: false,
      priority: false,
      feature: false,
      blockers: false,
      assignee: false,
      fields: false,
      filters: { people: false, priority: false, saved: false },
      projectMapping: false,
      sessionComments: false,
      comments: false,
      hostAccess: false,
      externalUrl: false,
      translatedStates: false,
      containersAreProjects: false,
    },
    stateFilters: ['open', 'all'],
    urlPatterns: [],
    identifierPattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
  };
  unknownDescriptors.set(id, descriptor);
  return descriptor;
};
