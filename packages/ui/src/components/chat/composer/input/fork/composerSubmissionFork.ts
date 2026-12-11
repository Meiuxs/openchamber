import { useInputStore, type SyntheticContextPart } from '@/sync/input-store';

interface SessionSyntheticSend {
  parts: readonly SyntheticContextPart[];
  restore: () => void;
}

export const keepsComposerDraft = (options: { keepComposerDraft?: boolean } | undefined): boolean =>
  options?.keepComposerDraft === true;

export const takeSessionSyntheticParts = (input: {
  sessionId: string | null;
  isBtwActive: boolean;
  keepComposerDraft: boolean;
}): SessionSyntheticSend => {
  const target = input.isBtwActive || input.keepComposerDraft ? null : input.sessionId;
  const parts = target ? useInputStore.getState().consumeSessionSyntheticParts(target) ?? [] : [];
  return {
    parts,
    restore: () => {
      if (target && parts.length > 0) {
        useInputStore.getState().restoreSessionSyntheticParts(target, parts);
      }
    },
  };
};
