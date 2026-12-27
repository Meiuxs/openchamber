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
import { DisclosureSummary } from '@/components/ui/disclosure-summary';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { DEFAULT_DBHUB_VERSION, type DbSharedView } from '@/lib/db-bindings/dsn';

export type SharedBindingMode = 'readonly' | 'readwrite';

interface EnableSharedBindingDialogProps {
  definition: DbSharedView | null;
  onClose: () => void;
  onConfirm: (mode: SharedBindingMode, version: string) => Promise<boolean>;
}

export const EnableSharedBindingDialog: React.FC<EnableSharedBindingDialogProps> = ({
  definition,
  onClose,
  onConfirm,
}) => {
  const { t } = useI18n();
  const [mode, setMode] = React.useState<SharedBindingMode>('readonly');
  const [version, setVersion] = React.useState(DEFAULT_DBHUB_VERSION);
  const [enabling, setEnabling] = React.useState(false);

  React.useEffect(() => {
    if (definition) {
      setMode('readonly');
      setVersion(DEFAULT_DBHUB_VERSION);
      setEnabling(false);
    }
  }, [definition]);

  const handleConfirm = async () => {
    if (enabling || !definition) return;
    setEnabling(true);
    try {
      const ok = await onConfirm(mode, version.trim() || DEFAULT_DBHUB_VERSION);
      if (ok) onClose();
    } catch (error) {
      toast.error(t('settings.sharedDb.toast.enabledFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setEnabling(false);
    }
  };

  return (
    <Dialog open={definition !== null} onOpenChange={(open) => { if (!open && !enabling) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.sharedDb.enable.title', { name: definition?.alias ?? '' })}</DialogTitle>
          <DialogDescription>{t('settings.sharedDb.enable.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1">
            <div className="typography-meta text-muted-foreground">{t('settings.sharedDb.enable.modeLabel')}</div>
            <div className="flex gap-2">
              {(['readonly', 'readwrite'] as const).map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={mode === value ? 'default' : 'outline'}
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                >
                  {t(value === 'readonly' ? 'settings.db.grid.readonly' : 'settings.db.grid.readwrite')}
                </Button>
              ))}
            </div>
            {mode === 'readwrite' ? (
              <p className="typography-micro text-amber-600 dark:text-amber-400">
                {t('settings.sharedDb.enable.readwriteWarning')}
              </p>
            ) : null}
          </div>
          <details className="group">
            <DisclosureSummary className="typography-micro text-muted-foreground hover:text-foreground">
              {t('settings.db.dialog.advancedSummary')}
            </DisclosureSummary>
            <label className="mt-2 block space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.sharedDb.enable.versionLabel')}</span>
              <Input
                value={version}
                onChange={(event) => setVersion(event.target.value)}
                placeholder={DEFAULT_DBHUB_VERSION}
                aria-label={t('settings.sharedDb.enable.versionLabel')}
                spellCheck={false}
              />
            </label>
          </details>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={enabling}>
            {t('settings.common.actions.cancel')}
          </Button>
          <Button size="sm" onClick={() => void handleConfirm()} disabled={enabling || !definition}>
            {t('settings.sharedDb.enable.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
