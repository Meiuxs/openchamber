import React from 'react';
import type { I18nKey, I18nParams } from '@/lib/i18n';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { dbBindingPromptFor, listDbBindings } from './dsn';

type Translate = (key: I18nKey, params?: I18nParams) => string;

interface DbBindingNote {
  key: string;
  text: string;
}

export const useDbBindingPrimary = (directory: string | null): void => {
  React.useEffect(() => {
    if (!directory) return;
    void useDbBindingStore.getState().loadState(directory);
  }, [directory]);
};

export const dbBindingNoteForSend = async (input: {
  directory: string | null;
  sessionId: string | null;
  isBtwActive: boolean;
  t: Translate;
}): Promise<DbBindingNote | null> => {
  if (input.isBtwActive) return null;
  const bindingStore = useDbBindingStore.getState();
  const state = input.directory ? bindingStore.stateByDirectory[input.directory] : undefined;
  if (input.directory && !state) {
    // Prefetch so the next send can resolve the note without waiting.
    void bindingStore.ensureState(input.directory).catch(() => false);
    return null;
  }
  const bindings = listDbBindings(state?.bindings ?? []);
  return dbBindingPromptFor({
    bindings,
    primaryId: state?.primaryId ?? null,
    selectedId: input.sessionId ? (bindingStore.selectionBySession[input.sessionId] ?? null) : null,
    announcedKey: input.sessionId ? (bindingStore.announcedBySession[input.sessionId] ?? null) : null,
    template: input.t('settings.db.prompt.binding'),
    modeLabel: {
      readonly: input.t('settings.db.grid.readonly'),
      readwrite: input.t('settings.db.grid.readwrite'),
    },
  });
};

export const announceDbBindingNote = (note: DbBindingNote | null, sessionId: string | null | undefined): void => {
  if (note && sessionId) useDbBindingStore.getState().markAnnounced(sessionId, note.key);
};
