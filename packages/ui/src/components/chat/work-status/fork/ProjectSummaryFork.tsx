import React from 'react';

import { useMobileAppActions } from '@/apps/mobileAppContext';
import { DiffCount } from '@/components/ui/diff-count';
import { useBranchComparison } from '@/hooks/useBranchComparison';
import { useRecentCommits } from '@/hooks/useRecentCommits';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useI18n } from '@/lib/i18n';
import type { GitLogEntry, GitStatus } from '@/lib/api/types';
import { isVSCodeRuntime } from '@/lib/desktop';
import { openGuestCommit } from '@/lib/guests/open-commit';
import { formatDateTimeForPreference } from '@/lib/timeFormat';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import type { BranchComparison } from '@/lib/work-status/fork/branchComparison';
import { requestCommitFocus } from '@/lib/work-status/fork/commitFocus';
import { useFreshestSourceControlVisualSummaryForBranch } from '@/stores/useGitHubPrStatusStore';
import { useUIStore } from '@/stores/useUIStore';
import type { TimeFormatPreference } from '@/stores/useUIStore';
import type { WorktreeMetadata } from '@/types/worktree';
import {
  WorkStatusNote,
  WorkStatusRow,
  WorkStatusValue,
} from '../WorkStatusPrimitives';
import { openOnlyPullRequest } from './pullRequest';
import { useWorktreeBinding } from './worktreeBinding';

const CHANGES_SECTION_ID = 'repository-changes';

type ChangedFile = {
  path: string;
  previousPath?: string;
  index: string;
  working_dir: string;
};

type ChangedSummary = {
  files: number;
  additions: number;
  deletions: number;
  hasStats: boolean;
};

const useOpenGit = (directory: string | null): (() => void) | undefined => {
  const mobile = useMobileAppActions();
  const openContextSurface = useUIStore((state) => state.openContextSurface);
  return React.useCallback(() => {
    if (!directory) return;
    if (mobile) {
      mobile.openChanges();
      return;
    }
    openContextSurface(directory, 'git');
  }, [directory, mobile, openContextSurface]);
};

export const ForkBranchComparisonValue: React.FC<{ comparison: BranchComparison | null }> = ({ comparison }) => {
  const ahead = comparison?.ahead ?? null;
  const behind = comparison?.behind ?? null;
  if ((ahead ?? 0) <= 0 && (behind ?? 0) <= 0) return null;
  return (
    <>
      {(ahead ?? 0) > 0 ? <WorkStatusValue tone="muted">{`↑${ahead}`}</WorkStatusValue> : null}
      {(ahead ?? 0) > 0 && (behind ?? 0) > 0
        ? <WorkStatusValue tone="muted">·</WorkStatusValue> : null}
      {(behind ?? 0) > 0 ? <WorkStatusValue tone="muted">{`↓${behind}`}</WorkStatusValue> : null}
    </>
  );
};

export const ForkBranchRow: React.FC<{
  directory: string | null;
  gitDirectory: string | null;
  branch: string | null;
}> = ({ directory, gitDirectory, branch }) => {
  const { t } = useI18n();
  const isVSCode = isVSCodeRuntime();
  const openGit = useOpenGit(directory);
  const prBase = openOnlyPullRequest(useFreshestSourceControlVisualSummaryForBranch(gitDirectory, branch))?.base ?? null;
  const comparison = useBranchComparison(gitDirectory, branch, prBase);

  if (!branch) return null;

  const ahead = comparison?.ahead ?? null;
  const behind = comparison?.behind ?? null;
  const onClick = directory && !isVSCode ? openGit : undefined;
  const tooltip = comparison?.base ? (
    <span>
      {t('chat.workStatus.fork.branch.tooltip', { base: comparison.base })}
      {ahead !== null && ahead > 0 ? <> · {t('chat.workStatus.fork.branch.ahead', { base: comparison.base, count: ahead })}</> : null}
      {behind !== null && behind > 0 ? <> · {t('chat.workStatus.fork.branch.behind', { base: comparison.base, count: behind })}</> : null}
    </span>
  ) : undefined;

  return (
    <WorkStatusRow
      icon="git-branch"
      onClick={onClick}
      ariaLabel={onClick ? t('chat.workStatus.action.openGit') : undefined}
      label={branch}
      labelDir="ltr"
      tooltip={tooltip}
      className="mt-1.5"
      value={<ForkBranchComparisonValue comparison={comparison} />}
    />
  );
};

