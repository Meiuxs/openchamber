import type { HostClient, JsonValue } from '@openchamber/sdk';
import { z } from 'zod';

import type { GuestProject } from '@openchamber/sdk';
import type { Availability } from './contracts';

export type IndexState = {
  availability: Availability;
  initialized: boolean;
  version: string | null;
  nodeCount: number;
  fileCount: number;
  reason: string | null;
};

export type StatusCacheEntry = { state: IndexState; at: number };

export const STATUS_TTL_MS = 5 * 60_000;
export const PROJECTS_STORAGE_KEY = 'projects';

const cachedStatusSchema = z.object({
  availability: z.enum(['ready', 'not-indexed', 'no-cli', 'node-unsupported']).optional(),
  version: z.string().nullable().optional(),
  initialized: z.boolean(),
  nodeCount: z.number(),
  fileCount: z.number(),
  reason: z.string().nullable(),
  at: z.number(),
});

const cachedProjectsSchema = z.array(z.object({ id: z.string(), name: z.string(), directory: z.string() }));

const statusStorageKey = (dir: string) => `status:${dir}`;

type PanelStorage = Pick<HostClient['storage'], 'get' | 'set'>;

export const createPanelCache = (storage: PanelStorage) => {
  const statusCache = new Map<string, StatusCacheEntry>();

  const saveStatus = (dir: string, state: IndexState) => {
    const entry = { state, at: Date.now() };
    statusCache.set(dir, entry);
    const stored: JsonValue = { ...state, at: entry.at };
    void storage.set(statusStorageKey(dir), stored).catch(() => {});
  };

  const hydrateStatus = async (dir: string): Promise<StatusCacheEntry | null> => {
    const memory = statusCache.get(dir);
    if (memory) return memory;
    try {
      const parsed = cachedStatusSchema.safeParse(await storage.get(statusStorageKey(dir)));
      if (!parsed.success) return null;
      const entry = {
        state: {
          availability: parsed.data.availability ?? (parsed.data.initialized ? 'ready' : 'not-indexed'),
          version: parsed.data.version ?? null,
          initialized: parsed.data.initialized,
          nodeCount: parsed.data.nodeCount,
          fileCount: parsed.data.fileCount,
          reason: parsed.data.reason,
        },
        at: parsed.data.at,
      };
      statusCache.set(dir, entry);
      return entry;
    } catch {
      return null;
    }
  };

  const hydrateProjects = async (): Promise<GuestProject[]> => {
    try {
      const parsed = cachedProjectsSchema.safeParse(await storage.get(PROJECTS_STORAGE_KEY));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  };

  const saveProjects = (projects: GuestProject[]) => {
    const stored: JsonValue = projects.map((project) => ({
      id: project.id,
      name: project.name,
      directory: project.directory,
    }));
    void storage.set(PROJECTS_STORAGE_KEY, stored).catch(() => {});
  };

  return {
    memory: (dir: string) => statusCache.get(dir),
    saveStatus,
    hydrateStatus,
    hydrateProjects,
    saveProjects,
  };
};
