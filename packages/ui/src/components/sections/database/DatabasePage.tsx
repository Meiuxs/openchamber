import React from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsProjectSelector } from '@/components/sections/shared/SettingsProjectSelector';
import {
  SETTINGS_CARD_GRID_CLASS,
  SettingsAddCard,
  SettingsCard,
  SettingsCardChip,
  SettingsCardIcon,
  SettingsCardToolbar,
} from '@/components/sections/shared/SettingsCards';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useI18n } from '@/lib/i18n';
import { createProjectIdFromPath } from '@/lib/projectId';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbHealthStore } from '@/stores/useDbHealthStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import {
  healthKeyOf,
  probeInBatches,
  sharedHealthKeyOf,
  type DbHealthEntry,
} from '@/lib/db-bindings/health';
import {
  isUsableDbBinding,
  listDbBindings,
  specOfBindingView,
  type DbBindingSpec,
  type DbBindingView,
  type DbSharedView,
} from '@/lib/db-bindings/dsn';
import {
  enableSharedBindingRequest,
  removeBindingRequest,
  shareBindingRequest,
  updateSharedEnableRequest,
} from '@/lib/db-bindings/api';

import { BindingDialog } from './BindingDialog';
import { CopyBindingDialog } from './CopyBindingDialog';
import { DatabaseHealthPill as HealthPill } from './DatabaseHealthPill';
import { DatabaseOptionsSection } from './DatabaseOptionsSection';
import { DatabaseScopeSwitcher } from './DatabaseScopeSwitcher';
import { DatabaseServerCards } from './DatabaseServerCards';
import { DatabaseTransferActions } from './DatabaseTransferActions';
import { GatewayAvailabilityBanner } from './GatewayAvailabilityBanner';
import type { DatabaseSettingsView } from './databaseView';
import { EnableSharedBindingDialog, type SharedBindingMode } from './EnableSharedBindingDialog';
import { healthBadgeOf } from './healthPresentation';
import { RuntimeBanner } from './RuntimeBanner';
import { SharedLibraryView } from './SharedLibraryView';
import { SharedPointerDialog } from './SharedPointerDialog';
import { emptySpec } from './bindingSpec';
import {
  isSharedScopeSupportedDirectory,
  newDefinitionProjectIds,
  sharedDefinitionsToEnable,
} from './databaseSharedLogic';

type SortOrder = 'name' | 'updated';

