import React from 'react';
import { Textarea } from '@/components/ui/textarea';
import { updateDesktopSettings } from '@/lib/persistence';
import {
  NESTED_REPOSITORY_SCAN_DEPTHS,
  type NestedRepositoryScanDepth,
  setNestedRepositoryScanDepth,
  useNestedRepositoryScanDepth,
  usesWebNestedRepositoryScan,
} from '@/lib/nestedRepositoryScanDepth';
import { normalizeInsecureGitOrigin } from '@/lib/settings/forkParsers';
import { useEnterpriseMode } from '@/stores/useEnterprisePolicyStore';
import { useUIStore } from '@/stores/useUIStore';
import { useI18n } from '@/lib/i18n';
import {
  SettingsSection,
  SettingsStackedField,
  SettingsFieldRow,
  SettingsChipGroup,
} from '@/components/sections/shared/SettingsSection';

export const GitDiscoverySection: React.FC = () => {
  const { t } = useI18n();
  const scanDepth = useNestedRepositoryScanDepth();
  const webScanAvailable = usesWebNestedRepositoryScan();

  if (!webScanAvailable) return null;

  return (
    <SettingsSection title={t('settings.openchamber.git.discoveryTitle')}>
      <SettingsFieldRow
        label={t('settings.openchamber.git.scanDepthLabel')}
        info={t('settings.openchamber.git.scanDepthInfo')}
        settingsItem="git.scan-depth"
      >
        <SettingsChipGroup
          value={scanDepth}
          options={NESTED_REPOSITORY_SCAN_DEPTHS.map((depth) => ({
            value: depth,
            label: t(`settings.openchamber.git.scanDepth.${depth}`),
          }))}
          onChange={(depth: NestedRepositoryScanDepth) => {
            setNestedRepositoryScanDepth(depth);
            void updateDesktopSettings({ nestedRepositoryScanDepth: depth });
          }}
          aria-label={t('settings.openchamber.git.scanDepthLabel')}
        />
      </SettingsFieldRow>
    </SettingsSection>
  );
};

export const GitInsecureOriginsSection: React.FC = () => {
  const { t } = useI18n();
  const enterpriseMode = useEnterpriseMode();
  const originsText = useUIStore((state) => state.allowedInsecureGitOrigins);
  const setOriginsText = useUIStore((state) => state.setAllowedInsecureGitOrigins);

  const typedLines = React.useMemo(
    () => originsText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
    [originsText],
  );
  const invalidLines = React.useMemo(
    () => typedLines.filter((line) => !normalizeInsecureGitOrigin(line)),
    [typedLines],
  );

  if (enterpriseMode) return null;

  return (
    <SettingsSection
      title={t('settings.openchamber.git.insecureTitle')}
      info={t('settings.openchamber.git.insecureInfo')}
      settingsItem="git.insecure-origins"
      contentClassName="space-y-3"
    >
      <SettingsStackedField
        label={t('settings.openchamber.git.insecureLabel')}
        description={invalidLines.length > 0
          ? t('settings.openchamber.git.insecureInvalid', { count: invalidLines.length })
          : t('settings.openchamber.git.insecureSyntax')}
        descriptionPlacement="after"
        controlClassName="block max-w-none"
      >
        <Textarea
          value={originsText}
          onChange={(event) => setOriginsText(event.target.value)}
          placeholder={'http://git.internal\nhttp://git.internal:8443'}
          aria-label={t('settings.openchamber.git.insecureLabel')}
          rows={3}
          spellCheck={false}
          className="w-full font-mono typography-meta"
        />
      </SettingsStackedField>
    </SettingsSection>
  );
};
