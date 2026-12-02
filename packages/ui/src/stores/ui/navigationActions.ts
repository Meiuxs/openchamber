import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { createInitialAutomationWorkbenchMemory } from './initialState';
import type { UIStore, UIStoreSlice } from './types';

export const isChatCoveredByPage = (state: UIStore): boolean => state.runOverviewKey !== null || (!isMobileSurfaceRuntime() && (
  state.isScheduledTasksDialogOpen
  || state.isArchivePageOpen
  || state.isIntegrationsCatalogOpen
  || state.isUsageStatsPageOpen
  || state.isSourceBoardOpen
  || state.isOverviewOpen
  || state.worktreesPageProjectId !== null
  || (state.isolatedSpacesEnabled && state.spacesPageProjectId !== null)
  || state.openGuestPageId !== null
));

export const createNavigationActions: UIStoreSlice<
  | 'toggleExpandedInput'
  | 'setExpandedInput'
  | 'setSessionSwitcherOpen'
  | 'setSessionDropdownOpen'
  | 'setPendingDiffFile'
  | 'setPendingCommentLocation'
  | 'setPendingTurnDiffFile'
  | 'setPendingFileNavigation'
  | 'setPendingFileFocusPath'
  | 'navigateToDiff'
  | 'consumePendingDiffFile'
  | 'setIsMobile'
  | 'toggleCommandPalette'
  | 'setCommandPaletteOpen'
  | 'toggleHelpDialog'
  | 'setHelpDialogOpen'
  | 'setProjectActionsDialogOpen'
  | 'setAboutDialogOpen'
  | 'setOpenCodeStatusDialogOpen'
  | 'setOpenCodeStatusText'
  | 'setSessionCreateDialogOpen'
  | 'setScheduledTasksDialogOpen'
  | 'setArchivePageOpen'
  | 'setAutomationSessionsPageOpen'
  | 'setIntegrationsCatalogOpen'
  | 'setUsageStatsPageOpen'
  | 'setSourceBoardOpen'
  | 'setOverviewOpen'
  | 'setWorktreesPageProjectId'
  | 'setSpacesPageProjectId'
  | 'setGitlabRunsPageProjectId'
  | 'openAutomationWorkbench'
  | 'closeAutomationWorkbench'
  | 'setAutomationWorkbenchScope'
  | 'setAutomationWorkbenchMemory'
  | 'setGitlabIssueDialogProjectId'
  | 'setOpenGuestPage'
  | 'closeMainSurfaces'
  | 'setSettingsDialogOpen'
  | 'setNewWorktreeDialogOpen'
  | 'setModelSelectorOpen'
  | 'setSidebarSection'
  | 'setSettingsPage'
  | 'setSettingsProvidersClassificationRequested'
  | 'setSettingsProvidersOpenRequested'
  | 'requestSettingsJump'
  | 'openSettingsAt'
  | 'clearSettingsJumpRequest'
  | 'setSettingsProvidersConnectRequested'
  | 'setSettingsProjectPath'
  | 'setSettingsProjectsSelectedId'
  | 'setSettingsRemoteInstancesSelectedId'
  | 'setEventStreamStatus'
  | 'setRunOverviewKey'
  | 'requestParallelComposer'
  | 'consumeParallelComposerRequest'
  | 'setTimelineDialogOpen'
  | 'setPromptNavigatorPanelOpen'
  | 'togglePromptNavigatorPanel'
  | 'setImagePreviewOpen'
  | 'viewPagerPage'
  | 'setViewPagerPage'
