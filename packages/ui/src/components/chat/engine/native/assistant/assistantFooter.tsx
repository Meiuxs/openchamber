import type { TurnChangedFile, TurnGroupingContext } from '../../../lib/turns/types';
import { TURN_ACTION_GROUP_CLASS } from '../../../message/body/AssistantTurnFooter';
import { MESSAGE_FOOTER_CONTAINER_STYLE } from '../../../message/body/messageBodyStyles';
import { createAssistantFacts } from './assistantFacts';
import { createChangedFileChips } from './fork/changedFileChips';
import { el, patchChildren } from '../dom';
import type { NativeContext } from '../types';

const emptyFiles: TurnChangedFile[] = [];

export function createNativeAssistantFooter(touchActions: boolean) {
    const element = el('div', 'mt-2 mb-1 flex flex-col gap-y-1.5', { 'data-message-footer': '' });
    Object.assign(element.style, MESSAGE_FOOTER_CONTAINER_STYLE);
    const header = el('div', 'flex items-center gap-3');
    const factsNode = el('div', 'message-footer__facts whitespace-nowrap typography-meta text-muted-foreground');
    const facts = createAssistantFacts(factsNode);
    const actions = touchActions ? header : el('div', TURN_ACTION_GROUP_CLASS, { 'data-message-action-group': 'true' });
    const changed = el('div', 'flex flex-wrap items-center gap-x-2.5 gap-y-1');
    header.append(factsNode);
    if (!touchActions) header.append(actions);
    element.append(header);
    let files = emptyFiles;
    let context: NativeContext;
    let turnId: string | undefined;
    let latest = false;
    const changedFiles = createChangedFileChips({
        context: () => context,
        canOpen: () => Boolean(latest || turnId),
        inlineTurnId: () => latest ? undefined : turnId,
        repaint: () => paint(),
    });

    function paint() {
        const card = changedFiles.render(files);
        patchChildren(changed, card ? [card] : []);
    }

    return {
        element, facts, actions, touchActions,
        update(showChangedFiles: boolean, turn: TurnGroupingContext | undefined, nextContext: NativeContext) {
            const nextFiles = showChangedFiles ? turn?.changedFiles ?? emptyFiles : emptyFiles;
            const nextLatest = turn?.isLatestTurn === true;
            const nextTurnId = turn?.snapshotTurnId;
            const newPresentation = context?.i18n !== nextContext.i18n
                || context?.assistant?.theme?.metadata.variant !== nextContext.assistant?.theme?.metadata.variant;
            const needsPaint = newPresentation || files !== nextFiles || latest !== nextLatest || turnId !== nextTurnId;
            context = nextContext;
            files = nextFiles;
            latest = nextLatest;
            turnId = nextTurnId;
            if (!showChangedFiles) {
                changed.remove();
                changedFiles.clear();
            } else if (!changed.parentNode) element.append(changed);
            if (newPresentation) {
                changedFiles.clearRows();
            }
            if (needsPaint) paint();
        },
        dispose() {
            facts.dispose();
            changedFiles.dispose();
            element.remove();
        },
    };
}
