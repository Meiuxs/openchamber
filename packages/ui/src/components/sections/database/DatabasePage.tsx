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
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsProjectSelector } from '@/components/sections/shared/SettingsProjectSelector';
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
import { ENGINE_LABELS, emptySpec } from './bindingSpec';
import { requestSharedEdit } from './sharedEditNavigation';
import {
  formatConfigProblem,
  isSharedScopeSupportedDirectory,
  localBindingConflictOf,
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
  const probingByKey = useDbHealthStore((state) => state.probing);
  const probeHealth = useDbHealthStore((state) => state.probe);
  const probeSharedDefinition = useDbHealthStore((state) => state.probeShared);
  const forgetHealth = useDbHealthStore((state) => state.forget);
  const { confirm: confirmAction, dialog: confirmDialog } = useConfirmDialog();
  const [search, setSearch] = React.useState('');
  const [sort, setSort] = React.useState<SortOrder>('name');
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [loadAttempt, setLoadAttempt] = React.useState(0);
  const [loadFinished, setLoadFinished] = React.useState(false);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [testingAll, setTestingAll] = React.useState(false);
  const loadRequestRef = React.useRef(0);
  const currentDirectoryRef = React.useRef(settingsDirectory);
  const [dialog, setDialog] = React.useState<{ spec: DbBindingSpec; existingId: string | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<DbBindingView | null>(null);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [enableTarget, setEnableTarget] = React.useState<string | null>(null);
  const [pointerTargetId, setPointerTargetId] = React.useState<string | null>(null);
  const [copyTarget, setCopyTarget] = React.useState<DbBindingView | null>(null);
  const gateway = directoryState?.gateway;
  const gatewayAvailable = gateway?.available !== false;
  const configProblems = [
    ...(directoryState?.migrationProblems ?? []),
    ...(directoryState?.sharedProblems ?? []),
  ].map((problem) => formatConfigProblem(problem, t));

  React.useEffect(() => {
    currentDirectoryRef.current = settingsDirectory;
  }, [settingsDirectory]);

  React.useEffect(() => {
    if (!settingsDirectory) {
      loadRequestRef.current += 1;
      setLoadFinished(true);
      setLoadFailed(false);
      return;
    }
    let cancelled = false;
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    setLoadFinished(false);
    setLoadFailed(false);
    void loadState(settingsDirectory).then((ok) => {
      if (cancelled || loadRequestRef.current !== requestId) return;
      setLoadFailed(!ok);
      setLoadFinished(true);
    });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt, loadState, settingsDirectory]);

  const reloadProjectState = React.useCallback(async (): Promise<boolean> => {
    const directory = settingsDirectory;
    if (!directory) return false;
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    const ok = await loadState(directory);
    if (currentDirectoryRef.current === directory && loadRequestRef.current === requestId) {
      setLoadFailed(!ok);
      setLoadFinished(true);
    }
    return ok;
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
    setSearch('');
  }, [view]);

  React.useEffect(() => {
    setSearch('');
  }, [settingsDirectory]);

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
  const probingOf = React.useCallback(
    (bindingId: string): boolean => probingByKey[healthKeyOf(settingsDirectory, bindingId)] === true,
    [probingByKey, settingsDirectory],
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
      const results: DbHealthEntry[] = [];
      await probeInBatches(targets, 3, async (target) => {
        const entry = await probeHealth({ ...target, force: true });
        if (entry) results.push(entry);
      });
      if (results.length > 0) {
        const reachable = results.filter((entry) => entry.ok).length;
        const unreachable = results.length - reachable;
        const summary = t('settings.db.grid.testAllSummary', { reachable, unreachable });
        if (unreachable === 0) toast.success(summary);
        else toast.warning(summary);
      }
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
    const directory = settingsDirectory;
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    const minSpin = new Promise((resolve) => setTimeout(resolve, 500));
    void Promise.all([
      loadState(directory),
      retryShared(),
      minSpin,
    ]).then(async ([loaded]) => {
      if (currentDirectoryRef.current !== directory) return;
      if (directory) {
        if (loadRequestRef.current !== requestId) return;
        setLoadFailed(loaded === false);
        setLoadFinished(true);
      }
      await probeEnabledBindings(true);
    }).catch(() => undefined).finally(() => setIsRefreshing(false));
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
        toast.error(t('settings.sharedDb.toast.enabledFailed'), {
          description: result.error === 'Another database binding already uses this name'
            ? t('settings.sharedDb.toast.nameConflict', { name: enableDefinition.alias })
            : result.error,
        });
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
    if (!readonly) {
      const confirmed = await confirmAction({
        title: t('settings.sharedDb.confirm.readwriteTitle'),
        message: t('settings.sharedDb.confirm.readwriteDescription', {
          name: binding.alias || binding.sharedSlug || binding.id,
        }),
        action: t('settings.sharedDb.confirm.readwriteAction'),
        destructive: true,
      });
      if (!confirmed) return;
    }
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

  const openSharedLibrary = (sharedSlug?: string) => {
    setPointerTargetId(null);
    requestSharedEdit(sharedSlug);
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
        <RuntimeBanner />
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
      <SettingsCardToolbar
        search={bindings.length > 0
          ? {
            value: search,
            onChange: setSearch,
            placeholder: t('settings.db.grid.searchPlaceholder'),
          }
          : null}
        actions={(
          <>
            {bindings.length > 0 ? (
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
            ) : null}
            {bindings.length > 0 && gatewayAvailable ? (
              <Button
                variant="ghost"
                size="sm"
                className="w-7 shrink-0 px-0 text-muted-foreground"
                disabled={testingAll || !settingsDirectory}
                aria-busy={testingAll}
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
              aria-label={t('settings.db.grid.refreshAria')}
              title={t('settings.db.grid.refreshAria')}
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
              void retryShared().then(() => reloadProjectState());
            }}
          >
            {t('settings.sharedDb.project.retry')}
          </Button>
        </div>
      ) : null}

      {!settingsDirectory ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.db.grid.projectRequired')}</p>
      ) : !directoryState && !loadFinished ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.db.grid.loading')}</p>
      ) : null}

      {settingsDirectory && loadFinished && loadFailed ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2">
          <p className="typography-meta text-destructive">{t('settings.db.grid.loadFailed')}</p>
          <Button variant="outline" size="sm" onClick={() => setLoadAttempt((value) => value + 1)}>
            {t('settings.sharedDb.project.retry')}
          </Button>
        </div>
      ) : null}

      {settingsDirectory && directoryState ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 space-y-1">
            <h3 className="typography-ui-label font-medium">{t('settings.db.grid.projectSectionTitle')}</h3>
            <p className="typography-micro text-muted-foreground">{t('settings.db.grid.projectSectionHint')}</p>
          </div>
          <DatabaseTransferActions
            compact
            scope="project"
            directory={settingsDirectory}
            onImported={async () => {
              await reloadProjectState();
              await retryShared();
            }}
          />
        </div>
      ) : null}

      {settingsDirectory && directoryState ? (
        bindings.length === 0 ? (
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
        ) : null
      ) : null}

      <div className={SETTINGS_CARD_GRID_CLASS}>
        {settingsDirectory && directoryState && !(bindings.length > 0 && search.trim()) ? (
          <SettingsAddCard
            label={t('settings.db.grid.addTitle')}
            hint={t('settings.db.grid.addHint')}
            onClick={handleAdd}
            settingsItem="db.create"
          />
        ) : null}
        <DatabaseServerCards
          bindings={directoryState ? filteredBindings : []}
          sharedBySlug={sharedBySlug}
          effectivePrimaryId={effectivePrimaryId}
          healthOf={healthOf}
          probingOf={probingOf}
          onEdit={handleEdit}
          onEditShared={(sharedSlug) => openSharedLibrary(sharedSlug)}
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
        <section className="mt-8">
          <div className="space-y-1 pb-3">
            <h3 className="typography-ui-label font-medium">{t('settings.sharedDb.project.sectionTitle')}</h3>
            <p className="typography-micro text-muted-foreground">{t('settings.sharedDb.project.sectionHint')}</p>
          </div>
          <div className={SETTINGS_CARD_GRID_CLASS}>
            {availableShared.map((definition) => {
              const health = healthByKey[sharedHealthKeyOf(definition.slug)];
              const badge = healthBadgeOf(health, t);
              const conflict = localBindingConflictOf(definition, bindings);
              const endpoint = definition.engine === 'sqlite'
                ? definition.database
                : `${definition.host}:${definition.port}/${definition.database}`;
              return (
                <SettingsCard
                  key={definition.slug}
                  icon={<SettingsCardIcon name="database-2" />}
                  title={definition.alias}
                  subtitle={endpoint}
                  description={conflict
                    ? t('settings.sharedDb.project.conflictHint', { name: conflict.alias })
                    : badge && health && !health.ok ? badge.description : undefined}
                  badges={(
                    <>
                      <SettingsCardChip>{ENGINE_LABELS[definition.engine]}</SettingsCardChip>
                      <SettingsCardChip>{t('settings.sharedDb.grid.globalBadge')}</SettingsCardChip>
                      {conflict ? (
                        <SettingsCardPill tone="warning">
                          {t('settings.sharedDb.project.conflictBadge')}
                        </SettingsCardPill>
                      ) : null}
                      <HealthPill
                        entry={health}
                        checking={probingByKey[sharedHealthKeyOf(definition.slug)] === true}
                      />
                    </>
                  )}
                  footer={<span aria-hidden className="block h-8" />}
                  onOpen={conflict ? () => handleEdit(conflict.id) : () => setEnableTarget(definition.slug)}
                  control={conflict ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`${t('settings.db.grid.action.edit')}: ${conflict.alias}`}
                      onClick={() => handleEdit(conflict.id)}
                    >
                      {t('settings.db.grid.action.edit')}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={t('settings.sharedDb.enable.title', { name: definition.alias })}
                      onClick={() => setEnableTarget(definition.slug)}
                    >
                      {t('settings.sharedDb.project.enable')}
                    </Button>
                  )}
                  actionsLabel={t('settings.mcp.grid.actionsAria', { name: definition.alias })}
                  actions={[
                    { label: t('settings.db.grid.action.test'), icon: 'refresh', onSelect: () => void handleTestSharedDefinition(definition) },
                    conflict
                      ? { label: t('settings.sharedDb.project.action.editShared'), icon: 'edit', onSelect: () => openSharedLibrary(definition.slug) }
                      : { label: t('settings.sharedDb.project.enable'), icon: 'add', onSelect: () => setEnableTarget(definition.slug) },
                  ]}
                />
              );
            })}
          </div>
        </section>
      ) : null}

      <DatabaseOptionsSection />

      {confirmDialog}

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
          onEditShared={() => openSharedLibrary(pointerBinding.sharedSlug ?? undefined)}
          onRemove={() => handleRemoveShared(pointerBinding)}
        />
      ) : null}
    </SettingsPageLayout>
  );
};
