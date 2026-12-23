import type { AttachedFile } from '@/stores/types/sessionTypes';
import type { QueuedMessage } from '@/stores/messageQueueStore';
import { useInputStore, type SyntheticContextPart } from '@/sync/input-store';
import { holdForDraft } from '@/stores/useHeldQueuedSendStore';
import type { ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { useInlineCommentDraftStore, type InlineCommentDraft, type InlineCommentDraftTarget } from '@/stores/useInlineCommentDraftStore';
import { blockedSharedPage } from '../../sharePages/received/takeShareLink';
import { appendWithLineBreaks } from '../../composer/text';
import { beginPreparation, type ComposerSendHandlers } from './composerSendHandlers';
import type { SubmitOptions } from './chatInputProps';

export const runPreparedSubmission = async ({
    options, draftKey, preparationsRef, readCurrentMessage, setMessage, submit,
}: {
    options: SubmitOptions | undefined;
    draftKey: string | null;
    preparationsRef: ComposerSendHandlers['preparationsRef'];
    readCurrentMessage: () => string;
    setMessage: (message: string) => void;
    submit: (options: SubmitOptions | undefined, endPreparation: () => void) => Promise<void>;
}) => {
    if (options?.startedInDraft !== undefined && options.startedInDraft !== draftKey) return;
    const presetText = options?.presetText;
    const preparationKey = options?.queuedOnly ? JSON.stringify([draftKey, options.queuedMessageId ?? null]) : draftKey;
    const preparing = preparationsRef.current.get(preparationKey);
    if (preparing) {
        if (presetText !== undefined && presetText !== preparing.presetText) {
            const draft = readCurrentMessage();
            setMessage(presetText.includes(draft.trim()) ? presetText : appendWithLineBreaks(draft, presetText));
        }
        return;
    }
    const endPreparation = beginPreparation(preparationsRef.current, preparationKey, presetText);
    try {
        await submit(options, endPreparation);
    } finally {
        endPreparation();
    }
};

export const rejectBlockedSharedPage = ({
    queuedOnly, presetText, readCurrentMessage, references, showBlocked, notify,
}: {
    queuedOnly: boolean;
    presetText: string | undefined;
    readCurrentMessage: () => string;
    references: Parameters<typeof blockedSharedPage>[1];
    showBlocked: (key: string) => void;
    notify: () => void;
}): boolean => {
    if (queuedOnly) return false;
    const blocked = blockedSharedPage(presetText ?? readCurrentMessage(), references);
    if (!blocked) return false;
    showBlocked(blocked);
    notify();
    return true;
};

export const createSubmissionRestorers = ({
    chatDraftIdentity, consumedDraftTarget, consumedDraftRuntimeKey, drafts, syntheticParts,
    queuedMessagesToSend, submitRuntimeKey, restoreQueuedToDraft, sessionSynthetic,
    restoreComposerText, queuedOnly, attachedFiles,
}: {
    chatDraftIdentity: ChatDraftIdentity | null;
    consumedDraftTarget: InlineCommentDraftTarget | null;
    consumedDraftRuntimeKey: string;
    drafts: InlineCommentDraft[];
    syntheticParts: SyntheticContextPart[];
    queuedMessagesToSend: readonly QueuedMessage[];
    submitRuntimeKey: string;
    restoreQueuedToDraft: (messages: readonly QueuedMessage[], runtimeKey: string) => void;
    sessionSynthetic: { restore: () => void };
    restoreComposerText: () => void;
    queuedOnly: boolean;
    attachedFiles: AttachedFile[];
}) => {
    const restoreConsumedContext = (owner: ChatDraftIdentity | null = chatDraftIdentity) => {
        if (consumedDraftTarget && drafts.length > 0) {
            useInlineCommentDraftStore.getState().restoreDrafts({ ...consumedDraftTarget, runtimeKey: consumedDraftRuntimeKey }, drafts);
        }
        if (syntheticParts.length > 0) holdForDraft(owner, { goal: null, synthetic: syntheticParts });
    };
    const restoreTakenMessages = () => restoreQueuedToDraft(queuedMessagesToSend, submitRuntimeKey);
    const restoreConsumedInput = () => {
        restoreConsumedContext();
        sessionSynthetic.restore();
        restoreComposerText();
        if (!queuedOnly && attachedFiles.length > 0) {
            useInputStore.getState().restoreAttachedFiles(attachedFiles, chatDraftIdentity);
        }
    };
    return { restoreConsumedContext, restoreTakenMessages, restoreConsumedInput };
};
