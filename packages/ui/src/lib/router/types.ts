import type { SidebarSection } from '@/constants/sidebar';

export interface RouteState {
  sessionId: string | null;
  messageId: string | null;
  tab: RouteTab | null;
  settingsPath: string | null;
  diffFile: string | null;
  /**
   * A tracker item's own link, to open in the app rather than in a browser:
   * what a copied `?reference=` link carries (`referenceLink.ts`).
   */
  reference: string | null;
  trackerItem: { url: string; directory: string | null; newTab: boolean } | null;
  workflowRunId: string | null;
  workflowRunDirectory: string | null;
  extensionId: string | null;
}

export type RouteTab = 'chat' | 'git' | 'diff' | 'terminal' | 'files';
export const VALID_TABS: readonly RouteTab[] = ['chat', 'git', 'diff', 'terminal', 'files'] as const;

export const VALID_SETTINGS_SECTIONS: readonly SidebarSection[] = [
  'settings',
  'agents',
  'commands',
  'skills',
  'providers',
  'usage',
  'git-identities',
] as const;

export const ROUTE_PARAMS = {
  SESSION: 'session',
  MESSAGE: 'message',
  WORKFLOW_RUN: 'workflowRun',
  WORKFLOW_DIRECTORY: 'workflowDir',
  TAB: 'tab',
  SETTINGS: 'settings',
  FILE: 'file',
  REFERENCE: 'reference',
  ITEM: 'item',
  ITEM_DIRECTORY: 'itemDir',
  ITEM_TAB: 'itemTab',
  EXTENSION: 'extension',
} as const;
