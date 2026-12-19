import type { SettingsSearchItem } from './search';

export const FORK_CHAT_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'chat.image-ocr',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.ocrEnabled',
    descriptionKey: 'settings.openchamber.visual.field.ocrEnabledInfo',
    keywords: ['ocr', 'image', 'screenshot', 'text-only', 'text only', 'vision', 'recognize', 'extract', 'endpoint'],
  },
  {
    id: 'chat.assume-text-only',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.assumeTextOnlyForUnknownModels',
    descriptionKey: 'settings.openchamber.visual.field.assumeTextOnlyForUnknownModelsInfo',
    keywords: ['unknown', 'metadata', 'modalities', 'text-only', 'text only', 'image', 'attachment'],
  },
];

export const FORK_GIT_SCAN_DEPTH_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'git.scan-depth',
    page: 'git',
    titleKey: 'settings.openchamber.git.scanDepthLabel',
    descriptionKey: 'settings.openchamber.git.scanDepthInfo',
    keywords: ['nested', 'subdirectory', 'repository', 'issues', 'pull requests'],
    isAvailable: (ctx) => ctx.isWeb && !ctx.isDesktop && !ctx.isMobile,
  },
  {
    id: 'sessions.worktree-location',
    page: 'sessions',
    titleKey: 'settings.openchamber.worktreeLocation.title',
    descriptionKey: 'settings.openchamber.worktreeLocation.info',
    keywords: ['worktree', 'directory', 'folder', 'location', 'path', 'shared', 'subfolder'],
  },
];

export const FORK_GIT_INSECURE_ORIGINS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'git.insecure-origins',
    page: 'git',
    titleKey: 'settings.openchamber.git.insecureTitle',
    descriptionKey: 'settings.openchamber.git.insecureInfo',
    keywords: ['http', 'plaintext', 'allowlist', 'self-hosted', 'gitlab', 'origin', 'certificate'],
    isAvailable: (ctx) => !ctx.enterpriseMode,
  },
];

