import React from 'react';
import { Input } from '@/components/ui/input';
import {
  SettingsSection,
  SettingsCheckboxRow,
  SettingsFieldRow,
} from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { useConfigStore } from '@/stores/useConfigStore';
import { useEnterpriseMode } from '@/stores/useEnterprisePolicyStore';

export const ChatImageOcrSection: React.FC = () => {
  const { t } = useI18n();
  const assumeTextOnlyForUnknownModels = useConfigStore((state) => state.assumeTextOnlyForUnknownModels);
  const setAssumeTextOnlyForUnknownModels = useConfigStore((state) => state.setAssumeTextOnlyForUnknownModels);
  const ocrEnabled = useConfigStore((state) => state.ocrEnabled);
  const setOcrEnabled = useConfigStore((state) => state.setOcrEnabled);
  const enterpriseMode = useEnterpriseMode();
  const [ocrEndpoint, setOcrEndpoint] = React.useState('');
  const [ocrLanguages, setOcrLanguages] = React.useState<string[]>([]);
  const [hasOcrApiKey, setHasOcrApiKey] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void loadDesktopSettings().then((settings) => {
      if (cancelled || !settings) return;
      setOcrEndpoint(settings.ocrEndpoint ?? '');
      setOcrLanguages(settings.ocrLanguages ?? []);
      setHasOcrApiKey(settings.hasOcrApiKey === true);
    });
    return () => { cancelled = true; };
  }, [ocrEnabled]);

  return (
    <SettingsSection title={t('settings.openchamber.visual.section.imageOcr')} contentClassName="space-y-3">
      <SettingsCheckboxRow
        checked={assumeTextOnlyForUnknownModels}
        onChange={(enabled) => {
          setAssumeTextOnlyForUnknownModels(enabled);
          void updateDesktopSettings({ assumeTextOnlyForUnknownModels: enabled });
        }}
        label={t('settings.openchamber.visual.field.assumeTextOnlyForUnknownModels')}
        ariaLabel={t('settings.openchamber.visual.field.assumeTextOnlyForUnknownModels')}
        info={t('settings.openchamber.visual.field.assumeTextOnlyForUnknownModelsInfo')}
        settingsItem="chat.assume-text-only"
      />
      <SettingsCheckboxRow
        checked={ocrEnabled}
        onChange={(enabled) => {
          setOcrEnabled(enabled);
          void updateDesktopSettings({ ocrEnabled: enabled });
        }}
        label={t('settings.openchamber.visual.field.ocrEnabled')}
        ariaLabel={t('settings.openchamber.visual.field.ocrEnabled')}
        info={t('settings.openchamber.visual.field.ocrEnabledInfo')}
        settingsItem="chat.image-ocr"
      />
      <SettingsFieldRow
        label={t('settings.openchamber.visual.field.ocrEndpoint')}
        info={t('settings.openchamber.visual.field.ocrEndpointInfo')}
        settingsItem="chat.ocr-endpoint"
      >
        <Input
          defaultValue={ocrEndpoint}
          disabled={enterpriseMode}
          placeholder="https://ocr.internal/recognize"
          onBlur={(event) => { void updateDesktopSettings({ ocrEndpoint: event.target.value.trim() }); }}
        />
      </SettingsFieldRow>
      {enterpriseMode ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.openchamber.visual.field.ocrEnterprisePinned')}
        </p>
      ) : null}
      <SettingsFieldRow
        label={t('settings.openchamber.visual.field.ocrApiKey')}
        info={t('settings.openchamber.visual.field.ocrApiKeyInfo')}
        settingsItem="chat.ocr-api-key"
      >
        <Input
          type="password"
          disabled={enterpriseMode}
          placeholder={hasOcrApiKey
            ? t('settings.openchamber.visual.field.ocrApiKeySaved')
            : t('settings.openchamber.visual.field.ocrApiKeyPlaceholder')}
          onBlur={(event) => {
            const value = event.target.value.trim();
            if (value) void updateDesktopSettings({ ocrApiKey: value }).then(() => setHasOcrApiKey(true));
            event.target.value = '';
          }}
        />
      </SettingsFieldRow>
      <SettingsFieldRow
        label={t('settings.openchamber.visual.field.ocrLanguages')}
        info={t('settings.openchamber.visual.field.ocrLanguagesInfo')}
        settingsItem="chat.ocr-languages"
      >
        <Input
          defaultValue={ocrLanguages.join(', ')}
          placeholder={t('settings.openchamber.visual.field.ocrLanguagesPlaceholder')}
          onBlur={(event) => {
            const languages = event.target.value.split(',').map((entry) => entry.trim()).filter(Boolean);
            void updateDesktopSettings({ ocrLanguages: languages });
          }}
        />
      </SettingsFieldRow>
    </SettingsSection>
  );
};
