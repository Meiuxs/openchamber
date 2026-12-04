import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import {
  SettingsSection,
  SettingsFieldRow,
  SETTINGS_ICON_BUTTON_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { canRequestNativeDirectoryAccess } from '@/lib/desktop';
import { useArtifactsDirectorySetting } from '@/hooks/useArtifactsDirectorySetting';
import { useI18n } from '@/lib/i18n';

export const ArtifactsSettings: React.FC = () => {
  const { t } = useI18n();
  const { value, setValue, isLoading, commit, browse } = useArtifactsDirectorySetting();

  return (
    <SettingsSection
      title={t('settings.openchamber.artifacts.title')}
      info={t('settings.openchamber.artifacts.info')}
      settingsItem="general.artifacts"
    >
      <SettingsFieldRow
        label={t('settings.openchamber.artifacts.label')}
        settingsItem="general.artifacts-directory"
        alignEnd={false}
        controlClassName="@xl:w-[24rem]"
      >
        <Input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => void commit(value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void commit(value);
          }}
          placeholder="~/.config/openchamber/artifacts"
          disabled={isLoading}
          spellCheck={false}
          className="h-8 min-w-0 flex-1 font-mono text-xs"
          aria-label={t('settings.openchamber.artifacts.label')}
        />
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void browse()}
          disabled={isLoading || !canRequestNativeDirectoryAccess()}
          className={SETTINGS_ICON_BUTTON_CLASS}
          aria-label={t('settings.openchamber.artifacts.browse')}
          title={t('settings.openchamber.artifacts.browse')}
        >
          <Icon name="folder" className="h-4 w-4" />
        </Button>
      </SettingsFieldRow>
    </SettingsSection>
  );
};
