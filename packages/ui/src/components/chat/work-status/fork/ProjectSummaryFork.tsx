import React from 'react';
import { toast } from 'sonner';

import { useMobileAppActions } from '@/apps/mobileAppContext';
import { Icon } from '@/components/icon/Icon';
import { DiffCount } from '@/components/ui/diff-count';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useBranchComparison } from '@/hooks/useBranchComparison';
import { useMinuteTickerNow } from '@/hooks/useDurationTicker';
import { useRecentCommits } from '@/hooks/useRecentCommits';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import type { GitLogEntry, GitStatus } from '@/lib/api/types';
import { isVSCodeRuntime } from '@/lib/desktop';
import { openGuestCommit } from '@/lib/guests/open-commit';
import { runBackgroundNetworkTask } from '@/lib/background-network';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import { repositoryCommitLink, type RepositoryLinkContext } from '@/lib/source-control/repositoryLinks';
import { formatDateTimeForPreference } from '@/lib/timeFormat';
import { openExternalUrl } from '@/lib/url';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { cn } from '@/lib/utils';
import type { BranchComparison } from '@/lib/work-status/fork/branchComparison';
import { requestCommitFocus } from '@/lib/work-status/fork/commitFocus';
import { refreshProjectStatus, useProjectFreshness } from '@/lib/work-status/fork/projectRefresh';
import { useFreshestSourceControlVisualSummaryForBranch } from '@/stores/useGitHubPrStatusStore';
import { useGitStore } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';
import type { TimeFormatPreference } from '@/stores/useUIStore';
import type { WorktreeMetadata } from '@/types/worktree';
import { WorkStatusTouchContext } from '../touchContext';
import {
  WorkStatusNote,
  WorkStatusRow,
  WorkStatusRowAction,
  WorkStatusValue,
} from '../WorkStatusPrimitives';
import { openOnlyPullRequest } from './pullRequest';
import { forkRelativeTimeOf } from '@/lib/work-status/fork/relativeTime';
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

const copyWithToast = (text: string, copied: string, failed: string): void => {
  void copyTextToClipboard(text).then((result) => {
    if (result.ok) toast.success(copied);
    else toast.error(failed);
  });
};

const RowIconAction: React.FC<{
  icon: 'file-copy' | 'refresh';
  label: string;
  onClick: () => void;
}> = ({ icon, label, onClick }) => {
  const touch = React.useContext(WorkStatusTouchContext);
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={(event) => {
            event.stopPropagation();
            onClick();
          }}
          className={cn(
            'inline-flex shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground',
            touch ? 'size-9' : 'size-5',
          )}
        >
          <Icon name={icon} className={touch ? 'size-4' : 'size-3.5'} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>{label}</TooltipContent>
    </Tooltip>
  );
};

