import { createElement } from 'react';
import { getFileTypeIconHref } from '@/lib/fileTypeIcons';
import { hasTextSelectionInside } from '@/lib/textSelection';
import { cn } from '@/lib/utils';
import type { TurnChangedFile, TurnGroupingContext } from '../../../lib/turns/types';
import { dispatchRowExpand } from '../../../lib/scroll/timelineScrollIntent';
import { TURN_ACTION_GROUP_CLASS } from '../../../message/body/AssistantTurnFooter';
import { canExpandChangedFile, TurnFileInlineDiff } from '../../../message/body/TurnChangedFilePills';
import { MESSAGE_FOOTER_CONTAINER_STYLE } from '../../../message/body/messageBodyStyles';
import {
    getDisplayFileName, CHANGED_FILE_CHIP_BUTTON_CLASS_NAME,
    CHANGED_FILE_CHIP_CLASS_NAME, CHANGED_FILE_CHIP_HOVER_CLASS_NAME, CHANGED_FILE_CHIP_LIMIT, CHANGED_FILE_CHIP_STYLE,
} from '../../../message/body/changedFileChip';
import { createAssistantFacts } from './assistantFacts';
import { el, iconElement, islandHost, patchChildren, syncAttribute, syncChildren, syncText } from '../dom';
import type { IslandHandle } from '../islandHub';
import type { NativeContext } from '../types';

const emptyFiles: TurnChangedFile[] = [];

function fileChip(file: TurnChangedFile, context: NativeContext, open: (file: string) => void) {
    const node = el('button', CHANGED_FILE_CHIP_BUTTON_CLASS_NAME, {
        type: 'button', title: file.file, 'aria-label': context.i18n.t('chat.changedFiles.actions.openFileTitle', { path: file.file }),
    });
    node.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!hasTextSelectionInside(node)) open(file.file);
    });
    appendChipContent(node, file, context, true);
    return node;
}

function appendChipContent(node: HTMLElement, file: TurnChangedFile, context: NativeContext, interactive: boolean) {
    const pill = el('span', cn(CHANGED_FILE_CHIP_CLASS_NAME, interactive && CHANGED_FILE_CHIP_HOVER_CLASS_NAME));
    pill.style.lineHeight = CHANGED_FILE_CHIP_STYLE.lineHeight;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('class', cn('block h-4 w-4 flex-shrink-0', 'h-3.5 w-3.5 flex-shrink-0'));
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    const use = document.createElementNS(icon.namespaceURI, 'use');
    const themeVariant = context.assistant?.theme?.metadata.variant === 'light' ? 'light' : 'dark';
    const href = getFileTypeIconHref(file.file, { themeVariant });
    use.setAttribute('href', href);
    use.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', href);
    icon.append(use);
    const name = el('span', 'max-w-52 truncate text-foreground/80', { title: file.file });
    name.textContent = getDisplayFileName(file.file);
    pill.append(icon, name);
    if (file.additions !== undefined && file.deletions !== undefined) {
        const counts = el('span', 'inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap tabular-nums typography-meta');
        const added = el('span', 'text-[var(--status-success)]');
        const removed = el('span', 'text-[var(--status-error)]');
        added.textContent = `+${file.additions}`;
        removed.textContent = `−${file.deletions}`;
        counts.append(added, ' ', removed);
        pill.append(counts);
    }
    node.append(pill);
}

function staticFileChip(file: TurnChangedFile, context: NativeContext) {
    const node = el('span', 'inline-flex h-8 max-w-full items-center', { title: file.file });
    appendChipContent(node, file, context, false);
    return node;
}

function expandLabel(file: TurnChangedFile, expanded: boolean, context: NativeContext): string {
    return context.i18n.t(expanded ? 'chat.changedFiles.actions.collapse' : 'chat.changedFiles.actions.expand', { path: file.file });
}

function syncExpandToggle(toggle: HTMLButtonElement, file: TurnChangedFile, expanded: boolean, context: NativeContext) {
    const label = expandLabel(file, expanded, context);
    syncAttribute(toggle, 'aria-expanded', String(expanded));
    syncAttribute(toggle, 'aria-label', label);
    syncAttribute(toggle, 'title', label);
    syncChildren(toggle, [iconElement(expanded ? 'arrow-down-s' : 'arrow-right-s', 'size-3.5')]);
}

