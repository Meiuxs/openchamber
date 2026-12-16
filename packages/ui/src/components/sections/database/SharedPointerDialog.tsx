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
import { sharedModeOfServer, type SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

interface SharedPointerDialogProps {
  server: McpServerWithScope;
  definition: SharedDbDefinition;
  stale: boolean;
  misconfigured: boolean;
  onClose: () => void;
  onSwitchMode: () => void | Promise<void>;
  onReload: () => void | Promise<void>;
  onFixPointer: () => void | Promise<void>;
  onToggleEnabled: () => void | boolean | Promise<void | boolean>;
  onEditShared: () => void | Promise<void>;
  onRemove: () => void | boolean | Promise<void | boolean>;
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
  const readonly = sharedModeOfServer(server) === 'readonly';
  const enabled = server.disabled !== true;
  const [pending, setPending] = React.useState<'remove' | 'toggle' | null>(null);
  const [busy, setBusy] = React.useState(false);

  const run = (action: () => void | Promise<void>) => {
    void Promise.resolve().then(action).catch(() => undefined);
  };

  const confirmPending = async () => {
    if (busy || pending === null) return;
    setBusy(true);
    try {
      const applied = pending === 'remove' ? await onRemove() : await onToggleEnabled();
      if (applied !== false) setPending(null);
    } catch {
      return;
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Dialog open onOpenChange={(open) => { if (!open && pending === null) onClose(); }}>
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
          <Button variant="outline" size="sm" onClick={() => run(onSwitchMode)}>
            {t(readonly ? 'settings.sharedDb.project.action.readwrite' : 'settings.sharedDb.project.action.readonly')}
          </Button>
          {stale ? (
            <Button variant="outline" size="sm" onClick={() => run(onReload)}>
              {t('settings.sharedDb.project.action.reload')}
            </Button>
          ) : null}
          {misconfigured ? (
            <Button variant="outline" size="sm" onClick={() => run(onFixPointer)}>
              {t('settings.sharedDb.project.action.fixPointer')}
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => setPending('toggle')}>
            {t(enabled ? 'settings.sharedDb.project.action.disable' : 'settings.sharedDb.project.action.enable')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => run(onEditShared)}>
            {t('settings.sharedDb.project.action.editShared')}
          </Button>
        </div>

        <DialogFooter>
          <Button variant="destructive" size="sm" onClick={() => setPending('remove')}>
            {t('settings.sharedDb.project.action.remove')}
          </Button>
          <Button variant="outline" size="sm" onClick={onClose}>
            {t('settings.common.actions.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={pending !== null} onOpenChange={(open) => { if (!open && !busy) setPending(null); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t(pending === 'remove'
              ? 'settings.sharedDb.pointer.removeTitle'
              : enabled ? 'settings.sharedDb.pointer.disableTitle' : 'settings.sharedDb.pointer.enableTitle')}
          </DialogTitle>
          <DialogDescription>
            {t(pending === 'remove'
              ? 'settings.sharedDb.pointer.removeDescription'
              : enabled ? 'settings.sharedDb.pointer.disableDescription' : 'settings.sharedDb.pointer.enableDescription')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => setPending(null)} disabled={busy}>
            {t('settings.common.actions.cancel')}
          </Button>
          <Button
            variant={pending === 'remove' ? 'destructive' : 'default'}
            size="sm"
            onClick={() => void confirmPending()}
            disabled={busy}
          >
            {t(pending === 'remove'
              ? 'settings.sharedDb.project.action.remove'
              : enabled ? 'settings.sharedDb.project.action.disable' : 'settings.sharedDb.project.action.enable')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
};
