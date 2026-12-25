export type StringSettingsKey =
  | 'themeId' | 'locale' | 'lightThemeId' | 'darkThemeId' | 'splashBgLight' | 'splashFgLight' | 'splashBgDark'
  | 'splashFgDark' | 'lastDirectory' | 'homeDirectory' | 'artifactsDirectory' | 'opencodeBinary' | 'outboundProxyUrl' | 'desktopUiPassword' | 'activeProjectId' | 'worktreeDirectory'
  | 'uiFont' | 'monoFont' | 'customUiFont' | 'customMonoFont' | 'uiFontWeight' | 'githubClientId' | 'githubScopes'
  | 'gitlabClientId' | 'fileEditorVimMappings' | 'tunnelProvider' | 'tunnelMode' | 'lastSelectedModel'
  | 'pwaAppName' | 'pwaOrientation' | 'mobileKeyboardMode' | 'browserProvider' | 'agentMemoryDreamingModel'
  | 'agentMemoryDreamingVariant' | 'agentImageModel' | 'isolatedSpacesSshHost' | 'openCodeUpdateToastDismissedVersion'
  | 'terminalShell' | 'openInAppId' | 'globalBehaviorPrompt' | 'responseStylePreset' | 'responseStyleCustomInstructions'
  | 'sttServerUrl' | 'sttModel' | 'sttOpencodeModel' | 'sttEndpointPath' | 'sttKeyProvider' | 'sttLocalModel' | 'sttLanguage' | 'sttPrompt' | 'sidebarProjectDisplayMode'
  | 'sidebarViewMode' | 'sidebarListSessionGrouping' | 'sidebarGrouping' | 'sidebarProjectSortOrder'
  | 'nestedRepositoryScanDepth' | 'npmRegistry'
  | 'selectionApprovalText' | 'nodeProjectsRoot' | 'machinePreviewDomain' | 'nodeIcon' | 'allowedInsecureGitOrigins' | 'logLevel' | 'modelRateLimitGateways'
  | 'ocrEngine' | 'ocrEndpoint' | 'ocrApiKey';

export type ClearableStringSettingsKey =
  | 'managedRemoteTunnelHostname' | 'managedRemoteTunnelSelectedPresetId' | 'defaultModel' | 'defaultVariant'
  | 'defaultAgent' | 'smallModelOverride' | 'smallModelVariant' | 'walkthroughModelOverride' | 'walkthroughModelVariant'
  | 'titleModelOverride' | 'titleModelVariant' | 'fallbackModel' | 'fallbackVariant' | 'defaultGitIdentityId' | 'zenModel' | 'chatsDefaultModel' | 'chatsDefaultVariant' | 'chatsDefaultAgent';

export type NumberSettingsKey =
  | 'inputHistoryLimit' | 'sidebarSessionBatchSize' | 'liveBrowserTabLimit' | 'sessionGoalMaxAutoTurns'
  | 'sessionGoalDefaultBudget' | 'sessionCostWarnThreshold' | 'sessionCostCriticalThreshold' | 'sessionWorkAutoDoneDays' | 'summaryThreshold' | 'summaryLength' | 'maxLastMessageLength' | 'autoDeleteAfterDays' | 'nodeAgentSlots'
  | 'tunnelSessionTtlMs' | 'tunnelHttpsPort' | 'fontSize' | 'chatFontSize' | 'chatLineHeight' | 'terminalFontSize' | 'editorFontSize'
  | 'padding' | 'cornerRadius' | 'inputBarOffset'
  | 'modelRateLimitRequests' | 'modelRateLimitWindowMinutes'
  | 'ocrTimeoutMs' | 'ocrMaxImageBytes' | 'ocrMaxTextChars' | 'ocrConcurrency';

export type StringArraySettingsKey =
  | 'workStatusHiddenSections' | 'workStatusSectionOrder' | 'sidebarHiddenSections' | 'sidebarPageOrder' | 'sidebarHiddenPages' | 'securityScopedBookmarks'
  | 'pinnedDirectories' | 'providerOrder' | 'usageDropdownProviders' | 'accountSwitchProviders'
  | 'terminalLoginShells' | 'collapsedModelProviders' | 'recentAgents' | 'favoriteAgents'
  | 'ocrLanguages';
