import React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import {
  SETTINGS_CARD_GRID_CLASS,
  SettingsAddCard,
  SettingsCard,
  SettingsCardChip,
  SettingsCardIcon,
  SettingsCardPill,
  SettingsCardToolbar,
} from '@/components/sections/shared/SettingsCards';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useI18n } from '@/lib/i18n';
import { createProjectIdFromPath } from '@/lib/projectId';
import { useUIStore } from '@/stores/useUIStore';
import { useDbHealthStore } from '@/stores/useDbHealthStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import {
  DEFAULT_DBHUB_VERSION,
  bindingNameOf,
  bindingSlugOf,
  specOfSharedDefinition,
  sharedInputOf,
  type DbBindingSpec,
  type SharedDbDefinition,
  type SharedDbProblem,
} from '@/lib/db-bindings/dsn';
import { sharedHealthKeyOf } from '@/lib/db-bindings/health';

import { BindingDialog } from './BindingDialog';
import { DatabaseHealthPill } from './DatabaseHealthPill';
import { emptySpec } from './bindingSpec';
import { healthBadgeOf } from './healthPresentation';
import {
  isSharedScopeSupportedDirectory,
  projectLabelOf,
  resolveScopeProjects,
  scopeCountKey,
} from './databaseSharedLogic';
import { distributeSharedPointer } from './sharedDistribution';

const relativeTimeOf = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
};