const worktreeLabel = (worktree: WorktreeMetadata): string =>
  worktree.label?.trim()
  || worktree.name?.trim()
  || worktree.path.replace(/[/\\]+$/, '').split(/[/\\]/).pop()
  || worktree.path;

export const ForkWorktreeRow: React.FC<{
  sessionId: string | null;
  directory: string | null;
}> = ({ sessionId, directory }) => {
  const { t } = useI18n();
  const isVSCode = isVSCodeRuntime();
  const openGit = useOpenGit(directory);
  const worktree = useWorktreeBinding(sessionId, directory);

  if (!worktree) return null;

  const status = worktree.worktreeStatus ?? 'ready';
  const statusLabel = status === 'pending' ? t('chat.workStatus.fork.worktree.status.pending')
    : status === 'missing' ? t('chat.workStatus.fork.worktree.status.missing')
      : status === 'invalid' ? t('chat.workStatus.fork.worktree.status.invalid')
        : status === 'not-a-repo' ? t('chat.workStatus.fork.worktree.status.notARepo')
          : null;
  const usable = status === 'ready';
  const onClick = usable && directory && !isVSCode ? openGit : undefined;

  return (
    <WorkStatusRow
      icon="folder"
      iconColor={usable ? undefined : 'var(--status-warning)'}
      onClick={onClick}
      ariaLabel={onClick ? t('chat.workStatus.action.openGit') : undefined}
      label={worktreeLabel(worktree)}
      labelDir="ltr"
      muted
      tooltip={(
        <span>
          {t('chat.workStatus.fork.worktree.tooltip', { path: worktree.path })}
          {statusLabel ? <> · {statusLabel}</> : null}
        </span>
      )}
    />
  );
};

const isUntracked = (file: ChangedFile): boolean =>
  file.index === '?' || file.working_dir === '?';

const fileLineStats = (
  stats: GitStatus['diffStats'],
  file: ChangedFile,
): { inserted: number; deleted: number } | null => {
  const paths = [file.path, file.previousPath].filter((path): path is string => Boolean(path));
  let inserted = 0;
  let deleted = 0;
  let found = false;
  for (const path of paths) {
    for (const record of [stats?.staged?.[path], stats?.working?.[path]]) {
      if (!record) continue;
      found = true;
      inserted += record.insertions ?? 0;
      deleted += record.deletions ?? 0;
    }
  }
  return found ? { inserted, deleted } : null;
};

