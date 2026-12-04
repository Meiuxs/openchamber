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
  onRefresh,
  onClose,
  showGlobalHint,
  onOpenSettings,
}) => {
  const { t } = useI18n();

  return (
    <header className="border-b border-edge-muted px-4 pb-2 pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="typography-ui-label font-medium">{t('gitlabRuns.page.title')}</span>
        <div className="flex items-center gap-1 rounded-md bg-[var(--surface-subtle)] p-0.5">
          <Button
            size="sm"
            variant={scope === 'project' ? 'secondary' : 'ghost'}
            disabled={!canUseProject || !projectScopeId}
            onClick={() => { if (projectScopeId) onScopeChange(projectScopeId); }}
          >
            {t('gitlabRuns.page.scope.project')}
          </Button>
          <Button
            size="sm"
            variant={scope === 'global' ? 'secondary' : 'ghost'}
            onClick={() => onScopeChange('__all__')}
          >
            {t('gitlabRuns.page.scope.global')}
          </Button>
        </div>
        {scope === 'project' && projectLabel ? (
          <span className="min-w-0 truncate typography-meta text-muted-foreground">{projectLabel}</span>
        ) : null}
        <span className="typography-meta text-muted-foreground">
          {t('gitlabRuns.workbench.updated', { time: updatedLabel })}
        </span>
        {dispatchLabel ? (
          <span className="typography-meta text-muted-foreground">{dispatchLabel}</span>
        ) : null}
        <div className="ms-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onRefresh}>{t('gitlabRuns.workbench.refresh')}</Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label={t('gitlabRuns.page.close')}>
            <Icon name="close" className="size-4" />
          </Button>
        </div>
      </div>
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
