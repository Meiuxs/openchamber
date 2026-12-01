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
  SettingsCardPill,
  SettingsCardToolbar,
  type SettingsCardTone,
} from '@/components/sections/shared/SettingsCards';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { selectMcpServersForDirectory, useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useMcpStore } from '@/stores/useMcpStore';
import type { McpServerStatus } from '@/lib/opencode/model';
import {
  DBHUB_NAME_PREFIX,
  isDbhubServer,
  readDbBindingSpec,
  type DbBindingSpec,
} from '@/lib/db-bindings/dsn';

import { BindingDialog, removeBindingToml } from './BindingDialog';
import { ENGINE_LABELS, emptySpec } from './bindingSpec';

const StatusPill: React.FC<{
  status: McpServerStatus['status']['status'] | undefined;
  enabled: boolean;
}> = ({ status, enabled }) => {
  const { t } = useI18n();
  if (!enabled) return <SettingsCardPill tone="neutral">{t('settings.mcp.grid.status.disabled')}</SettingsCardPill>;
  const pill: { tone: SettingsCardTone; label: string } | null = status === 'connected'
    ? { tone: 'success', label: t('settings.mcp.page.status.label.connected') }
    : status === 'failed'
      ? { tone: 'error', label: t('settings.mcp.page.status.label.failed') }
      : status === 'pending'
        ? { tone: 'neutral', label: t('settings.mcp.grid.status.pending') }
        : null;
  return pill ? <SettingsCardPill tone={pill.tone}>{pill.label}</SettingsCardPill> : null;
};

export const DatabasePage: React.FC = () => {
  const { t } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  const npmRegistry = useUIStore((state) => state.npmRegistry);
  const { loadMcpConfigs, deleteMcp } = useMcpConfigStore(useShallow((s) => ({
    loadMcpConfigs: s.loadMcpConfigs,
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
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [dialogSpec, setDialogSpec] = React.useState<DbBindingSpec | null>(null);
  const [dialogExistingName, setDialogExistingName] = React.useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<string | null>(null);
  const [isDeleting, setIsDeleting] = React.useState(false);

  React.useEffect(() => {
    void loadMcpConfigs({ directory: settingsDirectory });
  }, [loadMcpConfigs, settingsDirectory]);

  React.useEffect(() => {
    void loadPrimary(settingsDirectory);
  }, [loadPrimary, settingsDirectory]);

  // With a single binding there is nothing to choose from, so it is the primary
  // without anything being written to disk.
  const effectivePrimary = React.useMemo(() => {
    if (servers.length === 1) return servers[0]?.name ?? null;
    if (!primaryEntry) return null;
    return servers.some((server) => server.name === primaryEntry) ? primaryEntry : null;
  }, [servers, primaryEntry]);

  const handleSetPrimary = async (name: string | null) => {
    const result = await setPrimary(settingsDirectory, name);
    if (!result.ok) toast.error(t('settings.db.grid.primaryFailed'));
  };

  const handleRefresh = () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    const minSpin = new Promise((resolve) => setTimeout(resolve, 500));
    void Promise.all([refreshStatus({ directory: settingsDirectory, silent: true }), minSpin])
      .finally(() => setIsRefreshing(false));
  };

  const handleAdd = () => {
    setDialogExistingName(null);
    setDialogSpec(emptySpec());
  };

  const handleEdit = (name: string) => {
    const server = servers.find((entry) => entry.name === name);
    const spec = server ? readDbBindingSpec(server) : null;
    setDialogExistingName(name);
    setDialogSpec(spec ?? emptySpec());
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    const result = await deleteMcp(deleteTarget, settingsDirectory);
    if (result.ok) {
      // The entry is gone; drop the dbhub.toml it pointed at as well.
      const alias = deleteTarget.startsWith(DBHUB_NAME_PREFIX)
        ? deleteTarget.slice(DBHUB_NAME_PREFIX.length)
        : deleteTarget;
      await removeBindingToml(alias, settingsDirectory);
      if (deleteTarget === effectivePrimary) {
        await setPrimary(settingsDirectory, null);
      }
      toast.success(result.message || t('settings.db.toast.deleted', { name: deleteTarget }));
      setDeleteTarget(null);
    } else {
      toast.error(t('settings.db.toast.deleteFailed'));
    }
    setIsDeleting(false);
  };

  return (
    <SettingsPageLayout
      title={t('settings.page.databases.title')}
      namedBySidebar
    >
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

      {servers.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.db.grid.empty')}</p>
      ) : servers.length > 1 && !effectivePrimary ? (
        <p className="pb-2 typography-micro text-muted-foreground">
          {t('settings.db.grid.noPrimaryHint', { name: (servers[0] && readDbBindingSpec(servers[0])?.alias) || servers[0]?.name || '' })}
        </p>
      ) : null}

      <div className={SETTINGS_CARD_GRID_CLASS}>
        <SettingsAddCard
          label={t('settings.db.grid.addTitle')}
          hint={t('settings.db.grid.addHint')}
          onClick={handleAdd}
          settingsItem="db.create"
        />
        {servers.map((server) => {
          const spec = readDbBindingSpec(server);
          const enabled = server.disabled !== true;
          const isPrimary = effectivePrimary === server.name;
          return (
            <SettingsCard
              key={server.name}
              icon={<SettingsCardIcon name="database-2" />}
              title={spec?.alias || server.name}
              subtitle={spec ? `${spec.host}:${spec.port}/${spec.database}` : undefined}
              badges={(
                <>
                  <SettingsCardChip>{ENGINE_LABELS[spec?.engine ?? 'mysql']}</SettingsCardChip>
                  {isPrimary ? <SettingsCardPill tone="info">{t('settings.db.grid.primaryBadge')}</SettingsCardPill> : null}
                  <StatusPill status={mcpStatus[server.name]?.status.status} enabled={enabled} />
                </>
              )}
              muted={!enabled}
              footer={(
                <>
                  <span>{spec?.readonly ? t('settings.db.grid.readonly') : t('settings.db.grid.readwrite')}</span>
                  <SettingsCardChip>{t('settings.mcp.grid.scope.project')}</SettingsCardChip>
                </>
              )}
              onOpen={() => handleEdit(server.name)}
              actionsLabel={t('settings.mcp.grid.actionsAria', { name: server.name })}
              actions={[
                { label: t('settings.db.grid.action.edit'), icon: 'edit', onSelect: () => handleEdit(server.name) },
                ...(servers.length > 1
                  ? [isPrimary
                    ? { label: t('settings.db.grid.action.clearPrimary'), icon: 'star-fill' as const, onSelect: () => void handleSetPrimary(null) }
                    : { label: t('settings.db.grid.action.makePrimary'), icon: 'star' as const, onSelect: () => void handleSetPrimary(server.name) }]
                  : []),
                { label: t('settings.common.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => setDeleteTarget(server.name) },
              ]}
            />
          );
        })}
      </div>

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
          onClose={() => setDialogSpec(null)}
        />
      ) : null}
    </SettingsPageLayout>
  );
};
