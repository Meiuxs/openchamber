import React from 'react';
import { getRevealLabelKey } from '@/lib/utils';
import { getDesktopDiagnostics, setDesktopLogLevel } from '@/lib/desktop';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { copyTextToClipboard } from '@/lib/clipboard';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import {
  SettingsChipGroup,
  SettingsSection,
  SettingsFieldRow,
} from '@/components/sections/shared/SettingsSection';

type AboutDiagnosticsSectionProps = {
  isDesktopApp: boolean;
  valueRow: { alignEnd: boolean; controlClassName: string };
};

export const AboutDiagnosticsSection: React.FC<AboutDiagnosticsSectionProps> = ({ isDesktopApp, valueRow }) => {
  const { t } = useI18n();
  const filesRuntime = useRuntimeAPIs().files;
  const [logLevel, setLogLevel] = React.useState<'normal' | 'debug'>('normal');
  const [diagnostics, setDiagnostics] = React.useState<{ logDirectory: string; enterpriseConfigDirectory: string } | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    void Promise.all([
      loadDesktopSettings(),
      (isDesktopApp
        ? getDesktopDiagnostics()
        : runtimeFetch('/api/system/diagnostics').then((response) => response.ok ? response.json() : null).catch(() => null)),
    ]).then(([settings, paths]) => {
      if (cancelled) return;
      if (settings?.logLevel === 'debug' || settings?.logLevel === 'normal') setLogLevel(settings.logLevel);
      if (paths && typeof paths.logDirectory === 'string' && typeof paths.enterpriseConfigDirectory === 'string') setDiagnostics(paths);
    });
    return () => { cancelled = true; };
  }, []);

  const chooseLogLevel = async (level: 'normal' | 'debug') => {
    if (level === logLevel) return;
    const previous = logLevel;
    setLogLevel(level);
    const result = await updateDesktopSettings({ logLevel: level });
    if (result.ok && isDesktopApp && !await setDesktopLogLevel(level)) {
      toast.error(t('settings.openchamber.about.toast.saveLogLevelFailed'));
    }
    if (!result.ok) {
      setLogLevel(previous);
      toast.error(t('settings.openchamber.about.toast.saveLogLevelFailed'));
    }
  };

  const copyPath = async (targetPath: string) => {
    const result = await copyTextToClipboard(targetPath);
    if (!result.ok) toast.error(t('sessions.sidebar.project.copyPath.error'));
  };

  const revealPath = (targetPath: string) => {
    if (!filesRuntime.revealPath) return;
    void filesRuntime.revealPath(targetPath).catch(() => {
      toast.error(t('sidebarFilesTree.toast.revealFailed'));
    });
  };

  const pathActions = (targetPath: string) => (
    <span className="flex items-center gap-1">
      <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={t('sidebarFilesTree.menu.copyPath')} onClick={() => void copyPath(targetPath)}>
        <Icon name="clipboard" className="size-4" />
      </Button>
      {filesRuntime.revealPath && (
        <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={t(getRevealLabelKey())} onClick={() => revealPath(targetPath)}>
          <Icon name="folder-received" className="size-4" />
        </Button>
      )}
    </span>
  );

  return (
    <SettingsSection title={t('settings.openchamber.about.section.diagnostics')} contentClassName="space-y-2">
      <SettingsFieldRow label={t('settings.openchamber.about.field.logLevel')} {...valueRow}>
        <SettingsChipGroup
          value={logLevel}
          onChange={(level) => void chooseLogLevel(level)}
          aria-label={t('settings.openchamber.about.field.logLevel')}
          options={[
            { value: 'normal', label: t('settings.openchamber.about.option.logLevel.normal') },
            { value: 'debug', label: t('settings.openchamber.about.option.logLevel.debug') },
          ]}
        />
      </SettingsFieldRow>
      <SettingsFieldRow label={t('settings.openchamber.about.field.logDirectory')} {...valueRow}>
        <span className="typography-meta break-all font-mono text-muted-foreground">
          {diagnostics?.logDirectory ?? t('settings.openchamber.about.state.unknown')}
        </span>
        {diagnostics && pathActions(diagnostics.logDirectory)}
      </SettingsFieldRow>
      <SettingsFieldRow label={t('settings.openchamber.about.field.enterpriseConfigDirectory')} {...valueRow}>
        <span className="typography-meta break-all font-mono text-muted-foreground">
          {diagnostics?.enterpriseConfigDirectory ?? t('settings.openchamber.about.state.unknown')}
        </span>
        {diagnostics && pathActions(diagnostics.enterpriseConfigDirectory)}
      </SettingsFieldRow>
    </SettingsSection>
  );
};