function expandToggle(file: TurnChangedFile, context: NativeContext, onToggle: (file: string) => void) {
    const toggle = el('button', 'flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground md:size-6', {
        type: 'button', 'data-changed-file-expand': '',
    });
    syncExpandToggle(toggle, file, false, context);
    toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        if (toggle.getAttribute('aria-expanded') !== 'true') dispatchRowExpand(toggle);
        onToggle(file.file);
    });
    return toggle;
}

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
    const overflow = el('button', CHANGED_FILE_CHIP_BUTTON_CLASS_NAME, { type: 'button', 'data-changed-files-more': '' });
    const overflowPill = el('span', cn(CHANGED_FILE_CHIP_CLASS_NAME, CHANGED_FILE_CHIP_HOVER_CLASS_NAME));
    overflowPill.style.lineHeight = CHANGED_FILE_CHIP_STYLE.lineHeight;
    const overflowChevron = el('span', 'inline-flex h-[round(1.35em,1px)] items-center');
    overflowChevron.append(iconElement('arrow-up-s', 'h-3.5 w-3.5'));
    const overflowText = document.createTextNode('');
    overflow.append(overflowPill);
    let files = emptyFiles;
    let context: NativeContext;
    let turnId: string | undefined;
    let latest = false;
    let expanded = false;
    const expandedFiles = new Set<string>();
    const chips = new Map<string, { file: TurnChangedFile; interactive: boolean; expandable: boolean; node: HTMLElement; toggle?: HTMLButtonElement }>();
    const panels = new Map<string, { wrapper: HTMLElement; host: HTMLElement; handle: IslandHandle }>();

    const clickableFor = (file: TurnChangedFile) => Boolean((latest || turnId) && file.inTurnDiff !== false);
    const expandableFor = (file: TurnChangedFile) => clickableFor(file) && canExpandChangedFile(file, context.directory);
    const inlineTurnId = () => latest ? undefined : turnId;
    const open = (file: string) => context.assistant?.openTurnDiff({
        directory: context.directory ?? null, file, sessionId: context.sessionId, turnId: inlineTurnId(),
    });
    const openFile = (file: string) => context.assistant?.openChangedFile(file);
    const toggleFile = (file: string) => {
        if (expandedFiles.has(file)) expandedFiles.delete(file);
        else expandedFiles.add(file);
        paint();
    };
    overflow.onclick = (event) => {
        event.stopPropagation();
        expanded = !expanded;
        paint();
        if (!expanded && overflow.ownerDocument.activeElement === overflow) {
            overflow.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    };

    function panelFor(file: TurnChangedFile): HTMLElement {
        const previous = panels.get(file.file);
        if (previous) {
            previous.handle.update(createElement(TurnFileInlineDiff, { file, turnId: inlineTurnId() }));
            return previous.wrapper;
        }
        const wrapper = el('div', 'flex w-full basis-full flex-col');
        const host = islandHost();
        const handle = context.islands.mount(host, createElement(TurnFileInlineDiff, { file, turnId: inlineTurnId() }));
        context.islands.requestCommit?.();
        wrapper.append(host);
        panels.set(file.file, { wrapper, host, handle });
        return wrapper;
    }

    function releasePanel(name: string) {
        const panel = panels.get(name);
        if (!panel) return;
        panel.handle.dispose();
        panel.wrapper.remove();
        panels.delete(name);
    }

    function paint() {
        const hiddenCount = files.length - CHANGED_FILE_CHIP_LIMIT;
        const nodes = (expanded ? files : files.slice(0, CHANGED_FILE_CHIP_LIMIT)).map((file) => {
            const clickable = clickableFor(file);
            const expandable = clickable && canExpandChangedFile(file, context.directory);
            const isExpanded = expandable && expandedFiles.has(file.file);
            const previous = chips.get(file.file);
            if (previous && previous.interactive === clickable && previous.expandable === expandable && sameFile(previous.file, file)) {
                if (expandable && previous.toggle) syncExpandToggle(previous.toggle, file, isExpanded, context);
                return previous.node;
            }
            previous?.node.remove();
            let node: HTMLElement;
            let toggle: HTMLButtonElement | undefined;
            if (!clickable) {
                node = staticFileChip(file, context);
            } else if (!expandable) {
                const wrapper = el('span', 'inline-flex h-8 max-w-full items-center');
                wrapper.append(fileChip(file, context, openFile));
                node = wrapper;
            } else {
                const wrapper = el('span', 'inline-flex h-8 max-w-full items-center');
                toggle = expandToggle(file, context, toggleFile);
                if (isExpanded) syncExpandToggle(toggle, file, true, context);
                wrapper.append(toggle, fileChip(file, context, open));
                node = wrapper;
            }
            chips.set(file.file, { file, interactive: clickable, expandable, node, toggle });
            return node;
        });
        const visible = new Set(nodes);
        for (const [name, chip] of chips) {
            if (!visible.has(chip.node)) {
                chip.node.remove();
                chips.delete(name);
            }
        }
        if (hiddenCount > 0) {
            const { t } = context.i18n;
            const label = expanded ? t('chat.changedFiles.actions.showFewer') : t('chat.changedFiles.actions.otherFiles', { count: hiddenCount });
            syncAttribute(overflow, 'aria-expanded', String(expanded));
            syncAttribute(overflow, 'aria-label', label);
            syncAttribute(overflow, 'data-row-tooltip', label);
            if (!expanded) syncText(overflowText, `+${hiddenCount}`);
            syncChildren(overflowPill, [expanded ? overflowChevron : overflowText]);
            nodes.push(overflow);
        } else {
            overflow.remove();
        }
        const panelNodes: HTMLElement[] = [];
        const openPanels = new Set<string>();
        for (const file of files) {
            if (!expandableFor(file) || !expandedFiles.has(file.file)) continue;
            openPanels.add(file.file);
            panelNodes.push(panelFor(file));
        }
        for (const name of [...panels.keys()]) {
            if (!openPanels.has(name)) releasePanel(name);
        }
        patchChildren(changed, [...nodes, ...panelNodes]);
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
                expanded = false;
                expandedFiles.clear();
                for (const name of [...panels.keys()]) releasePanel(name);
            } else if (!changed.parentNode) element.append(changed);
            if (newPresentation) {
                for (const { node } of chips.values()) node.remove();
                chips.clear();
            }
            if (needsPaint) paint();
        },
        dispose() {
            facts.dispose();
            overflow.onclick = null;
            for (const name of [...panels.keys()]) releasePanel(name);
            element.remove();
        },
    };
}

function sameFile(a: TurnChangedFile, b: TurnChangedFile) {
    return a.file === b.file && a.additions === b.additions && a.deletions === b.deletions
        && a.inTurnDiff === b.inTurnDiff && Boolean(a.patch) === Boolean(b.patch);
}
