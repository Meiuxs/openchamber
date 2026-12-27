import React from 'react';
import {
  SettingsCard,
  SettingsCardChip,
  SettingsCardIcon,
  SettingsCardPill,
  type SettingsCardTone,
} from '@/components/sections/shared/SettingsCards';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import type { DbHealthEntry } from '@/lib/db-bindings/health';
import type { DbBindingStatus, DbBindingView, DbSharedView } from '@/lib/db-bindings/dsn';
import { DatabaseHealthPill as HealthPill } from './DatabaseHealthPill';
import { ENGINE_LABELS } from './bindingSpec';
import { healthBadgeOf } from './healthPresentation';

const StatusPill: React.FC<{ status: DbBindingStatus }> = ({ status }) => {
  const { t } = useI18n();
  const pill: { tone: SettingsCardTone; label: string } | null = status === 'missingSecret'
    ? { tone: 'error', label: t('settings.db.grid.status.missingSecret') }
    : status === 'definitionMissing'
      ? { tone: 'error', label: t('settings.sharedDb.project.missingDefinition') }
      : status === 'outOfScope'
        ? { tone: 'warning', label: t('settings.sharedDb.project.outOfScope') }
        : status === 'disabled'
          ? { tone: 'neutral', label: t('settings.mcp.grid.status.disabled') }
          : status === 'unsupportedRuntime'
            ? { tone: 'warning', label: t('settings.db.grid.status.unsupportedRuntime') }
            : null;
  return pill
    ? <SettingsCardPill tone={pill.tone}>{pill.label}</SettingsCardPill>
    : null;
};

const endpointOf = (binding: DbBindingView): string | undefined => {
  if (binding.engine === 'sqlite') return binding.database || undefined;
  if (!binding.host && !binding.database) return undefined;
  return `${binding.host}:${binding.port}/${binding.database}`;
};

interface DatabaseServerCardsProps {
  bindings: readonly DbBindingView[];
  sharedBySlug: Record<string, DbSharedView>;
  effectivePrimaryId: string | null;
  healthOf: (bindingId: string) => DbHealthEntry | undefined;
  probingOf?: (bindingId: string) => boolean;
  onEdit: (bindingId: string) => void;
  onEditShared: (sharedSlug?: string) => void;
  onOpenPointer: (bindingId: string) => void;
  onDelete: (bindingId: string) => void;
  onTestBinding: (binding: DbBindingView) => void;
  onSetPrimary: (bindingId: string | null) => void;
  onSwitchSharedMode: (binding: DbBindingView, readonly: boolean) => void;
  onToggleSharedDisabled: (binding: DbBindingView, disabled: boolean) => void;
  onRemoveShared: (binding: DbBindingView) => void;
  onCopySource?: (bindingId: string) => void;
  onCopyToProject?: (binding: DbBindingView) => void;
  onSaveAsShared: (binding: DbBindingView) => void;
  gatewayAvailable?: boolean;
}

