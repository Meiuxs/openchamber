import React from 'react';
import { useShallow } from 'zustand/react/shallow';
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
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbHealthStore } from '@/stores/useDbHealthStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import {
  envRecordToArray,
  selectMcpServersForDirectory,
  useMcpConfigStore,
  type McpServerWithScope,
} from '@/stores/useMcpConfigStore';
import { useMcpStore } from '@/stores/useMcpStore';
import type { McpServerStatus } from '@/lib/opencode/model';
import {
  healthKeyOf,
  probeInBatches,
  sharedHealthKeyOf,
  type DbHealthEntry,
} from '@/lib/db-bindings/health';
import {
  DBHUB_NAME_PREFIX,
  bindingNameOf,
  bindingSlugOf,
  buildDbDsn,
  buildSharedPointerDraft,
  dbhubVersionOfServer,
  dsnOfSharedDefinition,
  isDbhubServer,
  readDbBindingSpec,
  sharedInputOf,
  sharedModeOfServer,
  sharedRevisionOfServer,
  sharedSlugOfServer,
  type DbBindingSpec,
  type SharedDbDefinition,
} from '@/lib/db-bindings/dsn';

import { BindingDialog } from './BindingDialog';
import { DatabaseHealthPill as HealthPill } from './DatabaseHealthPill';
import { DatabaseScopeSwitcher } from './DatabaseScopeSwitcher';
import { DatabaseServerCards } from './DatabaseServerCards';
import { removeBindingToml } from './bindingFiles';
import type { DatabaseSettingsView } from './databaseView';
import { EnableSharedBindingDialog, type SharedBindingMode } from './EnableSharedBindingDialog';
import { healthBadgeOf, mcpStatusDescription } from './healthPresentation';
import { SharedLibraryView } from './SharedLibraryView';
import { SharedPointerDialog } from './SharedPointerDialog';
import { emptySpec } from './bindingSpec';
import {
  isSharedDefinitionInProjectScope,
  isSharedPointerMisconfigured,
  isSharedPointerStale,
  isSharedScopeSupportedDirectory,
  newDefinitionProjectIds,
  sharedDefinitionsToEnable,
} from './databaseSharedLogic';