const CommitMenu: React.FC<{
  entry: GitLogEntry;
  remoteLink: string | null;
  onCopyHash: (hash: string) => void;
}> = ({ entry, remoteLink, onCopyHash }) => {
  const { t } = useI18n();
  const touch = React.useContext(WorkStatusTouchContext);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('diffView.actions.moreActions')}
          onClick={(event) => event.stopPropagation()}
          className={cn(
            'inline-flex shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground',
            touch ? 'size-9' : 'size-5',
          )}
        >
          <Icon name="more-fill" className={touch ? 'size-4' : 'size-3.5'} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem onSelect={() => onCopyHash(entry.hash)}>
          <Icon name="file-copy" className="size-4" />
          {t('gitView.history.copySha')}
        </DropdownMenuItem>
        {remoteLink ? (
          <DropdownMenuItem onSelect={() => void openExternalUrl(remoteLink)}>
            <Icon name="external-link" className="size-4" />
            {t('chat.workStatus.fork.commits.openRemote')}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const ForkProjectSubject: React.FC<{
  directory: string | null;
  gitDirectory: string | null;
  label: React.ReactNode;
}> = ({ directory, gitDirectory, label }) => {
  const { t } = useI18n();
  const { git } = useRuntimeAPIs();
  const fetchStatus = useGitStore((state) => state.fetchStatus);
  const refreshLabel = t('chat.workStatus.fork.refresh');

  const refresh = React.useCallback(() => {
    if (!gitDirectory) return;
    refreshProjectStatus(gitDirectory);
    if (!git) return;
    void runBackgroundNetworkTask(() => fetchStatus(gitDirectory, git, {
      force: true,
      silent: true,
      throwOnError: true,
    })).catch(() => undefined);
  }, [fetchStatus, git, gitDirectory]);

  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 truncate" title={directory ?? undefined}>{label}</span>
      {directory ? (
        <RowIconAction
          icon="file-copy"
          label={t('sessions.sidebar.project.actions.copyPath')}
          onClick={() => copyWithToast(
            directory,
            t('sidebarFilesTree.toast.pathCopied'),
            t('sessions.sidebar.project.copyPath.error'),
          )}
        />
      ) : null}
      {gitDirectory ? <RowIconAction icon="refresh" label={refreshLabel} onClick={refresh} /> : null}
    </span>
  );
};

export const ForkProjectFreshness: React.FC<{ gitDirectory: string | null }> = ({ gitDirectory }) => {
  const { t } = useI18n();
  const updatedAt = useProjectFreshness(gitDirectory);
  const now = useMinuteTickerNow(updatedAt !== null);

  if (updatedAt === null) return null;
  const relative = forkRelativeTimeOf(updatedAt, now);
  if (!relative) return null;
  const ago = relative.key === 'common.relative.justNow'
    ? t(relative.key)
    : t(relative.key, { count: relative.count });
  return <WorkStatusNote>{t('chat.workStatus.fork.updated', { ago })}</WorkStatusNote>;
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
  const { comparison, status, refresh } = useBranchComparison(gitDirectory, branch, prBase);

  if (!branch) return null;

  const ahead = comparison?.ahead ?? null;
  const behind = comparison?.behind ?? null;
  const onClick = directory && !isVSCode ? openGit : undefined;
  const detail = status === 'error'
    ? t('chat.workStatus.fork.branch.failed')
    : comparison?.base
      ? t('chat.workStatus.fork.branch.tooltip', { base: comparison.base })
      : undefined;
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
      detail={detail}
      tooltip={tooltip}
      className="mt-1.5"
      value={status === 'error' ? (
        <WorkStatusRowAction onClick={refresh} ariaLabel={t('diffView.actions.retry')}>
          {t('diffView.actions.retry')}
        </WorkStatusRowAction>
      ) : (
        <>
          <ForkBranchComparisonValue comparison={comparison} />
          <RowIconAction
            icon="file-copy"
            label={t('sessions.sidebar.project.actions.copyPath')}
            onClick={() => copyWithToast(
              branch,
              t('sidebarFilesTree.toast.pathCopied'),
              t('sessions.sidebar.project.copyPath.error'),
            )}
          />
        </>
      )}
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
      detail={worktree.path}
      tooltip={(
        <span>
          {t('chat.workStatus.fork.worktree.tooltip', { path: worktree.path })}
          {statusLabel ? <> · {statusLabel}</> : null}
        </span>
      )}
      value={(
        <RowIconAction
          icon="file-copy"
          label={t('sessions.sidebar.project.actions.copyPath')}
          onClick={() => copyWithToast(
            worktree.path,
            t('sidebarFilesTree.toast.pathCopied'),
            t('sessions.sidebar.project.copyPath.error'),
          )}
        />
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

  const openAllChanges = React.useCallback(() => {
    if (!directory || isVSCode) return;
    if (mobile) {
      mobile.openChanges();
      return;
    }
    openContextPanelTab(directory, { mode: 'diff', diffScope: 'working' });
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
      {!isVSCode && directory ? (
        <WorkStatusRow
          icon="file-list-2"
          muted
          label={t('chat.workStatus.fork.changes.openAll')}
          onClick={openAllChanges}
          ariaLabel={t('chat.workStatus.fork.changes.openAll')}
        />
      ) : null}
    </div>
  );
};

export const ForkCommitRow: React.FC<{
  entry: GitLogEntry;
  timeFormat: TimeFormatPreference;
  onOpen?: () => void;
  remoteLink?: string | null;
  onCopyHash?: (hash: string) => void;
}> = ({ entry, timeFormat, onOpen, remoteLink = null, onCopyHash }) => {
  const { t } = useI18n();
  const shortHash = entry.hash.slice(0, 7);
  const author = entry.author_name?.trim() || entry.author_email?.trim() || '';
  const committedAt = new Date(entry.date).getTime();
  const relative = forkRelativeTimeOf(committedAt, Date.now());
  const date = relative
    ? (relative.key === 'common.relative.justNow' ? t(relative.key) : t(relative.key, { count: relative.count }))
    : formatDateTimeForPreference(new Date(entry.date), timeFormat, { month: 'short', day: 'numeric' });
  const absoluteDate = formatDateTimeForPreference(new Date(entry.date), timeFormat, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const detail = [author, date].filter(Boolean).join(' · ');
  const tooltipDetail = [author, absoluteDate].filter(Boolean).join(' · ');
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
          {tooltipDetail ? <><br />{tooltipDetail}</> : null}
        </span>
      )}
      value={(
        <>
          <WorkStatusValue tone="muted">{shortHash}</WorkStatusValue>
          <CommitMenu
            entry={entry}
            remoteLink={remoteLink}
            onCopyHash={(hash) => {
              if (onCopyHash) onCopyHash(hash);
              else copyWithToast(hash, t('gitView.toast.commitHashCopied'), t('sidebarFilesTree.toast.copyFailed'));
            }}
          />
        </>
      )}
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
  const mobile = useMobileAppActions();
  const isVSCode = isVSCodeRuntime();
  const timeFormat = useUIStore((state) => state.timeFormatPreference);
  const openContextPanelTab = useUIStore((state) => state.openContextPanelTab);
  const { commits, status, refresh } = useRecentCommits(gitDirectory, branch, 3);
  const summary = useFreshestSourceControlVisualSummaryForBranch(gitDirectory, branch);
  const descriptor = useSourceControlProvider(summary?.provider);
  const linkContext = React.useMemo<RepositoryLinkContext | null>(() => {
    if (!summary?.url || !summary.repo) return null;
    try {
      return {
        descriptor,
        origin: new URL(summary.url).origin,
        owner: summary.repo.owner,
        repo: summary.repo.repo,
      };
    } catch {
      return null;
    }
  }, [descriptor, summary?.repo, summary?.url]);

  if (!gitDirectory || !branch) return null;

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
      requestCommitFocus(directory || gitDirectory, entry.hash);
    });
  };

  const openAllCommits = () => {
    const target = directory || gitDirectory;
    if (isVSCode || !target) return;
    if (mobile) {
      mobile.openChanges();
      return;
    }
    openContextPanelTab(target, { mode: 'diff', diffScope: 'commit' });
  };

  if (status === 'error') {
    return (
      <div className="mt-3">
        <WorkStatusNote>{t('chat.workStatus.fork.commits.title')}</WorkStatusNote>
        <WorkStatusRow
          icon="error-warning"
          muted
          label={t('commitComparison.loadError')}
          value={<WorkStatusRowAction onClick={refresh} ariaLabel={t('diffView.actions.retry')}>{t('diffView.actions.retry')}</WorkStatusRowAction>}
        />
      </div>
    );
  }

  if (status === 'loading' || commits.length === 0) return null;

  return (
    <div className="mt-3">
      <WorkStatusNote>{t('chat.workStatus.fork.commits.title')}</WorkStatusNote>
      {commits.map((entry) => (
        <ForkCommitRow
          key={entry.hash}
          entry={entry}
          timeFormat={timeFormat}
          onOpen={isVSCode ? undefined : () => openCommit(entry)}
          remoteLink={linkContext ? repositoryCommitLink(linkContext, entry.hash) : null}
        />
      ))}
      {!isVSCode ? (
        <WorkStatusRow
          icon="history"
          muted
          label={t('chat.workStatus.fork.commits.viewAll')}
          onClick={openAllCommits}
          ariaLabel={t('chat.workStatus.fork.commits.viewAll')}
        />
      ) : null}
    </div>
  );
};
