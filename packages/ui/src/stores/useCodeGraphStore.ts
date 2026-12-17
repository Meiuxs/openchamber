import { create } from 'zustand';

import {
  cancelCodeGraphInstall,
  fetchCodeGraphRuntime,
  fetchCodeGraphStatus,
  requestCodeGraphCleanup,
  requestCodeGraphIndex,
  requestCodeGraphInstall,
  requestCodeGraphReindex,
  requestCodeGraphUninstall,
  saveCodeGraphDecision,
} from '@/lib/codegraph/api';
import type {
  CodeGraphDecision,
  CodeGraphInstallInfo,
  CodeGraphManagedInfo,
  CodeGraphNpmInfo,
  CodeGraphPolicyInfo,
  CodeGraphRuntimeInfo,
  CodeGraphRuntimePayload,
  CodeGraphStatus,
} from '@/lib/codegraph/types';

type CodeGraphStore = {
  statusByDirectory: Record<string, CodeGraphStatus>;
  runtime: CodeGraphRuntimeInfo | null;
  install: CodeGraphInstallInfo | null;
  npm: CodeGraphNpmInfo | null;
  managed: CodeGraphManagedInfo | null;
  policy: CodeGraphPolicyInfo | null;
  actionError: string | null;
  applyStatus: (status: CodeGraphStatus) => void;
  applyRuntimeEvent: (payload: CodeGraphRuntimePayload) => void;
  refreshRuntime: () => Promise<void>;
  refresh: (directory: string) => Promise<void>;
  index: (directory: string, targets: string[]) => Promise<void>;
  reindex: (directory: string, root: string) => Promise<void>;
  cleanup: (directory: string, root: string) => Promise<void>;
  startInstall: (version?: string) => Promise<void>;
  cancelInstall: () => Promise<void>;
  uninstall: (version?: string) => Promise<void>;
  decide: (directory: string, decision: CodeGraphDecision) => Promise<void>;
};

type StoreSet = (partial: Partial<CodeGraphStore>) => void;

const runAction = async (set: StoreSet, action: () => Promise<void>): Promise<void> => {
  try {
    await action();
    set({ actionError: null });
  } catch (error) {
    set({ actionError: error instanceof Error ? error.message : String(error) });
  }
};

const runtimeSignature = (runtime: CodeGraphRuntimeInfo | null | undefined): string => (
  runtime
    ? JSON.stringify([
      runtime.found,
      runtime.source,
      runtime.version,
      runtime.minVersion,
      runtime.recommendedVersion,
      runtime.outdated,
      runtime.node.binary,
      runtime.node.version,
      runtime.node.source,
      runtime.node.supported,
      runtime.registry.url,
      runtime.registry.source,
    ])
    : ''
);

export const useCodeGraphStore = create<CodeGraphStore>((set, get) => ({
  statusByDirectory: {},
  runtime: null,
  install: null,
  npm: null,
  managed: null,
  policy: null,
  actionError: null,

  applyStatus: (status) => set((state) => ({
    statusByDirectory: { ...state.statusByDirectory, [status.directory]: status },
  })),

  applyRuntimeEvent: (payload) => {
    const runtimeChanged = runtimeSignature(get().runtime) !== runtimeSignature(payload.runtime);
    set({
      runtime: payload.runtime,
      install: payload.install,
      npm: payload.npm,
      managed: payload.managed,
      policy: payload.policy,
    });
    if (runtimeChanged) {
      for (const directory of Object.keys(get().statusByDirectory)) void get().refresh(directory);
    }
  },

  refreshRuntime: async () => {
    try {
      get().applyRuntimeEvent(await fetchCodeGraphRuntime());
    } catch {
      return;
    }
  },

  refresh: async (directory) => {
    try {
      get().applyStatus(await fetchCodeGraphStatus(directory));
    } catch {
      return;
    }
  },

  index: async (directory, targets) => {
    await runAction(set, async () => get().applyStatus(await requestCodeGraphIndex(directory, targets)));
  },

  reindex: async (directory, root) => {
    await runAction(set, async () => get().applyStatus(await requestCodeGraphReindex(directory, root)));
  },

  cleanup: async (directory, root) => {
    await runAction(set, async () => get().applyStatus(await requestCodeGraphCleanup(directory, root)));
  },

  startInstall: async (version) => {
    await runAction(set, async () => {
      await requestCodeGraphInstall(version);
      await get().refreshRuntime();
    });
  },

  cancelInstall: async () => {
    await runAction(set, async () => {
      await cancelCodeGraphInstall();
      await get().refreshRuntime();
    });
  },

  uninstall: async (version) => {
    await runAction(set, async () => {
      await requestCodeGraphUninstall(version);
      await get().refreshRuntime();
    });
  },

  decide: async (directory, decision) => {
    await runAction(set, async () => get().applyStatus(await saveCodeGraphDecision(directory, decision)));
  },
}));
