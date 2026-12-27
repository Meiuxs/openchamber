import React from 'react';

import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import {
  importDbTransferRequest,
  requestDbExport,
  type DbTransferData,
} from '@/lib/db-bindings/api';

interface DatabaseTransferActionsProps {
  scope: 'project' | 'shared';
  directory?: string | null;
  onImported?: () => void | Promise<void>;
  /** Sits in a titled section header, so the scope chip is redundant. */
  compact?: boolean;
}

export const DatabaseTransferActions: React.FC<DatabaseTransferActionsProps> = ({
  scope,
  directory = null,
  onImported,
  compact = false,
}) => {
  const { t } = useI18n();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState<'export' | 'import' | null>(null);

  const download = (data: DbTransferData) => {
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    if (!URL.createObjectURL) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `openchamber-db-${scope}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleExport = async () => {
    if (busy) return;
    setBusy('export');
    try {
      const data = await requestDbExport(runtimeFetch, scope, directory);
      download(data);
      toast.success(t('settings.db.transfer.exported'));
    } catch (error) {
      toast.error(t('settings.db.transfer.exportFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  const handleFile = async (file: File) => {
    setBusy('import');
    try {
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        toast.error(t('settings.db.transfer.invalidFile'));
        return;
      }
      const result = await importDbTransferRequest(runtimeFetch, {
        scope,
        data,
        directory,
      });
      if (!result.ok) {
        toast.error(t('settings.db.transfer.importFailed'), { description: result.error });
        return;
      }
      if (result.errors.length > 0) {
        toast.error(t('settings.db.transfer.importedWithErrors', {
          imported: result.imported,
          skipped: result.skipped,
          errors: result.errors.length,
        }), { description: result.errors.join('\n') });
      } else {
        toast.success(t('settings.db.transfer.imported', {
          imported: result.imported,
          skipped: result.skipped,
        }));
      }
      await onImported?.();
    } catch (error) {
      toast.error(t('settings.db.transfer.importFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  const scopeLabel = t(scope === 'project' ? 'settings.db.scope.project' : 'settings.db.scope.shared');

  return (
    <div
      role="group"
      aria-label={scopeLabel}
      className={compact ? 'flex flex-wrap items-center gap-2' : 'mb-3 flex flex-wrap items-center gap-2'}
    >
      {compact ? null : (
        <span className="rounded-full border border-border px-2 py-0.5 typography-micro font-medium text-muted-foreground">
          {scopeLabel}
        </span>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy !== null || (scope === 'project' && !directory)}
        onClick={() => void handleExport()}
      >
        <Icon name="download" className="size-4" />
        <span>{t('settings.db.transfer.export')}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy !== null || (scope === 'project' && !directory)}
        onClick={() => inputRef.current?.click()}
      >
        <Icon name="upload-2" className="size-4" />
        <span>{t('settings.db.transfer.import')}</span>
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label={t('settings.db.transfer.import')}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void handleFile(file);
        }}
      />
      <span className="typography-micro text-muted-foreground">{t('settings.db.transfer.exportHint')}</span>
    </div>
  );
};
