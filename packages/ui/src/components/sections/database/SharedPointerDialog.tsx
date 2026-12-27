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
import type { DbBindingView, DbSharedView } from '@/lib/db-bindings/dsn';

interface SharedPointerDialogProps {
  binding: DbBindingView;
  definition: DbSharedView | null;
  onClose: () => void;
  onSwitchMode: () => void | Promise<void>;
  onEditShared: () => void | Promise<void>;
  onRemove: () => void | boolean | Promise<void | boolean>;
}

export const SharedPointerDialog: React.FC<SharedPointerDialogProps> = ({
  binding,
  definition,
  onClose,
  onSwitchMode,
  onEditShared,
  onRemove,
}) => {
  const { t } = useI18n();
  const readonly = binding.readonly;
  const [confirmingRemove, setConfirmingRemove] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const run = (action: () => void | Promise<void>) => {
    void Promise.resolve().then(action).catch(() => undefined);
  };

  const confirmRemove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const applied = await onRemove();
      if (applied !== false) setConfirmingRemove(false);
    } catch {
      return;
    } finally {
      setBusy(false);
    }
  };

  const sqliteLabel = binding.database.replaceAll('\\', '/').split('/').filter(Boolean).pop() ?? 'sqlite file';
  const endpoint = binding.engine === 'sqlite'
    ? sqliteLabel
    : `${binding.host}:${binding.port}`;

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open && !confirmingRemove) onClose(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{definition?.alias ?? binding.alias}</DialogTitle>
            <DialogDescription>{t('settings.sharedDb.project.badge')}</DialogDescription>
          </DialogHeader>

          <dl className="grid grid-cols-2 gap-2 typography-meta">
            {binding.engine !== 'sqlite' ? (
              <>
                <dt className="text-muted-foreground">{t('settings.db.dialog.hostLabel')}</dt>
                <dd className="font-mono">{endpoint}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{
              binding.engine === 'sqlite'
                ? t('settings.db.dialog.sqlitePathLabel')
                : t('settings.db.dialog.databaseLabel')
            }</dt>
            <dd className="font-mono break-all">{binding.database}</dd>
            <dt className="text-muted-foreground">{t('settings.sharedDb.enable.modeLabel')}</dt>
            <dd>{t(readonly ? 'settings.db.grid.readonly' : 'settings.db.grid.readwrite')}</dd>
            <dt className="text-muted-foreground">{t('settings.mcp.grid.scope.project')}</dt>
            <dd>{t('settings.sharedDb.project.badge')}</dd>
          </dl>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => run(onSwitchMode)}
            >
              {t(readonly ? 'settings.sharedDb.project.action.readwrite' : 'settings.sharedDb.project.action.readonly')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => run(onEditShared)}>
              {t('settings.sharedDb.project.action.editShared')}
            </Button>
          </div>

          <DialogFooter>
            <Button variant="destructive" size="sm" onClick={() => setConfirmingRemove(true)}>
              {t('settings.sharedDb.project.action.remove')}
            </Button>
            <Button variant="outline" size="sm" onClick={onClose}>
              {t('settings.common.actions.cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={confirmingRemove} onOpenChange={(open) => { if (!open && !busy) setConfirmingRemove(false); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.sharedDb.pointer.removeTitle')}</DialogTitle>
            <DialogDescription>{t('settings.sharedDb.pointer.removeDescription')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmingRemove(false)} disabled={busy}>
              {t('settings.common.actions.cancel')}
            </Button>
            <Button variant="destructive" size="sm" onClick={() => void confirmRemove()} disabled={busy}>
              {t('settings.sharedDb.project.action.remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