export const DatabasePage: React.FC<{ view: DatabaseSettingsView }> = ({ view }) => {
  const { t } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  const npmRegistry = useUIStore((state) => state.npmRegistry);
  const directoryState = useDbBindingStore((state) =>
    settingsDirectory ? state.stateByDirectory[settingsDirectory] : undefined);
  const loadState = useDbBindingStore((state) => state.loadState);
  const setPrimary = useDbBindingStore((state) => state.setPrimary);
  const sharedBySlug = React.useMemo(() => directoryState?.sharedBySlug ?? {}, [directoryState]);
  const bindings = React.useMemo(() => directoryState?.bindings ?? [], [directoryState]);
  const primaryId = directoryState?.primaryId ?? null;
  const sharedError = useDbSharedStore((state) => state.error);
  const ensureShared = useDbSharedStore((state) => state.ensureLoaded);
  const retryShared = useDbSharedStore((state) => state.reload);
  const healthByKey = useDbHealthStore((state) => state.byKey);
  const probeHealth = useDbHealthStore((state) => state.probe);
  const probeSharedDefinition = useDbHealthStore((state) => state.probeShared);
  const forgetHealth = useDbHealthStore((state) => state.forget);
  const [search, setSearch] = React.useState('');
  const [sort, setSort] = React.useState<SortOrder>('name');
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [testingAll, setTestingAll] = React.useState(false);
  const [dialog, setDialog] = React.useState<{ spec: DbBindingSpec; existingId: string | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<DbBindingView | null>(null);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [enableTarget, setEnableTarget] = React.useState<string | null>(null);
  const [pointerTargetId, setPointerTargetId] = React.useState<string | null>(null);
  const [copyTarget, setCopyTarget] = React.useState<DbBindingView | null>(null);
  const gateway = directoryState?.gateway;
  const gatewayAvailable = gateway?.available !== false;
  const configProblems = [...(directoryState?.migrationProblems ?? []), ...(directoryState?.sharedProblems ?? [])];

  React.useEffect(() => {
    void loadState(settingsDirectory);
  }, [loadState, settingsDirectory]);

  React.useEffect(() => {
    void ensureShared();
  }, [ensureShared]);

  React.useEffect(() => {
    setDialog(null);
    setDeleteTarget(null);
    setEnableTarget(null);
    setPointerTargetId(null);
    setCopyTarget(null);
  }, [view]);

  /**
   * Probe every enabled binding once. Results are cached for a minute and
   * concurrent probes share one process, so opening the page repeatedly is
   * cheap; the refresh button passes `force` to check the database again.
   */
  const probeEnabledBindings = React.useCallback(async (force: boolean) => {
    // The shared library is not a project view: probing project bindings there
    // would start processes the user did not ask for.
    if (view !== 'project' || !settingsDirectory) return;
    const targets = bindings
      .filter((binding) => isUsableDbBinding(binding))
      .map((binding) => ({
        directory: settingsDirectory,
        bindingId: binding.id,
      }));
    await probeInBatches(targets, 3, (target) => probeHealth({
      ...target,
      ...(force ? { force: true } : {}),
    }));
  }, [bindings, settingsDirectory, probeHealth, view]);

  React.useEffect(() => {
    void probeEnabledBindings(false);
  }, [probeEnabledBindings]);

  const healthOf = React.useCallback(
    (bindingId: string): DbHealthEntry | undefined => healthByKey[healthKeyOf(settingsDirectory, bindingId)],
    [healthByKey, settingsDirectory],
  );

  const existingAliases = React.useMemo(() => bindings.map((binding) => binding.alias), [bindings]);

  const handleTestBinding = async (binding: DbBindingView) => {
    if (!settingsDirectory) return;
    const entry = await probeHealth({
      directory: settingsDirectory,
      bindingId: binding.id,
      force: true,
    });
    if (!entry) return;
    if (entry.ok) {
      toast.success(t('settings.db.dialog.testOk', { detail: entry.detail ?? '' }));
      return;
    }
    toast.error(t('settings.db.dialog.testFailed', {
      detail: healthBadgeOf(entry, t)?.description ?? entry.error ?? '',
    }));
  };

  const handleTestSharedDefinition = async (definition: DbSharedView) => {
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

  const handleTestAll = async () => {
    if (testingAll || !settingsDirectory) return;
    setTestingAll(true);
    try {
      const targets = bindings
        .filter((binding) => isUsableDbBinding(binding))
        .map((binding) => ({ directory: settingsDirectory, bindingId: binding.id }));
      await probeInBatches(targets, 3, (target) => probeHealth({ ...target, force: true }));
    } finally {
      setTestingAll(false);
    }
  };

  // With a single binding there is nothing to choose from, so it is the primary
  // without anything being written to the server.
  const usableBindings = React.useMemo(() => listDbBindings(bindings), [bindings]);
  const effectivePrimaryId = React.useMemo(() => {
    if (bindings.length === 1) {
      return bindings[0] && isUsableDbBinding(bindings[0]) ? bindings[0].id : null;
    }
    if (!primaryId) return null;
    return usableBindings.some((binding) => binding.id === primaryId) ? primaryId : null;
  }, [bindings, primaryId, usableBindings]);
  const primaryHintBinding = React.useMemo(() => usableBindings[0] ?? null, [usableBindings]);

  const filteredBindings = React.useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = query
      ? bindings.filter((binding) =>
        binding.alias.toLowerCase().includes(query)
        || binding.id.toLowerCase().includes(query)
        || binding.host.toLowerCase().includes(query)
        || binding.database.toLowerCase().includes(query)
        || binding.engine.toLowerCase().includes(query)
        || (binding.sharedSlug ?? '').toLowerCase().includes(query))
      : [...bindings];
    return filtered.sort((left, right) => {
      if (sort === 'updated') return right.updatedAt.localeCompare(left.updatedAt);
      return left.alias.localeCompare(right.alias) || left.id.localeCompare(right.id);
    });
  }, [bindings, search, sort]);

  const sharedDefinitions = React.useMemo(
    () => Object.values(sharedBySlug).sort((left, right) => left.alias.localeCompare(right.alias)),
    [sharedBySlug],
  );
  const sharedSupported = isSharedScopeSupportedDirectory(settingsDirectory);
  const currentProjectId = React.useMemo(
    () => (sharedSupported && settingsDirectory ? createProjectIdFromPath(settingsDirectory) : null),
    [settingsDirectory, sharedSupported],
  );
  const availableShared = React.useMemo(
    () => (sharedSupported ? sharedDefinitionsToEnable(sharedDefinitions, bindings, currentProjectId) : []),
    [sharedDefinitions, bindings, currentProjectId, sharedSupported],
  );
  const enableDefinition = enableTarget ? (sharedBySlug[enableTarget] ?? null) : null;
  const pointerBinding = pointerTargetId
    ? (bindings.find((binding) => binding.id === pointerTargetId) ?? null)
    : null;
  const pointerDefinition = pointerBinding?.sharedSlug
    ? (sharedBySlug[pointerBinding.sharedSlug] ?? null)
    : null;

  const handleSetPrimary = async (bindingId: string | null) => {
    const result = await setPrimary(settingsDirectory, bindingId);
    if (!result.ok) {
      toast.error(t('settings.db.grid.primaryFailed'), { description: result.error });
    }
  };

  const handleRefresh = () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    const minSpin = new Promise((resolve) => setTimeout(resolve, 500));
    void Promise.all([
      loadState(settingsDirectory),
      retryShared(),
      minSpin,
    ]).then(() => probeEnabledBindings(true)).catch(() => undefined).finally(() => setIsRefreshing(false));
  };

  const handleAdd = () => {
    setDialog({ spec: emptySpec(), existingId: null });
  };

  const handleEdit = (bindingId: string) => {
    const binding = bindings.find((entry) => entry.id === bindingId);
    if (!binding || binding.sharedSlug) return;
    setDialog({ spec: specOfBindingView(binding), existingId: binding.id });
  };

  const handleDelete = async () => {
    if (!deleteTarget || !settingsDirectory) return;
    setIsDeleting(true);
    try {
      const result = await removeBindingRequest(runtimeFetch, settingsDirectory, deleteTarget.id);
      if (!result.ok) {
        toast.error(t('settings.db.toast.deleteFailed'), { description: result.error });
        return;
      }
      forgetHealth(settingsDirectory, deleteTarget.id);
      await loadState(settingsDirectory);
      toast.success(t('settings.db.toast.deleted', { name: deleteTarget.alias }));
      setDeleteTarget(null);
    } catch (error) {
      toast.error(t('settings.db.toast.deleteFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleEnableShared = async (mode: SharedBindingMode, version: string): Promise<boolean> => {
    if (!enableDefinition || !settingsDirectory) return false;
    if (!sharedSupported) {
      toast.error(t('settings.sharedDb.project.unsupported'));
      return false;
    }
    try {
      const result = await enableSharedBindingRequest(runtimeFetch, settingsDirectory, {
        sharedSlug: enableDefinition.slug,
        readonly: mode === 'readonly',
        dbhubVersion: version,
      });
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.enabledFailed'), { description: result.error });
        return false;
      }
      await loadState(settingsDirectory);
      toast.success(t('settings.sharedDb.toast.enabled', { name: enableDefinition.alias }));
      return true;
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.enabledFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
      return false;
    }
  };

  const handleSwitchSharedMode = async (binding: DbBindingView, readonly: boolean) => {
    if (!settingsDirectory) return;
    try {
      const result = await updateSharedEnableRequest(runtimeFetch, settingsDirectory, binding, { readonly });
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.error });
        return;
      }
      await loadState(settingsDirectory);
      forgetHealth(settingsDirectory, binding.id);
      toast.success(t(readonly ? 'settings.sharedDb.toast.readonly' : 'settings.sharedDb.toast.readwrite'));
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const handleToggleSharedDisabled = async (binding: DbBindingView, disabled: boolean) => {
    if (!settingsDirectory) return;
    try {
      const result = await updateSharedEnableRequest(runtimeFetch, settingsDirectory, binding, { disabled });
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.error });
        return;
      }
      await loadState(settingsDirectory);
      forgetHealth(settingsDirectory, binding.id);
      toast.success(disabled
        ? t('settings.sharedDb.toast.disabled', { name: binding.alias })
        : t('settings.sharedDb.toast.enabled', { name: binding.alias }));
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const handleRemoveShared = async (binding: DbBindingView): Promise<boolean> => {
    if (!settingsDirectory) return false;
    try {
      const result = await removeBindingRequest(runtimeFetch, settingsDirectory, binding.id);
      if (!result.ok) {
        toast.error(t('settings.db.toast.deleteFailed'), { description: result.error });
        return false;
      }
      await loadState(settingsDirectory);
      forgetHealth(settingsDirectory, binding.id);
      setPointerTargetId(null);
      toast.success(t('settings.sharedDb.toast.removed', { name: binding.alias }));
      return true;
    } catch (error) {
      toast.error(t('settings.db.toast.deleteFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
      return false;
    }
  };

  const handleSaveAsShared = async (binding: DbBindingView) => {
    if (!sharedSupported || !currentProjectId || !settingsDirectory) {
      toast.error(t('settings.sharedDb.toast.saveAsSharedUnsupported'));
      return;
    }
    try {
      const projectIds = newDefinitionProjectIds(currentProjectId);
      const result = await shareBindingRequest(runtimeFetch, settingsDirectory, binding.id, projectIds);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.error });
        return;
      }
      await loadState(settingsDirectory);
      await useDbSharedStore.getState().reload();
      forgetHealth(settingsDirectory, binding.id);
      toast.success(t(result.created ? 'settings.sharedDb.toast.saved' : 'settings.sharedDb.toast.saveAsSharedIdentical', {
        name: binding.alias,
      }));
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const openSharedLibrary = () => {
    setPointerTargetId(null);
    useUIStore.getState().openSettingsAt('shared-databases');
  };

  if (view === 'shared') {
    return (
      <SettingsPageLayout
        scrollResetKey={view}
        title={t('settings.page.databases.title')}
        namedBySidebar
      >
        <DatabaseScopeSwitcher view={view} />
        <GatewayAvailabilityBanner gateway={gateway} />
        <SharedLibraryView />
      </SettingsPageLayout>
    );
  }

  return (
    <SettingsPageLayout
      scrollResetKey={view}
      title={t('settings.page.databases.title')}
      namedBySidebar
    >
      <DatabaseScopeSwitcher view={view} />
      <GatewayAvailabilityBanner gateway={gateway} />
      <RuntimeBanner />
      {configProblems.length > 0 ? (
        <div role="alert" className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <p className="typography-meta font-medium text-amber-700 dark:text-amber-300">
            {t('settings.db.problems.title')}
          </p>
          <p className="mt-1 typography-micro text-muted-foreground">
            {t('settings.db.problems.description')}
          </p>
          <ul className="mt-2 list-disc ps-5 typography-micro text-muted-foreground">
            {configProblems.map((problem, index) => (
              <li key={`${index}:${problem}`} className="break-words">{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <DatabaseTransferActions
        scope="project"
        directory={settingsDirectory}
        onImported={async () => {
          await loadState(settingsDirectory);
          await retryShared();
        }}
      />
      <DatabaseOptionsSection />
      <SettingsCardToolbar
        search={{
          value: search,
          onChange: setSearch,
          placeholder: t('settings.db.grid.searchPlaceholder'),
        }}
        actions={(
          <>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => setSort((current) => (current === 'name' ? 'updated' : 'name'))}
              aria-label={t('settings.db.grid.sortAria')}
              title={t('settings.db.grid.sortAria')}
            >
              <Icon name="arrow-up-down" className="size-4" />
              <span>{t(sort === 'name' ? 'settings.db.grid.sort.name' : 'settings.db.grid.sort.updated')}</span>
            </Button>
            {bindings.length > 0 && gatewayAvailable ? (
              <Button
                variant="ghost"
                size="sm"
                className="w-7 shrink-0 px-0 text-muted-foreground"
                disabled={testingAll || !settingsDirectory}
                onClick={() => void handleTestAll()}
                aria-label={t('settings.db.grid.action.testAll')}
                title={t('settings.db.grid.action.testAll')}
              >
                <Icon name="check" className={cn('size-4', testingAll && 'animate-pulse')} />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              className="w-7 shrink-0 px-0 text-muted-foreground"
              disabled={isRefreshing}
              onClick={handleRefresh}
              aria-label={t('settings.mcp.sidebar.actions.refreshStatusAria')}
              title={t('settings.mcp.sidebar.actions.refreshStatusTitle')}
            >
              <Icon name="refresh" className={cn('size-4', isRefreshing && 'animate-spin')} />
            </Button>
            <SettingsProjectSelector className="min-w-0 w-56" />
          </>
        )}
      />

      {sharedError ? (
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <p className="typography-meta text-destructive">{t('settings.sharedDb.project.unavailable')}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void retryShared().then(() => loadState(settingsDirectory));
            }}
          >
            {t('settings.sharedDb.project.retry')}
          </Button>
        </div>
      ) : null}

      {bindings.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.db.grid.empty')}</p>
      ) : filteredBindings.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">
          {t('settings.db.grid.noMatches', { query: search.trim() })}
        </p>
      ) : bindings.length > 1 && !effectivePrimaryId && primaryHintBinding ? (
        <p className="pb-2 typography-micro text-muted-foreground">
          {t('settings.db.grid.noPrimaryHint', {
            name: primaryHintBinding.alias || primaryHintBinding.id,
          })}
        </p>
      ) : null}

      <div className={SETTINGS_CARD_GRID_CLASS}>
        <SettingsAddCard
          label={t('settings.db.grid.addTitle')}
          hint={t('settings.db.grid.addHint')}
          onClick={handleAdd}
          settingsItem="db.create"
        />
        <DatabaseServerCards
          bindings={filteredBindings}
          sharedBySlug={sharedBySlug}
          effectivePrimaryId={effectivePrimaryId}
          healthOf={healthOf}
          onEdit={handleEdit}
          onEditShared={openSharedLibrary}
          onOpenPointer={setPointerTargetId}
          onDelete={(bindingId) => {
            const binding = bindings.find((entry) => entry.id === bindingId) ?? null;
            if (binding) setDeleteTarget(binding);
          }}
          onTestBinding={(binding) => { void handleTestBinding(binding); }}
          onSetPrimary={(bindingId) => { void handleSetPrimary(bindingId); }}
          onSwitchSharedMode={(binding, readonly) => { void handleSwitchSharedMode(binding, readonly); }}
          onToggleSharedDisabled={(binding, disabled) => { void handleToggleSharedDisabled(binding, disabled); }}
          onRemoveShared={(binding) => { void handleRemoveShared(binding); }}
          onCopyToProject={setCopyTarget}
          onSaveAsShared={(binding) => { void handleSaveAsShared(binding); }}
          gatewayAvailable={gatewayAvailable}
        />
      </div>

      {!sharedSupported && sharedDefinitions.length > 0 ? (
        <p className="pt-4 typography-micro text-muted-foreground">{t('settings.sharedDb.project.unsupported')}</p>
      ) : null}

      {availableShared.length > 0 ? (
        <section className="pt-6">
          <h3 className="typography-ui-label font-medium">{t('settings.sharedDb.project.sectionTitle')}</h3>
          <p className="pb-3 typography-micro text-muted-foreground">{t('settings.sharedDb.project.sectionHint')}</p>
          <div className={SETTINGS_CARD_GRID_CLASS}>
            {availableShared.map((definition) => {
              const health = healthByKey[sharedHealthKeyOf(definition.slug)];
              const badge = healthBadgeOf(health, t);
              const endpoint = definition.engine === 'sqlite'
                ? definition.database
                : `${definition.host}:${definition.port}/${definition.database}`;
              return (
                <SettingsCard
                  key={definition.slug}
                  icon={<SettingsCardIcon name="database-2" />}
                  title={definition.alias}
                  subtitle={endpoint}
                  description={badge && health && !health.ok ? badge.description : undefined}
                  badges={(
                    <>
                      <SettingsCardChip>{t('settings.sharedDb.grid.globalBadge')}</SettingsCardChip>
                      <HealthPill entry={health} />
                    </>
                  )}
                  actionsLabel={t('settings.mcp.grid.actionsAria', { name: definition.alias })}
                  actions={[
                    { label: t('settings.db.grid.action.test'), icon: 'refresh', onSelect: () => void handleTestSharedDefinition(definition) },
                    { label: t('settings.sharedDb.project.enable'), icon: 'add', onSelect: () => setEnableTarget(definition.slug) },
                  ]}
                />
              );
            })}
          </div>
        </section>
      ) : null}

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && !isDeleting) setDeleteTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.db.deleteDialog.title', { name: deleteTarget?.alias ?? '' })}</DialogTitle>
            <DialogDescription>{t('settings.db.deleteDialog.description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)} disabled={isDeleting}>
              {t('settings.common.actions.cancel')}
            </Button>
            <Button variant="destructive" size="sm" onClick={() => void handleDelete()} disabled={isDeleting}>
              {t('settings.common.actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {dialog !== null ? (
        <BindingDialog
          open
          spec={dialog.spec}
          existingId={dialog.existingId}
          existingAliases={existingAliases}
          directory={settingsDirectory}
          npmRegistry={npmRegistry}
          isPrimary={dialog.existingId !== null && effectivePrimaryId === dialog.existingId}
          showPrimarySwitch={dialog.existingId === null ? bindings.length > 0 : bindings.length > 1}
          onSaved={(saved) => {
            if (saved.id) forgetHealth(settingsDirectory, saved.id);
            if (dialog.existingId) forgetHealth(settingsDirectory, dialog.existingId);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}

      <CopyBindingDialog
        binding={copyTarget}
        directory={settingsDirectory}
        onClose={() => setCopyTarget(null)}
        onCopied={async (targetDirectory) => {
          await loadState(targetDirectory);
        }}
      />

      <EnableSharedBindingDialog
        definition={enableDefinition}
        onClose={() => setEnableTarget(null)}
        onConfirm={handleEnableShared}
      />

      {pointerBinding && pointerBinding.sharedSlug ? (
        <SharedPointerDialog
          binding={pointerBinding}
          definition={pointerDefinition}
          onClose={() => setPointerTargetId(null)}
          onSwitchMode={() => handleSwitchSharedMode(pointerBinding, !pointerBinding.readonly)}
          onEditShared={openSharedLibrary}
          onRemove={() => handleRemoveShared(pointerBinding)}
        />
      ) : null}
    </SettingsPageLayout>
  );
};
