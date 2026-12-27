import React from 'react';

import { Icon } from '@/components/icon/Icon';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { listDbBindings, resolveEffectiveBinding } from '@/lib/db-bindings/dsn';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useDbBindingStore } from '@/stores/useDbBindingStore';

interface SessionDbBindingPickerProps {
  directory?: string;
  sessionId: string | null;
  footerIconButtonClass: string;
  iconSizeClass: string;
}

/**
 * Which bound database this session is meant to use. It is a preference: the
 * picker persists the session's source handle on the server and only changes
 * what the session prompt points the agent at; every usable source stays
 * available through the dbhub gateway tools.
 */
export const SessionDbBindingPicker: React.FC<SessionDbBindingPickerProps> = React.memo(({
  directory,
  sessionId,
  footerIconButtonClass,
  iconSizeClass,
}) => {
  const { t } = useI18n();
  const directoryState = useDbBindingStore((state) => (
    directory ? state.stateByDirectory[directory] : undefined
  ));
  const selectedId = useDbBindingStore((state) => (
    sessionId ? (state.selectionBySession[sessionId] ?? null) : null
  ));
  const setSelection = useDbBindingStore((state) => state.setSelection);

  React.useEffect(() => {
    if (!sessionId) return;
    const store = useDbBindingStore.getState();
    if (directory) void store.ensureState(directory);
    void store.loadSelection(directory ?? null, sessionId);
  }, [directory, sessionId]);

  const bindings = React.useMemo(
    () => listDbBindings(directoryState?.bindings ?? []),
    [directoryState],
  );

  if (!sessionId || bindings.length === 0) return null;
  const primaryId = directoryState?.primaryId ?? null;
  const effective = resolveEffectiveBinding(bindings, primaryId, selectedId);
  if (!effective) return null;

  const label = effective.alias.trim() || effective.id;
  const hasPrimary = Boolean(primaryId && bindings.some((binding) => binding.id === primaryId));
  const usingDefault = !selectedId || !bindings.some((binding) => binding.id === selectedId);
  const defaultAlias = (hasPrimary
    ? bindings.find((binding) => binding.id === primaryId)?.alias
    : bindings[0]?.alias) || effective.id;
  const select = (bindingId: string | null) => {
    void setSelection(sessionId, bindingId, directory ?? null);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(footerIconButtonClass, 'w-auto max-w-40 gap-1.5 px-2')}
          title={t('settings.db.picker.label')}
          aria-label={t('settings.db.picker.aria')}
        >
          <Icon name="database-2" className={iconSizeClass} />
          <span className="hidden min-w-0 max-w-28 truncate typography-meta sm:inline">{label}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>{t('settings.db.picker.label')}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => select(null)}>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">
              {hasPrimary || bindings.length === 1
                ? t('settings.db.picker.defaultOption')
                : t('settings.db.picker.fallbackOption')}
            </span>
            <span className="typography-micro text-muted-foreground">{defaultAlias}</span>
          </span>
          {usingDefault ? <Icon name="check" className="ms-2 size-3.5 shrink-0" /> : null}
        </DropdownMenuItem>
        {bindings.map((binding) => {
          const isSelected = !usingDefault && effective.id === binding.id;
          const endpoint = binding.engine === 'sqlite'
            ? binding.database
            : `${binding.host}:${binding.port}/${binding.database}`;
          return (
            <DropdownMenuItem key={binding.id} onSelect={() => select(binding.id)}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{binding.alias || binding.id}</span>
                <span className="truncate typography-micro text-muted-foreground">
                  {endpoint}
                  {' · '}
                  {binding.readonly ? t('settings.db.grid.readonly') : t('settings.db.grid.readwrite')}
                </span>
              </span>
              {isSelected ? <Icon name="check" className="ms-2 size-3.5 shrink-0" /> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

SessionDbBindingPicker.displayName = 'SessionDbBindingPicker';
