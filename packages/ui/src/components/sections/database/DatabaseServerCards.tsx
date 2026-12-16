import React from 'react';
import {
  SettingsCard,
  SettingsCardChip,
  SettingsCardIcon,
  SettingsCardPill,
  type SettingsCardTone,
} from '@/components/sections/shared/SettingsCards';
import { useI18n } from '@/lib/i18n';
import type { McpServerStatus } from '@/lib/opencode/model';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';
import type { DbHealthEntry } from '@/lib/db-bindings/health';
import {
  readDbBindingSpec,
  sharedModeOfServer,
  sharedSlugOfServer,
  type DbBindingSpec,
  type SharedDbDefinition,
  type SharedDbProblem,
} from '@/lib/db-bindings/dsn';
import { DatabaseHealthPill as HealthPill } from './DatabaseHealthPill';
import { ENGINE_LABELS } from './bindingSpec';
import {
  isSharedDefinitionInProjectScope,
  isSharedPointerMisconfigured,
  isSharedPointerStale,
} from './databaseSharedLogic';

const StatusPill: React.FC<{
  status: McpServerStatus['status']['status'] | undefined;
  enabled: boolean;
  error?: string;
}> = ({ status, enabled, error }) => {
  const { t } = useI18n();
  if (!enabled) return <SettingsCardPill tone="neutral">{t('settings.mcp.grid.status.disabled')}</SettingsCardPill>;
  const pill: { tone: SettingsCardTone; label: string } | null = status === 'connected'
    ? { tone: 'success', label: t('settings.mcp.page.status.label.connected') }
    : status === 'failed'
      ? { tone: 'error', label: t('settings.mcp.page.status.label.failed') }
      : status === 'pending'
        ? { tone: 'neutral', label: t('settings.mcp.grid.status.pending') }
        : null;
  return pill
    ? <SettingsCardPill tone={pill.tone}><span title={error}>{pill.label}</span></SettingsCardPill>
    : null;
};

interface DatabaseServerCardsProps {
  servers: McpServerWithScope[];
  sharedBySlug: Record<string, SharedDbDefinition>;
  sharedLoaded: boolean;
  sharedError: string | null;
  sharedProblems: readonly SharedDbProblem[];
  currentProjectId: string | null;
  effectivePrimary: string | null;
  healthOf: (name: string) => DbHealthEntry | undefined;
  cardDescriptionOf: (name: string) => string | undefined;
  statusOf: (name: string) => McpServerStatus['status']['status'] | undefined;
  errorOf: (name: string) => string | undefined;
  onEdit: (name: string) => void;
  onEditShared: () => void;
  onOpenPointer: (name: string) => void;
  onDelete: (name: string) => void;
  onTestBinding: (server: McpServerWithScope) => void;
  onSaveAsShared: (server: McpServerWithScope, spec: DbBindingSpec) => void;
  onSetPrimary: (name: string | null) => void;
  onToggleSharedEnabled: (server: McpServerWithScope) => void;
  onRemoveShared: (server: McpServerWithScope) => void;
  onReloadShared: (server: McpServerWithScope, definition: SharedDbDefinition) => void;
}

