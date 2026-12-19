import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { useWorktreeLocationSetting } from '@/hooks/useWorktreeLocationSetting';
import { canRequestNativeDirectoryAccess } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import {
  SETTINGS_ICON_BUTTON_CLASS,
  SettingsCheckboxRow,
  SettingsSection,
  SettingsFieldRow,
} from '@/components/sections/shared/SettingsSection';

export const WorktreeLocationSection: React.FC = () => {
  const { t } = useI18n();
  const {
    value,
    setValue,
    perProjectFolder,
    setPerProjectFolder,
    isLoading,
    commitDirectory,
    browse,
  } = useWorktreeLocationSetting();

  return (
    <SettingsSection
      title={t('settings.openchamber.worktreeLocation.title')}
      info={t('settings.openchamber.worktreeLocation.info')}
      settingsItem="sessions.worktree-location"
      contentClassName="space-y-3"
    >
      <SettingsFieldRow
        label={t('settings.openchamber.worktreeLocation.directoryLabel')}
        info={t('settings.openchamber.worktreeLocation.directoryInfo')}
        settingsItem="sessions.worktree-directory"
        alignEnd={false}
        controlClassName="@xl:w-[24rem]"
      >
        <Input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => void commitDirectory(value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void commitDirectory(value);
          }}
          placeholder=".worktrees"
          disabled={isLoading}
          spellCheck={false}
          className="h-8 min-w-0 flex-1 font-mono text-xs"
          aria-label={t('settings.openchamber.worktreeLocation.directoryLabel')}
        />
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void browse()}
          disabled={isLoading || !canRequestNativeDirectoryAccess()}
          className={SETTINGS_ICON_BUTTON_CLASS}
          aria-label={t('settings.openchamber.worktreeLocation.browse')}
          title={t('settings.openchamber.worktreeLocation.browse')}
        >
          <Icon name="folder" className="h-4 w-4" />
        </Button>
      </SettingsFieldRow>
      <SettingsCheckboxRow
        settingsItem="sessions.worktree-per-project-folder"
        checked={perProjectFolder}
        onChange={(checked) => void setPerProjectFolder(checked)}
        label={t('settings.openchamber.worktreeLocation.perProjectLabel')}
        info={t('settings.openchamber.worktreeLocation.perProjectInfo')}
        disabled={isLoading}
      />
    </SettingsSection>
  );
};
