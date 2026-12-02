import React from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { SettingsChipGroup } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { formatDirectoryName } from '@/lib/utils';
import type { ProjectEntry } from '@/lib/api/types';
import { useProjectsStore } from '@/stores/useProjectsStore';

export type SharedScopeMode = 'projects' | 'all';

export interface SharedScopeFieldProps {
  mode: SharedScopeMode;
  onModeChange: (mode: SharedScopeMode) => void;
  selected: readonly string[];
  onSelectedChange: (selected: string[]) => void;
  /** Pre-checked when the user switches to a project list on a new definition. */
  defaultProjectId: string | null;
}

const projectLabel = (project: ProjectEntry): string =>
  project.label?.trim() || formatDirectoryName(project.path) || project.id;

export const SharedScopeField: React.FC<SharedScopeFieldProps> = ({
  mode,
  onModeChange,
  selected,
  onSelectedChange,
  defaultProjectId,
}) => {
  const { t } = useI18n();
  const projects = useProjectsStore((state) => state.projects);

  const toggle = (projectId: string, checked: boolean) => {
    onSelectedChange(checked
      ? [...selected, projectId]
      : selected.filter((id) => id !== projectId));
  };

  const changeMode = (next: SharedScopeMode) => {
    onModeChange(next);
    if (next === 'projects' && selected.length === 0 && defaultProjectId) {
      onSelectedChange([defaultProjectId]);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="typography-meta text-muted-foreground">{t('settings.sharedDb.scope.label')}</span>
        <SettingsChipGroup
          value={mode}
          onChange={changeMode}
          aria-label={t('settings.sharedDb.scope.label')}
          options={[
            { value: 'projects', label: t('settings.sharedDb.scope.projects') },
            { value: 'all', label: t('settings.sharedDb.scope.all') },
          ]}
        />
      </div>
      {mode === 'projects' ? (
        <>
          {projects.length === 0 ? (
            <p className="typography-micro text-muted-foreground">{t('settings.sharedDb.scope.noProjects')}</p>
          ) : (
            <div
              role="group"
              aria-label={t('settings.sharedDb.scope.projects')}
              className="max-h-40 space-y-0.5 overflow-y-auto rounded-lg border border-[var(--interactive-border)] p-2"
            >
              {projects.map((project) => {
                const label = projectLabel(project);
                return (
                  <div
                    key={project.id}
                    className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-[var(--interactive-hover)]"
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
          <p className="typography-micro text-muted-foreground">{t('settings.sharedDb.scope.hint')}</p>
        </>
      ) : null}
    </div>
  );
};