export const DatabaseServerCards: React.FC<DatabaseServerCardsProps> = ({
  servers,
  sharedBySlug,
  sharedLoaded,
  sharedError,
  sharedProblems,
  currentProjectId,
  effectivePrimary,
  healthOf,
  cardDescriptionOf,
  statusOf,
  errorOf,
  onEdit,
  onEditShared,
  onOpenPointer,
  onDelete,
  onTestBinding,
  onSaveAsShared,
  onSetPrimary,
  onToggleSharedEnabled,
  onRemoveShared,
  onReloadShared,
}) => {
  const { t } = useI18n();
  return (
    <>
        {servers.map((server) => {
          const sharedSlug = sharedSlugOfServer(server);
          const sharedDefinition = sharedSlug ? (sharedBySlug[sharedSlug] ?? null) : null;
          const spec = readDbBindingSpec(server, sharedBySlug);
          const enabled = server.disabled !== true;
          const isPrimary = effectivePrimary === server.name;

          if (sharedSlug !== null && !sharedDefinition) {
            const sharedUnavailable = !sharedLoaded || sharedError !== null;
            const statusText = sharedUnavailable
              ? (sharedError ? t('settings.sharedDb.project.unavailable') : t('settings.sharedDb.project.loading'))
              : t('settings.sharedDb.project.missingDefinition');
            return (
              <SettingsCard
                key={server.name}
                icon={<SettingsCardIcon name="database-2" />}
                title={sharedSlug}
                subtitle={statusText}
                description={cardDescriptionOf(server.name)}
                badges={(
                  <>
                    <SettingsCardPill tone={sharedUnavailable ? 'warning' : 'error'}>{statusText}</SettingsCardPill>
                    <HealthPill entry={healthOf(server.name)} />
                    <StatusPill
                      status={statusOf(server.name)}
                      enabled={enabled}
                      error={errorOf(server.name)}
                    />
                  </>
                )}
                muted={!enabled}
                actionsLabel={t('settings.mcp.grid.actionsAria', { name: server.name })}
                actions={[
                  {
                    label: t(enabled ? 'settings.sharedDb.project.action.disable' : 'settings.sharedDb.project.action.enable'),
                    icon: enabled ? 'close' : 'check',
                    onSelect: () => onToggleSharedEnabled(server),
                  },
                  { label: t('settings.sharedDb.project.action.editShared'), icon: 'edit', onSelect: onEditShared },
                  { label: t('settings.sharedDb.project.action.remove'), icon: 'delete-bin', destructive: true, onSelect: () => onRemoveShared(server) },
                ]}
              />
            );
          }

          if (sharedDefinition) {
            const stale = isSharedPointerStale(server, sharedDefinition);
            const misconfigured = isSharedPointerMisconfigured(server, sharedDefinition, sharedProblems);
            const outOfScope = !isSharedDefinitionInProjectScope(sharedDefinition, currentProjectId);
            return (
              <SettingsCard
                key={server.name}
                icon={<SettingsCardIcon name="database-2" />}
                title={sharedDefinition.alias}
                subtitle={`${sharedDefinition.host}:${sharedDefinition.port}/${sharedDefinition.database}`}
                description={cardDescriptionOf(server.name)}
                badges={(
                  <>
                    <SettingsCardChip>{ENGINE_LABELS[sharedDefinition.engine]}</SettingsCardChip>
                    <SettingsCardChip>{t('settings.sharedDb.project.badge')}</SettingsCardChip>
                    {misconfigured ? (
                      <SettingsCardPill tone="error">{t('settings.sharedDb.project.missingConfig')}</SettingsCardPill>
                    ) : stale ? (
                      <SettingsCardPill tone="warning">{t('settings.sharedDb.project.staleBadge')}</SettingsCardPill>
                    ) : null}
                    {outOfScope ? <SettingsCardPill tone="warning">{t('settings.sharedDb.project.outOfScope')}</SettingsCardPill> : null}
                    {isPrimary ? <SettingsCardPill tone="info">{t('settings.db.grid.primaryBadge')}</SettingsCardPill> : null}
                    <HealthPill entry={healthOf(server.name)} />
                    <StatusPill
                      status={statusOf(server.name)}
                      enabled={enabled}
                      error={errorOf(server.name)}
                    />
                  </>
                )}
                muted={!enabled}
                footer={(
                  <>
                    <span>{sharedModeOfServer(server) === 'readonly' ? t('settings.db.grid.readonly') : t('settings.db.grid.readwrite')}</span>
                    <SettingsCardChip>{t('settings.sharedDb.project.badge')}</SettingsCardChip>
                  </>
                )}
                onOpen={() => onOpenPointer(server.name)}
                actionsLabel={t('settings.mcp.grid.actionsAria', { name: server.name })}
                actions={[
                  ...(stale ? [{ label: t('settings.sharedDb.project.action.reload'), icon: 'refresh' as const, onSelect: () => onReloadShared(server, sharedDefinition) }] : []),
                  { label: t('settings.db.grid.action.test'), icon: 'refresh' as const, onSelect: () => onTestBinding(server) },
                  { label: t('settings.sharedDb.project.action.editShared'), icon: 'edit' as const, onSelect: () => onOpenPointer(server.name) },
                  ...(servers.length > 1
                    ? [isPrimary
                      ? { label: t('settings.db.grid.action.clearPrimary'), icon: 'star-fill' as const, onSelect: () => onSetPrimary(null) }
                      : { label: t('settings.db.grid.action.makePrimary'), icon: 'star' as const, onSelect: () => onSetPrimary(server.name) }]
                    : []),
                  { label: t('settings.sharedDb.project.action.remove'), icon: 'delete-bin' as const, destructive: true, onSelect: () => onRemoveShared(server) },
                ]}
              />
            );
          }

          return (
            <SettingsCard
              key={server.name}
              icon={<SettingsCardIcon name="database-2" />}
              title={spec?.alias || server.name}
              subtitle={spec ? `${spec.host}:${spec.port}/${spec.database}` : undefined}
              description={cardDescriptionOf(server.name)}
              badges={(
                <>
                  <SettingsCardChip>{ENGINE_LABELS[spec?.engine ?? 'mysql']}</SettingsCardChip>
                  {isPrimary ? <SettingsCardPill tone="info">{t('settings.db.grid.primaryBadge')}</SettingsCardPill> : null}
                  <HealthPill entry={healthOf(server.name)} />
                  <StatusPill
                    status={statusOf(server.name)}
                    enabled={enabled}
                    error={errorOf(server.name)}
                  />
                </>
              )}
              muted={!enabled}
              footer={(
                <>
                  <span>{spec?.readonly ? t('settings.db.grid.readonly') : t('settings.db.grid.readwrite')}</span>
                  <SettingsCardChip>
                    {server.scope === 'user' ? t('settings.mcp.grid.scope.user') : t('settings.mcp.grid.scope.project')}
                  </SettingsCardChip>
                </>
              )}
              onOpen={() => onEdit(server.name)}
              actionsLabel={t('settings.mcp.grid.actionsAria', { name: server.name })}
              actions={[
                { label: t('settings.db.grid.action.edit'), icon: 'edit', onSelect: () => onEdit(server.name) },
                { label: t('settings.db.grid.action.test'), icon: 'refresh', onSelect: () => onTestBinding(server) },
                ...(spec ? [{ label: t('settings.sharedDb.project.action.saveAsShared'), icon: 'link' as const, onSelect: () => onSaveAsShared(server, spec) }] : []),
                ...(servers.length > 1
                  ? [isPrimary
                    ? { label: t('settings.db.grid.action.clearPrimary'), icon: 'star-fill' as const, onSelect: () => onSetPrimary(null) }
                    : { label: t('settings.db.grid.action.makePrimary'), icon: 'star' as const, onSelect: () => onSetPrimary(server.name) }]
                  : []),
                { label: t('settings.common.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => onDelete(server.name) },
              ]}
            />
          );
        })}
    </>
  );
};
