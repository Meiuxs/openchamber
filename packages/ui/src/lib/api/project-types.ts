import type { DesktopSettings } from '@/lib/settings/registry';
import type { GitlabProjectIssueFields } from './gitlabProjectFields';

export interface ProjectEntry extends GitlabProjectIssueFields {
  id: string;
  path: string;
  membershipVersion?: number;
  label?: string;
  labelSource?: 'auto' | 'manual';
  icon?: string | null;
  iconImage?: {
    mime: string;
    updatedAt: number;
    source: 'custom' | 'auto';
  } | null;
  iconBackground?: string | null;
  color?: string | null;
  defaultAgent?: string;
  defaultModel?: string;
  defaultVariant?: string;
  addedAt?: number;
  lastOpenedAt?: number;
  sidebarCollapsed?: boolean;
  /** Directory (relative to the project) holding the local issues files; null/absent uses the default. */
  issuesDir?: string | null;
  /** The issue auto-dispatch watcher runs for this project; absent means off. */
  autoDispatchIssues?: boolean;
  /** GitLab issue automation runs for this project; absent means off. */
  autoDispatchGitlabIssues?: boolean;
}

export type SettingsUpdatePayload = Partial<DesktopSettings> & {
  removedProjectIds?: string[];
  projectAdditions?: Record<string, number>;
  projectRemovals?: Record<string, number>;
};
