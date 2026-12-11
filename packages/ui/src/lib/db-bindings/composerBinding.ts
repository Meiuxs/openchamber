import React from 'react';
import type { I18nKey, I18nParams } from '@/lib/i18n';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import { selectMcpServersForDirectory, useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { dbBindingPromptFor, listDbBindings } from './dsn';

type Translate = (key: I18nKey, params?: I18nParams) => string;

interface DbBindingNote {
  key: string;
  text: string;
}

export const useDbBindingPrimary = (directory: string | null): void => {
  React.useEffect(() => {
    if (directory) void useDbBindingStore.getState().loadPrimary(directory);
  }, [directory]);
};

export const dbBindingNoteForSend = (input: {
  directory: string | null;
  sessionId: string | null;
  isBtwActive: boolean;
  t: Translate;
}): DbBindingNote | null => {
  if (input.isBtwActive) return null;
  const bindingStore = useDbBindingStore.getState();
  const sharedStore = useDbSharedStore.getState();
  void sharedStore.ensureLoaded();
  const bindings = listDbBindings(
    selectMcpServersForDirectory(useMcpConfigStore.getState(), input.directory),
    sharedStore.definitionsBySlug,
  );
  return dbBindingPromptFor({
    bindings,
    primaryName: input.directory ? (bindingStore.primaryByDirectory[input.directory] ?? null) : null,
    selectedEntry: input.sessionId ? (bindingStore.selectionBySession[input.sessionId] ?? null) : null,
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
