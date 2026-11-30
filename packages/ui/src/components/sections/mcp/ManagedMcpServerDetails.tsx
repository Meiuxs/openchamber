import { Icon } from '@/components/icon/Icon';
import { SettingsFieldRow, SettingsSection, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

export const ManagedMcpServerDetails = ({ server }: { server: McpServerWithScope }) => {
  const { t } = useI18n();
  return (
    <>
      <p className={cn('mb-4 flex items-start gap-1.5', SETTINGS_HELPER_CLASS)}>
        <Icon name="information" className="mt-[0.2em] h-3.5 w-3.5 shrink-0 opacity-70" />
        <span>{t('settings.mcp.page.server.managedNotice')}</span>
      </p>
      <SettingsSection title={t('settings.mcp.page.server.title')} settingsItem="mcp.server" contentClassName="space-y-0">
        <SettingsFieldRow label={t('settings.mcp.page.connection.command')}>
          <code className="typography-meta break-all text-foreground">
            {server.type === 'local' ? (server.command ?? []).join(' ') : server.url}
          </code>
        </SettingsFieldRow>
      </SettingsSection>
    </>
  );
};
