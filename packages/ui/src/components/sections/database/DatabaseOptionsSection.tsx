import React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DisclosureSummary } from '@/components/ui/disclosure-summary';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import {
  requestDbOptions,
  saveDbOptionsRequest,
  type DbOptions,
  type DbSecretStorage,
} from '@/lib/db-bindings/api';

const FALLBACK_OPTIONS: DbOptions = {
  defaultMaxRows: 200,
  exportDir: '',
  announceAccessPolicy: true,
};

/**
 * Global database options shared by every project: default row limit, export
 * directory and whether sessions receive the access policy. Loads and saves
 * independently from the binding list so a failure here never blocks the page.
 */
export const DatabaseOptionsSection: React.FC = () => {
  const { t } = useI18n();
  const [options, setOptions] = React.useState<DbOptions>(FALLBACK_OPTIONS);
  const [secretStorage, setSecretStorage] = React.useState<DbSecretStorage | null>(null);
  const [maxRowsText, setMaxRowsText] = React.useState(String(FALLBACK_OPTIONS.defaultMaxRows));
  const [exportDir, setExportDir] = React.useState(FALLBACK_OPTIONS.exportDir);
  const [announce, setAnnounce] = React.useState(FALLBACK_OPTIONS.announceAccessPolicy);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState(false);
  const mounted = React.useRef(true);

  React.useEffect(() => {
    mounted.current = true;
    void (async () => {
      try {
        const loaded = await requestDbOptions(runtimeFetch);
        if (!mounted.current) return;
        setOptions(loaded.options);
        setSecretStorage(loaded.secretStorage);
        setMaxRowsText(String(loaded.options.defaultMaxRows));
        setExportDir(loaded.options.exportDir);
        setAnnounce(loaded.options.announceAccessPolicy);
        setError(null);
      } catch (loadError) {
        if (!mounted.current) return;
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      } finally {
        if (mounted.current) setLoading(false);
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, []);

  const markDirty = () => {
    setSaved(false);
  };

  const handleSave = async () => {
    if (saving) return;
    const trimmedRows = maxRowsText.trim();
    if (!/^\d+$/.test(trimmedRows)) {
      setError(t('settings.db.options.maxRowsInvalid'));
      setSaved(false);
      return;
    }
    const defaultMaxRows = Number(trimmedRows);
    if (!Number.isSafeInteger(defaultMaxRows) || defaultMaxRows < 0) {
      setError(t('settings.db.options.maxRowsInvalid'));
      setSaved(false);
      return;
    }
    setSaving(true);
    setError(null);
    setSaved(false);
    const payload: DbOptions = {
      defaultMaxRows,
      exportDir: exportDir.trim(),
      announceAccessPolicy: announce,
    };
    const result = await saveDbOptionsRequest(runtimeFetch, payload);
    if (!mounted.current) return;
    if (!result.ok) {
      setError(result.error);
      setSaving(false);
      return;
    }
    setOptions(result.options);
    setSecretStorage(result.secretStorage);
    setMaxRowsText(String(result.options.defaultMaxRows));
    setExportDir(result.options.exportDir);
    setAnnounce(result.options.announceAccessPolicy);
    setSaving(false);
    setSaved(true);
  };

  return (
    <details className="mb-4 rounded-lg border border-border px-3 py-2">
      <DisclosureSummary className="typography-meta font-medium">
        {t('settings.db.options.summary')}
      </DisclosureSummary>
      <div className="mt-3 space-y-3">
        {secretStorage === 'file' ? (
          <p className="typography-micro text-amber-600 dark:text-amber-400">
            {t('settings.db.options.secretWarning')}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="typography-meta text-muted-foreground">{t('settings.db.options.maxRowsLabel')}</span>
            <Input
              aria-label={t('settings.db.options.maxRowsLabel')}
              inputMode="numeric"
              value={maxRowsText}
              onChange={(event) => {
                setMaxRowsText(event.target.value);
                markDirty();
              }}
              placeholder={String(options.defaultMaxRows)}
              spellCheck={false}
            />
            <span className="block typography-micro text-muted-foreground">{t('settings.db.options.maxRowsHint')}</span>
          </label>
          <label className="space-y-1">
            <span className="typography-meta text-muted-foreground">{t('settings.db.options.exportDirLabel')}</span>
            <Input
              aria-label={t('settings.db.options.exportDirLabel')}
              value={exportDir}
              onChange={(event) => {
                setExportDir(event.target.value);
                markDirty();
              }}
              placeholder=""
              spellCheck={false}
            />
            <span className="block typography-micro text-muted-foreground">{t('settings.db.options.exportDirHint')}</span>
          </label>
        </div>

        <div
          className="flex cursor-pointer items-start gap-2"
          onClick={() => {
            setAnnounce((current) => !current);
            markDirty();
          }}
        >
          <Checkbox
            checked={announce}
            onChange={(checked) => {
              setAnnounce(checked);
              markDirty();
            }}
            ariaLabel={t('settings.db.options.announceLabel')}
          />
          <span className="min-w-0">
            <span className="block typography-meta">{t('settings.db.options.announceLabel')}</span>
            <span className="block typography-micro text-muted-foreground">{t('settings.db.options.announceHint')}</span>
          </span>
        </div>

        {error ? (
          <p className="typography-micro text-destructive">
            {t('settings.db.options.failed', { error })}
          </p>
        ) : null}
        {saved ? (
          <p className="typography-micro text-emerald-600 dark:text-emerald-400">
            {t('settings.db.options.saved')}
          </p>
        ) : null}

        <div className="flex items-center gap-2">
          <Button type="button" size="sm" onClick={() => void handleSave()} disabled={saving || loading}>
            {saving ? t('settings.db.dialog.saving') : t('settings.db.options.save')}
          </Button>
        </div>
      </div>
    </details>
  );
};
