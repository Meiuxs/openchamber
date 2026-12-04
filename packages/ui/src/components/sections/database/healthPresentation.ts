import type { SettingsCardTone } from '@/components/sections/shared/SettingsCards';
import { summarizeDbhubError } from '@/lib/db-bindings/dsn';
import type { DbHealthEntry, DbHealthKind } from '@/lib/db-bindings/health';
import type { I18nKey, I18nParams } from '@/lib/i18n';

export type HealthTranslator = (key: I18nKey, params?: I18nParams) => string;

const KIND_KEY: Record<DbHealthKind, I18nKey> = {
  config: 'settings.db.health.kind.config',
  connection: 'settings.db.health.kind.connection',
  startup: 'settings.db.health.kind.startup',
  timeout: 'settings.db.health.kind.timeout',
};

export interface DbHealthBadge {
  tone: SettingsCardTone;
  label: string;
  /** Full error for hover; the description is clamped on the card. */
  title?: string;
  description?: string;
}

/**
 * A probe answers "is the database reachable right now"; a query answers "did
 * the last one work". Successful queries add no badge — the MCP status already
 * says connected — but a failed query leaves the cause on the card.
 */
export const healthBadgeOf = (
  entry: DbHealthEntry | undefined,
  t: HealthTranslator,
): DbHealthBadge | null => {
  if (!entry) return null;

  if (entry.ok) {
    if (entry.source === 'execute') return null;
    const detail = entry.detail?.trim();
    return {
      tone: 'success',
      label: t('settings.db.health.reachable'),
      ...(detail ? { description: detail } : {}),
    };
  }

  const cause = summarizeDbhubError(entry.error ?? '');
  const kindLabel = entry.kind ? t(KIND_KEY[entry.kind]) : '';
  const description = [kindLabel, cause].filter((part) => part !== '').join(' · ');
  return {
    tone: 'error',
    label: t(entry.source === 'execute' ? 'settings.db.health.lastFailed' : 'settings.db.health.unreachable'),
    ...(entry.error ? { title: entry.error } : {}),
    ...(description ? { description } : {}),
  };
};

/** The MCP status error, trimmed of stack frames, for the card copy. */
export const mcpStatusDescription = (error: string | undefined): string | undefined => {
  const cause = summarizeDbhubError(error ?? '');
  return cause === '' ? undefined : cause;
};