> = (set, get) => ({
  toggleExpandedInput: () => {
    set((state) => ({ isExpandedInput: !state.isExpandedInput }));
  },

  setExpandedInput: (value) => {
    set({ isExpandedInput: value });
  },
  setSessionSwitcherOpen: (open) => {
    if (get().isSessionSwitcherOpen === open) {
      return;
    }
    set({ isSessionSwitcherOpen: open });
  },

  setSessionDropdownOpen: (open) => {
    if (get().isSessionDropdownOpen === open) {
      return;
    }
    set({ isSessionDropdownOpen: open });
  },

  setPendingDiffFile: (filePath, staged = false, scope = null) => {
    set({
      pendingDiffFile: filePath,
      pendingDiffStaged: filePath ? staged : false,
      pendingDiffScope: filePath ? scope : null,
    });
  },

  setPendingCommentLocation: (location) => {
    set({ pendingCommentLocation: location });
  },

  setPendingTurnDiffFile: (request) => {
    set({ pendingTurnDiffFile: request });
  },

  setPendingFileNavigation: (navigation) => {
    set({ pendingFileNavigation: navigation });
  },

  setPendingFileFocusPath: (path) => {
    set({ pendingFileFocusPath: path });
  },

  navigateToDiff: (filePath, staged = false, scope = null) => {
    set({ pendingDiffFile: filePath, pendingDiffStaged: staged, pendingDiffScope: scope });
  },

  consumePendingDiffFile: () => {
    const { pendingDiffFile } = get();
    if (pendingDiffFile) {
      set({ pendingDiffFile: null, pendingDiffStaged: false, pendingDiffScope: null });
    }
    return pendingDiffFile;
  },

  setIsMobile: (isMobile) => {
    set({ isMobile });
  },

  toggleCommandPalette: () => {
    set((state) => ({ isCommandPaletteOpen: !state.isCommandPaletteOpen }));
  },

  setCommandPaletteOpen: (open) => {
    set({ isCommandPaletteOpen: open });
  },

  toggleHelpDialog: () => {
    set((state) => ({ isHelpDialogOpen: !state.isHelpDialogOpen }));
  },

  setHelpDialogOpen: (open) => {
    set({ isHelpDialogOpen: open });
  },

  setProjectActionsDialogOpen: (open) => {
    set({ isProjectActionsDialogOpen: open });
  },

  setAboutDialogOpen: (open) => {
    set({ isAboutDialogOpen: open });
  },

  setOpenCodeStatusDialogOpen: (open) => {
    set({ isOpenCodeStatusDialogOpen: open });
  },

  setOpenCodeStatusText: (text) => {
    set({ openCodeStatusText: text });
  },

  setSessionCreateDialogOpen: (open) => {
    set({ isSessionCreateDialogOpen: open });
  },

  setScheduledTasksDialogOpen: (open) => {
    set(open
      ? { isScheduledTasksDialogOpen: true, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null, openGuestPageId: null }
      : { isScheduledTasksDialogOpen: false });
  },

  setArchivePageOpen: (open) => {
    set(open
      ? { isArchivePageOpen: true, archivePageOpenCount: get().archivePageOpenCount + 1, isAutomationSessionsPageOpen: false, isUsageStatsPageOpen: false, isIntegrationsCatalogOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null, openGuestPageId: null }
      : { isArchivePageOpen: false });
  },

  setAutomationSessionsPageOpen: (open) => {
    set(open
      ? { isAutomationSessionsPageOpen: true, automationSessionsPageOpenCount: get().automationSessionsPageOpenCount + 1, isArchivePageOpen: false, isUsageStatsPageOpen: false, isIntegrationsCatalogOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null, openGuestPageId: null }
      : { isAutomationSessionsPageOpen: false });
  },

  setIntegrationsCatalogOpen: (open) => {
    set(open
      ? { isIntegrationsCatalogOpen: true, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null, openGuestPageId: null }
      : { isIntegrationsCatalogOpen: false });
  },

  setUsageStatsPageOpen: (open) => {
    set(open
      ? { isUsageStatsPageOpen: true, isSourceBoardOpen: false, isOverviewOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null, openGuestPageId: null }
      : { isUsageStatsPageOpen: false });
  },

  setSourceBoardOpen: (open) => {
    set(open
      ? { isSourceBoardOpen: true, isOverviewOpen: false, isUsageStatsPageOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null, openGuestPageId: null }
      : { isSourceBoardOpen: false });
  },

  setOverviewOpen: (open) => {
    if (open && !get().overviewFeatureAvailable) return;
    set(open
      ? { isOverviewOpen: true, isSourceBoardOpen: false, isUsageStatsPageOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null, openGuestPageId: null }
      : { isOverviewOpen: false });
  },

  setWorktreesPageProjectId: (projectId) => {
    set(projectId
      ? { worktreesPageProjectId: projectId, spacesPageProjectId: null, gitlabRunsPageProjectId: null, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, runOverviewKey: null, openGuestPageId: null }
      : { worktreesPageProjectId: null });
  },

  setSpacesPageProjectId: (projectId) => {
    set(projectId
      ? { spacesPageProjectId: projectId, worktreesPageProjectId: null, gitlabRunsPageProjectId: null, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, runOverviewKey: null, openGuestPageId: null }
      : { spacesPageProjectId: null });
  },

  setGitlabRunsPageProjectId: (projectId) => {
    set(projectId
      ? { gitlabRunsPageProjectId: projectId, spacesPageProjectId: null, worktreesPageProjectId: null, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, runOverviewKey: null, openGuestPageId: null }
      : { gitlabRunsPageProjectId: null });
  },

  setGitlabIssueDialogProjectId: (projectId) => {
    set({ gitlabIssueDialogProjectId: projectId });
  },

  openAutomationWorkbench: (options) => {
    const memory = get().automationWorkbenchMemory;
    const scope = options?.scope ?? memory.lastScope ?? '__all__';
    // An explicit selection wins; `null` means "open with nothing selected".
    const selectedKey = options?.selectedKey !== undefined ? options.selectedKey : memory.selectedKey;
    set({
      gitlabRunsPageProjectId: scope,
      automationWorkbenchMemory: {
        ...memory,
        lastScope: scope,
        lastProjectId: scope === '__all__' ? memory.lastProjectId : scope,
        selectedKey,
      },
      spacesPageProjectId: null,
      worktreesPageProjectId: null,
      isScheduledTasksDialogOpen: false,
      isArchivePageOpen: false,
      isAutomationSessionsPageOpen: false,
      isIntegrationsCatalogOpen: false,
      isUsageStatsPageOpen: false,
      isSourceBoardOpen: false,
      isOverviewOpen: false,
      runOverviewKey: null,
      openGuestPageId: null,
    });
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

  setOpenGuestPage: (id) => {
    set(id ? { openGuestPageId: id, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, runOverviewKey: null }
      : { openGuestPageId: null });
  },

  closeMainSurfaces: () => {
    const state = get();
    if (!state.isScheduledTasksDialogOpen && !state.isArchivePageOpen && !state.isAutomationSessionsPageOpen && !state.isIntegrationsCatalogOpen && !state.isUsageStatsPageOpen && !state.isSourceBoardOpen && !state.isOverviewOpen && !state.worktreesPageProjectId && !state.spacesPageProjectId && !state.gitlabRunsPageProjectId && !state.runOverviewKey && !state.openGuestPageId) {
      return;
    }
    set({
      isScheduledTasksDialogOpen: false,
      isArchivePageOpen: false,
      isAutomationSessionsPageOpen: false,
      isIntegrationsCatalogOpen: false,
      isUsageStatsPageOpen: false,
      isSourceBoardOpen: false,
      isOverviewOpen: false,
      worktreesPageProjectId: null,
      spacesPageProjectId: null,
      gitlabRunsPageProjectId: null,
      runOverviewKey: null,
      openGuestPageId: null,
    });
  },

  setSettingsDialogOpen: (open) => {
    set((state) => {
      if (!open) {
        return { isSettingsDialogOpen: false };
      }
      if (state.settingsHasOpenedOnce) {
        return { isSettingsDialogOpen: true };
      }
      return { isSettingsDialogOpen: true, settingsHasOpenedOnce: true };
    });
  },

  setNewWorktreeDialogOpen: (open) => {
    set({ isNewWorktreeDialogOpen: open });
  },

  setModelSelectorOpen: (open) => {
    set({ isModelSelectorOpen: open });
  },

  setSidebarSection: (section) => {
    set({ sidebarSection: section });
  },

  setSettingsPage: (slug) => {
    set({ settingsPage: slug });
  },

  setSettingsProvidersClassificationRequested: (requested) => {
    set({ settingsProvidersClassificationRequested: requested });
  },

  setSettingsProvidersOpenRequested: (providerId) => {
    set({ settingsProvidersOpenRequested: providerId });
  },

  requestSettingsJump: (page, itemId = null) => {
    set({ settingsJumpRequest: { page, itemId } });
  },

  openSettingsAt: (page, itemId = null) => {
    get().requestSettingsJump(page, itemId);
    get().setSettingsDialogOpen(true);
  },

  clearSettingsJumpRequest: () => {
    set({ settingsJumpRequest: null });
  },

  setSettingsProvidersConnectRequested: (requested) => {
    set({ settingsProvidersConnectRequested: requested });
  },

  setSettingsProjectPath: (path) => {
    const trimmed = path?.trim();
    set({ settingsProjectPath: trimmed ? trimmed : null });
  },

  setSettingsProjectsSelectedId: (projectId) => {
    set({ settingsProjectsSelectedId: projectId });
  },

  setSettingsRemoteInstancesSelectedId: (instanceId) => {
    set({ settingsRemoteInstancesSelectedId: instanceId });
  },

  setEventStreamStatus: (status, hint) => {
    set({
      eventStreamStatus: status,
      eventStreamHint: hint ?? null,
    });
  },

  setRunOverviewKey: (runKey) => {
    set(runKey
      ? { runOverviewKey: runKey, isSessionSwitcherOpen: false, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isAutomationSessionsPageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, gitlabRunsPageProjectId: null, openGuestPageId: null }
      : { runOverviewKey: null });
  },

  requestParallelComposer: (prompt = '') => {
    set((state) => ({
      parallelComposerRequest: { id: (state.parallelComposerRequest?.id ?? 0) + 1, prompt },
      isSessionSwitcherOpen: false,
    }));
  },

  consumeParallelComposerRequest: (id) => {
    if (get().parallelComposerRequest?.id !== id) return;
    set({ parallelComposerRequest: null });
  },

  setTimelineDialogOpen: (open) => {
    set({ isTimelineDialogOpen: open });
  },

  setPromptNavigatorPanelOpen: (open) => {
    set({ isPromptNavigatorPanelOpen: open });
  },

  togglePromptNavigatorPanel: () => {
    set((state) => ({ isPromptNavigatorPanelOpen: !state.isPromptNavigatorPanelOpen }));
  },

  setImagePreviewOpen: (open) => {
    set({ isImagePreviewOpen: open });
  },

  viewPagerPage: 'center',

  setViewPagerPage: (page: 'left' | 'center' | 'right') => {
    set({ viewPagerPage: page });
    set({ isSessionSwitcherOpen: page === 'left' });
  },
});