export const DatabaseServerCards: React.FC<DatabaseServerCardsProps> = ({
  bindings,
  sharedBySlug,
  effectivePrimaryId,
  healthOf,
  probingOf,
  onEdit,
  onEditShared,
  onOpenPointer,
  onDelete,
  onTestBinding,
  onSetPrimary,
  onSwitchSharedMode,
  onToggleSharedDisabled,
  onRemoveShared,
  onCopySource,
  onCopyToProject,
  onSaveAsShared,
  gatewayAvailable = true,
}) => {
  const { t } = useI18n();

  const copySource = async (bindingId: string) => {
    if (onCopySource) {
      onCopySource(bindingId);
      return;
    }
    try {
      await navigator.clipboard.writeText(bindingId);
      toast.success(t('settings.db.grid.copied', { value: bindingId }));
    } catch {
      toast.error(t('settings.db.grid.copyFailed'));
    }
  };

  return (
    <>
      {bindings.map((binding) => {
        const sharedSlug = binding.sharedSlug;
        const sharedDefinition = sharedSlug ? (sharedBySlug[sharedSlug] ?? null) : null;
        const isShared = sharedSlug !== null;
        const isPrimary = effectivePrimaryId === binding.id;
        const health = healthOf(binding.id);
        const checking = probingOf?.(binding.id) === true;
        const badge = healthBadgeOf(health, t);
        const description = badge && health && !health.ok ? badge.description : undefined;
        const disabled = binding.disabled || binding.status === 'disabled';
        const title = binding.alias || sharedSlug || binding.id;
        const subtitle = endpointOf(binding);
        const primaryActions = gatewayAvailable && bindings.length > 1
          ? [isPrimary
            ? { label: t('settings.db.grid.action.clearPrimary'), icon: 'star-fill' as const, onSelect: () => onSetPrimary(null) }
            : { label: t('settings.db.grid.action.makePrimary'), icon: 'star' as const, onSelect: () => onSetPrimary(binding.id) }]
          : [];

        const sharedBadges = (
          <>
            <SettingsCardChip>{ENGINE_LABELS[binding.engine]}</SettingsCardChip>
            {isShared ? <SettingsCardChip>{t('settings.sharedDb.project.badge')}</SettingsCardChip> : null}
            {binding.ssh ? <SettingsCardChip>SSH</SettingsCardChip> : null}
            {isPrimary ? <SettingsCardPill tone="info">{t('settings.db.grid.primaryBadge')}</SettingsCardPill> : null}
            <StatusPill status={binding.status} />
            <HealthPill entry={health} checking={checking} />
          </>
        );

        const footer = (
          <>
            <span>{binding.readonly ? t('settings.db.grid.readonly') : t('settings.db.grid.readwrite')}</span>
            <span className="truncate font-mono" title={binding.id}>{binding.id}</span>
          </>
        );

        if (isShared) {
          return (
            <SettingsCard
              key={binding.id}
              icon={<SettingsCardIcon name="database-2" />}
              title={title}
              subtitle={subtitle}
              description={description}
              badges={sharedBadges}
              muted={disabled}
              footer={footer}
              onOpen={() => onOpenPointer(binding.id)}
              actionsLabel={t('settings.mcp.grid.actionsAria', { name: title })}
              actions={[
                { label: t('settings.db.grid.action.test'), icon: 'refresh' as const, onSelect: () => onTestBinding(binding) },
                ...(gatewayAvailable
                  ? [{
                    label: t('settings.db.grid.action.copySource'),
                    icon: 'file-copy' as const,
                    onSelect: () => void copySource(binding.id),
                  }]
                  : []),
                ...(onCopyToProject
                  ? [{
                    label: t('settings.db.grid.action.copyToProject'),
                    icon: 'file-copy' as const,
                    onSelect: () => onCopyToProject(binding),
                  }]
                  : []),
                {
                  label: t('settings.sharedDb.project.action.editShared'),
                  icon: 'edit' as const,
                  onSelect: () => onEditShared(sharedDefinition?.slug ?? sharedSlug ?? undefined),
                },
                {
                  label: t(binding.readonly ? 'settings.sharedDb.project.action.readwrite' : 'settings.sharedDb.project.action.readonly'),
                  icon: 'arrow-left-right' as const,
                  onSelect: () => onSwitchSharedMode(binding, !binding.readonly),
                },
                ...(sharedDefinition !== null
                  ? [{
                    label: t(disabled ? 'settings.sharedDb.project.action.enable' : 'settings.sharedDb.project.action.disable'),
                    icon: disabled ? 'play' as const : 'pause' as const,
                    onSelect: () => onToggleSharedDisabled(binding, !disabled),
                  }]
                  : []),
                ...primaryActions,
                {
                  label: t('settings.sharedDb.project.action.remove'),
                  icon: 'delete-bin' as const,
                  destructive: true,
                  onSelect: () => onRemoveShared(binding),
                },
              ]}
            />
          );
        }

        return (
          <SettingsCard
            key={binding.id}
            icon={<SettingsCardIcon name="database-2" />}
            title={title}
            subtitle={subtitle}
            description={description}
            badges={sharedBadges}
            muted={disabled}
            footer={footer}
            onOpen={() => onEdit(binding.id)}
            actionsLabel={t('settings.mcp.grid.actionsAria', { name: title })}
            actions={[
              { label: t('settings.db.grid.action.edit'), icon: 'edit' as const, onSelect: () => onEdit(binding.id) },
              { label: t('settings.db.grid.action.test'), icon: 'refresh' as const, onSelect: () => onTestBinding(binding) },
              ...(gatewayAvailable
                ? [{
                  label: t('settings.db.grid.action.copySource'),
                  icon: 'file-copy' as const,
                  onSelect: () => void copySource(binding.id),
                }]
                : []),
              ...(onCopyToProject
                ? [{
                  label: t('settings.db.grid.action.copyToProject'),
                  icon: 'file-copy' as const,
                  onSelect: () => onCopyToProject(binding),
                }]
                : []),
              { label: t('settings.sharedDb.project.action.saveAsShared'), icon: 'link' as const, onSelect: () => onSaveAsShared(binding) },
              ...primaryActions,
              {
                label: t('settings.common.actions.delete'),
                icon: 'delete-bin' as const,
                destructive: true,
                onSelect: () => onDelete(binding.id),
              },
            ]}
          />
        );
      })}
    </>
  );
};
