/**
 * The one row that says where the workbench is looking and how fresh it is.
 *
 * Scope is a pair of buttons rather than a menu: there are only two answers,
 * and "all projects" is where an operator starts when something needs them.
 */
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';

export const WorkbenchHeader: React.FC<{
  scope: 'global' | 'project';
  projectLabel: string;
  canUseProject: boolean;
  projectScopeId: string | null;
  onScopeChange: (scope: string) => void;
  updatedLabel: string;
  dispatchLabel?: string | null;
  stale?: boolean;
  dispatchStale?: boolean;
  onRefresh: () => void;
  onClose: () => void;
  showGlobalHint: boolean;
  onOpenSettings: () => void;
}> = ({
  scope,
  projectLabel,
  canUseProject,
  projectScopeId,
  onScopeChange,
  updatedLabel,
  dispatchLabel,
  stale = false,
  dispatchStale = false,
  onRefresh,
  onClose,
  showGlobalHint,
  onOpenSettings,
}) => {
  const { t } = useI18n();

  return (
    <header className="border-b border-edge-muted px-4 pb-2 pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="typography-ui-label font-medium">{t('gitlabRuns.page.title')}</h1>
        <div className="flex items-center gap-1 rounded-md bg-[var(--surface-subtle)] p-0.5" role="group" aria-label={t('gitlabRuns.page.scope.group')}>
          <Button
            size="sm"
            variant={scope === 'project' ? 'outline' : 'ghost'}
            aria-pressed={scope === 'project'}
            className="h-9 md:h-7"
            disabled={!canUseProject || !projectScopeId}
            onClick={() => { if (projectScopeId) onScopeChange(projectScopeId); }}
          >
            {t('gitlabRuns.page.scope.project')}
          </Button>
          <Button
            size="sm"
            variant={scope === 'global' ? 'outline' : 'ghost'}
            aria-pressed={scope === 'global'}
            className="h-9 md:h-7"
            onClick={() => onScopeChange('__all__')}
          >
            {t('gitlabRuns.page.scope.global')}
          </Button>
        </div>
        {scope === 'project' && projectLabel ? (
          <span className="min-w-0 truncate typography-meta text-muted-foreground">{projectLabel}</span>
        ) : null}
        {updatedLabel ? (
          <span className="typography-meta text-muted-foreground">
            {t('gitlabRuns.workbench.updated', { time: updatedLabel })}
          </span>
        ) : null}
        {dispatchLabel ? (
          <span className="hidden typography-meta text-muted-foreground md:inline">{dispatchLabel}</span>
        ) : null}
        <div className="ms-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" className="h-9 md:h-7" onClick={onRefresh}>{t('gitlabRuns.workbench.refresh')}</Button>
          <Button size="sm" variant="ghost" className="size-9 md:size-8" onClick={onClose} aria-label={t('gitlabRuns.page.close')}>
            <Icon name="close" className="size-4" />
          </Button>
        </div>
      </div>
      {stale || dispatchStale ? (
        <p className="mt-1.5 typography-meta text-[var(--status-warning-text)]">
          {t('gitlabRuns.workbench.stale')}
        </p>
      ) : null}
      {showGlobalHint ? (
        <p className="mt-1.5 typography-meta text-muted-foreground">
          {t('gitlabRuns.workbench.globalHint')}{' '}
          <button type="button" className="text-[var(--primary-text)] hover:underline" onClick={onOpenSettings}>
            {t('gitlabRuns.workbench.openSettings')}
          </button>
        </p>
      ) : null}
    </header>
  );
};
