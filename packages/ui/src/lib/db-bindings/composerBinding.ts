import React from 'react';
import type { I18nKey, I18nParams } from '@/lib/i18n';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import { hasLoadedMcpConfigsForDirectory, selectMcpServersForDirectory, useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { dbBindingPromptFor, listDbBindings } from './dsn';

type Translate = (key: I18nKey, params?: I18nParams) => string;

interface DbBindingNote {
  key: string;
  text: string;
}

export const useDbBindingPrimary = (directory: string | null): void => {
  React.useEffect(() => {
    if (!directory) return;
    void useDbBindingStore.getState().loadPrimary(directory);
    // Prefetch the metadata the send-time note reads so a normal first send
    // does not have to wait for two network reads.
    void useDbSharedStore.getState().ensureLoaded().catch(() => false);
    void useMcpConfigStore.getState().loadMcpConfigs({ directory }).catch(() => false);
  }, [directory]);
};

export const dbBindingNoteForSend = async (input: {
  directory: string | null;
  sessionId: string | null;
  isBtwActive: boolean;
  t: Translate;
}): Promise<DbBindingNote | null> => {
  if (input.isBtwActive) return null;
  const sharedStore = useDbSharedStore.getState();
  if (!sharedStore.loaded) {
    void sharedStore.ensureLoaded().catch(() => false);
  }
  const mcpStore = useMcpConfigStore.getState();
  if (input.directory && !hasLoadedMcpConfigsForDirectory(mcpStore, input.directory)) {
    void mcpStore.loadMcpConfigs({ directory: input.directory }).catch(() => false);
  }
  const bindingStore = useDbBindingStore.getState();
  const bindings = listDbBindings(
    selectMcpServersForDirectory(mcpStore, input.directory),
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
