import { useInputStore } from '@/sync/input-store';
import { applyHeldQueuedSend, useHeldQueuedSendStore } from '@/stores/useHeldQueuedSendStore';
import { withOriginalAttachment } from '@/stores/messageQueueAttachments';
import { withMissingCitations } from '@/lib/attachmentIdentity';
import { getChatDraftIdentityKey, type ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import type { QueuedContextPart, QueuedMessage } from '@/stores/messageQueueStore';
import type { InlineCommentDraftTarget } from '@/stores/useInlineCommentDraftStore';
import type { ComposerReference } from '../../composer/composerReferences';
import type { QueuedContextOwner } from './useComposerQueueActions';

type RestoreDraft = (target: ChatDraftIdentity | null, draft: string, confirmedMentions: Set<string>) => void;
type UpdateReferences = (current: ComposerReference[]) => ComposerReference[];

type TakenMessages = {
    queuedMessagesToSend: readonly QueuedMessage[];
    draftKey: string | null;
    submitRuntimeKey: string;
    chatDraftIdentity: ChatDraftIdentity | null;
    restoreDraft: RestoreDraft;
    restoreQueuedContext: (context: readonly QueuedContextPart[], owner?: QueuedContextOwner) => void;
    mailboxTarget: string | null;
    inlineDraftTarget: InlineCommentDraftTarget | null;
    currentDraft: ChatDraftIdentity | null;
    updateReferences: (target: ChatDraftIdentity | null, update: UpdateReferences) => void;
    isSubmitRuntime: () => boolean;
};

export const restoreTakenQueuedMessages = (input: TakenMessages) => {
    const ownerShown = input.isSubmitRuntime() && input.currentDraft !== null
        && getChatDraftIdentityKey(input.currentDraft) === input.draftKey;
    const owner: QueuedContextOwner = {
        runtimeKey: input.submitRuntimeKey,
        inlineDraftTarget: input.inlineDraftTarget,
        updateReferences: (update) => input.updateReferences(input.chatDraftIdentity, update),
    };
    const texts = input.queuedMessagesToSend
        .map((queued) => withMissingCitations(queued.content, queued.attachments ?? []))
        .filter(Boolean);
    if (texts.length > 0) input.restoreDraft(input.chatDraftIdentity, texts.join('\n\n'), new Set());
    for (const queued of input.queuedMessagesToSend) {
        const attachments = queued.attachments ?? [];
        useInputStore.getState().restoreAttachedFiles(attachments.map(withOriginalAttachment), input.chatDraftIdentity);
        const context = queued.context ?? [];
        input.restoreQueuedContext(context.filter((part) => part.kind !== 'synthetic'), owner);
        const extras = {
            goal: queued.goal ? { objective: queued.goal.objective ?? null } : null,
            synthetic: context.flatMap((part) => part.kind === 'synthetic' ? [{ text: part.text, synthetic: true as const }] : []),
        };
        if (ownerShown) applyHeldQueuedSend(extras, input.mailboxTarget);
        else if (input.draftKey) useHeldQueuedSendStore.getState().hold(input.draftKey, extras);
    }
};