export const ForkChangesBlock: React.FC<{
  directory: string | null;
  changed: ChangedSummary | null;
  files: ChangedFile[];
  diffStats: GitStatus['diffStats'];
}> = ({ directory, changed, files, diffStats }) => {
  const { t } = useI18n();
  const mobile = useMobileAppActions();
  const isVSCode = isVSCodeRuntime();
  const openContextPanelTab = useUIStore((state) => state.openContextPanelTab);
  const storedExpanded = useUIStore(
    React.useCallback((state) => state.workStatusExpandedSections[CHANGES_SECTION_ID], []),
  );
  const setSectionExpanded = useUIStore((state) => state.setWorkStatusSectionExpanded);
  const controlsId = React.useId();
  const expanded = storedExpanded ?? false;

  const orderedFiles = React.useMemo(
    () => files.slice().sort((left, right) => left.path.localeCompare(right.path)),
    [files],
  );

  const openFile = React.useCallback((file: ChangedFile) => {
    if (!directory || isVSCode) return;
    if (mobile) {
      mobile.openChanges({ diffPath: file.path, directory });
      return;
    }
    openContextPanelTab(directory, { mode: 'diff', diffScope: 'working', targetPath: file.path });
  }, [directory, isVSCode, mobile, openContextPanelTab]);

  if (!changed) return null;

  return (
    <div className="mt-1.5 mb-1">
      <WorkStatusRow
        icon="file-edit"
        onClick={() => setSectionExpanded(CHANGES_SECTION_ID, !expanded)}
        expanded={expanded}
        controlsId={controlsId}
        label={changed.files === 1
          ? t('chat.workStatus.git.changedFileSingle', { count: changed.files })
          : t('chat.workStatus.git.changedFilePlural', { count: changed.files })}
        value={changed.hasStats && (changed.additions > 0 || changed.deletions > 0) ? (
          <DiffCount added={changed.additions} removed={changed.deletions} />
        ) : undefined}
      />
      {expanded ? (
        <div id={controlsId} className="max-h-56 overflow-y-auto overscroll-contain">
          {orderedFiles.map((file) => {
            const untracked = isUntracked(file);
            const stats = untracked ? null : fileLineStats(diffStats, file);
            const canOpen = Boolean(directory) && !isVSCode;
            const statusLetter = (file.index.trim() || file.working_dir.trim() || '?').charAt(0);
            return (
              <WorkStatusRow
                key={file.path}
                leading={(
                  <span className="w-[0.8125rem] shrink-0 text-center text-[0.6875rem] font-medium text-muted-foreground">
                    {statusLetter}
                  </span>
                )}
                muted={untracked}
                label={file.path}
                labelDir="ltr"
                onClick={canOpen ? () => openFile(file) : undefined}
                ariaLabel={canOpen ? t('chat.workStatus.fork.changes.openFile', { path: file.path }) : undefined}
                value={stats && (stats.inserted > 0 || stats.deleted > 0) ? (
                  <DiffCount added={stats.inserted} removed={stats.deleted} />
                ) : undefined}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

export const ForkCommitRow: React.FC<{
  entry: GitLogEntry;
  timeFormat: TimeFormatPreference;
  onOpen?: () => void;
}> = ({ entry, timeFormat, onOpen }) => {
  const { t } = useI18n();
  const shortHash = entry.hash.slice(0, 7);
  const author = entry.author_name?.trim() || entry.author_email?.trim() || '';
  const date = formatDateTimeForPreference(new Date(entry.date), timeFormat, {
    month: 'short',
    day: 'numeric',
  });
  const detail = [author, date].filter(Boolean).join(' · ');
  return (
    <WorkStatusRow
      icon="git-commit"
      label={entry.message || shortHash}
      labelDir="auto"
      detail={detail || undefined}
      onClick={onOpen}
      ariaLabel={onOpen ? t('chat.workStatus.fork.commits.open', { hash: shortHash }) : undefined}
      tooltip={(
        <span>
          {entry.message || shortHash}
          {detail ? <><br />{detail}</> : null}
        </span>
      )}
      value={<WorkStatusValue tone="muted">{shortHash}</WorkStatusValue>}
    />
  );
};

export const ForkRecentCommits: React.FC<{
  directory: string | null;
  gitDirectory: string | null;
  branch: string | null;
}> = ({ directory, gitDirectory, branch }) => {
  const { t } = useI18n();
  const { git } = useRuntimeAPIs();
  const isVSCode = isVSCodeRuntime();
  const timeFormat = useUIStore((state) => state.timeFormatPreference);
  const commits = useRecentCommits(gitDirectory, branch, 3);

  if (!gitDirectory || !branch || commits.length === 0) return null;

  const openCommit = (entry: GitLogEntry) => {
    if (isVSCode) return;
    void openGuestCommit({
      sha: entry.hash,
      directory: gitDirectory,
      git,
      currentBranch: async () => branch,
      supported: true,
    }).then((result) => {
      if (!result.ok || isMobileSurfaceRuntime()) return;
      requestCommitFocus(directory ?? gitDirectory, entry.hash);
    });
  };

  return (
    <div className="mt-3">
      <WorkStatusNote>{t('chat.workStatus.fork.commits.title')}</WorkStatusNote>
      {commits.map((entry) => (
        <ForkCommitRow
          key={entry.hash}
          entry={entry}
          timeFormat={timeFormat}
          onOpen={isVSCode ? undefined : () => openCommit(entry)}
        />
      ))}
    </div>
  );
};
