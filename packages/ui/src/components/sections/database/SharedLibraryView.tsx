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
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import {
  specOfSharedDefinition,
  sharedInputOf,
  type DbBindingSpec,
  type SharedDbDefinition,
} from '@/lib/db-bindings/dsn';

import { BindingDialog } from './BindingDialog';
import { emptySpec } from './bindingSpec';

const relativeTimeOf = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
};

export const SharedLibraryView: React.FC = () => {
  const { t } = useI18n();
  const definitionsBySlug = useDbSharedStore((state) => state.definitionsBySlug);
  const loaded = useDbSharedStore((state) => state.loaded);
  const error = useDbSharedStore((state) => state.error);
  const ensureLoaded = useDbSharedStore((state) => state.ensureLoaded);
  const reload = useDbSharedStore((state) => state.reload);
  const createShared = useDbSharedStore((state) => state.createShared);
  const updateShared = useDbSharedStore((state) => state.updateShared);
  const removeShared = useDbSharedStore((state) => state.removeShared);
  const npmRegistry = useUIStore((state) => state.npmRegistry);
  const settingsDirectory = useSettingsDirectory();
  const currentProjectId = React.useMemo(
    () => (settingsDirectory ? createProjectIdFromPath(settingsDirectory) : null),
    [settingsDirectory],
  );
  const [search, setSearch] = React.useState('');
  const [dialog, setDialog] = React.useState<{ definition: SharedDbDefinition | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<SharedDbDefinition | null>(null);
  const [deleteConfirm, setDeleteConfirm] = React.useState('');
  const [deleting, setDeleting] = React.useState(false);

  React.useEffect(() => {
    void ensureLoaded();
  }, [ensureLoaded]);

  const definitions = React.useMemo(() => {
    const query = search.trim().toLowerCase();
    return Object.values(definitionsBySlug)
      .filter((definition) => !query
        || definition.alias.includes(query)
        || definition.host.toLowerCase().includes(query)
        || definition.database.toLowerCase().includes(query))
      .sort((left, right) => left.alias.localeCompare(right.alias));
  }, [definitionsBySlug, search]);

  const handleSave = async (draft: DbBindingSpec, projectIds?: string[]) => {
    const input = { ...sharedInputOf(draft), ...(projectIds ? { projectIds } : {}) };
    const result = dialog?.definition
      ? await updateShared(dialog.definition.alias, input)
      : await createShared(input);
    return result.ok ? { ok: true as const } : { ok: false as const, error: result.error };
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const result = await removeShared(deleteTarget.alias);
    setDeleting(false);
    if (!result.ok) {
      toast.error(t('settings.sharedDb.toast.deleteFailed'), { description: result.error });
      return;
    }
    toast.success(t('settings.sharedDb.toast.deleted', { name: deleteTarget.alias }));
    setDeleteTarget(null);
    setDeleteConfirm('');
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
      {loaded && definitions.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.sharedDb.grid.empty')}</p>
      ) : null}
      <div className={SETTINGS_CARD_GRID_CLASS}>
        <SettingsAddCard
          label={t('settings.sharedDb.grid.addTitle')}
          hint={t('settings.sharedDb.grid.addHint')}
          onClick={() => setDialog({ definition: null })}
          settingsItem="db.shared.create"
        />
        {definitions.map((definition) => (
          <SettingsCard
            key={definition.alias}
            icon={<SettingsCardIcon name="database-2" />}
            title={definition.alias}
            subtitle={`${definition.host}:${definition.port}/${definition.database}`}
            badges={(
              <>
                <SettingsCardChip>{definition.engine === 'mysql' ? 'MySQL' : 'PostgreSQL'}</SettingsCardChip>
                <SettingsCardPill tone="info">
                  {definition.projectIds && definition.projectIds.length > 0
                    ? t('settings.sharedDb.scope.count', { count: definition.projectIds.length })
                    : t('settings.sharedDb.scope.all')}
                </SettingsCardPill>
              </>
            )}
            footer={<SettingsCardChip>{t('settings.sharedDb.grid.updatedAt', { time: relativeTimeOf(definition.updatedAt) })}</SettingsCardChip>}
            onOpen={() => setDialog({ definition })}
            actionsLabel={t('settings.mcp.grid.actionsAria', { name: definition.alias })}
            actions={[
              { label: t('settings.sharedDb.grid.action.edit'), icon: 'edit', onSelect: () => setDialog({ definition }) },
              { label: t('settings.common.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => setDeleteTarget(definition) },
            ]}
          />
        ))}
      </div>

      {dialog ? (
        <BindingDialog
          open
          mode="shared"
          spec={dialog.definition ? specOfSharedDefinition(dialog.definition) : emptySpec()}
          existingName={dialog.definition ? `dbhub-${dialog.definition.alias}` : null}
          existingAliases={Object.keys(definitionsBySlug)}
          directory={null}
          npmRegistry={npmRegistry}
          isPrimary={false}
          showPrimarySwitch={false}
          aliasLocked={dialog.definition !== null}
          sharedProjectIds={dialog.definition?.projectIds ?? null}
          defaultProjectId={currentProjectId}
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