export const SharedLibraryView: React.FC = () => {
  const { t } = useI18n();
  const definitionsBySlug = useDbSharedStore((state) => state.definitionsBySlug);
  const loaded = useDbSharedStore((state) => state.loaded);
  const loading = useDbSharedStore((state) => state.loading);
  const error = useDbSharedStore((state) => state.error);
  const problems = useDbSharedStore((state) => state.problems);
  const ensureLoaded = useDbSharedStore((state) => state.ensureLoaded);
  const reload = useDbSharedStore((state) => state.reload);
  const createShared = useDbSharedStore((state) => state.createShared);
  const updateShared = useDbSharedStore((state) => state.updateShared);
  const removeShared = useDbSharedStore((state) => state.removeShared);
  const npmRegistry = useUIStore((state) => state.npmRegistry);
  const healthByKey = useDbHealthStore((state) => state.byKey);
  const probeSharedDefinition = useDbHealthStore((state) => state.probeShared);
  const forgetSharedHealth = useDbHealthStore((state) => state.forgetShared);
  const projects = useProjectsStore((state) => state.projects);
  const settingsDirectory = useSettingsDirectory();
  const currentProjectId = React.useMemo(
    () => (isSharedScopeSupportedDirectory(settingsDirectory) ? createProjectIdFromPath(settingsDirectory!) : null),
    [settingsDirectory],
  );
  const [search, setSearch] = React.useState('');
  const [dialog, setDialog] = React.useState<{ definition: SharedDbDefinition | null; alias?: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<{ alias: string } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = React.useState('');
  const [deleting, setDeleting] = React.useState(false);
  const [replacing, setReplacing] = React.useState<string | null>(null);

  const dialogSpec = React.useMemo(() => {
    if (dialog?.definition) return specOfSharedDefinition(dialog.definition);
    const spec = emptySpec();
    if (dialog?.alias) spec.alias = dialog.alias;
    return spec;
  }, [dialog]);

  React.useEffect(() => {
    void ensureLoaded();
  }, [ensureLoaded]);

  const allDefinitions = React.useMemo(() => Object.values(definitionsBySlug), [definitionsBySlug]);
  const definitions = React.useMemo(() => {
    const query = search.trim().toLowerCase();
    return allDefinitions
      .filter((definition) => !query
        || definition.alias.includes(query)
        || definition.host.toLowerCase().includes(query)
        || definition.database.toLowerCase().includes(query))
      .sort((left, right) => left.alias.localeCompare(right.alias));
  }, [allDefinitions, search]);
  const problemByAlias = React.useMemo(() => {
    const map = new Map<string, SharedDbProblem>();
    for (const problem of problems) {
      if (!map.has(problem.alias)) map.set(problem.alias, problem);
    }
    return map;
  }, [problems]);
  const orphanProblems = React.useMemo(() => {
    const seen = new Set<string>();
    return problems.filter((problem) => {
      if (definitionsBySlug[problem.alias] || seen.has(problem.alias)) return false;
      seen.add(problem.alias);
      return true;
    });
  }, [problems, definitionsBySlug]);

  const distributeToProjects = async (
    definition: SharedDbDefinition,
    projectIds: readonly string[],
  ): Promise<string | undefined> => {
    const { targets, missing, unsupported } = resolveScopeProjects(
      projectIds,
      useProjectsStore.getState().projects,
    );
    const parts: string[] = [];
    if (targets.length > 0) {
      const mcp = useMcpConfigStore.getState();
      const outcome = await distributeSharedPointer({
        definition,
        targets: targets.map((project) => ({ label: projectLabelOf(project), directory: project.path })),
        version: DEFAULT_DBHUB_VERSION,
        npmRegistry,
        deps: {
          loadProject: (directory) => mcp.loadMcpConfigs({ force: true, directory }),
          existingServerOf: (directory) => mcp.getMcpByName(bindingNameOf(definition.alias), directory),
          createPointer: (draft, directory) => mcp.createMcp(draft, directory),
        },
      });
      if (outcome.enabled.length > 0) parts.push(t('settings.sharedDb.distribute.done', { projects: outcome.enabled.join(', ') }));
      if (outcome.already.length > 0) parts.push(t('settings.sharedDb.distribute.already', { projects: outcome.already.join(', ') }));
      if (outcome.conflict.length > 0) parts.push(t('settings.sharedDb.distribute.conflict', { projects: outcome.conflict.join(', ') }));
      if (outcome.unavailable.length > 0) parts.push(t('settings.sharedDb.distribute.unavailable', { projects: outcome.unavailable.join(', ') }));
      if (outcome.failed.length > 0) parts.push(t('settings.sharedDb.distribute.failed', {
        projects: outcome.failed.map((entry) => `${entry.project} (${entry.error})`).join(', '),
      }));
    }
    if (unsupported.length > 0) parts.push(t('settings.sharedDb.distribute.unsupported', {
      projects: unsupported.map(projectLabelOf).join(', '),
    }));
    if (missing.length > 0) parts.push(t('settings.sharedDb.distribute.missing'));
    return parts.length > 0 ? parts.join('\n') : undefined;
  };

  const handleSave = async (
    draft: DbBindingSpec,
    projectIds?: string[],
    options?: { distribute: boolean },
  ) => {
    const baseInput = sharedInputOf(draft);
    const input = projectIds ? { ...baseInput, projectIds } : baseInput;
    const result = dialog?.definition
      ? await updateShared(dialog.definition.alias, input)
      : await createShared(input);
    if (!result.ok) return { ok: false as const, error: result.error };
    let notice: string | undefined;
    if (options?.distribute && projectIds && projectIds.length > 0) {
      const definition = useDbSharedStore.getState().definitionsBySlug[input.alias];
      if (definition) notice = await distributeToProjects(definition, projectIds);
    }
    if (notice) return { ok: true as const, notice };
    return { ok: true as const };
  };

  const scopeLabelOf = (definition: SharedDbDefinition): string => {
    const count = definition.projectIds?.length ?? 0;
    return count > 0 ? t(scopeCountKey(count), { count }) : t('settings.sharedDb.scope.all');
  };

  const scopeNamesOf = (definition: SharedDbDefinition): string | undefined => {
    const ids = definition.projectIds ?? [];
    if (ids.length === 0) return undefined;
    const byId = new Map(projects.map((project) => [project.id, projectLabelOf(project)]));
    return ids.map((id) => byId.get(id) ?? id).join(', ');
  };

  const handleTestShared = async (definition: SharedDbDefinition) => {
    const entry = await probeSharedDefinition(definition, { force: true });
    if (!entry) return;
    if (entry.ok) {
      toast.success(t('settings.db.dialog.testOk', { detail: entry.detail ?? '' }));
      return;
    }
    toast.error(t('settings.db.dialog.testFailed', {
      detail: healthBadgeOf(entry, t)?.description ?? entry.error ?? '',
    }));
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await removeShared(deleteTarget.alias);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.deleteFailed'), { description: result.error });
        return;
      }
      forgetSharedHealth(deleteTarget.alias);
      toast.success(t('settings.sharedDb.toast.deleted', { name: deleteTarget.alias }));
      setDeleteTarget(null);
      setDeleteConfirm('');
    } finally {
      setDeleting(false);
    }
  };

  const handleReplaceProblem = async (problem: SharedDbProblem) => {
    if (replacing) return;
    setReplacing(problem.alias);
    try {
      const result = await removeShared(problem.alias);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.deleteFailed'), { description: result.error });
        return;
      }
      forgetSharedHealth(problem.alias);
      setDialog({ definition: null, alias: problem.alias });
    } finally {
      setReplacing(null);
    }
  };

  return (
    <>
      <SettingsCardToolbar
        search={{ value: search, onChange: setSearch, placeholder: t('settings.sharedDb.grid.searchPlaceholder') }}
        actions={<span className="typography-micro text-muted-foreground">{t('settings.sharedDb.grid.scopeHint')}</span>}
      />
      {error ? (
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <p className="typography-meta text-destructive">
            {t('settings.sharedDb.toast.loadFailed', { detail: error })}
          </p>
          <Button variant="outline" size="sm" onClick={() => void reload()}>
            {t('settings.sharedDb.project.retry')}
          </Button>
        </div>
      ) : null}
      {!loaded && loading && !error ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.sharedDb.grid.loading')}</p>
      ) : null}
      {loaded && definitions.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">
          {search.trim() && allDefinitions.length > 0
            ? t('settings.sharedDb.grid.noMatches', { query: search.trim() })
            : t('settings.sharedDb.grid.empty')}
        </p>
      ) : null}
      <div className={SETTINGS_CARD_GRID_CLASS}>
        <SettingsAddCard
          label={t('settings.sharedDb.grid.addTitle')}
          hint={t('settings.sharedDb.grid.addHint')}
          onClick={() => setDialog({ definition: null })}
          settingsItem="db.shared.create"
        />
        {definitions.map((definition) => {
          const health = healthByKey[sharedHealthKeyOf(definition.alias)];
          const badge = healthBadgeOf(health, t);
          const problem = problemByAlias.get(definition.alias);
          return (
            <SettingsCard
              key={definition.alias}
              icon={<SettingsCardIcon name="database-2" />}
              title={definition.alias}
              subtitle={`${definition.host}:${definition.port}/${definition.database}`}
              description={problem?.error ?? (badge && health && !health.ok ? badge.description : undefined)}
              badges={(
                <>
                  <SettingsCardChip>{definition.engine === 'mysql' ? 'MySQL' : 'PostgreSQL'}</SettingsCardChip>
                  <SettingsCardPill tone="info">
                    <span title={scopeNamesOf(definition)}>{scopeLabelOf(definition)}</span>
                  </SettingsCardPill>
                  {problem ? (
                    <SettingsCardPill tone="error">
                      <span title={problem.error}>{t('settings.sharedDb.problems.badge')}</span>
                    </SettingsCardPill>
                  ) : null}
                  <DatabaseHealthPill entry={health} />
                </>
              )}
              footer={<SettingsCardChip>{t('settings.sharedDb.grid.updatedAt', { time: relativeTimeOf(definition.updatedAt) })}</SettingsCardChip>}
              onOpen={() => setDialog({ definition })}
              actionsLabel={t('settings.mcp.grid.actionsAria', { name: definition.alias })}
              actions={[
                { label: t('settings.db.grid.action.test'), icon: 'refresh', onSelect: () => void handleTestShared(definition) },
                { label: t('settings.sharedDb.grid.action.edit'), icon: 'edit', onSelect: () => setDialog({ definition }) },
                { label: t('settings.common.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => setDeleteTarget({ alias: definition.alias }) },
              ]}
            />
          );
        })}
      </div>

      {orphanProblems.length > 0 ? (
        <section className="pt-6">
          <h3 className="typography-ui-label font-medium">{t('settings.sharedDb.problems.title')}</h3>
          <div className={`${SETTINGS_CARD_GRID_CLASS} pt-3`}>
            {orphanProblems.map((problem) => (
              <SettingsCard
                key={problem.alias}
                icon={<SettingsCardIcon name="database-2" />}
                title={problem.alias}
                subtitle={problem.error}
                description={t('settings.sharedDb.problems.description')}
                badges={(
                  <SettingsCardPill tone="error">{t('settings.sharedDb.problems.badge')}</SettingsCardPill>
                )}
                actionsLabel={t('settings.mcp.grid.actionsAria', { name: problem.alias })}
                actions={[
                  {
                    label: t('settings.sharedDb.problems.replace'),
                    icon: 'refresh',
                    onSelect: () => void handleReplaceProblem(problem),
                  },
                  {
                    label: t('settings.common.actions.delete'),
                    icon: 'delete-bin',
                    destructive: true,
                    onSelect: () => setDeleteTarget({ alias: problem.alias }),
                  },
                ]}
              />
            ))}
          </div>
        </section>
      ) : null}

      {dialog ? (
        <BindingDialog
          open
          mode="shared"
          spec={dialogSpec}
          existingName={dialog.definition ? bindingNameOf(dialog.definition.alias) : null}
          existingAliases={Object.keys(definitionsBySlug).filter((alias) => alias !== dialog.alias)}
          directory={null}
          npmRegistry={npmRegistry}
          isPrimary={false}
          showPrimarySwitch={false}
          aliasLocked={dialog.definition !== null || Boolean(dialog.alias)}
          sharedProjectIds={dialog.definition?.projectIds ?? null}
          defaultProjectId={currentProjectId}
          onSaved={(name) => forgetSharedHealth(bindingSlugOf(name))}
          onSave={handleSave}
          onClose={() => setDialog(null)}
        />
      ) : null}

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && !deleting) { setDeleteTarget(null); setDeleteConfirm(''); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.sharedDb.deleteDialog.title', { name: deleteTarget?.alias ?? '' })}</DialogTitle>
            <DialogDescription>{t('settings.sharedDb.deleteDialog.description')}</DialogDescription>
          </DialogHeader>
          <Input
            value={deleteConfirm}
            onChange={(event) => setDeleteConfirm(event.target.value)}
            placeholder={deleteTarget?.alias ?? ''}
            aria-label={t('settings.sharedDb.deleteDialog.confirmLabel')}
          />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => { setDeleteTarget(null); setDeleteConfirm(''); }} disabled={deleting}>
              {t('settings.common.actions.cancel')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleDelete()}
              disabled={deleting || deleteConfirm.trim() !== (deleteTarget?.alias ?? '')}
            >
              {t('settings.sharedDb.deleteDialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