export const FORK_PROJECT_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'projects.auto-dispatch',
    page: 'projects',
    titleKey: 'settings.projects.page.field.autoDispatch',
    descriptionKey: 'settings.projects.page.field.autoDispatchInfo',
    keywords: ['issues', 'auto-fix', 'dispatch', 'local issues', 'automation', 'project metadata'],
  },
  {
    id: 'projects.gitlab-auto-dispatch',
    page: 'projects',
    titleKey: 'settings.projects.page.field.gitlabAutoDispatch',
    descriptionKey: 'settings.projects.page.field.gitlabAutoDispatchInfo',
    keywords: ['gitlab', 'issues', 'automation', 'merge request', 'project metadata'],
  },
  {
    id: 'projects.gitlab-branch-prefix',
    page: 'projects',
    titleKey: 'settings.projects.page.field.gitlabBranchPrefix',
    descriptionKey: 'settings.projects.page.field.gitlabBranchPrefixInfo',
    keywords: ['gitlab', 'branch', 'prefix', 'automation', 'project metadata'],
  },
  {
    id: 'projects.gitlab-timeout',
    page: 'projects',
    titleKey: 'settings.projects.page.field.gitlabTimeout',
    descriptionKey: 'settings.projects.page.field.gitlabTimeoutInfo',
    keywords: ['gitlab', 'timeout', 'automation', 'project metadata'],
  },
  {
    id: 'projects.gitlab-bot-account',
    page: 'projects',
    titleKey: 'settings.projects.page.field.gitlabBotAccount',
    descriptionKey: 'settings.projects.page.field.gitlabBotAccountInfo',
    keywords: ['gitlab', 'account', 'bot', 'automation', 'project metadata'],
  },
  {
    id: 'projects.gitlab-review-model', page: 'projects', titleKey: 'settings.projects.page.field.gitlabReviewModel',
    descriptionKey: 'settings.projects.page.field.gitlabReviewModelInfo', keywords: ['gitlab', 'review', 'model', 'automation', 'project metadata'],
  },
  { id: 'projects.gitlab-review-variant', page: 'projects', titleKey: 'settings.projects.page.field.gitlabReviewVariant', keywords: ['gitlab', 'review', 'thinking', 'variant', 'reasoning', 'effort', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-review-agent', page: 'projects', titleKey: 'settings.projects.page.field.gitlabReviewAgent',
    descriptionKey: 'settings.projects.page.field.gitlabReviewAgentInfo', keywords: ['gitlab', 'review', 'agent', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-second-review', page: 'projects', titleKey: 'settings.projects.page.field.gitlabSecondReview',
    descriptionKey: 'settings.projects.page.field.gitlabSecondReviewInfo', keywords: ['gitlab', 'review', 'second', 'blind', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-auto-close-not-an-issue', page: 'projects', titleKey: 'settings.projects.page.field.gitlabAutoCloseNotAnIssue',
    descriptionKey: 'settings.projects.page.field.gitlabAutoCloseNotAnIssueInfo', keywords: ['gitlab', 'issue', 'close', 'not an issue', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-review-rules', page: 'projects', titleKey: 'settings.projects.page.field.gitlabReviewRules',
    descriptionKey: 'settings.projects.page.field.gitlabReviewRulesInfo', keywords: ['gitlab', 'review', 'rules', 'standards', 'policy', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-sensitive-paths', page: 'projects', titleKey: 'settings.projects.page.field.gitlabSensitivePaths',
    descriptionKey: 'settings.projects.page.field.gitlabSensitivePathsInfo', keywords: ['gitlab', 'review', 'sensitive', 'paths', 'security', 'tier', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-review-thresholds', page: 'projects', titleKey: 'settings.projects.page.field.gitlabReviewThresholds',
    descriptionKey: 'settings.projects.page.field.gitlabReviewThresholdsInfo', keywords: ['gitlab', 'review', 'tier', 'threshold', 'files', 'lines', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-review-parallel', page: 'projects', titleKey: 'settings.projects.page.field.gitlabReviewParallel',
    descriptionKey: 'settings.projects.page.field.gitlabReviewParallelInfo', keywords: ['gitlab', 'review', 'parallel', 'axes', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-review-legacy', page: 'projects', titleKey: 'settings.projects.page.field.gitlabReviewLegacy',
    descriptionKey: 'settings.projects.page.field.gitlabReviewLegacyInfo', keywords: ['gitlab', 'review', 'legacy', 'single', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-diff-report', page: 'projects', titleKey: 'settings.projects.page.field.gitlabDiffReport',
    descriptionKey: 'settings.projects.page.field.gitlabDiffReportInfo', keywords: ['gitlab', 'diff', 'report', 'oil-diff', 'briefing', 'html', 'automation', 'project metadata'] },
  { id: 'projects.gitlab-verify-command', page: 'projects', titleKey: 'settings.projects.page.field.gitlabVerifyCommand',
    descriptionKey: 'settings.projects.page.field.gitlabVerifyCommandInfo', keywords: ['gitlab', 'verify', 'command', 'check', 'gate', 'automation', 'project metadata'] },
  {
    id: 'projects.gitlab-templates',
    page: 'projects',
    titleKey: 'settings.projects.page.field.gitlabTemplates',
    descriptionKey: 'settings.projects.page.field.gitlabTemplatesInfo',
    keywords: ['gitlab', 'issue', 'template', 'description', 'project metadata'],
  },
];

export const FORK_RATE_GATE_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'sessions.rate-gate-requests',
    page: 'sessions',
    titleKey: 'settings.openchamber.rateGate.requests',
    descriptionKey: 'settings.openchamber.rateGate.requestsInfo',
    keywords: ['rate', 'limit', 'throttle', 'requests', 'budget', 'quota'],
    isAvailable: (ctx) => !ctx.isVSCode,
  },
  {
    id: 'sessions.rate-gate-window',
    page: 'sessions',
    titleKey: 'settings.openchamber.rateGate.window',
    descriptionKey: 'settings.openchamber.rateGate.windowInfo',
    keywords: ['rate', 'limit', 'throttle', 'window', 'minutes', 'quota'],
    isAvailable: (ctx) => !ctx.isVSCode,
  },
  {
    id: 'sessions.rate-gate-gateways',
    page: 'sessions',
    titleKey: 'settings.openchamber.rateGate.gateways',
    descriptionKey: 'settings.openchamber.rateGate.gatewaysSyntax',
    keywords: ['rate', 'limit', 'throttle', 'gateway', 'url', 'account'],
    isAvailable: (ctx) => !ctx.isVSCode,
  },
];
