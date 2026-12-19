import { guardGuestPageLeave } from '@/lib/guests/page-dirty';
import { createInitialAutomationWorkbenchMemory } from '../initialState';
import type { UIStore, UIStoreSlice } from '../types';

export type ForkNavigationActionKeys =
  | 'openAutomationWorkbench'
  | 'closeAutomationWorkbench'
  | 'setAutomationWorkbenchScope'
  | 'setAutomationWorkbenchMemory'
  | 'setGitlabIssueDialogProjectId';

type ForkNavigationSlice = UIStoreSlice<ForkNavigationActionKeys>;
type NavigationSet = Parameters<ForkNavigationSlice>[0];
type NavigationGet = Parameters<ForkNavigationSlice>[1];
type ForkStateUpdate = UIStore | Partial<UIStore> | ((state: UIStore) => UIStore | Partial<UIStore>);
type ForkSet = (partial: ForkStateUpdate, replace?: boolean) => void;

function withForkSurfaceReset<T extends object>(next: T): T {
  const surfaceTransition = 'worktreesPageProjectId' in next && 'spacesPageProjectId' in next;
  if (!surfaceTransition || 'gitlabRunsPageProjectId' in next) return next;
  return { gitlabRunsPageProjectId: null, ...next };
}

export function createForkNavigationSet(set: NavigationSet): NavigationSet {
  // SAFETY: NavigationSet's replace overload narrows the updater return; the wrapper forwards replace unchanged so the runtime contract matches SetStateInternal.
  const apply = set as ForkSet;
  const wrapped: ForkSet = (partial, replace) => {
    if (partial instanceof Function) {
      apply((state) => withForkSurfaceReset(partial(state)), replace);
      return;
    }
    apply(withForkSurfaceReset(partial), replace);
  };
  // SAFETY: wrapped accepts the same partial/updater and replace arguments as NavigationSet and forwards them unchanged.
  return wrapped as NavigationSet;
}

export function createForkNavigationActions(
  set: Parameters<ForkNavigationSlice>[0],
  get: NavigationGet,
): Pick<UIStore, ForkNavigationActionKeys> {
  return {
  setGitlabIssueDialogProjectId: (projectId) => {
    set({ gitlabIssueDialogProjectId: projectId });
  },

  openAutomationWorkbench: (options) => {
    const memory = get().automationWorkbenchMemory;
    const scope = options?.scope ?? memory.lastScope ?? '__all__';
    const scopeChanged = options?.scope !== undefined && options.scope !== memory.lastScope;
    const selectedKey = options?.selectedKey !== undefined
      ? options.selectedKey
      : (scopeChanged ? null : memory.selectedKey);
    const tab = options?.tab ?? memory.tab;
    guardGuestPageLeave(() => set({
      gitlabRunsPageProjectId: scope,
      automationWorkbenchMemory: {
        ...memory,
        tab,
        lastScope: scope,
        lastProjectId: scope === '__all__' ? memory.lastProjectId : scope,
        selectedKey,
      },
      spacesPageProjectId: null,
      worktreesPageProjectId: null,
      isScheduledTasksDialogOpen: false,
      isArchivePageOpen: false,
      isIntegrationsCatalogOpen: false,
      isUsageStatsPageOpen: false,
      isSourceBoardOpen: false,
      isOverviewOpen: false,
      runOverviewKey: null,
      openGuestPageId: null,
    }));
  },

  closeAutomationWorkbench: (options) => {
    if (get().gitlabRunsPageProjectId === null) return;
    if (options?.clearMemory === false) {
      set({ gitlabRunsPageProjectId: null });
      return;
    }
    set({
      gitlabRunsPageProjectId: null,
      automationWorkbenchMemory: createInitialAutomationWorkbenchMemory(),
    });
  },

  setAutomationWorkbenchScope: (scope) => {
    const memory = get().automationWorkbenchMemory;
    set({
      gitlabRunsPageProjectId: scope,
      automationWorkbenchMemory: {
        ...memory,
        lastScope: scope,
        lastProjectId: scope === '__all__' ? memory.lastProjectId : scope,
        selectedKey: null,
      },
    });
  },

  setAutomationWorkbenchMemory: (patch) => {
    set((state) => ({ automationWorkbenchMemory: { ...state.automationWorkbenchMemory, ...patch } }));
  },
};
}