export const DatabasePage: React.FC<{ view: DatabaseSettingsView }> = ({ view }) => {
  const { t } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  const npmRegistry = useUIStore((state) => state.npmRegistry);
  const { loadMcpConfigs, createMcp, updateMcp, deleteMcp } = useMcpConfigStore(useShallow((s) => ({
    loadMcpConfigs: s.loadMcpConfigs,
    createMcp: s.createMcp,
    updateMcp: s.updateMcp,
    deleteMcp: s.deleteMcp,
  })));
  // Select the store's stable array; filtering inside a selector would return a
  // fresh array on every snapshot and spin React's useSyncExternalStore forever.
  const allServers = useMcpConfigStore((state) =>
    selectMcpServersForDirectory(state, settingsDirectory));
  const servers = React.useMemo(() => allServers.filter(isDbhubServer), [allServers]);
  const existingAliases = React.useMemo(
    () => servers.map((server) => (server.name.startsWith(DBHUB_NAME_PREFIX) ? server.name.slice(DBHUB_NAME_PREFIX.length) : server.name)),
    [servers],
  );
  const mcpStatus = useMcpStore((state) => state.getStatusForDirectory(settingsDirectory));
  const refreshStatus = useMcpStore((state) => state.refresh);
  const primaryEntry = useDbBindingStore((state) =>
    settingsDirectory ? (state.primaryByDirectory[settingsDirectory] ?? null) : null);
  const loadPrimary = useDbBindingStore((state) => state.loadPrimary);
  const setPrimary = useDbBindingStore((state) => state.setPrimary);
  const sharedBySlug = useDbSharedStore((state) => state.definitionsBySlug);
  const sharedError = useDbSharedStore((state) => state.error);
  const sharedLoaded = useDbSharedStore((state) => state.loaded);
  const sharedProblems = useDbSharedStore((state) => state.problems);
  const ensureShared = useDbSharedStore((state) => state.ensureLoaded);
  const retryShared = useDbSharedStore((state) => state.reload);
  const createShared = useDbSharedStore((state) => state.createShared);
  const healthByKey = useDbHealthStore((state) => state.byKey);
  const probeHealth = useDbHealthStore((state) => state.probe);
  const probeSharedDefinition = useDbHealthStore((state) => state.probeShared);
  const forgetHealth = useDbHealthStore((state) => state.forget);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [dialogSpec, setDialogSpec] = React.useState<DbBindingSpec | null>(null);
  const [dialogExistingName, setDialogExistingName] = React.useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<string | null>(null);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [enableTarget, setEnableTarget] = React.useState<string | null>(null);
  const [pointerTarget, setPointerTarget] = React.useState<string | null>(null);

  React.useEffect(() => {
    void loadMcpConfigs({ directory: settingsDirectory });
  }, [loadMcpConfigs, settingsDirectory]);

  React.useEffect(() => {
    void loadPrimary(settingsDirectory);
  }, [loadPrimary, settingsDirectory]);

  React.useEffect(() => {
    void ensureShared();
  }, [ensureShared]);

  React.useEffect(() => {
    setDialogSpec(null);
    setDialogExistingName(null);
    setDeleteTarget(null);
    setEnableTarget(null);
    setPointerTarget(null);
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
    const targets = servers
      .filter((server) => server.disabled !== true)
      .map((server) => ({
        directory: settingsDirectory,
        name: server.name,
        alias: bindingSlugOf(server.name),
        dbhubVersion: dbhubVersionOfServer(server),
      }));
    await probeInBatches(targets, 3, (target) => probeHealth({
      ...target,
      ...(force ? { force: true } : {}),
    }));
  }, [servers, settingsDirectory, probeHealth, view]);

  React.useEffect(() => {
    void probeEnabledBindings(false);
  }, [probeEnabledBindings]);

  const healthOf = React.useCallback(
    (name: string): DbHealthEntry | undefined => healthByKey[healthKeyOf(settingsDirectory, name)],
    [healthByKey, settingsDirectory],
  );

  const mcpErrorOf = React.useCallback(
    (name: string): string | undefined =>
      (mcpStatus[name]?.status.status === 'failed' ? mcpStatus[name]?.status.error : undefined),
    [mcpStatus],
  );

  const statusOf = React.useCallback(
    (name: string): McpServerStatus['status']['status'] | undefined => mcpStatus[name]?.status.status,
    [mcpStatus],
  );

  // A probe failure explains itself; otherwise show why the MCP process failed.
  const cardDescriptionOf = React.useCallback(
    (name: string): string | undefined => {
      const entry = healthOf(name);
      const badge = healthBadgeOf(entry, t);
      if (badge && entry && !entry.ok && badge.description) return badge.description;
      return mcpStatusDescription(mcpErrorOf(name));
    },
    [healthOf, mcpErrorOf, t],
  );

  const handleTestBinding = async (server: McpServerWithScope) => {
    if (!settingsDirectory) return;
    const entry = await probeHealth({
      directory: settingsDirectory,
      name: server.name,
      alias: bindingSlugOf(server.name),
      dbhubVersion: dbhubVersionOfServer(server),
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

  const handleTestSharedDefinition = async (definition: SharedDbDefinition) => {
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

  // With a single binding there is nothing to choose from, so it is the primary
  // without anything being written to disk.
  const usableServer = React.useCallback(
    (server: McpServerWithScope): boolean =>
      server.disabled !== true && readDbBindingSpec(server, sharedBySlug) !== null,
    [sharedBySlug],
  );
  const effectivePrimary = React.useMemo(() => {
    if (servers.length === 1) return servers[0] && usableServer(servers[0]) ? servers[0].name : null;
    if (!primaryEntry) return null;
    return servers.some((server) => server.name === primaryEntry && usableServer(server)) ? primaryEntry : null;
  }, [servers, primaryEntry, usableServer]);
  const primaryHintBinding = React.useMemo(
    () => servers.find((server) => usableServer(server)) ?? null,
    [servers, usableServer],
  );

  const sharedDefinitions = React.useMemo(() => Object.values(sharedBySlug), [sharedBySlug]);
  const sharedSupported = isSharedScopeSupportedDirectory(settingsDirectory);
  const currentProjectId = React.useMemo(
    () => (sharedSupported && settingsDirectory ? createProjectIdFromPath(settingsDirectory) : null),
    [settingsDirectory, sharedSupported],
  );
  const availableShared = React.useMemo(
    () => (sharedSupported ? sharedDefinitionsToEnable(sharedDefinitions, servers, currentProjectId) : []),
    [sharedDefinitions, servers, currentProjectId, sharedSupported],
  );
  const enableDefinition = enableTarget ? (sharedBySlug[enableTarget] ?? null) : null;
  const pointerServer = pointerTarget ? (servers.find((server) => server.name === pointerTarget) ?? null) : null;
  const pointerDefinition = React.useMemo(() => {
    if (!pointerServer) return null;
    const slug = sharedSlugOfServer(pointerServer);
    return slug ? (sharedBySlug[slug] ?? null) : null;
  }, [pointerServer, sharedBySlug]);

  const handleSetPrimary = async (name: string | null) => {
    const result = await setPrimary(settingsDirectory, name);
    if (!result.ok) {
      toast.error(t('settings.db.grid.primaryFailed'), { description: result.error });
    }
  };

  const handleRefresh = () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    const minSpin = new Promise((resolve) => setTimeout(resolve, 500));
    void Promise.all([
      refreshStatus({ directory: settingsDirectory, silent: true }).catch(() => undefined),
      retryShared(),
      minSpin,
    ]).then(() => probeEnabledBindings(true)).catch(() => undefined).finally(() => setIsRefreshing(false));
  };

  const handleAdd = () => {
    setDialogExistingName(null);
    setDialogSpec(emptySpec());
  };

  const handleEdit = (name: string) => {
    const server = servers.find((entry) => entry.name === name);
    const spec = server ? readDbBindingSpec(server, sharedBySlug) : null;
    setDialogExistingName(name);
    setDialogSpec(spec ?? emptySpec());
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      const result = await deleteMcp(deleteTarget, settingsDirectory);
      if (!result.ok) {
        toast.error(t('settings.db.toast.deleteFailed'), {
          description: result.message || result.warning,
        });
        return;
      }
      // The entry is gone; drop the dbhub.toml it pointed at as well.
      const alias = deleteTarget.startsWith(DBHUB_NAME_PREFIX)
        ? deleteTarget.slice(DBHUB_NAME_PREFIX.length)
        : deleteTarget;
      const removedToml = await removeBindingToml(alias, settingsDirectory);
      if (!removedToml.ok) {
        toast.error(t('settings.db.toast.oldTomlCleanupFailed'), { description: removedToml.error });
      }
      forgetHealth(settingsDirectory, deleteTarget);
      if (deleteTarget === effectivePrimary) {
        await setPrimary(settingsDirectory, null);
      }
      toast.success(result.message || t('settings.db.toast.deleted', { name: deleteTarget }));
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
    if (!enableDefinition) return false;
    if (!sharedSupported) {
      toast.error(t('settings.sharedDb.project.unsupported'));
      return false;
    }
    const name = bindingNameOf(enableDefinition.alias);
    try {
      const existing = servers.find((entry) => entry.name === name);
      if (existing) {
        if (sharedSlugOfServer(existing) !== enableDefinition.alias) {
          toast.error(t('settings.sharedDb.toast.nameConflict', { name }));
          return false;
        }
        if (existing.disabled === true) {
          const updated = await updateMcp(name, { disabled: false }, settingsDirectory);
          if (!updated.ok) {
            toast.error(t('settings.sharedDb.toast.enabledFailed'), { description: updated.message });
            return false;
          }
          await loadMcpConfigs({ force: true, directory: settingsDirectory });
        }
        forgetHealth(settingsDirectory, name);
        toast.success(t('settings.sharedDb.toast.enabled', { name: enableDefinition.alias }));
        return true;
      }
      const draft = buildSharedPointerDraft({
        alias: enableDefinition.alias,
        version,
        readonly: mode === 'readonly',
        configPath: mode === 'readonly' ? enableDefinition.readonlyConfigPath : enableDefinition.readwriteConfigPath,
        revision: enableDefinition.updatedAt,
        npmRegistry: npmRegistry || null,
      });
      const result = await createMcp(draft, settingsDirectory);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.enabledFailed'), { description: result.message });
        return false;
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
      forgetHealth(settingsDirectory, name);
      toast.success(t('settings.sharedDb.toast.enabled', { name: enableDefinition.alias }));
      return true;
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.enabledFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
      return false;
    }
  };

  const handleToggleSharedEnabled = async (server: McpServerWithScope): Promise<boolean> => {
    const nextDisabled = server.disabled !== true;
    try {
      const result = await updateMcp(server.name, { disabled: nextDisabled }, settingsDirectory);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.message });
        return false;
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
      forgetHealth(settingsDirectory, server.name);
      toast.success(t(nextDisabled ? 'settings.sharedDb.toast.disabled' : 'settings.sharedDb.toast.enabled', {
        name: server.name.slice(DBHUB_NAME_PREFIX.length),
      }));
      return true;
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
      return false;
    }
  };

  const handleSwitchSharedMode = async (server: McpServerWithScope, definition: SharedDbDefinition) => {
    const next = sharedModeOfServer(server) === 'readonly' ? 'readwrite' : 'readonly';
    try {
      const draft = buildSharedPointerDraft({
        alias: definition.alias,
        version: dbhubVersionOfServer(server),
        readonly: next === 'readonly',
        configPath: next === 'readonly' ? definition.readonlyConfigPath : definition.readwriteConfigPath,
        revision: sharedRevisionOfServer(server) ?? definition.updatedAt,
        npmRegistry: npmRegistry || null,
        disabled: server.disabled === true,
      });
      const result = await updateMcp(server.name, draft, settingsDirectory);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.message });
        return;
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
      forgetHealth(settingsDirectory, server.name);
      toast.success(t(next === 'readonly' ? 'settings.sharedDb.toast.readonly' : 'settings.sharedDb.toast.readwrite'));
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const handleReloadShared = async (server: McpServerWithScope, definition: SharedDbDefinition) => {
    try {
      const environment = { ...(server.environment ?? {}), OPENCHAMBER_DB_REVISION: definition.updatedAt };
      const result = await updateMcp(server.name, { environment: envRecordToArray(environment) }, settingsDirectory);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.saveFailed'), { description: result.message });
        return;
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
      forgetHealth(settingsDirectory, server.name);
      toast.success(t('settings.sharedDb.toast.reloaded'));
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const handleFixSharedPointer = async (server: McpServerWithScope, definition: SharedDbDefinition) => {
    try {
      const readonly = sharedModeOfServer(server) === 'readonly';
      const draft = buildSharedPointerDraft({
        alias: definition.alias,
        version: dbhubVersionOfServer(server),
        readonly,
        configPath: readonly ? definition.readonlyConfigPath : definition.readwriteConfigPath,
        revision: definition.updatedAt,
        npmRegistry: npmRegistry || null,
        disabled: server.disabled === true,
      });
      const result = await updateMcp(server.name, draft, settingsDirectory);
      if (!result.ok) {
        toast.error(t('settings.sharedDb.toast.fixFailed'), { description: result.message });
        return;
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
      forgetHealth(settingsDirectory, server.name);
      toast.success(t('settings.sharedDb.toast.reloaded'));
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.fixFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const handleRemoveShared = async (server: McpServerWithScope): Promise<boolean> => {
    try {
      const result = await deleteMcp(server.name, settingsDirectory);
      if (!result.ok) {
        toast.error(t('settings.db.toast.deleteFailed'), {
          description: result.message || result.warning,
        });
        return false;
      }
      if (effectivePrimary === server.name) {
        await setPrimary(settingsDirectory, null);
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
      forgetHealth(settingsDirectory, server.name);
      setPointerTarget(null);
      toast.success(t('settings.sharedDb.toast.removed', { name: server.name.slice(DBHUB_NAME_PREFIX.length) }));
      return true;
    } catch (error) {
      toast.error(t('settings.db.toast.deleteFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
      return false;
    }
  };

  const openSharedLibrary = () => {
    setPointerTarget(null);
    useUIStore.getState().openSettingsAt('shared-databases');
  };

  const handleSaveAsShared = async (server: McpServerWithScope, spec: DbBindingSpec) => {
    if (!sharedSupported || !currentProjectId) {
      toast.error(t('settings.sharedDb.toast.saveAsSharedUnsupported'));
      return;
    }
    const input = sharedInputOf(spec);
    try {
      const existing = sharedBySlug[input.alias];
      if (existing) {
        if (dsnOfSharedDefinition(existing) !== buildDbDsn(spec)) {
          toast.error(t('settings.sharedDb.toast.saveAsSharedConflict'));
          return;
        }
        if (!isSharedDefinitionInProjectScope(existing, currentProjectId)) {
          toast.error(t('settings.sharedDb.toast.saveAsSharedOutOfScope'));
          return;
        }
      } else {
        const scopedProjectIds = newDefinitionProjectIds(currentProjectId);
        const created = await createShared({
          ...input,
          ...(scopedProjectIds ? { projectIds: scopedProjectIds } : {}),
        });
        if (!created.ok) {
          toast.error(t('settings.sharedDb.toast.saveFailed'), { description: created.error });
          return;
        }
      }
      const definition = useDbSharedStore.getState().definitionsBySlug[input.alias] ?? existing;
      if (!definition) return;
      const draft = buildSharedPointerDraft({
        alias: definition.alias,
        version: dbhubVersionOfServer(server),
        readonly: spec.readonly,
        configPath: spec.readonly ? definition.readonlyConfigPath : definition.readwriteConfigPath,
        revision: definition.updatedAt,
        npmRegistry: npmRegistry || null,
        disabled: server.disabled === true,
      });
      const updated = await updateMcp(server.name, draft, settingsDirectory);
      if (!updated.ok) {
        toast.error(t('settings.db.toast.saveFailed'), { description: updated.message });
        return;
      }
      const removed = await removeBindingToml(server.name, settingsDirectory);
      if (!removed.ok) {
        toast.error(t('settings.db.toast.oldTomlCleanupFailed'), { description: removed.error });
      }
      await loadMcpConfigs({ force: true, directory: settingsDirectory });
      forgetHealth(settingsDirectory, server.name);
      toast.success(t(existing ? 'settings.sharedDb.toast.saveAsSharedIdentical' : 'settings.sharedDb.toast.saved', {
        name: definition.alias,
      }));
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  if (view === 'shared') {
    return (
      <SettingsPageLayout
        scrollResetKey={view}
        title={t('settings.page.databases.title')}
        namedBySidebar
      >
        <DatabaseScopeSwitcher view={view} />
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
      <SettingsCardToolbar
        search={null}
        actions={(
          <>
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
          <Button variant="outline" size="sm" onClick={() => void retryShared()}>
            {t('settings.sharedDb.project.retry')}
          </Button>
        </div>
      ) : null}

      {servers.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.db.grid.empty')}</p>
      ) : servers.length > 1 && !effectivePrimary && primaryHintBinding ? (
        <p className="pb-2 typography-micro text-muted-foreground">
          {t('settings.db.grid.noPrimaryHint', {
            name: (readDbBindingSpec(primaryHintBinding, sharedBySlug)?.alias) || primaryHintBinding.name,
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
          servers={servers}
          sharedBySlug={sharedBySlug}
          sharedLoaded={sharedLoaded}
          sharedError={sharedError}
          sharedProblems={sharedProblems}
          currentProjectId={currentProjectId}
          effectivePrimary={effectivePrimary}
          healthOf={healthOf}
          cardDescriptionOf={cardDescriptionOf}
          statusOf={statusOf}
          errorOf={mcpErrorOf}
          onEdit={handleEdit}
          onEditShared={openSharedLibrary}
          onOpenPointer={setPointerTarget}
          onDelete={setDeleteTarget}
          onTestBinding={(server) => { void handleTestBinding(server); }}
          onSaveAsShared={(server, spec) => { void handleSaveAsShared(server, spec); }}
          onSetPrimary={(name) => { void handleSetPrimary(name); }}
          onToggleSharedEnabled={(server) => { void handleToggleSharedEnabled(server); }}
          onRemoveShared={(server) => { void handleRemoveShared(server); }}
          onReloadShared={(server, definition) => { void handleReloadShared(server, definition); }}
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
              const health = healthByKey[sharedHealthKeyOf(definition.alias)];
              const badge = healthBadgeOf(health, t);
              return (
                <SettingsCard
                  key={definition.alias}
                  icon={<SettingsCardIcon name="database-2" />}
                  title={definition.alias}
                  subtitle={`${definition.host}:${definition.port}/${definition.database}`}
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
                    { label: t('settings.sharedDb.project.enable'), icon: 'add', onSelect: () => setEnableTarget(definition.alias) },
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
            <DialogTitle>{t('settings.db.deleteDialog.title', { name: deleteTarget ?? '' })}</DialogTitle>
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

      {dialogSpec !== null ? (
        <BindingDialog
          open
          spec={dialogSpec}
          existingName={dialogExistingName}
          existingAliases={existingAliases}
          directory={settingsDirectory}
          npmRegistry={npmRegistry}
          isPrimary={dialogExistingName !== null && effectivePrimary === dialogExistingName}
          showPrimarySwitch={dialogExistingName === null ? servers.length > 0 : servers.length > 1}
          onSaved={(name, savedSpec) => {
            forgetHealth(settingsDirectory, name);
            if (dialogExistingName && dialogExistingName !== name) {
              forgetHealth(settingsDirectory, dialogExistingName);
            }
            const server = useMcpConfigStore.getState().getMcpByName(name, settingsDirectory);
            if (server && server.disabled !== true && settingsDirectory) {
              void probeHealth({
                directory: settingsDirectory,
                name,
                alias: bindingSlugOf(name),
                dbhubVersion: savedSpec.dbhubVersion,
                force: true,
              });
            }
          }}
          onClose={() => setDialogSpec(null)}
        />
      ) : null}

      <EnableSharedBindingDialog
        definition={enableDefinition}
        onClose={() => setEnableTarget(null)}
        onConfirm={handleEnableShared}
      />

      {pointerServer && pointerDefinition ? (
        <SharedPointerDialog
          server={pointerServer}
          definition={pointerDefinition}
          stale={isSharedPointerStale(pointerServer, pointerDefinition)}
          misconfigured={isSharedPointerMisconfigured(pointerServer, pointerDefinition, sharedProblems)}
          onClose={() => setPointerTarget(null)}
          onSwitchMode={() => void handleSwitchSharedMode(pointerServer, pointerDefinition)}
          onReload={() => void handleReloadShared(pointerServer, pointerDefinition)}
          onFixPointer={() => void handleFixSharedPointer(pointerServer, pointerDefinition)}
          onToggleEnabled={() => handleToggleSharedEnabled(pointerServer)}
          onEditShared={openSharedLibrary}
          onRemove={() => handleRemoveShared(pointerServer)}
        />
      ) : null}
    </SettingsPageLayout>
  );
};
