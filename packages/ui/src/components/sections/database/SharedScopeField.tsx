import React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SettingsChipGroup } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { ProjectEntry } from '@/lib/api/types';
import { useProjectsStore } from '@/stores/useProjectsStore';

import {
  filterScopeProjects,
  isLocalSharedProject,
  missingScopeProjectIds,
  projectLabelOf,
} from './databaseSharedLogic';

export type SharedScopeMode = 'projects' | 'all';

interface SharedScopeFieldProps {
  mode: SharedScopeMode;
  onModeChange: (mode: SharedScopeMode) => void;
  selected: readonly string[];
  onSelectedChange: (selected: string[]) => void;
  /** Pre-checked when the user switches to a project list on a new definition. */
  defaultProjectId: string | null;
}

const projectRowClass = 'flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-[var(--interactive-hover)]';

export const SharedScopeField: React.FC<SharedScopeFieldProps> = ({
  mode,
  onModeChange,
  selected,
  onSelectedChange,
  defaultProjectId,
}) => {
  const { t } = useI18n();
  const projects = useProjectsStore((state) => state.projects);
  const [search, setSearch] = React.useState('');

  const localProjects = React.useMemo(() => projects.filter(isLocalSharedProject), [projects]);
  const missing = React.useMemo(
    () => missingScopeProjectIds(selected, localProjects),
    [selected, localProjects],
  );
  const visible = React.useMemo(
    () => filterScopeProjects(localProjects, search),
    [localProjects, search],
  );

  const toggle = (projectId: string, checked: boolean) => {
    onSelectedChange(checked
      ? [...selected, projectId]
      : selected.filter((id) => id !== projectId));
  };

  const selectVisible = () => {
    const known = new Set(selected);
    onSelectedChange([
      ...selected,
      ...visible.filter((project) => !known.has(project.id)).map((project) => project.id),
    ]);
  };

  const removeMissing = () => {
    onSelectedChange(selected.filter((id) => !missing.includes(id)));
  };

  const changeMode = (next: SharedScopeMode) => {
    if (next === mode) return;
    if (next === 'projects' && localProjects.length === 0) return;
    onModeChange(next);
    if (
      next === 'projects'
      && selected.length === 0
      && defaultProjectId
      && localProjects.some((project) => project.id === defaultProjectId)
    ) {
      onSelectedChange([defaultProjectId]);
    }
  };

  const selectedLabel = (project: ProjectEntry) => projectLabelOf(project);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="typography-meta text-muted-foreground">{t('settings.sharedDb.scope.label')}</span>
        <SettingsChipGroup
          value={mode}
          onChange={changeMode}
          aria-label={t('settings.sharedDb.scope.label')}
          options={[
            { value: 'projects', label: t('settings.sharedDb.scope.projects'), disabled: localProjects.length === 0 },
            { value: 'all', label: t('settings.sharedDb.scope.all') },
          ]}
        />
      </div>
      {mode === 'projects' ? (
        <>
          {localProjects.length === 0 ? (
            <p className="typography-micro text-muted-foreground">{t('settings.sharedDb.scope.noProjects')}</p>
          ) : (
            <>
              <Input
                type="search"
                inputSize="compact"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t('settings.sharedDb.scope.searchPlaceholder')}
                aria-label={t('settings.sharedDb.scope.searchPlaceholder')}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="typography-micro text-muted-foreground">
                  {t('settings.sharedDb.scope.selectedCount', { selected: selected.length, total: localProjects.length })}
                </span>
                <span className="flex items-center gap-1">
                  <Button type="button" variant="ghost" size="sm" onClick={selectVisible}>
                    {t(search.trim() ? 'settings.sharedDb.scope.selectVisible' : 'settings.sharedDb.scope.selectAll')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onSelectedChange([])}
                    disabled={selected.length === 0}
                  >
                    {t('settings.sharedDb.scope.clear')}
                  </Button>
                </span>
              </div>
              {visible.length === 0 ? (
                <p className="typography-micro text-muted-foreground">{t('settings.sharedDb.scope.noMatches')}</p>
              ) : (
                <div
                  role="group"
                  aria-label={t('settings.sharedDb.scope.projects')}
                  className="max-h-40 space-y-0.5 overflow-y-auto rounded-lg border border-[var(--interactive-border)] p-2"
                >
                  {visible.map((project) => {
                    const label = selectedLabel(project);
                    return (
                      <div
                        key={project.id}
                        className={projectRowClass}
                        onClick={() => toggle(project.id, !selected.includes(project.id))}
                      >
                        <Checkbox
                          checked={selected.includes(project.id)}
                          onChange={(checked) => toggle(project.id, checked)}
                          ariaLabel={label}
                        />
                        <span className="min-w-0 flex-1 truncate typography-meta">{label}</span>
                        <span className="hidden max-w-[55%] min-w-0 truncate typography-micro text-muted-foreground sm:block">
                          {project.path}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
              {missing.length > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--status-warning)]/30 bg-[var(--status-warning)]/10 px-2 py-1.5">
                  <span className="typography-micro text-[var(--status-warning)]">{t('settings.sharedDb.scope.missing')}</span>
                  <Button type="button" variant="ghost" size="sm" onClick={removeMissing}>
                    {t('settings.sharedDb.scope.removeMissing')}
                  </Button>
                </div>
              ) : null}
            </>
          )}
          <p className="typography-micro text-muted-foreground">{t('settings.sharedDb.scope.hint')}</p>
        </>
      ) : null}
    </div>
  );
};
