import {
  buildDbMentionContextText,
  dbMentionContextSignature,
  resolveDbMentionBindings,
  uniqueDbMentionHandles,
} from '@/components/chat/fork/dbMentionModel';
import { useDbBindingStore } from '@/stores/useDbBindingStore';

export interface DbMentionNote {
  key: string;
  text: string;
  handles: string[];
}

const announcedBySession = new Map<string, string>();

export const resetDbMentionAnnouncementsForTests = (): void => {
  announcedBySession.clear();
};

export const dbMentionNoteForSend = async (input: {
  directory: string | null;
  sessionId: string | null;
  text: string;
  isBtwActive: boolean;
}): Promise<DbMentionNote | null> => {
  if (input.isBtwActive) return null;
  const handles = uniqueDbMentionHandles(input.text);
  if (handles.length === 0) return null;

  const store = useDbBindingStore.getState();
  let state = input.directory ? store.stateByDirectory[input.directory] : undefined;
  if (input.directory && !state) {
    try {
      await store.ensureState(input.directory);
    } catch {
      // The context still lists the referenced handles as unavailable.
    }
    state = useDbBindingStore.getState().stateByDirectory[input.directory];
  }

  const entries = resolveDbMentionBindings(handles, state?.bindings ?? []);
  const key = dbMentionContextSignature(entries);
  if (input.sessionId && announcedBySession.get(input.sessionId) === key) return null;
  const text = buildDbMentionContextText(entries);
  if (!text) return null;
  return { key, text, handles };
};

export const announceDbMentionNote = (
  note: DbMentionNote | null,
  sessionId: string | null | undefined,
): void => {
  if (!note || !sessionId) return;
  announcedBySession.set(sessionId, note.key);
};
