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
import { useI18n } from '@/lib/i18n';
import type { SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

export interface SharedPointerDialogProps {
  server: McpServerWithScope;
  definition: SharedDbDefinition;
  stale: boolean;
  misconfigured: boolean;
  onClose: () => void;
  onSwitchMode: () => void;
  onReload: () => void;
  onFixPointer: () => void;
  onToggleEnabled: () => void;
  onEditShared: () => void;
  onRemove: () => void;
}

export const SharedPointerDialog: React.FC<SharedPointerDialogProps> = ({
  server,
  definition,
  stale,
  misconfigured,
  onClose,
  onSwitchMode,
  onReload,
  onFixPointer,
  onToggleEnabled,
  onEditShared,
  onRemove,
}) => {
  const { t } = useI18n();
  const readonly = (server.environment ?? {}).OPENCHAMBER_DB_READONLY !== '0';
  const enabled = server.disabled !== true;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{definition.alias}</DialogTitle>
          <DialogDescription>{t('settings.sharedDb.project.badge')}</DialogDescription>
        </DialogHeader>

        <dl className="grid grid-cols-2 gap-2 typography-meta">
          <dt className="text-muted-foreground">{t('settings.db.dialog.hostLabel')}</dt>
          <dd className="font-mono">{definition.host}:{definition.port}</dd>
          <dt className="text-muted-foreground">{t('settings.db.dialog.databaseLabel')}</dt>
          <dd className="font-mono">{definition.database}</dd>
          <dt className="text-muted-foreground">{t('settings.sharedDb.enable.modeLabel')}</dt>
          <dd>{t(readonly ? 'settings.db.grid.readonly' : 'settings.db.grid.readwrite')}</dd>
          <dt className="text-muted-foreground">{t('settings.mcp.grid.scope.project')}</dt>
          <dd>{enabled ? t('settings.sharedDb.project.badge') : t('settings.mcp.grid.status.disabled')}</dd>
        </dl>

        {misconfigured ? (
          <p className="typography-micro text-destructive">{t('settings.sharedDb.project.missingConfig')}</p>
        ) : stale ? (
          <p className="typography-micro text-amber-600 dark:text-amber-400">{t('settings.sharedDb.project.staleBadge')}</p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={onSwitchMode}>
            {t(readonly ? 'settings.sharedDb.project.action.readwrite' : 'settings.sharedDb.project.action.readonly')}
          </Button>
          {stale ? (
            <Button variant="outline" size="sm" onClick={onReload}>
              {t('settings.sharedDb.project.action.reload')}
            </Button>
          ) : null}
          {misconfigured ? (
            <Button variant="outline" size="sm" onClick={onFixPointer}>
              {t('settings.sharedDb.project.action.fixPointer')}
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={onToggleEnabled}>
            {t(enabled ? 'settings.sharedDb.project.action.disable' : 'settings.sharedDb.project.action.enable')}
          </Button>
          <Button variant="outline" size="sm" onClick={onEditShared}>
            {t('settings.sharedDb.project.action.editShared')}
          </Button>
        </div>

        <DialogFooter>
          <Button variant="destructive" size="sm" onClick={onRemove}>
            {t('settings.sharedDb.project.action.remove')}
          </Button>
          <Button variant="outline" size="sm" onClick={onClose}>
            {t('settings.common.actions.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
