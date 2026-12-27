import React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  SettingsCheckboxRow,
  SettingsSection,
  SettingsStackedField,
} from '@/components/sections/shared/SettingsSection';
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
 * The form only renders after a successful load, so saving can never overwrite
 * the server's real values with placeholders.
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
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState(false);
  const [reloadKey, setReloadKey] = React.useState(0);
  const mounted = React.useRef(true);

  React.useEffect(() => {
    mounted.current = true;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const loaded = await requestDbOptions(runtimeFetch);
        if (!mounted.current) return;
        setOptions(loaded.options);
        setSecretStorage(loaded.secretStorage);
        setMaxRowsText(String(loaded.options.defaultMaxRows));
        setExportDir(loaded.options.exportDir);
        setAnnounce(loaded.options.announceAccessPolicy);
      } catch (error) {
        if (!mounted.current) return;
        setLoadError(error instanceof Error ? error.message : String(error));
      } finally {
        if (mounted.current) setLoading(false);
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [reloadKey]);

  const dirty = maxRowsText.trim() !== String(options.defaultMaxRows)
    || exportDir.trim() !== options.exportDir
    || announce !== options.announceAccessPolicy;

  const markDirty = () => {
    setSaved(false);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (saving || loading || loadError !== null) return;
    const trimmedRows = maxRowsText.trim();
    if (!/^\d+$/.test(trimmedRows)) {
      setSaveError(t('settings.db.options.maxRowsInvalid'));
      setSaved(false);
      return;
    }
    const defaultMaxRows = Number(trimmedRows);
    if (!Number.isSafeInteger(defaultMaxRows) || defaultMaxRows < 0) {
      setSaveError(t('settings.db.options.maxRowsInvalid'));
      setSaved(false);
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    const payload: DbOptions = {
      defaultMaxRows,
      exportDir: exportDir.trim(),
      announceAccessPolicy: announce,
    };
    const result = await saveDbOptionsRequest(runtimeFetch, payload);
    if (!mounted.current) return;
    if (!result.ok) {
      setSaveError(result.error);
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
    <SettingsSection
      divider
      title={t('settings.db.options.summary')}
      description={t('settings.db.options.description')}
      contentClassName="max-w-xl space-y-4"
    >
      {loading ? (
        <p className="typography-meta text-muted-foreground">{t('settings.db.options.loading')}</p>
      ) : loadError !== null ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="typography-meta text-destructive">
            {t('settings.db.options.failed', { error: loadError })}
          </p>
          <Button variant="outline" size="sm" onClick={() => setReloadKey((value) => value + 1)}>
            {t('settings.db.options.retry')}
          </Button>
        </div>
      ) : (
        <>
          {secretStorage === 'file' ? (
            <p className="typography-micro text-amber-600 dark:text-amber-400">
              {t('settings.db.options.secretWarning')}
            </p>
          ) : null}

          <SettingsStackedField
            label={t('settings.db.options.maxRowsLabel')}
            description={t('settings.db.options.maxRowsHint')}
          >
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
          </SettingsStackedField>

          <SettingsStackedField
            label={t('settings.db.options.exportDirLabel')}
            description={t('settings.db.options.exportDirHint')}
          >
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
          </SettingsStackedField>

          <SettingsCheckboxRow
            checked={announce}
            onChange={(checked) => {
              setAnnounce(checked);
              markDirty();
            }}
            label={t('settings.db.options.announceLabel')}
            description={t('settings.db.options.announceHint')}
            ariaLabel={t('settings.db.options.announceLabel')}
          />

          {saveError ? (
            <p className="typography-micro text-destructive">
              {t('settings.db.options.failed', { error: saveError })}
            </p>
          ) : null}
          {saved ? (
            <p className="typography-micro text-emerald-600 dark:text-emerald-400">
              {t('settings.db.options.saved')}
            </p>
          ) : null}

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => void handleSave()}
              disabled={saving || !dirty}
            >
              {saving ? t('settings.db.dialog.saving') : t('settings.db.options.save')}
            </Button>
          </div>
        </>
      )}
    </SettingsSection>
  );
};
